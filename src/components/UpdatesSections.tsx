'use client';

import { useEffect, useState } from 'react';

import { getAllFavorites, getAllPlayRecords } from '@/lib/db.client';
import { SearchResult } from '@/lib/types';

import VideoCard from '@/components/VideoCard';

interface FollowUpdate {
  source: string;
  id: string;
  title: string;
  poster: string;
  year: string;
  source_name: string;
  search_title?: string;
  knownEpisodes: number;
  currentEpisodes: number;
  remarks: string;
}

interface TodayGroup {
  title: string;
  year: string;
  poster: string;
  remarks: string;
  updatedAt: string;
  items: SearchResult[];
}

const CACHE_TTL = 30 * 60 * 1000;

function readCache<T>(key: string): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at: number; data: T };
    if (Date.now() - parsed.at > CACHE_TTL) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function writeCache(key: string, data: unknown) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), data }));
  } catch {
    // 忽略缓存失败
  }
}

/** 追更提醒：收藏/在追的剧有新集时在首页提醒 */
export function FollowUpdates() {
  const [updates, setUpdates] = useState<FollowUpdate[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [favorites, records] = await Promise.all([
          getAllFavorites(),
          getAllPlayRecords(),
        ]);
        const merged = new Map<string, FollowUpdate>();
        const collect = (
          key: string,
          title: string,
          poster: string,
          year: string,
          sourceName: string,
          searchTitle: string | undefined,
          totalEpisodes: number
        ) => {
          const plusIndex = key.indexOf('+');
          if (plusIndex < 0) return;
          const source = key.slice(0, plusIndex);
          const id = key.slice(plusIndex + 1);
          const existing = merged.get(key);
          if (existing) {
            existing.knownEpisodes = Math.max(
              existing.knownEpisodes,
              totalEpisodes || 0
            );
          } else {
            merged.set(key, {
              source,
              id,
              title,
              poster,
              year,
              source_name: sourceName,
              search_title: searchTitle,
              knownEpisodes: totalEpisodes || 0,
              currentEpisodes: 0,
              remarks: '',
            });
          }
        };
        Object.entries(favorites).forEach(([key, fav]) =>
          collect(
            key,
            fav.title,
            fav.cover,
            fav.year,
            fav.source_name,
            fav.search_title,
            fav.total_episodes
          )
        );
        Object.entries(records).forEach(([key, rec]) =>
          collect(
            key,
            rec.title,
            rec.cover,
            rec.year,
            rec.source_name,
            rec.search_title,
            rec.total_episodes
          )
        );
        const items = Array.from(merged.values()).filter(
          (i) => i.knownEpisodes > 1
        );
        if (items.length === 0) return;

        const cacheKey = `follow-updates:${items
          .map((i) => `${i.source}+${i.id}:${i.knownEpisodes}`)
          .sort()
          .join(',')}`;
        let results = readCache<
          { source: string; id: string; episodes: number; remarks: string; hasNew: boolean }[]
        >(cacheKey);
        if (!results) {
          const resp = await fetch('/api/updates', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              items: items.map((i) => ({
                source: i.source,
                id: i.id,
                total_episodes: i.knownEpisodes,
              })),
            }),
          });
          if (!resp.ok) return;
          const data = (await resp.json()) as {
            results?: { source: string; id: string; episodes: number; remarks: string; hasNew: boolean }[];
          };
          results = data.results || [];
          writeCache(cacheKey, results);
        }
        if (cancelled) return;
        const byKey = new Map(
          results.map((r) => [`${r.source}+${r.id}`, r])
        );
        const withNew = items
          .map((item) => {
            const r = byKey.get(`${item.source}+${item.id}`);
            if (!r || !r.hasNew) return null;
            return {
              ...item,
              currentEpisodes: r.episodes,
              remarks: r.remarks,
            };
          })
          .filter((x): x is FollowUpdate => x !== null);
        setUpdates(withNew);
      } catch {
        // 追更检查失败不打扰首页
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (updates.length === 0) return null;

  return (
    <section className='mb-6 sm:mb-10'>
      <div className='mb-2 flex items-center justify-between px-[4%]'>
        <h2 className='text-base sm:text-xl font-semibold text-white'>
          追更提醒
        </h2>
        <span className='text-sm text-[#46d369] font-medium'>
          {updates.length} 部有新集
        </span>
      </div>
      <div className='flex gap-2 overflow-x-auto scrollbar-hide px-[4%] py-5 -my-3'>
        {updates.map((item) => (
          <div key={`${item.source}+${item.id}`} className='w-[110px] sm:w-[160px] lg:w-[180px] shrink-0'>
            <div className='relative'>
              <VideoCard
                query={item.search_title}
                id={item.id}
                source={item.source}
                title={item.title}
                poster={item.poster}
                episodes={item.currentEpisodes}
                source_name={item.source_name}
                from='favorite'
                type='tv'
              />
              <span className='absolute top-2 left-2 z-10 px-2 py-0.5 rounded-full bg-[#e50914] text-white text-xs font-medium'>
                新增{item.currentEpisodes - item.knownEpisodes}集
              </span>
            </div>
            <p className='mt-1 text-xs text-gray-400 truncate'>
              更新至第{item.currentEpisodes}集
              {item.remarks ? ` · ${item.remarks}` : ''}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

/** 今日新更：各源今天更新入库的片子 */
export function TodayUpdates() {
  const [groups, setGroups] = useState<TodayGroup[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        let list = readCache<TodayGroup[]>('today-updates');
        if (!list) {
          const resp = await fetch('/api/updates');
          if (!resp.ok) return;
          const data = (await resp.json()) as { list?: TodayGroup[] };
          list = data.list || [];
          writeCache('today-updates', list);
        }
        if (!cancelled) setGroups(list);
      } catch {
        // 获取失败不展示
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (groups.length === 0) return null;

  return (
    <section className='mb-6 sm:mb-10'>
      <div className='mb-2 flex items-center justify-between px-[4%]'>
        <h2 className='text-base sm:text-xl font-semibold text-white'>
          今日新更
        </h2>
        <span className='text-sm text-gray-400'>
          {groups.length} 部
        </span>
      </div>
      <div className='flex gap-2 overflow-x-auto scrollbar-hide px-[4%] py-5 -my-3'>
        {groups.map((group, index) => (
          <div key={`${group.title}-${group.year}-${index}`} className='w-[110px] sm:w-[160px] lg:w-[180px] shrink-0'>
            <VideoCard
              from='search'
              items={group.items}
              title={group.title}
              poster={group.poster}
              year={group.year}
            />
            {group.remarks && (
              <p className='mt-1 text-xs text-gray-400 truncate'>
                {group.remarks}
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
