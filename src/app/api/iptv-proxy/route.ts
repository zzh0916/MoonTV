import { NextResponse } from 'next/server';

export const runtime = 'edge';

/**
 * IPTV 播放代理：站点是 HTTPS，http 的直播流会被浏览器拦截，
 * 这里在边缘转发播放列表与分片，并把列表内的地址改写为代理地址。
 * 仅登录用户可用（中间件默认保护）；拒绝内网/回环地址防 SSRF。
 */

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local')) return true;
  if (host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
    // 粗略拦截 IPv6 内网/回环（fe80::/10、fc00::/7、::1）
    if (host.includes(':')) return true;
  }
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

function validateTarget(raw: string): URL | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (isPrivateHost(u.hostname)) return null;
    return u;
  } catch {
    return null;
  }
}

function proxied(url: string, origin: string): string {
  return `${origin}/api/iptv-proxy?u=${encodeURIComponent(url)}`;
}

function rewritePlaylist(text: string, baseUrl: string, origin: string): string {
  // 部分中继的播放列表带签名参数（?tm=&key=），分片请求需要带上同一组参数
  let baseQuery = '';
  try {
    baseQuery = new URL(baseUrl).search;
  } catch {
    /* ignore */
  }
  const resolve = (uri: string): string => {
    const abs = new URL(uri, baseUrl);
    if (!abs.search && baseQuery) abs.search = baseQuery;
    return proxied(abs.toString(), origin);
  };
  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        // #EXT-X-KEY / #EXT-X-MAP 等标签里的 URI="..."
        return line.replace(/URI="([^"]+)"/g, (_m, uri: string) => {
          try {
            return `URI="${resolve(uri)}"`;
          } catch {
            return `URI="${uri}"`;
          }
        });
      }
      try {
        return resolve(trimmed);
      } catch {
        return line;
      }
    })
    .join('\n');
}

const CF_FETCH_PORTS = new Set([
  '',
  '80',
  '443',
  '8080',
  '8443',
  '2052',
  '2053',
  '2082',
  '2083',
  '2086',
  '2087',
  '2095',
  '2096',
]);

function relayPassthrough(relayed: Response): Response {
  const headers = new Headers();
  const ctype = relayed.headers.get('content-type') || 'video/MP2T';
  headers.set('Content-Type', ctype);
  headers.set(
    'Cache-Control',
    ctype.includes('mpegurl') ? 'no-store' : 'public, max-age=60'
  );
  const cl = relayed.headers.get('content-length');
  if (cl) headers.set('Content-Length', cl);
  const cr = relayed.headers.get('content-range');
  if (cr) headers.set('Content-Range', cr);
  return new Response(relayed.body, { status: relayed.status, headers });
}

async function fetchViaRelay(
  target: URL,
  reqUrl: URL,
  range: string | null
): Promise<Response | null> {
  const relayUrl = process.env.RELAY_URL;
  const relayKey = process.env.RELAY_KEY;
  if (!relayUrl || !relayKey) return null;
  const cb = `${reqUrl.origin}/api/iptv-proxy?u=`;
  const relayTarget = `${relayUrl.replace(/\/$/, '')}/r?u=${encodeURIComponent(
    target.toString()
  )}&cb=${encodeURIComponent(cb)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const headers: Record<string, string> = { 'X-Relay-Key': relayKey };
    if (range) headers.Range = range;
    const resp = await fetch(relayTarget, {
      headers,
      signal: controller.signal,
    });
    if (!resp.ok && resp.status !== 206) return null;
    return resp;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(request: Request) {
  const reqUrl = new URL(request.url);
  const target = validateTarget(reqUrl.searchParams.get('u') || '');
  if (!target) {
    return NextResponse.json({ error: 'invalid_url' }, { status: 400 });
  }

  // 非标准端口 CF 直连必失败，直接走 VPS 中继
  if (!CF_FETCH_PORTS.has(target.port)) {
    const relayed = await fetchViaRelay(
      target,
      reqUrl,
      request.headers.get('range')
    );
    if (relayed) {
      const headers = new Headers();
      headers.set(
        'Content-Type',
        relayed.headers.get('content-type') || 'video/MP2T'
      );
      headers.set(
        'Cache-Control',
        relayed.headers.get('content-type')?.includes('mpegurl')
          ? 'no-store'
          : 'public, max-age=60'
      );
      const cl = relayed.headers.get('content-length');
      if (cl) headers.set('Content-Length', cl);
      const cr = relayed.headers.get('content-range');
      if (cr) headers.set('Content-Range', cr);
      return new Response(relayed.body, {
        status: relayed.status,
        headers,
      });
    }
    return NextResponse.json({ error: 'relay_unavailable' }, { status: 502 });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  let upstream: Response;
  try {
    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
      Referer: `${target.origin}/`,
    };
    const range = request.headers.get('range');
    if (range) headers.Range = range;
    upstream = await fetch(target.toString(), {
      headers,
      signal: controller.signal,
      redirect: 'follow',
    });
  } catch {
    clearTimeout(timer);
    const relayed = await fetchViaRelay(
      target,
      reqUrl,
      request.headers.get('range')
    );
    if (relayed) return relayPassthrough(relayed);
    return NextResponse.json({ error: 'fetch_failed' }, { status: 502 });
  }
  clearTimeout(timer);

  if (!upstream.ok && upstream.status !== 206) {
    const relayed = await fetchViaRelay(
      target,
      reqUrl,
      request.headers.get('range')
    );
    if (relayed) return relayPassthrough(relayed);
    return NextResponse.json(
      { error: `upstream_${upstream.status}` },
      { status: 502 }
    );
  }

  const contentType = upstream.headers.get('content-type') || '';
  const looksPlaylist =
    contentType.includes('mpegurl') ||
    contentType.includes('x-mpegurl') ||
    target.pathname.toLowerCase().endsWith('.m3u8');

  if (looksPlaylist) {
    const text = await upstream.text();
    if (text.includes('#EXTM3U')) {
      const finalUrl = upstream.url || target.toString();
      return new Response(rewritePlaylist(text, finalUrl, reqUrl.origin), {
        headers: {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Cache-Control': 'no-store',
        },
      });
    }
    // 不是播放列表：按普通内容透传
    return new Response(text, {
      headers: {
        'Content-Type': contentType || 'text/plain',
        'Cache-Control': 'no-store',
      },
    });
  }

  // 分片/密钥等二进制内容：流式透传
  const headers = new Headers();
  headers.set('Content-Type', contentType || 'video/MP2T');
  headers.set('Cache-Control', 'public, max-age=60');
  const contentRange = upstream.headers.get('content-range');
  if (contentRange) headers.set('Content-Range', contentRange);
  const contentLength = upstream.headers.get('content-length');
  if (contentLength) headers.set('Content-Length', contentLength);
  return new Response(upstream.body, {
    status: upstream.status,
    headers,
  });
}
