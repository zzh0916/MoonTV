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

// 相关性过滤：部分资源站忽略搜索词、直接返回最新/热门列表（如无尽、最大），
// 也有源一页 20 条只有几条相关。不做过滤时搜索页会被无关内容淹没。
function normalizeText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s[\]【】()（）：:·\-_,，。!！?？'"《》/\\|]+/g, '');
}

function relevanceScore(title: string, query: string): number {
  const t = normalizeText(title);
  const q = normalizeText(query);
  if (!t || !q) return 0;
  if (t === q) return 100;
  if (t.startsWith(q)) return 85;
  if (t.includes(q)) return 70;
  // 多词搜索：每个词都出现在标题里
  const tokens = query.trim().split(/\s+/).map(normalizeText).filter(Boolean);
  if (tokens.length > 1 && tokens.every((token) => t.includes(token))) {
    return 65;
  }
  if (t.length >= 2 && q.includes(t)) return 55;
  // 季数匹配加分：「庆余年2」应让「庆余年第二季」排在衍生短剧前面
  const season = q.match(/(\d+)$/)?.[1];
  if (season && t.includes(q.slice(0, -season.length))) {
    const cn = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'][
      Number(season)
    ];
    if (
      t.includes(`第${season}季`) ||
      (cn && t.includes(`第${cn}季`)) ||
      t.includes(`season${season}`)
    ) {
      return 80;
    }
  }
  // 二元组重叠（容忍「庆余年2」对「庆余年第二季」这类写法差异）
  if (q.length >= 3) {
    const bigrams = new Set<string>();
    for (let i = 0; i < q.length - 1; i++) bigrams.add(q.slice(i, i + 2));
    let hit = 0;
    bigrams.forEach((bg) => {
      if (t.includes(bg)) hit++;
    });
    const ratio = hit / bigrams.size;
    if (ratio >= 0.5) return Math.round(30 + ratio * 20);
  }
  return 0;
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
          // 只为第一页有相关结果的源补页，避免给返回热门列表的源浪费子请求
          firstPages[index].results.some(
            (result) => relevanceScore(result.title, query) > 0
          ) && firstPages[index].pageCount >= page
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

    // 相关性过滤 + 排序：标题相关的保留并按相关度、年份排序；
    // 标题全不相关时（如英文名/别名搜索），只保留返回条数少的源的结果，
    // 返回整页热门列表的源直接丢弃。
    const normalizedQuery = normalizeText(query);
    const scored = flattenedResults.map((result) => {
      let score = relevanceScore(result.title, query);
      // 演员/导演名搜索：归一化后匹配（兼容英文大小写与空格差异）
      if (
        score === 0 &&
        normalizedQuery &&
        ((result.actor &&
          normalizeText(result.actor).includes(normalizedQuery)) ||
          (result.director &&
            normalizeText(result.director).includes(normalizedQuery)))
      ) {
        score = 60;
      }
      return { result, score };
    });
    const relevant = scored.filter((item) => item.score > 0);
    if (relevant.length > 0) {
      relevant.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const yearA = parseInt(a.result.year) || 0;
        const yearB = parseInt(b.result.year) || 0;
        return yearB - yearA;
      });
      flattenedResults = relevant.map((item) => item.result);
    } else {
      const countBySource = new Map<string, number>();
      flattenedResults.forEach((result) => {
        countBySource.set(
          result.source,
          (countBySource.get(result.source) || 0) + 1
        );
      });
      flattenedResults = flattenedResults.filter(
        (result) => (countBySource.get(result.source) || 0) <= 6
      );
    }

    if (!config.SiteConfig.DisableYellowFilter) {
      flattenedResults = flattenedResults.filter((result) => {
        const typeName = result.type_name || '';
        return !yellowWords.some((word: string) => typeName.includes(word));
      });
    }
    // 搜索结果只短缓存：此前 public 2 小时 CDN 缓存会把旧的未过滤结果一直喂给用户
    return NextResponse.json(
      { results: flattenedResults },
      { headers: { 'Cache-Control': 'private, max-age=120' } }
    );
  } catch (error) {
    return NextResponse.json({ error: '搜索失败' }, { status: 500 });
  }
}
