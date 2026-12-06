import { NextResponse } from 'next/server';

import { getCacheTime, getConfig } from '@/lib/config';
import {
  searchFromApiFirstPage,
  searchFromApiPage,
} from '@/lib/downstream';
import { SearchResult } from '@/lib/types';
import { yellowWords } from '@/lib/yellow';

export const runtime = 'edge';

// Cloudflare 免费版每次请求有子请求数量上限（50 次）。
// 默认只搜前 45 个源、总子请求预算 48 次，保证免费版下搜索不被截断；
// 付费版或自托管可通过环境变量放宽：设为 0 表示不限制。
function envLimit(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return fallback;
  return value === 0 ? Number.POSITIVE_INFINITY : value;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const query = searchParams.get('q');

  if (!query) {
    const cacheTime = await getCacheTime();
    return NextResponse.json(
      { results: [] },
      {
        headers: {
          'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
          'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
          'Vercel-CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
        },
      }
    );
  }

  const config = await getConfig();
  const maxSources = envLimit('SEARCH_MAX_SOURCES', 45);
  const subrequestBudget = envLimit('SEARCH_SUBREQUEST_BUDGET', 48);
  const apiSites = config.SourceConfig.filter(
    (site) => !site.disabled
  ).slice(0, maxSources);

  try {
    // 第一阶段：每个源只取第一页
    let subrequestsUsed = apiSites.length;
    const firstPages = await Promise.all(
      apiSites.map((site) => searchFromApiFirstPage(site, query))
    );

    const allResults: SearchResult[] = [];
    firstPages.forEach((page) => allResults.push(...page.results));

    // 第二阶段：在子请求预算内，为有结果的源补取后续页
    const maxPages = config.SiteConfig.SearchDownstreamMaxPage;
    for (let page = 2; page <= maxPages; page++) {
      const candidates = apiSites.filter(
        (site, index) =>
          firstPages[index].results.length > 0 &&
          firstPages[index].pageCount >= page
      );
      if (candidates.length === 0) break;

      const remaining = subrequestBudget - subrequestsUsed;
      if (remaining <= 0) break;
      const batch = candidates.slice(0, remaining);
      subrequestsUsed += batch.length;

      const pageResults = await Promise.all(
        batch.map((site) => searchFromApiPage(site, query, page))
      );
      pageResults.forEach((result) => allResults.push(...result.results));
    }

    // 按源 + id 去重（多页结果可能重叠）
    const seen = new Set<string>();
    let flattenedResults = allResults.filter((result) => {
      const key = `${result.source}:${result.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    if (!config.SiteConfig.DisableYellowFilter) {
      flattenedResults = flattenedResults.filter((result) => {
        const typeName = result.type_name || '';
        return !yellowWords.some((word: string) => typeName.includes(word));
      });
    }
    const cacheTime = await getCacheTime();

    return NextResponse.json(
      { results: flattenedResults },
      {
        headers: {
          'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
          'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
          'Vercel-CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
        },
      }
    );
  } catch (error) {
    return NextResponse.json({ error: '搜索失败' }, { status: 500 });
  }
}
