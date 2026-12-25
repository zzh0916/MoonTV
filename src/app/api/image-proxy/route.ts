import { NextResponse } from 'next/server';

import { safeFetch, validatePublicHttpUrl } from '@/lib/net';

export const runtime = 'edge';

// 图片代理：解决豆瓣图片防盗链与 http 混合内容拦截，同时防 SSRF（含重定向校验）
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const imageUrl = searchParams.get('url');

  if (!imageUrl) {
    return NextResponse.json({ error: 'Missing image URL' }, { status: 400 });
  }

  const target = validatePublicHttpUrl(imageUrl);
  if (!target) {
    return NextResponse.json({ error: 'Invalid image URL' }, { status: 400 });
  }

  const isDoubanImage = /(^|\.)doubanio\.com$/.test(target.hostname);
  const referer = isDoubanImage
    ? 'https://movie.douban.com/'
    : `${target.protocol}//${target.host}/`;

  try {
    const { response: imageResponse } = await safeFetch(target, {
      timeoutMs: 10000,
      headers: {
        Referer: referer,
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
      },
    });

    if (!imageResponse.ok) {
      return NextResponse.json(
        { error: imageResponse.statusText },
        { status: imageResponse.status }
      );
    }

    const contentType = imageResponse.headers.get('content-type');

    if (!imageResponse.body) {
      return NextResponse.json(
        { error: 'Image response has no body' },
        { status: 500 }
      );
    }

    const headers = new Headers();
    if (contentType) {
      headers.set('Content-Type', contentType);
    }
    headers.set(
      'Cache-Control',
      'public, max-age=15720000, s-maxage=15720000'
    );
    headers.set('CDN-Cache-Control', 'public, s-maxage=15720000');

    return new Response(imageResponse.body, {
      status: 200,
      headers,
    });
  } catch {
    return NextResponse.json(
      { error: 'Error fetching image' },
      { status: 500 }
    );
  }
}
