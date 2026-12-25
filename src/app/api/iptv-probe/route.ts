import { NextResponse } from 'next/server';

import { getEdgeCache, setEdgeCache } from '@/lib/edge-cache';
import { safeFetch, validatePublicHttpUrl } from '@/lib/net';
import { tunnelProbe } from '@/lib/vless';

export const runtime = 'edge';

/**
 * IPTV 线路预检：并行探测候选线路的播放列表与首分片是否可达，
 * 并读取跨域头判断浏览器能否直连。结果通过 Cloudflare Edge Cache 缓存 10 分钟。
 */

interface ProbeResult {
  url: string;
  ok: boolean;
  cors: boolean;
  ms: number;
  via?: 'cf' | 'relay';
}

const CACHE_TTL_SEC = 10 * 60;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

async function fetchText(
  url: string,
  timeoutMs: number
): Promise<{ text: string; finalUrl: string; acao: string } | null> {
  try {
    const { response: resp, finalUrl } = await safeFetch(url, {
      timeoutMs,
      headers: { 'User-Agent': UA, Referer: `${new URL(url).origin}/` },
    });
    if (!resp.ok) return null;
    const text = (await resp.text()).slice(0, 512_000);
    return {
      text,
      finalUrl,
      acao: resp.headers.get('access-control-allow-origin') || '',
    };
  } catch {
    return null;
  }
}

async function probeOne(url: string): Promise<ProbeResult> {
  const started = Date.now();
  const fail: ProbeResult = { url, ok: false, cors: false, ms: 0 };
  const target = validatePublicHttpUrl(url);
  if (!target) return fail;

  const first = await fetchText(url, 6000);
  if (!first || !first.text.includes('#EXTM3U')) {
    return { ...fail, ms: Date.now() - started };
  }
  const cors = first.acao === '*' || first.acao.includes('zzh0916');

  let mediaText = first.text;
  let mediaBase = first.finalUrl;
  if (mediaText.includes('#EXT-X-STREAM-INF')) {
    const variant = mediaText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'));
    if (variant) {
      const vUrl = new URL(variant, mediaBase).toString();
      if (!validatePublicHttpUrl(vUrl)) {
        return { url, ok: false, cors, ms: Date.now() - started };
      }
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
  if (!validatePublicHttpUrl(segUrl)) {
    return { url, ok: false, cors, ms: Date.now() - started };
  }

  try {
    const { response: resp } = await safeFetch(segUrl, {
      timeoutMs: 6000,
      headers: {
        'User-Agent': UA,
        Referer: `${new URL(segUrl).origin}/`,
        Range: 'bytes=0-65535',
      },
    });
    const ok = resp.ok || resp.status === 206;
    try {
      await resp.body?.cancel();
    } catch {
      // ignore
    }
    return { url, ok, cors, ms: Date.now() - started };
  } catch {
    return { url, ok: false, cors, ms: Date.now() - started };
  }
}

export async function POST(request: Request) {
  let urls: string[] = [];
  try {
    const body = (await request.json()) as { urls?: unknown };
    if (Array.isArray(body.urls)) {
      urls = body.urls
        .filter((u): u is string => typeof u === 'string')
        .slice(0, 12);
    }
  } catch {
    /* ignore */
  }
  if (urls.length === 0) {
    return NextResponse.json({ results: [] });
  }
  const results = await Promise.all(
    urls.map(async (url) => {
      const cacheKey = `iptv-probe:${url}`;
      const hit = await getEdgeCache<ProbeResult>(cacheKey);
      if (hit) return hit;

      let result: ProbeResult;
      if (url.startsWith('http://')) {
        const [cfResult, tunnelOk] = await Promise.all([
          probeOne(url),
          tunnelProbe(url),
        ]);
        result = cfResult;
        if (tunnelOk) {
          result = { ...result, ok: true, cors: false, via: 'relay' };
        } else if (result.ok) {
          result = { ...result, via: 'cf' };
        }
      } else {
        result = await probeOne(url);
        if (result.ok) result = { ...result, via: 'cf' };
      }
      await setEdgeCache(cacheKey, result, CACHE_TTL_SEC);
      return result;
    })
  );
  return NextResponse.json(
    { results },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
