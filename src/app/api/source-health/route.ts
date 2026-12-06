import { NextResponse } from 'next/server';

import { API_CONFIG, getConfig } from '@/lib/config';

export const runtime = 'edge';

/**
 * 数据源健康检查（供每周自动维护调用）：从本站出口（Cloudflare）逐个验证
 * 资源站的搜索、详情与海报可用性，与家人实际访问路径一致。
 *
 * 安全约束：
 * - 只接受 POST；每次调用有冷却间隔，避免被滥用为探测代理。
 * - 候选 URL 必须是 http(s) 的 vod 接口形态（路径含 provide/vod 或以 .php 结尾），
 *   拒绝 localhost 与 IP 字面量主机；只发 GET、限超时、限响应大小。
 * - 返回只含判定结果，不回显完整接口地址。
 */

const COOLDOWN_MS = 60_000;
let lastRunAt = 0;

interface ProbeResult {
  key: string;
  status: 'ok' | 'transient' | 'dead' | 'blocked';
  latencyMs: number;
  reason: string;
}

function isAllowedCandidateUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.local')) return false;
    // 拒绝 IP 字面量主机（v4/v6），只允许域名
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
    if (host.includes(':')) return false;
    const path = u.pathname.toLowerCase();
    return path.includes('provide/vod') || path.endsWith('.php');
  } catch {
    return false;
  }
}

async function timedFetch(
  url: string,
  timeoutMs = 8000,
  referer?: string
): Promise<{ status: number; text: string; latencyMs: number } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = Date.now();
  try {
    const resp = await fetch(url, {
      headers: {
        ...API_CONFIG.search.headers,
        ...(referer ? { Referer: referer } : {}),
      },
      signal: controller.signal,
    });
    const text = (await resp.text()).slice(0, 1_000_000);
    return { status: resp.status, text, latencyMs: Date.now() - start };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function probeSource(key: string, api: string): Promise<ProbeResult> {
  const base = api.replace(/\/+$/, '');
  const search = await timedFetch(
    `${base}?ac=videolist&wd=${encodeURIComponent('庆余年')}`
  );
  if (!search) {
    return { key, status: 'transient', latencyMs: 0, reason: 'fetch_failed' };
  }
  if (search.status === 404 || search.status === 523) {
    return {
      key,
      status: 'dead',
      latencyMs: search.latencyMs,
      reason: `http_${search.status}`,
    };
  }
  if (search.status === 403) {
    return {
      key,
      status: 'blocked',
      latencyMs: search.latencyMs,
      reason: 'http_403',
    };
  }
  if (search.status >= 500) {
    return {
      key,
      status: 'transient',
      latencyMs: search.latencyMs,
      reason: `http_${search.status}`,
    };
  }
  const text = search.text.trim();
  if (text.startsWith('<')) {
    return { key, status: 'dead', latencyMs: search.latencyMs, reason: 'html_landing' };
  }
  let data: { code?: unknown; list?: unknown[]; msg?: unknown };
  try {
    data = JSON.parse(text);
  } catch {
    return { key, status: 'dead', latencyMs: search.latencyMs, reason: 'invalid_json' };
  }
  const list = Array.isArray(data.list) ? data.list : [];
  if (String(data.code) !== '1' || list.length === 0) {
    return {
      key,
      status: 'dead',
      latencyMs: search.latencyMs,
      reason: `no_search_result:${String(data.msg || '').slice(0, 30)}`,
    };
  }
  const first = list[0] as { vod_id?: unknown; vod_pic?: unknown };
  if (first.vod_id === undefined) {
    return { key, status: 'dead', latencyMs: search.latencyMs, reason: 'no_vod_id' };
  }
  const detail = await timedFetch(
    `${base}?ac=videolist&ids=${encodeURIComponent(String(first.vod_id))}`
  );
  if (!detail || detail.status >= 400) {
    return {
      key,
      status: 'dead',
      latencyMs: search.latencyMs,
      reason: 'detail_failed',
    };
  }
  let dData: { list?: unknown[] };
  try {
    dData = JSON.parse(detail.text);
  } catch {
    return { key, status: 'dead', latencyMs: search.latencyMs, reason: 'detail_invalid' };
  }
  const dList = Array.isArray(dData.list) ? dData.list : [];
  const dFirst = (dList[0] || {}) as {
    vod_play_url?: unknown;
    vod_pic?: unknown;
  };
  if (!dFirst.vod_play_url || !String(dFirst.vod_play_url).trim()) {
    return { key, status: 'dead', latencyMs: search.latencyMs, reason: 'detail_no_play_url' };
  }
  const pic = String(dFirst.vod_pic || first.vod_pic || '').trim();
  if (pic) {
    if (!pic.startsWith('https://')) {
      return { key, status: 'dead', latencyMs: search.latencyMs, reason: 'poster_not_https' };
    }
    let host = '';
    try {
      host = new URL(base).hostname;
    } catch {
      /* ignore */
    }
    const poster = await timedFetch(pic, 6000, `https://${host}/`);
    if (!poster || poster.status >= 400) {
      return { key, status: 'dead', latencyMs: search.latencyMs, reason: 'poster_failed' };
    }
  }
  return { key, status: 'ok', latencyMs: search.latencyMs, reason: 'ok' };
}

export async function POST(request: Request) {
  const now = Date.now();
  if (now - lastRunAt < COOLDOWN_MS) {
    return NextResponse.json(
      { error: 'cooldown', retryAfterMs: COOLDOWN_MS - (now - lastRunAt) },
      { status: 429 }
    );
  }
  lastRunAt = now;

  let body: {
    keys?: string[];
    candidates?: { key: string; api: string }[];
  } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    body = {};
  }

  const config = await getConfig();
  const configured = config.SourceConfig.filter((s) => !s.disabled);
  const targets: { key: string; api: string }[] = [];

  if (Array.isArray(body.keys) && body.keys.length > 0) {
    const wanted = new Set(body.keys);
    configured.forEach((s) => {
      if (wanted.has(s.key)) targets.push({ key: s.key, api: s.api });
    });
  } else if (!body.candidates) {
    configured.forEach((s) => targets.push({ key: s.key, api: s.api }));
  }

  if (Array.isArray(body.candidates)) {
    for (const cand of body.candidates.slice(0, 12)) {
      if (
        cand &&
        typeof cand.key === 'string' &&
        typeof cand.api === 'string' &&
        isAllowedCandidateUrl(cand.api)
      ) {
        targets.push({ key: cand.key, api: cand.api });
      }
    }
  }

  if (targets.length === 0) {
    return NextResponse.json({ results: [] });
  }

  // Cloudflare 免费版单次请求子请求上限约 50：每源约 3 次请求，
  // 单次最多测 12 个源，调用方分批（批间等冷却）即可覆盖全部。
  const batch = targets.slice(0, 12);

  // 小并发探测，单源失败不影响其他源
  const results: ProbeResult[] = [];
  const queue = [...batch];
  await Promise.all(
    Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length > 0) {
        const t = queue.shift()!;
        results.push(await probeSource(t.key, t.api));
      }
    })
  );
  return NextResponse.json({ results, checkedAt: new Date().toISOString() });
}
