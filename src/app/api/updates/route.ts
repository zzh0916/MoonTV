import { NextResponse } from 'next/server';

import { getConfig } from '@/lib/config';
import { fetchWithTimeout } from '@/lib/category';
import { mapSearchItem } from '@/lib/downstream';
import { SearchResult } from '@/lib/types';
import { yellowWords } from '@/lib/yellow';

export const runtime = 'edge';

/**
 * 追更与今日新更：
 * - POST：传入收藏/观看记录的 {source,id,total_episodes}，逐个查源站详情，
 *   返回当前总集数与更新时间，hasNew = 当前集数 > 记录集数。
 * - GET：聚合各源最新入库（videolist 第一页按更新时间倒序），
 *   筛出今天更新的条目，按标题分组。
 */

interface FollowItem {
  source: string;
  id: string;
  total_episodes: number;
}

interface RawDetail {
  vod_time?: string;
  vod_play_url?: string;
  vod_remarks?: string;
  [key: string]: unknown;
}

function countEpisodes(playUrl: string | undefined): number {
  if (!playUrl) return 0;
  let max = 0;
  for (const line of playUrl.split('$$$')) {
    const count = line.split('#').filter((seg) => seg.trim()).length;
    if (count > max) max = count;
  }
  return max;
}

export async function POST(request: Request) {
  let body: { items?: FollowItem[] };
  try {
    body = (await request.json()) as { items?: FollowItem[] };
  } catch {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 });
  }
  const items = (body.items || []).slice(0, 30);
  if (items.length === 0) return NextResponse.json({ results: [] });

  const config = await getConfig();
  const siteMap = new Map(
    config.SourceConfig.filter((s) => !s.disabled).map((s) => [s.key, s])
  );

  const results = await Promise.all(
    items.map(async (item) => {
      const site = siteMap.get(item.source);
      if (!site) return null;
      const resp = await fetchWithTimeout(
        `${site.api}?ac=videolist&ids=${encodeURIComponent(item.id)}`,
        8000
      );
      if (!resp || !resp.ok) return null;
      try {
        const data = await resp.json();
        const detail = (data?.list?.[0] || null) as RawDetail | null;
        if (!detail) return null;
        const episodes = countEpisodes(detail.vod_play_url);
        return {
          source: item.source,
          id: item.id,
          episodes,
          updatedAt: detail.vod_time || '',
          remarks: detail.vod_remarks || '',
          hasNew: episodes > (item.total_episodes || 0),
        };
      } catch {
        return null;
      }
    })
  );

  return NextResponse.json({ results: results.filter(Boolean) });
}

function shanghaiToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export async function GET() {
  const config = await getConfig();
  const sites = config.SourceConfig.filter((s) => !s.disabled)
    .slice(0, 14)
    .map((site) => ({
      key: site.key,
      name: site.name,
      api: site.api,
      detail: site.detail,
    }));
  const today = shanghaiToday();

  interface TodayGroup {
    title: string;
    year: string;
    poster: string;
    remarks: string;
    updatedAt: string;
    items: SearchResult[];
  }
  const groups = new Map<string, TodayGroup>();

  await Promise.all(
    sites.map(async (site) => {
      const resp = await fetchWithTimeout(`${site.api}?ac=videolist&pg=1`, 8000);
      if (!resp || !resp.ok) return;
      try {
        const data = await resp.json();
        if (!data || !Array.isArray(data.list)) return;
        for (const raw of data.list as RawDetail[]) {
          const vodTime = raw.vod_time || '';
          if (!vodTime.startsWith(today)) continue;
          const typeText = `${raw.type_name || ''} ${raw.vod_class || ''}`;
          if (yellowWords.some((word: string) => typeText.includes(word))) {
            continue;
          }
          const mapped = mapSearchItem(raw as never, site);
          if (!mapped.poster || mapped.episodes.length === 0) continue;
          const key = `${mapped.title}|${mapped.year}`;
          const existing = groups.get(key);
          if (existing) {
            if (existing.items.length < 8) existing.items.push(mapped);
            if (vodTime > existing.updatedAt) existing.updatedAt = vodTime;
          } else {
            groups.set(key, {
              title: mapped.title,
              year: mapped.year,
              poster: mapped.poster,
              remarks: (raw.vod_remarks as string) || '',
              updatedAt: vodTime,
              items: [mapped],
            });
          }
        }
      } catch {
        // 单个源失败不影响其他源
      }
    })
  );

  const list = Array.from(groups.values())
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 30);

  return NextResponse.json(
    { code: 200, date: today, list },
    {
      headers: {
        'Cache-Control': 'public, max-age=1800, s-maxage=1800',
        'CDN-Cache-Control': 'public, s-maxage=1800',
      },
    }
  );
}
