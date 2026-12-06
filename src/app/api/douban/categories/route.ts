import { NextResponse } from 'next/server';

import { getCacheTime } from '@/lib/config';
import { fetchDoubanJson } from '@/lib/douban-fetch';
import { DoubanItem, DoubanResult } from '@/lib/types';

interface DoubanCategoryApiResponse {
  total: number;
  items: Array<{
    id: string;
    title: string;
    card_subtitle: string;
    pic: {
      large: string;
      normal: string;
    };
    rating: {
      value: number;
    };
  }>;
}

interface DoubanSubjectsResponse {
  subjects: Array<{
    id: string;
    title: string;
    cover: string;
    rate: string;
  }>;
}

// rexxar 分类接口失败时的备用：用标签检索接口近似同一分类
const CATEGORY_TAG_FALLBACK: Record<string, { tag: string; sort: string }> = {
  热门: { tag: '热门', sort: 'recommend' },
  最新: { tag: '最新', sort: 'time' },
  豆瓣高分: { tag: '豆瓣高分', sort: 'rank' },
  冷门佳片: { tag: '冷门佳片', sort: 'recommend' },
};
const TYPE_TAG_FALLBACK: Record<string, string> = {
  华语: '华语',
  欧美: '欧美',
  韩国: '韩国',
  日本: '日本',
  tv_domestic: '国产剧',
  tv_american: '美剧',
  tv_japanese: '日剧',
  tv_korean: '韩剧',
  tv_animation: '动漫',
  tv_documentary: '纪录片',
  show_domestic: '综艺',
  show_foreign: '综艺',
};

async function fetchCategoryFallback(
  kind: string,
  category: string,
  type: string,
  pageLimit: number,
  pageStart: number
): Promise<DoubanItem[] | null> {
  const catFallback = CATEGORY_TAG_FALLBACK[category];
  const typeTag = TYPE_TAG_FALLBACK[type];
  const tag = typeTag && typeTag !== '全部' ? typeTag : catFallback?.tag;
  if (!tag) return null;
  const sort = catFallback?.sort || 'recommend';
  const url = `https://movie.douban.com/j/search_subjects?type=${kind}&tag=${encodeURIComponent(
    tag
  )}&sort=${sort}&page_limit=${pageLimit}&page_start=${pageStart}`;
  const data = await fetchDoubanJson<DoubanSubjectsResponse>(url);
  if (!data || !Array.isArray(data.subjects)) return null;
  return data.subjects.map((item) => ({
    id: item.id,
    title: item.title,
    poster: item.cover,
    rate: item.rate || '',
    year: '',
  }));
}

export const runtime = 'edge';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);

  // 获取参数
  const kind = searchParams.get('kind') || 'movie';
  const category = searchParams.get('category');
  const type = searchParams.get('type');
  const pageLimit = parseInt(searchParams.get('limit') || '20');
  const pageStart = parseInt(searchParams.get('start') || '0');

  // 验证参数
  if (!kind || !category || !type) {
    return NextResponse.json(
      { error: '缺少必要参数: kind 或 category 或 type' },
      { status: 400 }
    );
  }

  if (!['tv', 'movie'].includes(kind)) {
    return NextResponse.json(
      { error: 'kind 参数必须是 tv 或 movie' },
      { status: 400 }
    );
  }

  if (pageLimit < 1 || pageLimit > 100) {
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

  const target = `https://m.douban.com/rexxar/api/v2/subject/recent_hot/${kind}?start=${pageStart}&limit=${pageLimit}&category=${encodeURIComponent(
    category
  )}&type=${encodeURIComponent(type)}`;

  try {
    // 调用豆瓣 API（带重试与兜底缓存）
    const doubanData =
      await fetchDoubanJson<DoubanCategoryApiResponse>(target);

    let list: DoubanItem[];
    if (doubanData && Array.isArray(doubanData.items)) {
      list = doubanData.items.map((item) => ({
        id: item.id,
        title: item.title,
        poster: item.pic?.normal || item.pic?.large || '',
        rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
        year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
      }));
    } else {
      // 主接口失败：切到标签检索备用接口
      const fallback = await fetchCategoryFallback(
        kind,
        category,
        type,
        pageLimit,
        pageStart
      );
      if (!fallback) {
        return NextResponse.json(
          { error: '获取豆瓣数据失败' },
          { status: 502 }
        );
      }
      list = fallback;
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
