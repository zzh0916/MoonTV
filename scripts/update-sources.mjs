#!/usr/bin/env node
/**
 * MoonTV 数据源每周自动维护（GitHub Actions 运行，无需人工批准）。
 *
 * 流程：
 * 1. 通过生产站 /api/source-health（Cloudflare 出口，与家人访问路径一致）
 *    分批验证 config.json 全部已配置源（每批 ≤12，批间隔 ≥65 秒）。
 * 2. 从社区配置池发现候选新源，去重后用 candidates 模式复验。
 * 3. 增删规则（保守）：dead 立即删；video_fail 累计连续周数满 3 周删；
 *    blocked/transient 只记录不删除（2026-12-21 站长决定：多为出口被拦，
 *    不等于源死）；恢复 ok 清零；单次删除超 30% 中止删除（疑似整体故障）；
 *    新增只加验证 ok 的候选，总源数上限 50，按延迟优先。成人源允许加入
 *    （站长 2026-12-07 决定）：普通源优先填位，成人源最多 5 个且名称
 *    带「18+」前缀便于识别，不挤占普通源名额。
 * 4. 校验通过才写 config.json 与 ops/source-state.json；任一安全检查
 *    不过则不写任何文件并以非零码退出。
 *
 * 环境变量：DRY_RUN=1 只演练不写文件；SITE_URL 覆盖生产站地址；
 * GAP_MS 批间隔（默认 65000）；SKIP_CANDIDATES=1 跳过候选发现；
 * ONLY_KEYS=a,b 只验指定源（本地冒烟测试用）。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = join(ROOT, 'config.json');
const STATE_PATH = join(ROOT, 'ops', 'source-state.json');
const SITE_URL = (process.env.SITE_URL || 'https://zzh0916.dpdns.org').replace(/\/+$/, '');
const DRY_RUN = process.env.DRY_RUN === '1';
const SKIP_CANDIDATES = process.env.SKIP_CANDIDATES === '1';
const ONLY_KEYS = (process.env.ONLY_KEYS || '').split(',').map((s) => s.trim()).filter(Boolean);
const GAP_MS = Number(process.env.GAP_MS || 65_000);
const BATCH = 8; // 带视频抽查，单批 8 个源控制子请求数
const MAX_SOURCES = 50;
const MAX_ADULT_SOURCES = Number(process.env.MAX_ADULT_SOURCES || 5);
const MIN_SOURCES = 10;
const MAX_CANDIDATES_PER_RUN = Number(process.env.MAX_CANDIDATES || 36);
const DELETE_RATIO_LIMIT = 0.3;
const READD_BLOCK_DAYS = 28;

const POOLS = [
  'https://raw.githubusercontent.com/hafrey1/LunaTV-config/main/LunaTV-config.json',
  'https://raw.githubusercontent.com/hafrey1/LunaTV-config/main/jingjian.json',
  'https://raw.githubusercontent.com/katelya77/KatelyaTV/main/config.json',
];

const ADULT_KEYWORDS = [
  '成人', '福利', '伦理', '色情', '情色', '午夜', '里番', '蜜桃', '香蕉',
  'adult', 'porn', 'hentai', 'sex', '18+', '🔞',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());

function fail(msg) {
  console.error(`ABORT: ${msg}`);
  process.exit(1);
}

function normalizeApi(api) {
  try {
    const u = new URL(String(api).trim());
    return `${u.protocol}//${u.hostname.toLowerCase()}${u.pathname.replace(/\/+$/, '').toLowerCase()}`;
  } catch {
    return String(api).trim().toLowerCase().replace(/\/+$/, '');
  }
}

function cleanName(name, fallback) {
  const cleaned = String(name || '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[\uFE0F\uFFFD]/g, '')
    .replace(/^[\s\-—–·|]+|[\s\-—–·|]+$/g, '')
    .trim();
  return cleaned || fallback;
}

function makeKey(api, taken) {
  let host = '';
  try { host = new URL(api).hostname.toLowerCase(); } catch { host = 'source'; }
  const labels = host.split('.').filter(Boolean);
  const drop = new Set(['www', 'api', 'caiji', 'cj', 'm', 'vip']);
  while (labels.length > 2 && drop.has(labels[0])) labels.shift();
  let base = (labels[0] || 'source').replace(/[^a-z0-9_-]/g, '');
  if (!base || /^\d+$/.test(base)) base = `src${base}`;
  let key = base;
  let n = 2;
  while (taken.has(key)) key = `${base}${n++}`;
  return key;
}

function isAdult(entry) {
  const hay = `${entry.name || ''} ${entry.key || ''} ${entry.api || ''}`.toLowerCase();
  return ADULT_KEYWORDS.some((k) => hay.includes(k));
}

async function healthCall(payload) {
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 150_000);
      const resp = await fetch(`${SITE_URL}/api/source-health`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (resp.status === 429) {
        const j = await resp.json().catch(() => ({}));
        const wait = Math.min(Number(j.retryAfterMs || 60_000) + 2_000, 90_000);
        console.log(`  cooldown, waiting ${Math.round(wait / 1000)}s`);
        await sleep(wait);
        continue;
      }
      if (!resp.ok) throw new Error(`http_${resp.status}`);
      const j = await resp.json();
      if (!Array.isArray(j.results)) throw new Error('bad_response');
      return j.results;
    } catch (e) {
      lastErr = e;
      console.log(`  health call failed (${e.message}), retry ${attempt + 1}`);
      await sleep(10_000);
    }
  }
  throw lastErr || new Error('health_call_failed');
}

async function checkBatches(items, mode) {
  const out = new Map();
  for (let i = 0; i < items.length; i += BATCH) {
    if (i > 0) await sleep(GAP_MS);
    const slice = items.slice(i, i + BATCH);
    const payload = mode === 'keys'
      ? { keys: slice.map((s) => s.key) }
      : { candidates: slice.map((s) => ({ key: s.key, api: s.api })) };
    console.log(`checking ${mode} batch ${i / BATCH + 1}: ${slice.map((s) => s.key).join(', ')}`);
    const results = await healthCall(payload);
    for (const r of results) out.set(r.key, r);
  }
  return out;
}

async function fetchPool(url) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20_000);
    const resp = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!resp.ok) return [];
    const j = await resp.json();
    const map = j && typeof j === 'object' && j.api_site && typeof j.api_site === 'object'
      ? j.api_site : j;
    if (!map || typeof map !== 'object') return [];
    return Object.entries(map)
      .filter(([, v]) => v && typeof v === 'object' && typeof v.api === 'string')
      .map(([key, v]) => ({ key, name: v.name || key, api: v.api, detail: v.detail || '' }));
  } catch {
    return [];
  }
}

function isoWeek(d = new Date()) {
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
}

// ---------- load ----------
let config;
try { config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8')); }
catch (e) { fail(`config.json unreadable: ${e.message}`); }
if (!config.api_site || typeof config.api_site !== 'object') fail('config.api_site missing');

const allEntries = Object.entries(config.api_site).map(([key, v]) => ({ key, ...v }));
const enabled = allEntries.filter((s) => !s.disabled);
const checkList = ONLY_KEYS.length ? enabled.filter((s) => ONLY_KEYS.includes(s.key)) : enabled;
if (checkList.length === 0) fail('no sources to check');

let state = { updatedAt: '', note: '', sources: {}, deletedApis: {} };
if (existsSync(STATE_PATH)) {
  try { state = { ...state, ...JSON.parse(readFileSync(STATE_PATH, 'utf8')) }; }
  catch { fail('ops/source-state.json is invalid JSON'); }
}
state.sources = state.sources || {};
state.deletedApis = state.deletedApis || {};

// prune old denylist entries
for (const [api, date] of Object.entries(state.deletedApis)) {
  if ((Date.now() - new Date(date).getTime()) / 86400000 > 60) delete state.deletedApis[api];
}

// ---------- verify existing ----------
let verdicts;
try { verdicts = await checkBatches(checkList, 'keys'); }
catch (e) { fail(`source-health unreachable: ${e.message}`); }

const missing = checkList.filter((s) => !verdicts.has(s.key)).map((s) => s.key);
if (missing.length) fail(`missing verdicts for: ${missing.join(', ')} (config drift?)`);

const counts = { ok: 0, dead: 0, blocked: 0, transient: 0 };
let videoFail = 0;
for (const s of checkList) {
  counts[verdicts.get(s.key).status] = (counts[verdicts.get(s.key).status] || 0) + 1;
  if (verdicts.get(s.key).videoStatus === 'fail') videoFail += 1;
}
console.log(`verdicts: ${JSON.stringify(counts)}`);
if (counts.ok === 0) fail('all sources non-ok, suspected egress failure; no changes made');

// ---------- deletion decisions ----------
// 异常周数按日期推进：距上次判定不足 5 天的重跑不重复累计，
// 避免同周多次运行（定时+手动）把 3 周规则压缩成几天。
function nextWeeks(key, statusType) {
  const prev = state.sources[key];
  if (!prev) return 1;
  // 状态类型变了（比如从 transient 变 video_fail）重新计数
  if (statusType && prev.status && prev.status !== statusType) return 1;
  const prevChecked = prev.lastChecked || state.updatedAt || '';
  const days = prevChecked
    ? (new Date(today()).getTime() - new Date(prevChecked).getTime()) / 86400000
    : Infinity;
  return days < 5 ? (prev.weeks || 1) : (prev.weeks || 0) + 1;
}

const removed = [];
const keptState = {};
for (const s of checkList) {
  const v = verdicts.get(s.key);
  if (v.status === 'ok' && v.videoStatus !== 'fail') continue; // clear counter
  if (v.status === 'dead') { removed.push({ ...s, why: `dead:${v.reason}` }); continue; }
  // 接口活着但视频 CDN 死了：按 video_fail 累计，满 3 周删除
  const statusType = v.status === 'ok' ? 'video_fail' : v.status;
  const reason = v.status === 'ok' ? `video:${v.videoReason || 'fail'}` : v.reason;
  const weeks = nextWeeks(s.key, statusType);
  // blocked/transient 不计入删除：多为服务器出口被源站拦（530 等），
  // 不等于源死了；只记录周数供周报观察（2026-12-21 站长决定）
  if (weeks >= 3 && statusType === 'video_fail')
    removed.push({ ...s, why: `${statusType} x${weeks}:${reason}` });
  else keptState[s.key] = { status: statusType, weeks, reason, lastChecked: today() };
}

let deletionsAborted = false;
let finalRemoved = removed;
if (removed.length > enabled.length * DELETE_RATIO_LIMIT) {
  deletionsAborted = true;
  finalRemoved = [];
  for (const r of removed) {
    const rv = verdicts.get(r.key);
    const rType = rv.status === 'ok' ? 'video_fail' : rv.status;
    keptState[r.key] = {
      status: rType,
      weeks: nextWeeks(r.key, rType),
      reason: rv.status === 'ok' ? `video:${rv.videoReason || 'fail'}` : rv.reason,
      lastChecked: today(),
    };
  }
  console.log(`WARNING: planned deletions ${removed.length} exceed 30% of ${enabled.length}; deletions aborted`);
}

const removedKeys = new Set(finalRemoved.map((r) => r.key));
const removedApis = new Set(finalRemoved.map((r) => normalizeApi(r.api)));
const survivors = enabled.filter((s) => !removedKeys.has(s.key));

// ---------- candidates ----------
const added = [];
if (!SKIP_CANDIDATES) {
  const existingApis = new Set(enabled.map((s) => normalizeApi(s.api)));
  const poolEntries = (await Promise.all(POOLS.map(fetchPool))).flat();
  const seenApi = new Set();
  const candidates = [];
  for (const e of poolEntries) {
    const norm = normalizeApi(e.api);
    if (seenApi.has(norm)) continue;
    seenApi.add(norm);
    if (existingApis.has(norm) || removedApis.has(norm)) continue;
    if (!/^https:\/\//i.test(e.api)) continue;
    e.adult = isAdult(e);
    const blockedAt = state.deletedApis[norm];
    if (blockedAt && (Date.now() - new Date(blockedAt).getTime()) / 86400000 < READD_BLOCK_DAYS) continue;
    candidates.push(e);
  }
  candidates.sort((a, b) => normalizeApi(a.api).localeCompare(normalizeApi(b.api)));
  const slots = Math.max(0, MAX_SOURCES - survivors.length);
  console.log(`candidates after filters: ${candidates.length}, open slots: ${slots}`);
  if (slots > 0 && candidates.length) {
    const start = candidates.length ? (isoWeek() * MAX_CANDIDATES_PER_RUN) % candidates.length : 0;
    const rotated = [...candidates.slice(start), ...candidates.slice(0, start)].slice(0, MAX_CANDIDATES_PER_RUN);
    const taken = new Set(allEntries.map((s) => s.key));
    const prepared = rotated.map((e) => {
      const key = makeKey(e.api, taken);
      taken.add(key);
      return { ...e, key, name: cleanName(e.name, key) };
    });
    await sleep(GAP_MS);
    let candVerdicts;
    try { candVerdicts = await checkBatches(prepared, 'candidates'); }
    catch (e) { fail(`candidate verification failed: ${e.message}`); }
    const okCands = prepared
      .filter((c) => candVerdicts.get(c.key)?.status === 'ok' && candVerdicts.get(c.key)?.videoStatus === 'ok')
      .map((c) => ({ ...c, latencyMs: candVerdicts.get(c.key).latencyMs || 9999 }))
      .sort((a, b) => a.latencyMs - b.latencyMs);
    // 普通源优先填位；成人源最多 MAX_ADULT_SOURCES 个（含现有），名称带 18+ 前缀
    const existingAdult = survivors.filter((s) => isAdult(s)).length;
    const adultSlots = Math.max(0, MAX_ADULT_SOURCES - existingAdult);
    const chosen = [
      ...okCands.filter((c) => !c.adult).slice(0, slots),
    ];
    const remaining = slots - chosen.length;
    if (remaining > 0 && adultSlots > 0) {
      chosen.push(...okCands.filter((c) => c.adult).slice(0, Math.min(adultSlots, remaining)));
    }
    console.log(`ok candidates: ${okCands.length} (adult ${okCands.filter((c) => c.adult).length}), existing adult sources: ${existingAdult}, adult slots: ${adultSlots}`);
    for (const c of chosen) {
      let detail = c.detail;
      try { if (!/^https:\/\//i.test(detail)) detail = `https://${new URL(c.api).hostname}`; }
      catch { detail = ''; }
      const name = c.adult && !c.name.startsWith('18+') ? `18+ ${c.name}` : c.name;
      added.push({ key: c.key, name, api: c.api.replace(/\/+$/, ''), detail, latencyMs: c.latencyMs, adult: !!c.adult });
    }
  }
}

// ---------- compose ----------
const newApiSite = {};
for (const s of allEntries) {
  if (removedKeys.has(s.key)) continue;
  const { key, ...rest } = s;
  newApiSite[key] = rest;
}
for (const a of added) newApiSite[a.key] = { name: a.name, api: a.api, detail: a.detail };

const finalCount = Object.values(newApiSite).filter((s) => !s.disabled).length;
if (finalCount < MIN_SOURCES) fail(`final source count ${finalCount} below safety floor ${MIN_SOURCES}`);

const newState = {
  updatedAt: today(),
  note: '每周维护状态：dead 立即删除；video_fail（接口活但视频 CDN 死）累计连续周数满 3 周删除；blocked/transient 只记录不删除（2026-12-21 站长决定，多为出口被拦）；恢复 ok 且视频抽查通过清零。单次删除超 30% 中止并报告。',
  sources: keptState,
  deletedApis: {
    ...state.deletedApis,
    ...Object.fromEntries(finalRemoved.map((r) => [normalizeApi(r.api), today()])),
  },
  lastRun: {
    date: today(),
    checked: checkList.length,
    ok: counts.ok, dead: counts.dead, blocked: counts.blocked, transient: counts.transient, videoFail,
    removed: finalRemoved.map((r) => r.name),
    added: added.map((a) => a.name),
    deletionsAborted,
    totalAfter: finalCount,
  },
};

const summaryLines = [
  `## MoonTV 数据源每周更新 ${today()}`,
  ``,
  `- 验证 ${checkList.length} 个源：ok ${counts.ok}，dead ${counts.dead}，blocked ${counts.blocked}，transient ${counts.transient}，视频抽查失败 ${videoFail}`,
  `- 删除 ${finalRemoved.length} 个：${finalRemoved.map((r) => r.name).join('、') || '无'}`,
  `- 新增 ${added.length} 个：${added.map((a) => a.name).join('、') || '无'}${added.some((a) => a.adult) ? `（含 18+ 源 ${added.filter((a) => a.adult).length} 个）` : ''}`,
  `- 当前总源数：${finalCount}`,
  ...(deletionsAborted ? [`- ⚠️ 本周计划删除超过 30%，已中止删除（疑似整体故障），请人工核查`] : []),
  ...(DRY_RUN ? [`- （DRY_RUN 演练，未写文件）`] : []),
];
const summary = summaryLines.join('\n');
console.log(`\n${summary}`);
if (process.env.GITHUB_STEP_SUMMARY) {
  try { writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`, { flag: 'a' }); } catch { /* ignore */ }
}
writeFileSync(join(ROOT, 'update-summary.md'), `${summary}\n`);

if (DRY_RUN) { console.log('DRY_RUN: no files written'); process.exit(0); }

const newConfig = { ...config, api_site: newApiSite };
writeFileSync(CONFIG_PATH, `${JSON.stringify(newConfig, null, 2)}\n`);
mkdirSync(dirname(STATE_PATH), { recursive: true });
writeFileSync(STATE_PATH, `${JSON.stringify(newState, null, 2)}\n`);
console.log('wrote config.json and ops/source-state.json');
