import { fetchWithTimeout, getSourceTypes } from '@/lib/category';
import { CANONICAL_CATEGORIES } from '@/lib/category-shared';
import { ApiSite } from '@/lib/config';
import { mapSearchItem } from '@/lib/downstream';
import {
  FILTER_AREAS,
  FILTER_CHANNELS,
  FILTER_RATINGS,
  FILTER_YEARS,
} from '@/lib/filter-shared';
import { SearchResult } from '@/lib/types';

/**
 * 筛选页主查询：按条件查资源站真实片库（ac=videolist），
 * 用 vod_area / vod_year / vod_score / vod_class 做精确过滤，
 * 逐页深挖直到凑够当前页。数据量远大于豆瓣推荐池，且结果可直接播放。
 */

export interface CatalogGroup {
  title: string;
  year: string;
  poster: string;
  rate: string;
  sourceCount: number;
  latestTime: string;
  items: SearchResult[];
}

export interface CatalogFacets {
  genre: Record<string, number>;
  area: Record<string, number>;
  year: Record<string, number>;
  rating: Record<string, number>;
}

export interface CatalogResult {
  groups: CatalogGroup[];
  hasMore: boolean;
  totalApprox: number;
  /** 各筛选选项在已查片库中的实际数量（约数，随深挖增长） */
  facets: CatalogFacets;
}

const PAGE_SIZE = 30;
// 单次请求子请求预算（类型表 + 片库查询），Cloudflare 免费版约 50 次/请求
const SUBREQUEST_BUDGET = 44;
// 每批扩源的源站数量：先用少量源查片库，不够再扩下一批，
// 避免类型表拉取吃光预算导致首屏凑不满
const SOURCE_CHUNK = 12;

const CHANNEL_CATEGORIES: Record<string, string[]> = {
  movie: CANONICAL_CATEGORIES.filter((c) => c.group === '电影').map((c) => c.name),
  tv: CANONICAL_CATEGORIES.filter((c) => c.group === '电视剧').map((c) => c.name),
  show: ['综艺'],
  anime: CANONICAL_CATEGORIES.filter((c) => c.group === '动漫').map((c) => c.name),
  doc: ['纪录片'],
  short: ['短剧'],
};
CHANNEL_CATEGORIES.all = [
  ...CHANNEL_CATEGORIES.movie,
  ...CHANNEL_CATEGORIES.tv,
  ...CHANNEL_CATEGORIES.show,
  ...CHANNEL_CATEGORIES.anime,
  ...CHANNEL_CATEGORIES.doc,
  ...CHANNEL_CATEGORIES.short,
];

// vod_area 的地区写法（各站不统一，全部收录）
const AREA_VOD_VALUES: Record<string, string[]> = {
  cn: ['中国大陆', '大陆', '内地', '中国'],
  hk: ['中国香港', '香港'],
  tw: ['中国台湾', '台湾'],
  us: ['美国'],
  kr: ['韩国'],
  jp: ['日本'],
  th: ['泰国'],
  uk: ['英国'],
};
const KNOWN_AREAS = Object.values(AREA_VOD_VALUES).flat();

// 选中地区时，与地区相关的子分类优先查询（如美国 -> 欧美综艺/欧美剧）
const AREA_TYPE_HINTS: Record<string, string[]> = {
  us: ['欧美', '美国'],
  uk: ['欧美', '英国'],
  kr: ['日韩', '韩'],
  jp: ['日韩', '日本', '日'],
  cn: ['大陆', '国产', '内地'],
  hk: ['港台', '香港', '港'],
  tw: ['港台', '台湾', '台'],
  th: ['泰', '马泰'],
};

interface RawItem {
  vod_id?: string | number;
  vod_name?: string;
  vod_year?: string;
  vod_area?: string;
  vod_class?: string;
  vod_score?: string;
  vod_time?: string;
  vod_pic?: string;
  [key: string]: unknown;
}

function normalizeTitle(title: string): string {
  return title
    .replace(
      /[\s\u3000\u00b7\u30fb\-\u2014_\uff1a:,\u3002\uff0e.!\uff01?\uff1f\uff08\uff09()\u3010\u3011[\]]/g,
      ''
    )
    .toLowerCase();
}

interface Target {
  site: ApiSite;
  typeId: string;
  typeName: string;
  nextPage: number;
  exhausted: boolean;
  total: number;
}

// 查询进度缓存：同一筛选组合的分页请求接着上次的进度继续深挖，
// 避免每页从头重算导致结果顺序漂移、翻页对不上
interface CatalogState {
  groupsMap: Map<string, CatalogGroup>;
  targets: Target[];
  seenSourceItem: Set<string>;
  nextSourceOffset: number;
  ts: number;
  facets: CatalogFacets;
  facetSeen: Set<string>;
}
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_STATES = 12;
const MAX_GROUPS_PER_STATE = 600;
const MAX_SEEN_PER_STATE = 5000;
const MAX_FACET_SEEN_PER_STATE = 3000;
const stateCache = new Map<string, CatalogState>();

export async function queryCatalog(
  channelValue: string,
  genre: string,
  areaValue: string,
  yearValue: string,
  ratingValue: string,
  sort: string,
  known: number,
  apiSites: ApiSite[]
): Promise<CatalogResult> {
  const channel =
    FILTER_CHANNELS.find((c) => c.value === channelValue) || FILTER_CHANNELS[0];
  const area = FILTER_AREAS.find((a) => a.value === areaValue) || FILTER_AREAS[0];
  const yearOpt = FILTER_YEARS.find((y) => y.value === yearValue) || FILTER_YEARS[0];
  const ratingOpt =
    FILTER_RATINGS.find((r) => r.value === ratingValue) || FILTER_RATINGS[0];

  // 频道+类型 -> 要查的统一分类；电影类型有对应分类时直接查该分类，
  // 其余情况用 vod_class 关键词过滤
  let categoryNames = CHANNEL_CATEGORIES[channel.value] || CHANNEL_CATEGORIES.all;
  let genreKeyword = '';
  if (genre !== '全部') {
    if (channel.value === 'movie' && categoryNames.includes(`${genre}片`)) {
      categoryNames = [`${genre}片`];
    } else {
      genreKeyword = genre;
    }
  }
  const categories = CANONICAL_CATEGORIES.filter((c) =>
    categoryNames.includes(c.name)
  );

  const areaHints = AREA_TYPE_HINTS[area.value] || [];
  const hintScore = (typeName: string): number =>
    areaHints.some((h) => typeName.includes(h)) ? 0 : 1;

  // 分类匹配：收集所有名称命中关键词的类型（含子分类，如「欧美综艺」），
  // 不能只取精确命中的父分类（父分类常为空，数据在子分类里）
  const matchAllTypeIds = (
    types: { typeId: string; typeName: string }[]
  ): { typeId: string; typeName: string }[] => {
    const matched = new Map<string, string>();
    for (const category of categories) {
      for (const t of types) {
        if (
          t.typeName === category.name ||
          category.keywords.some((kw) => t.typeName.includes(kw))
        ) {
          matched.set(t.typeId, t.typeName);
        }
      }
    }
    return Array.from(matched, ([typeId, typeName]) => ({ typeId, typeName }));
  };

  let budget = SUBREQUEST_BUDGET;
  const need = known + PAGE_SIZE + 1;

  const sitesFingerprint = apiSites.map((s) => s.key).join(',');
  const stateKey = [
    channelValue,
    genre,
    areaValue,
    yearValue,
    ratingValue,
    sitesFingerprint,
  ].join('|');
  let state = stateCache.get(stateKey);
  if (!state || Date.now() - state.ts > STATE_TTL_MS) {
    if (state) stateCache.delete(stateKey);
    state = {
      groupsMap: new Map(),
      targets: [],
      seenSourceItem: new Set(),
      nextSourceOffset: 0,
      ts: Date.now(),
      facets: { genre: {}, area: {}, year: {}, rating: {} },
      facetSeen: new Set(),
    };
    stateCache.set(stateKey, state);
    while (stateCache.size > MAX_STATES) {
      const oldestKey = stateCache.keys().next().value;
      if (oldestKey === undefined) break;
      stateCache.delete(oldestKey);
    }
  } else {
    // 命中时刷新插入顺序，维持 LRU 语义
    stateCache.delete(stateKey);
    stateCache.set(stateKey, state);
  }
  state.ts = Date.now();
  const { groupsMap, targets, seenSourceItem, facets, facetSeen } = state;

  type Dim = 'genre' | 'area' | 'year' | 'rating';
  const passes = (item: RawItem, except?: Dim): boolean => {
    const vodArea = (item.vod_area || '').trim();
    if (except !== 'area' && area.value !== 'all') {
      if (area.value === 'other') {
        if (!vodArea || KNOWN_AREAS.includes(vodArea)) return false;
      } else if (!AREA_VOD_VALUES[area.value]?.includes(vodArea)) {
        return false;
      }
    }
    const yearNum = parseInt(item.vod_year || '') || 0;
    if (
      except !== 'year' &&
      yearOpt.value !== 'all' &&
      (yearNum < yearOpt.min || yearNum > yearOpt.max)
    ) {
      return false;
    }
    if (except !== 'rating' && ratingOpt.min > 0) {
      const score = parseFloat(item.vod_score || '') || 0;
      if (score < ratingOpt.min) return false;
    }
    if (except !== 'genre' && genreKeyword) {
      const cls = item.vod_class || '';
      if (!cls.includes(genreKeyword)) return false;
    }
    return true;
  };

  // facets：按片名+年份去重后，统计每个选项在已查片库里有多少部。
  // 统计某维度时豁免该维度自身条件，这样选了「韩国」后其他地区仍有数量可看。
  const countFacets = (item: RawItem) => {
    const title = (item.vod_name || '').trim();
    if (!title) return;
    const key = `${normalizeTitle(title)}|${(item.vod_year || '').trim()}`;
    if (facetSeen.has(key)) return;
    if (facetSeen.size >= MAX_FACET_SEEN_PER_STATE) return;
    facetSeen.add(key);
    const f = facets;
    if (passes(item, 'genre')) {
      const cls = item.vod_class || '';
      for (const g of channel.genres) {
        if (g !== '全部' && cls.includes(g)) f.genre[g] = (f.genre[g] || 0) + 1;
      }
    }
    if (passes(item, 'area')) {
      const vodArea = (item.vod_area || '').trim();
      if (vodArea) {
        const hit = Object.entries(AREA_VOD_VALUES).find(([, vals]) =>
          vals.includes(vodArea)
        );
        const bucket = hit ? hit[0] : 'other';
        f.area[bucket] = (f.area[bucket] || 0) + 1;
      }
    }
    if (passes(item, 'year')) {
      const yearNum = parseInt(item.vod_year || '') || 0;
      if (yearNum > 0) {
        const bucket =
          FILTER_YEARS.find(
            (y) => y.value !== 'all' && yearNum >= y.min && yearNum <= y.max
          )?.value || '1980s';
        f.year[bucket] = (f.year[bucket] || 0) + 1;
      }
    }
    if (passes(item, 'rating')) {
      const score = parseFloat(item.vod_score || '') || 0;
      for (const r of FILTER_RATINGS) {
        if (r.min > 0 && score >= r.min) f.rating[r.value] = (f.rating[r.value] || 0) + 1;
      }
    }
  };

  const addItems = (list: RawItem[], site: ApiSite) => {
    for (const item of list) {
      const title = (item.vod_name || '').trim();
      if (!title) continue;
      const sourceItemKey = `${site.key}:${item.vod_id}`;
      if (seenSourceItem.has(sourceItemKey)) continue;
      if (seenSourceItem.size >= MAX_SEEN_PER_STATE) break;
      seenSourceItem.add(sourceItemKey);
      countFacets(item);
      if (!passes(item)) continue;
      const mapped = mapSearchItem(item as never, site);
      if (!mapped.poster || mapped.episodes.length === 0) continue;
      if (!/^https?:\/\//.test(mapped.poster)) continue;
      const year = (item.vod_year || '').trim();
      const titleKey = normalizeTitle(title);
      // 无年份的条目并入同名分组，避免同一部片因年份缺失出现两次
      let key = `${titleKey}|${year}`;
      if (!year) {
        for (const k of Array.from(groupsMap.keys())) {
          if (k.startsWith(`${titleKey}|`)) {
            key = k;
            break;
          }
        }
      } else if (!groupsMap.has(key) && groupsMap.has(`${titleKey}|`)) {
        const merged = groupsMap.get(`${titleKey}|`);
        if (merged) {
          groupsMap.delete(`${titleKey}|`);
          merged.year = year;
          groupsMap.set(key, merged);
        }
      }
      const score = parseFloat(item.vod_score || '') || 0;
      const existing = groupsMap.get(key);
      if (existing) {
        if (existing.items.length < 10) existing.items.push(mapped);
        existing.sourceCount = existing.items.length;
        if (score > 0 && score > (parseFloat(existing.rate) || 0)) {
          existing.rate = score.toFixed(1);
        }
        if ((item.vod_time || '') > existing.latestTime) {
          existing.latestTime = item.vod_time || '';
        }
      } else {
        if (groupsMap.size >= MAX_GROUPS_PER_STATE) continue;
        groupsMap.set(key, {
          title,
          year: year || key.split('|')[1] || '',
          poster: mapped.poster,
          rate: score > 0 ? score.toFixed(1) : '',
          sourceCount: 1,
          latestTime: item.vod_time || '',
          items: [mapped],
        });
      }
    }
  };

  const fetchTargetPage = async (target: Target): Promise<void> => {
    const url = `${target.site.api}?ac=videolist&t=${encodeURIComponent(
      target.typeId
    )}&pg=${target.nextPage}`;
    const resp = await fetchWithTimeout(url);
    if (!resp || !resp.ok) {
      target.exhausted = true;
      return;
    }
    try {
      const data = await resp.json();
      if (!data || !Array.isArray(data.list)) {
        target.exhausted = true;
        return;
      }
      if (target.nextPage === 1) target.total = data.total || 0;
      addItems(data.list as RawItem[], target.site);
      if ((data.pagecount || 1) <= target.nextPage || data.list.length === 0) {
        target.exhausted = true;
      } else {
        target.nextPage++;
      }
    } catch {
      target.exhausted = true;
    }
  };

  // 增量深挖：先轮询已有目标逐页拉取，不够再分批扩源组装新目标，
  // 凑够 need 或预算耗尽为止；进度保存在 state 里供下一页续查
  while (budget > 0 && groupsMap.size < need) {
    const active = targets.filter((t) => !t.exhausted);
    if (active.length > 0) {
      const batch = active.slice(0, Math.max(1, Math.min(active.length, budget)));
      await Promise.all(batch.map(fetchTargetPage));
      budget -= batch.length;
      continue;
    }
    if (state.nextSourceOffset >= apiSites.length) break;
    const chunk = apiSites.slice(
      state.nextSourceOffset,
      state.nextSourceOffset + SOURCE_CHUNK
    );
    state.nextSourceOffset += chunk.length;
    const fetchedTypes = await Promise.all(
      chunk.map(async (site) => ({ site, ...(await getSourceTypes(site)) }))
    );
    budget -= fetchedTypes.filter((r) => r.fetched).length;
    if (budget <= 0) break;
    for (const { site, types } of fetchedTypes) {
      matchAllTypeIds(types)
        .sort((a, b) => hintScore(a.typeName) - hintScore(b.typeName))
        .forEach(({ typeId, typeName }) =>
          targets.push({ site, typeId, typeName, nextPage: 1, exhausted: false, total: 0 })
        );
    }
    targets.sort((a, b) => hintScore(a.typeName) - hintScore(b.typeName));
  }

  if (targets.length === 0)
    return { groups: [], hasMore: false, totalApprox: 0, facets };

  const totalApprox = targets.reduce((sum, t) => sum + t.total, 0);

  const groups = Array.from(groupsMap.values());
  // 排序加标题兜底，保证跨请求顺序稳定
  if (sort === 'latest') {
    groups.sort(
      (a, b) =>
        b.latestTime.localeCompare(a.latestTime) ||
        b.sourceCount - a.sourceCount ||
        a.title.localeCompare(b.title)
    );
  } else if (sort === 'rating') {
    groups.sort(
      (a, b) =>
        (parseFloat(b.rate) || 0) - (parseFloat(a.rate) || 0) ||
        b.sourceCount - a.sourceCount ||
        a.title.localeCompare(b.title)
    );
  } else {
    groups.sort(
      (a, b) =>
        b.sourceCount - a.sourceCount ||
        b.latestTime.localeCompare(a.latestTime) ||
        a.title.localeCompare(b.title)
    );
  }

  return {
    groups: groups.slice(known, known + PAGE_SIZE),
    hasMore:
      groups.length > known + PAGE_SIZE ||
      targets.some((t) => !t.exhausted) ||
      state.nextSourceOffset < apiSites.length,
    totalApprox,
    facets,
  };
}
