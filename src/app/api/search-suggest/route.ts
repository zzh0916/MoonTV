import { NextResponse } from 'next/server';

import { fetchDoubanJson } from '@/lib/douban-fetch';
import { getEdgeCache, setEdgeCache } from '@/lib/edge-cache';

export const runtime = 'edge';

/**
 * 搜索联想：输入时按关键词给片名建议（豆瓣 subject_suggest 接口）。
 * 通过 Edge Cache 缓存 10 分钟，豆瓣限流时返回空建议，前端静默降级为只显示历史。
 */

interface SuggestItem {
  title: string;
  year: string;
  type: string;
}

const CACHE_TTL_SEC = 10 * 60;

interface SubjectSuggest {
  title?: string;
  year?: string | number;
  episode?: string | number;
  type?: string;
}

export async function GET(request: Request) {
  const q = (new URL(request.url).searchParams.get('q') || '').trim();
  if (!q || q.length > 40) {
    return NextResponse.json({ items: [] });
  }

  const cacheKey = `search-suggest:${q}`;
  const cached = await getEdgeCache<SuggestItem[]>(cacheKey);
  if (cached) {
    return NextResponse.json(
      { items: cached },
      {
        headers: {
          'Cache-Control': `public, max-age=${CACHE_TTL_SEC}, s-maxage=${CACHE_TTL_SEC}`,
        },
      }
    );
  }

  const data = await fetchDoubanJson<SubjectSuggest[]>(
    `https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(q)}`
  );
  const items: SuggestItem[] = (Array.isArray(data) ? data : [])
    .filter((i) => i.title)
    .slice(0, 8)
    .map((i) => ({
      title: String(i.title),
      year: i.year ? String(i.year) : '',
      type:
        Number(i.episode || 0) > 1
          ? '电视剧'
          : i.type === 'movie'
          ? '电影'
          : '',
    }));

  if (items.length > 0) {
    await setEdgeCache(cacheKey, items, CACHE_TTL_SEC);
  }
  return NextResponse.json(
    { items },
    {
      headers: {
        'Cache-Control': `public, max-age=${CACHE_TTL_SEC}, s-maxage=${CACHE_TTL_SEC}`,
      },
    }
  );
}
