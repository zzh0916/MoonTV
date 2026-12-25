import { API_CONFIG, ApiSite } from '@/lib/config';
import { mapSearchItem } from '@/lib/downstream';
import { getEdgeCache, setEdgeCache } from '@/lib/edge-cache';
import { SearchResult } from '@/lib/types';

/**
 * 分类浏览：把各资源站的 type 分类（ac=list）映射到统一分类，
 * 按分类聚合查询（ac=videolist&t=type_id），合并去重后返回。
 */

import {
  CANONICAL_CATEGORIES,
  CanonicalCategory,
} from '@/lib/category-shared';

interface SourceType {
  typeId: string;
  typeName: string;
}

const TYPE_CACHE_TTL_SEC = 6 * 60 * 60;

function typeCacheKey(siteKey: string): string {
  return `source-types:${siteKey}`;
}

export async function fetchWithTimeout(
  url: string,
  timeoutMs = 8000
): Promise<Response | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      headers: API_CONFIG.search.headers,
      signal: controller.signal,
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function getSourceTypes(
  apiSite: ApiSite
): Promise<{ types: SourceType[]; fetched: boolean }> {
  const cached = await getEdgeCache<SourceType[]>(typeCacheKey(apiSite.key));
  if (cached) {
    return { types: cached, fetched: false };
  }
  const resp = await fetchWithTimeout(`${apiSite.api}?ac=list`);
  if (!resp || !resp.ok) return { types: [], fetched: true };
  try {
    const data = await resp.json();
    const classes: unknown[] = Array.isArray(data?.class) ? data.class : [];
    const types: SourceType[] = [];
    for (const item of classes) {
      const c = item as { type_id?: unknown; type_name?: unknown };
      if (c.type_id === undefined || typeof c.type_name !== 'string') continue;
      types.push({
        typeId: String(c.type_id),
        typeName: c.type_name.trim(),
      });
    }
    await setEdgeCache(typeCacheKey(apiSite.key), types, TYPE_CACHE_TTL_SEC);
    return { types, fetched: true };
  } catch {
    return { types: [], fetched: true };
  }
}

/** 把资源站的 type_name 匹配到统一分类，返回命中的 typeId 列表 */
export function matchTypeIds(
  types: SourceType[],
  category: CanonicalCategory
): string[] {
  const ids: string[] = [];
  // 先精确匹配分类名或关键词
  for (const t of types) {
    if (t.typeName === category.name || category.keywords.includes(t.typeName)) {
      ids.push(t.typeId);
    }
  }
  if (ids.length > 0) return ids;
  // 再包含匹配：关键词越长越具体
  const sortedKeywords = [...category.keywords].sort(
    (a, b) => b.length - a.length
  );
  for (const kw of sortedKeywords) {
    for (const t of types) {
      if (t.typeName.includes(kw)) ids.push(t.typeId);
    }
    if (ids.length > 0) break;
  }
  return ids;
}

export interface CategoryPageResult {
  results: SearchResult[];
  hasMore: boolean;
  sourcesUsed: number;
}

/**
 * 按统一分类聚合查询一页。
 * subrequestBudget 为本次请求允许消耗的子请求总数（类型表拉取 + 分类查询）。
 */
export async function queryCategoryPage(
  categoryName: string,
  page: number,
  apiSites: ApiSite[],
  subrequestBudget: number
): Promise<CategoryPageResult> {
  const category = CANONICAL_CATEGORIES.find((c) => c.name === categoryName);
  if (!category) return { results: [], hasMore: false, sourcesUsed: 0 };

  let budget = subrequestBudget;

  // 阶段一：补齐类型表（优先读取边缘缓存，仅拉未命中的源，受预算约束）
  const cachedLookups = await Promise.all(
    apiSites.map(async (site) => ({
      site,
      types: await getEdgeCache<SourceType[]>(typeCacheKey(site.key)),
    }))
  );
  const typeResults: { site: ApiSite; types: SourceType[] }[] = [];
  const uncached: ApiSite[] = [];
  for (const item of cachedLookups) {
    if (item.types) {
      typeResults.push({ site: item.site, types: item.types });
    } else {
      uncached.push(item.site);
    }
  }
  const typeFetchBatch = uncached.slice(0, Math.max(0, budget - 10));
  if (typeFetchBatch.length > 0) {
    const fetched = await Promise.all(
      typeFetchBatch.map(async (site) => ({
        site,
        ...(await getSourceTypes(site)),
      }))
    );
    budget -= typeFetchBatch.length;
    fetched.forEach(({ site, types }) => typeResults.push({ site, types }));
  }

  // 阶段二：查询命中该分类的源
  const targets: { site: ApiSite; typeId: string }[] = [];
  for (const { site, types } of typeResults) {
    const ids = matchTypeIds(types, category);
    if (ids.length > 0) targets.push({ site, typeId: ids[0] });
  }
  const queryBatch = targets.slice(0, Math.max(0, budget));
  if (queryBatch.length === 0) {
    return { results: [], hasMore: false, sourcesUsed: 0 };
  }

  let hasMore = false;
  const perSource = await Promise.all(
    queryBatch.map(async ({ site, typeId }) => {
      const url = `${site.api}?ac=videolist&t=${encodeURIComponent(
        typeId
      )}&pg=${page}`;
      const resp = await fetchWithTimeout(url);
      if (!resp || !resp.ok) return [] as SearchResult[];
      try {
        const data = await resp.json();
        if (!data || !Array.isArray(data.list)) return [];
        if ((data.pagecount || 1) > page) hasMore = true;
        return data.list.map((item: never) => mapSearchItem(item, site));
      } catch {
        return [];
      }
    })
  );

  // 轮询合并各源结果，让不同源的内容交错展示
  const merged: SearchResult[] = [];
  const maxLen = Math.max(0, ...perSource.map((r) => r.length));
  for (let i = 0; i < maxLen; i++) {
    for (const list of perSource) {
      if (list[i]) merged.push(list[i]);
    }
  }

  return { results: merged, hasMore, sourcesUsed: queryBatch.length };
}
