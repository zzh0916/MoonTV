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
  // 视频抽查：源站接口活着但视频 CDN 死了的情况靠这个发现
  videoStatus: 'ok' | 'fail' | 'skipped';
  videoReason: string;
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

function isAllowedMediaUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.local')) return false;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
    if (host.includes(':')) return false;
    return true;
  } catch {
    return false;
  }
}

/** 拉取分片头部（Range 64KB），验证视频 CDN 真能出数据 */
async function fetchSegmentHead(url: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(url, {
      headers: { ...API_CONFIG.search.headers, Range: 'bytes=0-65535' },
      signal: controller.signal,
    });
    if (resp.status !== 200 && resp.status !== 206) return false;
    if (!resp.body) return false;
    const reader = resp.body.getReader();
    const { value, done } = await reader.read();
    try {
      await reader.cancel();
    } catch {
      /* ignore */
    }
    return !done && !!value && value.byteLength > 0;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** 视频抽查：播放列表 → （主列表变体）→ 首分片，加密流再验密钥 */
async function probeVideo(
  playUrl: string
): Promise<{ videoStatus: 'ok' | 'fail' | 'skipped'; videoReason: string }> {
  const m = playUrl.match(/https?:\/\/[^\s"'$]+?\.m3u8[^\s"'$]*/i);
  // 有些源的播放地址不带 .m3u8 后缀（分享页式地址，抓取后直接返回播放列表），
  // 兜底取首个 http 地址试抓，下面用 #EXTM3U 判定是不是播放列表。
  const fallback = playUrl.match(/https?:\/\/[^\s"'$#]+/i);
  if (!m && !fallback) return { videoStatus: 'skipped', videoReason: 'no_m3u8' };
  const m3u8Url = (m || fallback)![0];
  if (!isAllowedMediaUrl(m3u8Url)) {
    return { videoStatus: 'skipped', videoReason: 'media_url_rejected' };
  }
  let pl = await timedFetch(m3u8Url, 6000);
  let resolvedUrl = m3u8Url;
  if (!pl || pl.status >= 400) {
    return { videoStatus: 'fail', videoReason: 'playlist_failed' };
  }
  if (!pl.text.includes('#EXTM3U')) {
    // 分享页式地址：页面里嵌着真实播放列表地址，提取后继续验证
    const embedded = pl.text.match(
      /https?:\/\/[^\s"'\\]+?\.m3u8[^\s"'\\]*/i
    );
    if (!embedded || !isAllowedMediaUrl(embedded[0])) {
      return { videoStatus: 'skipped', videoReason: 'not_playlist' };
    }
    const real = await timedFetch(embedded[0], 6000);
    if (!real || real.status >= 400 || !real.text.includes('#EXTM3U')) {
      return { videoStatus: 'fail', videoReason: 'playlist_failed' };
    }
    pl = real;
    resolvedUrl = embedded[0];
  }
  let playlistText = pl.text;
  let playlistUrl = resolvedUrl;
  const lines = playlistText.split(/\r?\n/).map((l) => l.trim());
  const streamIdx = lines.findIndex((l) => l.startsWith('#EXT-X-STREAM-INF'));
  if (streamIdx >= 0) {
    const variantLine = lines.slice(streamIdx + 1).find((l) => l && !l.startsWith('#'));
    if (!variantLine) return { videoStatus: 'fail', videoReason: 'no_variant' };
    let variantUrl = '';
    try {
      variantUrl = new URL(variantLine, playlistUrl).toString();
    } catch {
      return { videoStatus: 'fail', videoReason: 'variant_url_invalid' };
    }
    if (!isAllowedMediaUrl(variantUrl)) {
      return { videoStatus: 'skipped', videoReason: 'media_url_rejected' };
    }
    const vp = await timedFetch(variantUrl, 6000);
    if (!vp || vp.status >= 400 || !vp.text.includes('#EXTM3U')) {
      return { videoStatus: 'fail', videoReason: 'variant_failed' };
    }
    playlistText = vp.text;
    playlistUrl = variantUrl;
  }
  const vLines = playlistText.split(/\r?\n/).map((l) => l.trim());
  const keyLine = vLines.find(
    (l) => l.startsWith('#EXT-X-KEY') && /URI="([^"]+)"/.test(l)
  );
  if (keyLine) {
    const keyUri = keyLine.match(/URI="([^"]+)"/)?.[1] || '';
    let keyUrl = '';
    try {
      keyUrl = new URL(keyUri, playlistUrl).toString();
    } catch {
      return { videoStatus: 'fail', videoReason: 'key_url_invalid' };
    }
    if (!isAllowedMediaUrl(keyUrl)) {
      return { videoStatus: 'skipped', videoReason: 'media_url_rejected' };
    }
    const key = await timedFetch(keyUrl, 6000);
    if (!key || key.status >= 400 || key.text.length === 0) {
      return { videoStatus: 'fail', videoReason: 'key_failed' };
    }
  }
  const segLine = vLines.find((l) => l && !l.startsWith('#'));
  if (!segLine) return { videoStatus: 'fail', videoReason: 'no_segment' };
  let segUrl = '';
  try {
    segUrl = new URL(segLine, playlistUrl).toString();
  } catch {
    return { videoStatus: 'fail', videoReason: 'segment_url_invalid' };
  }
  if (!isAllowedMediaUrl(segUrl)) {
    return { videoStatus: 'skipped', videoReason: 'media_url_rejected' };
  }
  const segOk = await fetchSegmentHead(segUrl);
  return segOk
    ? { videoStatus: 'ok', videoReason: 'ok' }
    : { videoStatus: 'fail', videoReason: 'segment_failed' };
}

async function probeSource(
  key: string,
  api: string,
  checkVideo: boolean
): Promise<ProbeResult> {
  const base = api.replace(/\/+$/, '');
  const search = await timedFetch(
    `${base}?ac=videolist&wd=${encodeURIComponent('庆余年')}`
  );
  if (!search) {
    return { key, status: 'transient', latencyMs: 0, reason: 'fetch_failed', videoStatus: 'skipped', videoReason: 'not_checked' };
  }
  if (search.status === 404 || search.status === 523) {
    return {
      key,
      status: 'dead',
      latencyMs: search.latencyMs,
      reason: `http_${search.status}`,
      videoStatus: 'skipped',
      videoReason: 'not_checked',
    };
  }
  if (search.status === 403) {
    return {
      key,
      status: 'blocked',
      latencyMs: search.latencyMs,
      reason: 'http_403',
      videoStatus: 'skipped',
      videoReason: 'not_checked',
    };
  }
  if (search.status >= 500) {
    return {
      key,
      status: 'transient',
      latencyMs: search.latencyMs,
      reason: `http_${search.status}`,
      videoStatus: 'skipped',
      videoReason: 'not_checked',
    };
  }
  const text = search.text.trim();
  if (text.startsWith('<')) {
    return { key, status: 'dead', latencyMs: search.latencyMs, reason: 'html_landing', videoStatus: 'skipped', videoReason: 'not_checked' };
  }
  let data: { code?: unknown; list?: unknown[]; msg?: unknown };
  try {
    data = JSON.parse(text);
  } catch {
    return { key, status: 'dead', latencyMs: search.latencyMs, reason: 'invalid_json', videoStatus: 'skipped', videoReason: 'not_checked' };
  }
  const list = Array.isArray(data.list) ? data.list : [];
  if (String(data.code) !== '1' || list.length === 0) {
    return {
      key,
      status: 'dead',
      latencyMs: search.latencyMs,
      reason: `no_search_result:${String(data.msg || '').slice(0, 30)}`,
      videoStatus: 'skipped',
      videoReason: 'not_checked',
    };
  }
  const first = list[0] as { vod_id?: unknown; vod_pic?: unknown };
  if (first.vod_id === undefined) {
    return { key, status: 'dead', latencyMs: search.latencyMs, reason: 'no_vod_id', videoStatus: 'skipped', videoReason: 'not_checked' };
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
      videoStatus: 'skipped',
      videoReason: 'not_checked',
    };
  }
  let dData: { list?: unknown[] };
  try {
    dData = JSON.parse(detail.text);
  } catch {
    return { key, status: 'dead', latencyMs: search.latencyMs, reason: 'detail_invalid', videoStatus: 'skipped', videoReason: 'not_checked' };
  }
  const dList = Array.isArray(dData.list) ? dData.list : [];
  const dFirst = (dList[0] || {}) as {
    vod_play_url?: unknown;
    vod_pic?: unknown;
  };
  if (!dFirst.vod_play_url || !String(dFirst.vod_play_url).trim()) {
    return { key, status: 'dead', latencyMs: search.latencyMs, reason: 'detail_no_play_url', videoStatus: 'skipped', videoReason: 'not_checked' };
  }
  const pic = String(dFirst.vod_pic || first.vod_pic || '').trim();
  if (pic) {
    if (!pic.startsWith('https://')) {
      return { key, status: 'dead', latencyMs: search.latencyMs, reason: 'poster_not_https', videoStatus: 'skipped', videoReason: 'not_checked' };
    }
    let host = '';
    try {
      host = new URL(base).hostname;
    } catch {
      /* ignore */
    }
    const poster = await timedFetch(pic, 6000, `https://${host}/`);
    if (!poster || poster.status >= 400) {
      return { key, status: 'dead', latencyMs: search.latencyMs, reason: 'poster_failed', videoStatus: 'skipped', videoReason: 'not_checked' };
    }
  }
  if (!checkVideo) {
    return {
      key,
      status: 'ok',
      latencyMs: search.latencyMs,
      reason: 'ok',
      videoStatus: 'skipped',
      videoReason: 'not_checked',
    };
  }
  const video = await probeVideo(String(dFirst.vod_play_url));
  return {
    key,
    status: 'ok',
    latencyMs: search.latencyMs,
    reason: 'ok',
    videoStatus: video.videoStatus,
    videoReason: video.videoReason,
  };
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
    video?: boolean;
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

  // Cloudflare 免费版单次请求子请求上限约 50：接口检查每源约 3 次请求，
  // 视频抽查再加约 2-3 次。带视频抽查时单批最多 8 个源，否则 12 个。
  const checkVideo = body.video !== false;
  const batch = targets.slice(0, checkVideo ? 8 : 12);

  // 小并发探测，单源失败不影响其他源
  const results: ProbeResult[] = [];
  const queue = [...batch];
  await Promise.all(
    Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length > 0) {
        const t = queue.shift()!;
        results.push(await probeSource(t.key, t.api, checkVideo));
      }
    })
  );
  return NextResponse.json({ results, checkedAt: new Date().toISOString() });
}
