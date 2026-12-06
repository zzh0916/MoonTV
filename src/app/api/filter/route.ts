import { NextResponse } from 'next/server';

import { getCacheTime } from '@/lib/config';
import { fetchDoubanJson } from '@/lib/douban-fetch';
import {
  FILTER_AREAS,
  FILTER_CHANNELS,
  FILTER_RATINGS,
  FILTER_YEARS,
} from '@/lib/filter-shared';
import { DoubanItem } from '@/lib/types';

export const runtime = 'edge';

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

const PAGE_SIZE = 30;
// 探索接口单次请求子请求预算（Cloudflare 免费版约 50 次/请求，留足余量）
const MAX_EXPLORE_FETCHES = 20;

// 地区 -> 探索标签（选中地区时并入拉取，扩大数据池）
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
// 综艺频道额外并入的拉取标签
const SHOW_EXTRA_TAGS = ['真人秀', '脱口秀', '选秀', '访谈'];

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

async function fetchExploreTag(
  tag: string,
  maxPages: number
): Promise<ExploreSubject[] | null> {
  const subjects: ExploreSubject[] = [];
  let start = 0;
  for (let page = 0; page < maxPages; page++) {
    const url = `https://m.douban.com/rexxar/api/v2/movie/explore?tag=${encodeURIComponent(
      tag
    )}&start=${start}&count=50`;
    const data = await fetchDoubanJson<ExploreResponse>(url);
    if (!data || !Array.isArray(data.data)) return subjects.length ? subjects : null;
    let pageCount = 0;
    for (const block of data.data) {
      for (const item of block.items?.subjects || []) {
        pageCount++;
        subjects.push(item);
      }
    }
    if (pageCount === 0) break;
    start += 50;
  }
  return subjects;
}

interface NewSearchResponse {
  data?: Array<{
    id: string;
    title: string;
    cover: string;
    rate: string;
  }>;
}

/** 探索接口不可用时的备用：豆瓣高级筛选接口（可能被登录墙拦截，仅作兜底） */
async function fetchNewSearchFallback(
  channelLabel: string,
  genre: string,
  areaLabel: string,
  yearMin: number,
  yearMax: number,
  ratingMin: number,
  page: number
): Promise<DoubanItem[] | null> {
  const params = new URLSearchParams({
    sort: 'T',
    range: `${ratingMin},10`,
    tags: channelLabel === '全部' ? '' : channelLabel,
    start: String((page - 1) * PAGE_SIZE),
  });
  if (genre !== '全部') params.set('genres', genre);
  if (areaLabel !== '全部' && areaLabel !== '其他') {
    params.set('countries', areaLabel === '内地' ? '中国大陆' : areaLabel);
  }
  if (yearMax < 9999) params.set('year_range', `${yearMin},${yearMax}`);
  const url = `https://movie.douban.com/j/new_search_subjects?${params.toString()}`;
  const data = await fetchDoubanJson<NewSearchResponse>(url);
  if (!data || !Array.isArray(data.data)) return null;
  return data.data.map((item) => ({
    id: item.id,
    title: item.title,
    poster: item.cover,
    rate: item.rate || '',
    year: '',
  }));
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

  const channel =
    FILTER_CHANNELS.find((c) => c.value === channelValue) || FILTER_CHANNELS[0];
  const area =
    FILTER_AREAS.find((a) => a.value === areaValue) || FILTER_AREAS[0];
  const yearOpt =
    FILTER_YEARS.find((y) => y.value === yearValue) || FILTER_YEARS[0];
  const ratingOpt =
    FILTER_RATINGS.find((r) => r.value === ratingValue) || FILTER_RATINGS[0];

  const cacheTime = await getCacheTime();
  const respond = (list: DoubanItem[], total: number) =>
    NextResponse.json(
      {
        code: 200,
        list,
        total,
        page,
        hasMore: page * PAGE_SIZE < total,
      },
      {
        headers: {
          'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
          'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
        },
      }
    );

  // 拉取底座数据：频道基础标签 + 类型标签 + 地区标签多路并入，扩大数据池
  const useGenreTag = genre !== '全部' && channel.genreAsTag;
  const tagSet = new Set<string>(channel.baseTags);
  if (useGenreTag) tagSet.add(genre);
  if (channel.value === 'show') SHOW_EXTRA_TAGS.forEach((t) => tagSet.add(t));
  const areaTag = AREA_TAGS[area.value];
  if (areaTag) tagSet.add(areaTag);
  const tags = Array.from(tagSet);
  const pagesPerTag = Math.max(
    2,
    Math.min(8, Math.floor(MAX_EXPLORE_FETCHES / tags.length))
  );

  const seen = new Set<string>();
  const rich: RichItem[] = [];
  let order = 0;
  let exploreOk = false;
  for (const tag of tags) {
    const subjects = await fetchExploreTag(tag, pagesPerTag);
    if (!subjects) continue;
    exploreOk = true;
    for (const item of subjects) {
      if (!item.id || seen.has(item.id)) continue;
      if (channel.typeFilter !== 'any' && item.type && item.type !== channel.typeFilter) {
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
      if (
        channel.value === 'doc' &&
        parsed.genres.length > 0 &&
        !parsed.genres.includes('纪录片')
      ) {
        continue;
      }
      seen.add(item.id);
      rich.push({
        id: item.id,
        title: item.title,
        poster: item.pic?.normal || item.pic?.large || '',
        rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
        year: parsed.year,
        countries: parsed.countries,
        genres: parsed.genres,
        order: order++,
      });
    }
  }

  if (!exploreOk) {
    const fallback = await fetchNewSearchFallback(
      channel.label,
      genre,
      area.label,
      yearOpt.min,
      yearOpt.max,
      ratingOpt.min,
      page
    );
    if (fallback) return respond(fallback, fallback.length);
    return NextResponse.json({ error: '筛选数据获取失败' }, { status: 502 });
  }

  // 组合过滤：类型（非标签模式）+ 地区 + 时间 + 评分
  const knownCountries = FILTER_AREAS.flatMap((a) => a.match);
  const filtered = rich.filter((item) => {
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
  });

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

  const total = filtered.length;
  const list = filtered
    .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    .map(({ countries: _c, genres: _g, order: _o, ...item }) => item);
  return respond(list, total);
}
