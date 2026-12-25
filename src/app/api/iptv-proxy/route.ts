import { NextResponse } from 'next/server';

import { safeFetch, validatePublicHttpUrl } from '@/lib/net';
import { tunnelFetch } from '@/lib/vless';

export const runtime = 'edge';

/**
 * IPTV 播放代理：站点是 HTTPS，http 的直播流会被浏览器拦截，
 * 这里在边缘转发播放列表与分片，并把列表内的地址改写为代理地址。
 * 仅登录用户可用（中间件默认保护）；拒绝内网/回环地址及重定向绕过防 SSRF。
 */

function validateTarget(raw: string): URL | null {
  return validatePublicHttpUrl(raw);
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

async function tunnelPassthrough(
  target: URL,
  reqUrl: URL,
  range: string | null
): Promise<Response | null> {
  let resp = await tunnelFetch(target, range);
  if (!resp || (resp.status !== 200 && resp.status !== 206)) {
    if (resp) {
      try {
        await resp.body.cancel();
      } catch {
        // ignore
      }
    }
    resp = await tunnelFetch(target, range);
  }
  if (!resp) return null;
  if (resp.status !== 200 && resp.status !== 206) {
    try {
      await resp.body.cancel();
    } catch {
      // ignore
    }
    return null;
  }
  const ctype = resp.headers.get('content-type') || '';
  const looksPlaylist =
    ctype.includes('mpegurl') ||
    target.pathname.toLowerCase().endsWith('.m3u8');
  if (looksPlaylist) {
    const text = await new Response(resp.body).text();
    if (text.includes('#EXTM3U')) {
      const rewritten = rewritePlaylist(text, resp.finalUrl || target.toString(), reqUrl.origin);
      return new NextResponse(rewritten, {
        headers: {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Cache-Control': 'no-store',
        },
      });
    }
  }
  const headers = new Headers();
  headers.set('Content-Type', ctype || 'video/MP2T');
  headers.set('Cache-Control', 'public, max-age=60');
  const cl = resp.headers.get('content-length');
  if (cl) headers.set('Content-Length', cl);
  const cr = resp.headers.get('content-range');
  if (cr) headers.set('Content-Range', cr);
  return new Response(resp.body, { status: resp.status, headers });
}

export async function GET(request: Request) {
  const reqUrl = new URL(request.url);
  const target = validateTarget(reqUrl.searchParams.get('u') || '');
  if (!target) {
    return NextResponse.json({ error: 'invalid_url' }, { status: 400 });
  }

  // http 目标优先走 VLESS 隧道（任意端口、VPS 出口），失败再回退 CF 直连
  if (target.protocol === 'http:') {
    const tunneled = await tunnelPassthrough(
      target,
      reqUrl,
      request.headers.get('range')
    );
    if (tunneled) return tunneled;
  }

  let upstream: Response;
  let finalUrl: string;
  try {
    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
      Referer: `${target.origin}/`,
    };
    const range = request.headers.get('range');
    if (range) headers.Range = range;
    const fetched = await safeFetch(target, {
      timeoutMs: 20000,
      headers,
    });
    upstream = fetched.response;
    finalUrl = fetched.finalUrl;
  } catch {
    return NextResponse.json({ error: 'fetch_failed' }, { status: 502 });
  }

  if (!upstream.ok && upstream.status !== 206) {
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
