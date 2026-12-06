import { NextResponse } from 'next/server';

import { getCacheTime } from '@/lib/config';
import { fetchDoubanJson } from '@/lib/douban-fetch';
import { DoubanItem, DoubanResult } from '@/lib/types';

interface DoubanApiResponse {
  subjects: Array<{
    id: string;
    title: string;
    cover: string;
    rate: string;
  }>;
}

interface DoubanRexxarResponse {
  items: Array<{
    id: string;
    title: string;
    card_subtitle: string;
    pic: { large: string; normal: string };
    rating: { value: number };
  }>;
}

// 标签检索失败时的备用：能映射到 rexxar 分类的标签走分类接口
const TAG_REXXAR_FALLBACK: Record<
  string,
  { kind: string; category: string; type: string }
> = {
  热门: { kind: 'movie', category: '热门', type: '全部' },
  最新: { kind: 'movie', category: '最新', type: '全部' },
  豆瓣高分: { kind: 'movie', category: '豆瓣高分', type: '全部' },
  冷门佳片: { kind: 'movie', category: '冷门佳片', type: '全部' },
  华语: { kind: 'movie', category: '热门', type: '华语' },
  欧美: { kind: 'movie', category: '热门', type: '欧美' },
  韩国: { kind: 'movie', category: '热门', type: '韩国' },
  日本: { kind: 'movie', category: '热门', type: '日本' },
  国产剧: { kind: 'tv', category: 'tv', type: 'tv_domestic' },
  美剧: { kind: 'tv', category: 'tv', type: 'tv_american' },
  日剧: { kind: 'tv', category: 'tv', type: 'tv_japanese' },
  韩剧: { kind: 'tv', category: 'tv', type: 'tv_korean' },
  动漫: { kind: 'tv', category: 'tv', type: 'tv_animation' },
  日本动画: { kind: 'tv', category: 'tv', type: 'tv_animation' },
  纪录片: { kind: 'tv', category: 'tv', type: 'tv_documentary' },
  综艺: { kind: 'tv', category: 'show', type: 'show' },
};

async function fetchTagFallback(
  tag: string,
  pageSize: number,
  pageStart: number
): Promise<DoubanItem[] | null> {
  const fb = TAG_REXXAR_FALLBACK[tag];
  if (!fb) return null;
  const url = `https://m.douban.com/rexxar/api/v2/subject/recent_hot/${fb.kind}?start=${pageStart}&limit=${pageSize}&category=${encodeURIComponent(
    fb.category
  )}&type=${encodeURIComponent(fb.type)}`;
  const data = await fetchDoubanJson<DoubanRexxarResponse>(url);
  if (!data || !Array.isArray(data.items)) return null;
  return data.items.map((item) => ({
    id: item.id,
    title: item.title,
    poster: item.pic?.normal || item.pic?.large || '',
    rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
    year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
  }));
}

interface DoubanExploreResponse {
  data?: Array<{
    items?: {
      subjects?: Array<{
        id: string;
        title: string;
        type?: string;
        card_subtitle?: string;
        pic?: { large?: string; normal?: string };
        rating?: { value?: number };
      }>;
    };
  }>;
  msg?: string;
}

/**
 * 豆瓣探索接口：支持题材/地区标签（如真人秀、动作、香港），
 * 标签检索接口（search_subjects）没有这些标签，会返回空。
 * 返回混合类型结果，这里按请求类型过滤并分页累积。
 */
async function fetchTagExplore(
  tag: string,
  type: string,
  pageSize: number,
  pageStart: number,
  sort: string
): Promise<DoubanItem[] | null> {
  const need = pageStart + pageSize;
  const collected: DoubanItem[] = [];
  const seen = new Set<string>();
  let start = 0;
  for (let page = 0; page < 4 && collected.length < need; page++) {
    const url = `https://m.douban.com/rexxar/api/v2/movie/explore?tag=${encodeURIComponent(
      tag
    )}&start=${start}&count=50`;
    const data = await fetchDoubanJson<DoubanExploreResponse>(url);
    if (!data || !Array.isArray(data.data)) return null;
    let pageCount = 0;
    for (const block of data.data) {
      for (const item of block.items?.subjects || []) {
        pageCount++;
        if (item.type && item.type !== type) continue;
        if (!item.id || seen.has(item.id)) continue;
        seen.add(item.id);
        collected.push({
          id: item.id,
          title: item.title,
          poster: item.pic?.normal || item.pic?.large || '',
          rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
          year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
        });
      }
    }
    if (pageCount === 0) break;
    start += 50;
  }
  if (collected.length === 0) return null;
  if (sort === 'rank') {
    collected.sort(
      (a, b) => (parseFloat(b.rate) || 0) - (parseFloat(a.rate) || 0)
    );
  } else if (sort === 'time') {
    collected.sort(
      (a, b) =>
        (parseInt(b.year) || 0) - (parseInt(a.year) || 0) ||
        (parseFloat(b.rate) || 0) - (parseFloat(a.rate) || 0)
    );
  }
  return collected.slice(pageStart, pageStart + pageSize);
}

export const runtime = 'edge';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);

  // 获取参数
  const type = searchParams.get('type');
  const tag = searchParams.get('tag');
  const pageSize = parseInt(searchParams.get('pageSize') || '16');
  const pageStart = parseInt(searchParams.get('pageStart') || '0');

  // 验证参数
  if (!type || !tag) {
    return NextResponse.json(
      { error: '缺少必要参数: type 或 tag' },
      { status: 400 }
    );
  }

  if (!['tv', 'movie'].includes(type)) {
    return NextResponse.json(
      { error: 'type 参数必须是 tv 或 movie' },
      { status: 400 }
    );
  }

  if (pageSize < 1 || pageSize > 100) {
    return NextResponse.json(
      { error: 'pageSize 必须在 1-100 之间' },
      { status: 400 }
    );
  }

  if (pageStart < 0) {
    return NextResponse.json(
      { error: 'pageStart 不能小于 0' },
      { status: 400 }
    );
  }

  if (tag === 'top250') {
    return handleTop250(pageStart);
  }

  const sortParam = searchParams.get('sort') || 'recommend';
  const sort = ['recommend', 'time', 'rank'].includes(sortParam)
    ? sortParam
    : 'recommend';
  const target = `https://movie.douban.com/j/search_subjects?type=${type}&tag=${encodeURIComponent(
    tag
  )}&sort=${sort}&page_limit=${pageSize}&page_start=${pageStart}`;

  try {
    let list: DoubanItem[] | null = null;

    // 1) 题材/地区标签走探索接口（标签检索接口没有这些标签）
    list = await fetchTagExplore(tag, type, pageSize, pageStart, sort);

    // 2) 探索接口无结果：回退标签检索接口（带重试与兜底缓存）
    if (!list || list.length === 0) {
      const doubanData = await fetchDoubanJson<DoubanApiResponse>(target);
      if (
        doubanData &&
        Array.isArray(doubanData.subjects) &&
        doubanData.subjects.length > 0
      ) {
        list = doubanData.subjects.map((item) => ({
          id: item.id,
          title: item.title,
          poster: item.cover,
          rate: item.rate,
          year: '',
        }));
      }
    }

    // 3) 仍无结果：切到 rexxar 分类备用接口（可映射的标签）
    if (!list || list.length === 0) {
      list = await fetchTagFallback(tag, pageSize, pageStart);
    }

    if (!list) {
      return NextResponse.json(
        { error: '获取豆瓣数据失败' },
        { status: 502 }
      );
    }

    const response: DoubanResult = {
      code: 200,
      message: '获取成功',
      list: list,
    };

    const cacheTime = await getCacheTime();
    return NextResponse.json(response, {
      headers: {
        'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
        'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
        'Vercel-CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
      },
    });
  } catch (error) {
    return NextResponse.json(
      { error: '获取豆瓣数据失败', details: (error as Error).message },
      { status: 500 }
    );
  }
}

function handleTop250(pageStart: number) {
  const target = `https://movie.douban.com/top250?start=${pageStart}&filter=`;

  // 直接使用 fetch 获取 HTML 页面
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  const fetchOptions = {
    signal: controller.signal,
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
      Referer: 'https://movie.douban.com/',
      Accept:
        'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    },
  };

  return fetch(target, fetchOptions)
    .then(async (fetchResponse) => {
      clearTimeout(timeoutId);

      if (!fetchResponse.ok) {
        throw new Error(`HTTP error! Status: ${fetchResponse.status}`);
      }

      // 获取 HTML 内容
      const html = await fetchResponse.text();

      // 通过正则同时捕获影片 id、标题、封面以及评分
      const moviePattern =
        /<div class="item">[\s\S]*?<a[^>]+href="https?:\/\/movie\.douban\.com\/subject\/(\d+)\/"[\s\S]*?<img[^>]+alt="([^"]+)"[^>]*src="([^"]+)"[\s\S]*?<span class="rating_num"[^>]*>([^<]*)<\/span>[\s\S]*?<\/div>/g;
      const movies: DoubanItem[] = [];
      let match;

      while ((match = moviePattern.exec(html)) !== null) {
        const id = match[1];
        const title = match[2];
        const cover = match[3];
        const rate = match[4] || '';

        // 处理图片 URL，确保使用 HTTPS
        const processedCover = cover.replace(/^http:/, 'https:');

        movies.push({
          id: id,
          title: title,
          poster: processedCover,
          rate: rate,
          year: '',
        });
      }

      const apiResponse: DoubanResult = {
        code: 200,
        message: '获取成功',
        list: movies,
      };

      const cacheTime = await getCacheTime();
      return NextResponse.json(apiResponse, {
        headers: {
          'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
          'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
          'Vercel-CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
        },
      });
    })
    .catch((error) => {
      clearTimeout(timeoutId);
      return NextResponse.json(
        {
          error: '获取豆瓣 Top250 数据失败',
          details: (error as Error).message,
        },
        { status: 500 }
      );
    });
}
