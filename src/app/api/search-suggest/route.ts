import { NextResponse } from 'next/server';

import { fetchDoubanJson } from '@/lib/douban-fetch';

export const runtime = 'edge';

/**
 * 搜索联想：输入时按关键词给片名建议（豆瓣搜索建议接口）。
 * 服务端内存缓存 10 分钟，豆瓣限流时返回空建议，前端静默降级为只显示历史。
 */

interface SuggestItem {
  title: string;
  year: string;
  type: string;
}

const CACHE_TTL = 10 * 60 * 1000;
const cache = new Map<string, { items: SuggestItem[]; at: number }>();

interface RexxarSuggest {
  items?: {
    title?: string;
    year?: string | number;
    type_name?: string;
    type?: string;
  }[];
}

export async function GET(request: Request) {
  const q = (new URL(request.url).searchParams.get('q') || '').trim();
  if (!q || q.length > 40) {
    return NextResponse.json({ items: [] });
  }
  const cached = cache.get(q);
  if (cached && Date.now() - cached.at < CACHE_TTL) {
    return NextResponse.json({ items: cached.items });
  }
  const data = await fetchDoubanJson<RexxarSuggest>(
    `https://m.douban.com/rexxar/api/v2/search/suggest?q=${encodeURIComponent(q)}`
  );
  const items: SuggestItem[] = (data?.items || [])
    .filter((i) => i.title)
    .slice(0, 8)
    .map((i) => ({
      title: String(i.title),
      year: i.year ? String(i.year) : '',
      type: String(i.type_name || i.type || ''),
    }));
  if (items.length > 0) {
    cache.set(q, { items, at: Date.now() });
    if (cache.size > 200) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
  }
  return NextResponse.json({ items });
}
