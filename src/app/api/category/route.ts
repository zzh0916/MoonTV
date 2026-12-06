import { NextResponse } from 'next/server';

import { queryCategoryPage } from '@/lib/category';
import { getCacheTime, getConfig } from '@/lib/config';
import { SearchResult } from '@/lib/types';
import { yellowWords } from '@/lib/yellow';

export const runtime = 'edge';

function envLimit(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return fallback;
  return value === 0 ? Number.POSITIVE_INFINITY : value;
}

export interface CategoryGroupResult extends SearchResult {
  items: SearchResult[];
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const name = searchParams.get('name') || '';
  const page = Math.max(1, Number(searchParams.get('page')) || 1);
  const cacheTime = await getCacheTime();
  const cacheHeaders = {
    'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
    'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
    'Vercel-CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
  };

  if (!name) {
    return NextResponse.json(
      { results: [], hasMore: false },
      { headers: cacheHeaders }
    );
  }

  const config = await getConfig();
  const maxSources = envLimit('CATEGORY_MAX_SOURCES', 40);
  const subrequestBudget = envLimit('SEARCH_SUBREQUEST_BUDGET', 48);
  const apiSites = config.SourceConfig.filter((site) => !site.disabled)
    .slice(0, maxSources)
    .map((site) => ({
      key: site.key,
      name: site.name,
      api: site.api,
      detail: site.detail,
    }));

  try {
    const { results, hasMore } = await queryCategoryPage(
      name,
      page,
      apiSites,
      subrequestBudget
    );

    let filtered = results.filter(
      (r) => r.episodes && r.episodes.length > 0 && r.poster
    );
    if (!config.SiteConfig.DisableYellowFilter) {
      filtered = filtered.filter((result) => {
        const typeName = result.type_name || '';
        return !yellowWords.some((word: string) => typeName.includes(word));
      });
    }

    // 按标题+年份分组：同名条目合并为一张卡，items 供播放页换源
    const groups = new Map<string, CategoryGroupResult>();
    for (const result of filtered) {
      const key = `${result.title}__${result.year}`;
      const existing = groups.get(key);
      if (existing) {
        if (existing.items.length < 10) existing.items.push(result);
      } else {
        groups.set(key, { ...result, items: [result] });
      }
    }

    return NextResponse.json(
      { results: Array.from(groups.values()), hasMore },
      { headers: cacheHeaders }
    );
  } catch (error) {
    return NextResponse.json({ error: '分类加载失败' }, { status: 500 });
  }
}
