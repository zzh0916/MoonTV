import { NextResponse } from 'next/server';

import { getCacheTime, getConfig } from '@/lib/config';
import { CatalogGroup, queryCatalog } from '@/lib/filter-catalog';
import { fetchDoubanJson } from '@/lib/douban-fetch';
import {
  FILTER_AREAS,
  FILTER_CHANNELS,
  FILTER_RATINGS,
  FILTER_YEARS,
} from '@/lib/filter-shared';
import { DoubanItem } from '@/lib/types';

export const runtime = 'edge';

const PAGE_SIZE = 30;
// 探索接口单次请求子请求预算（Cloudflare 免费版约 50 次/请求，留足余量）
const MAX_EXPLORE_FETCHES = 20;

// 地区 -> 探索标签（选中地区时并入查询）
const AREA_TAGS: Record<string, string> = {
  cn: '中国大陆',
  hk: '香港',
  tw: '台湾',
  us: '美国',
  kr: '韩国',
  jp: '日本',
  th: '泰国',
  uk: '英国',
};

// 综艺频道的内容守卫：只保留带综艺类题材的结果（探索接口会混入相关推荐的电视剧）
const SHOW_GENRES = [
  '真人秀', '脱口秀', '综艺', '选秀', '访谈', '旅行',
  '文化', '游戏', '音乐', '晚会', '情感', '美食',
];
// 综艺频道额外并入的查询标签
const SHOW_EXTRA_TAGS = ['真人秀', '脱口秀', '选秀', '访谈'];

interface Conditions {
  channel: (typeof FILTER_CHANNELS)[number];
  genre: string;
  area: (typeof FILTER_AREAS)[number];
  yearOpt: (typeof FILTER_YEARS)[number];
  ratingOpt: (typeof FILTER_RATINGS)[number];
  sort: string;
  page: number;
}

interface ExploreSubject {
  id: string;
  title: string;
  type?: string;
  card_subtitle?: string;
  pic?: { large?: string; normal?: string };
  rating?: { value?: number };
}

interface ExploreResponse {
  data?: Array<{ items?: { subjects?: ExploreSubject[] } }>;
}

interface RichItem extends DoubanItem {
  countries: string[];
  genres: string[];
  order: number;
}

function parseSubtitle(subtitle: string | undefined): {
  year: string;
  countries: string[];
  genres: string[];
} {
  const parts = (subtitle || '').split('/').map((p) => p.trim());
  const year = parts[0]?.match(/(\d{4})/)?.[1] || '';
  const countries = parts[1] ? parts[1].split(/\s+/).filter(Boolean) : [];
  const genres = parts[2] ? parts[2].split(/\s+/).filter(Boolean) : [];
  return { year, countries, genres };
}

/**
 * 路线一：豆瓣全量筛选接口（new_search_subjects），按条件直接查全量库。
 * 对机房 IP 可能被登录墙拦截（返回非 JSON），此时返回 null 走路线二。
 */
async function queryNewSearch(
  cond: Conditions
): Promise<{ list: DoubanItem[]; hasMore: boolean } | null> {
  const sortMap: Record<string, string> = { hot: 'T', latest: 'S', rating: 'R' };
  const baseParams = new URLSearchParams({
    sort: sortMap[cond.sort] || 'T',
    range: `${cond.ratingOpt.min},10`,
    tags: cond.channel.value === 'all' ? '' : cond.channel.label,
  });
  if (cond.genre !== '全部') baseParams.set('genres', cond.genre);
  if (cond.area.value !== 'all' && cond.area.value !== 'other') {
    baseParams.set(
      'countries',
      cond.area.value === 'cn' ? '中国大陆' : cond.area.label
    );
  }
  if (cond.yearOpt.value !== 'all') {
    baseParams.set('year_range', `${cond.yearOpt.min},${cond.yearOpt.max}`);
  }

  interface NewSearchResponse {
    data?: Array<{ id: string; title: string; cover: string; rate: string }>;
  }

  const start = (cond.page - 1) * PAGE_SIZE;
  const collected: DoubanItem[] = [];
  const seen = new Set<string>();
  let hasMore = false;
  // 接口每页固定 20 条，拉两页拼满一页 30 条并探知是否还有更多
  for (const offset of [start, start + 20]) {
    const params = new URLSearchParams(baseParams);
    params.set('start', String(offset));
    const data = await fetchDoubanJson<NewSearchResponse>(
      `https://movie.douban.com/j/new_search_subjects?${params.toString()}`
    );
    if (!data || !Array.isArray(data.data)) return null;
    for (const item of data.data) {
      if (!item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      collected.push({
        id: item.id,
        title: item.title,
        poster: item.cover,
        rate: item.rate || '',
        year: '',
      });
    }
    if (data.data.length >= 20) hasMore = true;
    if (collected.length >= PAGE_SIZE) break;
  }
  return { list: collected.slice(0, PAGE_SIZE), hasMore };
}

/**
 * 路线二：豆瓣探索接口按条件拼标签查询，逐页深挖直到凑够当前页。
 * 条件决定查询标签（频道/类型/地区），地区/时间/评分再按解析字段精确过滤。
 */
async function queryExplore(
  cond: Conditions
): Promise<{ list: DoubanItem[]; hasMore: boolean } | null> {
  const { channel, genre, area, yearOpt, ratingOpt, sort, page } = cond;
  const useGenreTag = genre !== '全部' && channel.genreAsTag;
  const tagSet = new Set<string>(channel.baseTags);
  if (useGenreTag) tagSet.add(genre);
  if (channel.value === 'show') SHOW_EXTRA_TAGS.forEach((t) => tagSet.add(t));
  const areaTag = AREA_TAGS[area.value];
  if (areaTag) tagSet.add(areaTag);
  const tags = Array.from(tagSet);

  const knownCountries = FILTER_AREAS.flatMap((a) => a.match);
  const need = page * PAGE_SIZE + 1; // 多凑 1 条判断是否还有更多
  const seen = new Set<string>();
  const filtered: RichItem[] = [];
  let order = 0;
  let fetches = 0;
  let exploreOk = false;
  const starts = new Map<string, number>(tags.map((t) => [t, 0]));
  const exhausted = new Set<string>();

  const passes = (item: RichItem): boolean => {
    if (genre !== '全部' && !useGenreTag && !item.genres.includes(genre)) {
      return false;
    }
    if (area.value !== 'all') {
      if (area.value === 'other') {
        if (item.countries.some((c) => knownCountries.includes(c))) return false;
      } else if (!item.countries.some((c) => area.match.includes(c))) {
        return false;
      }
    }
    const yearNum = parseInt(item.year) || 0;
    if (yearOpt.value !== 'all' && (yearNum < yearOpt.min || yearNum > yearOpt.max)) {
      return false;
    }
    if (ratingOpt.min > 0 && (parseFloat(item.rate) || 0) < ratingOpt.min) {
      return false;
    }
    return true;
  };

  // 轮询各标签逐页深挖，直到凑够当前页或预算/数据耗尽
  while (filtered.length < need && fetches < MAX_EXPLORE_FETCHES) {
    let progressed = false;
    for (const tag of tags) {
      if (filtered.length >= need || fetches >= MAX_EXPLORE_FETCHES) break;
      if (exhausted.has(tag)) continue;
      const start = starts.get(tag) || 0;
      const url = `https://m.douban.com/rexxar/api/v2/movie/explore?tag=${encodeURIComponent(
        tag
      )}&start=${start}&count=50`;
      const data = await fetchDoubanJson<ExploreResponse>(url);
      fetches++;
      if (!data || !Array.isArray(data.data)) {
        exhausted.add(tag);
        continue;
      }
      exploreOk = true;
      let pageCount = 0;
      for (const block of data.data) {
        for (const item of block.items?.subjects || []) {
          pageCount++;
          if (!item.id || seen.has(item.id)) continue;
          if (
            channel.typeFilter !== 'any' &&
            item.type &&
            item.type !== channel.typeFilter
          ) {
            continue;
          }
          const parsed = parseSubtitle(item.card_subtitle);
          if (channel.value === 'anime' && !parsed.genres.includes('动画')) continue;
          if (
            channel.value === 'show' &&
            parsed.genres.length > 0 &&
            !parsed.genres.some((g) => SHOW_GENRES.includes(g))
          ) {
            continue;
          }
          if (
            channel.value === 'tv' &&
            parsed.genres.length > 0 &&
            parsed.genres.every((g) => SHOW_GENRES.includes(g))
          ) {
            continue;
          }
          seen.add(item.id);
          const rich: RichItem = {
            id: item.id,
            title: item.title,
            poster: item.pic?.normal || item.pic?.large || '',
            rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
            year: parsed.year,
            countries: parsed.countries,
            genres: parsed.genres,
            order: order++,
          };
          if (passes(rich)) filtered.push(rich);
        }
      }
      if (pageCount === 0) exhausted.add(tag);
      else {
        starts.set(tag, start + 50);
        progressed = true;
      }
    }
    if (!progressed) break;
  }

  if (!exploreOk) return null;

  if (sort === 'latest') {
    filtered.sort(
      (a, b) =>
        (parseInt(b.year) || 0) - (parseInt(a.year) || 0) ||
        (parseFloat(b.rate) || 0) - (parseFloat(a.rate) || 0) ||
        a.order - b.order
    );
  } else if (sort === 'rating') {
    filtered.sort(
      (a, b) =>
        (parseFloat(b.rate) || 0) - (parseFloat(a.rate) || 0) ||
        (parseInt(b.year) || 0) - (parseInt(a.year) || 0) ||
        a.order - b.order
    );
  } else {
    filtered.sort((a, b) => a.order - b.order);
  }

  const list = filtered
    .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    .map(({ countries: _c, genres: _g, order: _o, ...item }) => item);
  return { list, hasMore: filtered.length > page * PAGE_SIZE };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const channelValue = searchParams.get('channel') || 'all';
  const genre = searchParams.get('genre') || '全部';
  const areaValue = searchParams.get('area') || 'all';
  const yearValue = searchParams.get('year') || 'all';
  const ratingValue = searchParams.get('rating') || 'all';
  const sort = searchParams.get('sort') || 'hot';
  const page = Math.max(1, parseInt(searchParams.get('page') || '1') || 1);
  // known = 客户端已加载的分组数，服务端按增量分页续查（缺省按 page 推导）
  const knownParam = parseInt(searchParams.get('known') || '');
  const known =
    Number.isFinite(knownParam) && knownParam >= 0
      ? knownParam
      : (page - 1) * PAGE_SIZE;

  const cond: Conditions = {
    channel:
      FILTER_CHANNELS.find((c) => c.value === channelValue) || FILTER_CHANNELS[0],
    genre,
    area: FILTER_AREAS.find((a) => a.value === areaValue) || FILTER_AREAS[0],
    yearOpt: FILTER_YEARS.find((y) => y.value === yearValue) || FILTER_YEARS[0],
    ratingOpt:
      FILTER_RATINGS.find((r) => r.value === ratingValue) || FILTER_RATINGS[0],
    sort,
    page,
  };

  const cacheTime = await getCacheTime();

  // 主查询：资源站真实片库（量大、可直接播放）
  const config = await getConfig();
  const catalog = await queryCatalog(
    channelValue,
    genre,
    areaValue,
    yearValue,
    ratingValue,
    sort,
    known,
    config.SourceConfig.filter((site) => !site.disabled)
      .slice(0, 40)
      .map((site) => ({
        key: site.key,
        name: site.name,
        api: site.api,
        detail: site.detail,
      }))
  );
  // 增量分页结果与服务端查询进度相关，不走 CDN 缓存，避免翻页拿到旧切片
  if (catalog.groups.length > 0 || known > 0) {
    return NextResponse.json(
      {
        code: 200,
        list: catalog.groups,
        page,
        hasMore: catalog.hasMore,
        total: catalog.totalApprox,
        facets: catalog.facets,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  // 片库无结果时回退豆瓣（全量接口 -> 探索深挖），转为分组结构返回
  let result = await queryNewSearch(cond);
  if (!result || (result.list.length === 0 && page === 1)) {
    const exploreResult = await queryExplore(cond);
    if (exploreResult && (exploreResult.list.length > 0 || !result)) {
      result = exploreResult;
    }
  }
  if (!result) {
    return NextResponse.json({ error: '筛选数据获取失败' }, { status: 502 });
  }
  const groups: (CatalogGroup & { doubanId?: string })[] = result.list.map(
    (item) => ({
      title: item.title,
      year: item.year,
      poster: item.poster,
      rate: item.rate,
      sourceCount: 0,
      latestTime: '',
      items: [],
      doubanId: item.id,
    })
  );
  return NextResponse.json(
    { code: 200, list: groups, page, hasMore: result.hasMore, total: 0 },
    {
      headers: {
        'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
        'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
      },
    }
  );
}
