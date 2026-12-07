import { NextResponse } from 'next/server';

export const runtime = 'edge';

/**
 * IPTV 线路预检：并行探测候选线路的播放列表与首分片是否可达，
 * 并读取跨域头判断浏览器能否直连。前端据此把能播的线路排最前，
 * 避免逐条试错转圈。结果缓存 10 分钟。
 */

interface ProbeResult {
  url: string;
  ok: boolean;
  cors: boolean;
  ms: number;
  via?: 'cf' | 'relay';
}

async function probeViaRelay(url: string): Promise<boolean> {
  const relayUrl = process.env.RELAY_URL;
  const relayKey = process.env.RELAY_KEY;
  if (!relayUrl || !relayKey) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const resp = await fetch(
      `${relayUrl.replace(/\/$/, '')}/probe?u=${encodeURIComponent(url)}`,
      { headers: { 'X-Relay-Key': relayKey }, signal: controller.signal }
    );
    if (!resp.ok) return false;
    const data = (await resp.json()) as { ok?: boolean };
    return !!data.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

const CACHE_TTL = 10 * 60 * 1000;
const cache = new Map<string, { result: ProbeResult; at: number }>();

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local')) return true;
  if (host.includes(':')) return true; // IPv6 字面量一律拒绝
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [parseInt(v4[1], 10), parseInt(v4[2], 10)];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
  }
  return false;
}

async function fetchText(
  url: string,
  timeoutMs: number
): Promise<{ text: string; finalUrl: string; acao: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: `${new URL(url).origin}/` },
      signal: controller.signal,
      redirect: 'follow',
    });
    if (!resp.ok) return null;
    const text = (await resp.text()).slice(0, 512_000);
    return {
      text,
      finalUrl: resp.url || url,
      acao: resp.headers.get('access-control-allow-origin') || '',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function probeOne(url: string): Promise<ProbeResult> {
  const started = Date.now();
  const fail: ProbeResult = { url, ok: false, cors: false, ms: 0 };
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return fail;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return fail;
  if (isPrivateHost(target.hostname)) return fail;

  const first = await fetchText(url, 6000);
  if (!first || !first.text.includes('#EXTM3U')) {
    return { ...fail, ms: Date.now() - started };
  }
  const cors = first.acao === '*' || first.acao.includes('zzh0916');

  // 主列表 → 取第一个变体再探
  let mediaText = first.text;
  let mediaBase = first.finalUrl;
  if (mediaText.includes('#EXT-X-STREAM-INF')) {
    const variant = mediaText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'));
    if (variant) {
      const vUrl = new URL(variant, mediaBase).toString();
      const second = await fetchText(vUrl, 6000);
      if (!second || !second.text.includes('#EXTM3U')) {
        return { url, ok: false, cors, ms: Date.now() - started };
      }
      mediaText = second.text;
      mediaBase = second.finalUrl;
    }
  }

  const segment = mediaText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));
  if (!segment) return { url, ok: false, cors, ms: Date.now() - started };

  const segUrl = new URL(segment, mediaBase).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(segUrl, {
      headers: {
        'User-Agent': UA,
        Referer: `${new URL(segUrl).origin}/`,
        Range: 'bytes=0-65535',
      },
      signal: controller.signal,
      redirect: 'follow',
    });
    const ok = resp.ok || resp.status === 206;
    return { url, ok, cors, ms: Date.now() - started };
  } catch {
    return { url, ok: false, cors, ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

export async function POST(request: Request) {
  let urls: string[] = [];
  try {
    const body = (await request.json()) as { urls?: unknown };
    if (Array.isArray(body.urls)) {
      urls = body.urls.filter(
        (u): u is string => typeof u === 'string'
      ).slice(0, 12);
    }
  } catch {
    /* ignore */
  }
  if (urls.length === 0) {
    return NextResponse.json({ results: [] });
  }
  const results = await Promise.all(
    urls.map(async (url) => {
      const hit = cache.get(url);
      if (hit && Date.now() - hit.at < CACHE_TTL) return hit.result;
      let result = await probeOne(url);
      if (!result.ok) {
        const relayOk = await probeViaRelay(url);
        if (relayOk) {
          result = { ...result, ok: true, cors: false, via: 'relay' };
        }
      } else {
        result = { ...result, via: 'cf' };
      }
      cache.set(url, { result, at: Date.now() });
      return result;
    })
  );
  return NextResponse.json(
    { results },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
