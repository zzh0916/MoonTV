'use client';

import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { getAllFavorites, getAllPlayRecords } from '@/lib/db.client';
import { getDoubanCategories } from '@/lib/douban.client';
import type { DoubanItem } from '@/lib/types';

import ScrollableRow from './ScrollableRow';
import VideoCard from './VideoCard';

/**
 * 猜你喜欢：按观看历史偏好（多集=剧集、单集=电影）从豆瓣热门/高分里挑，
 * 排除已经看过和收藏过的。没有观看历史时不显示。
 */
export default function GuessYouLike() {
  const [items, setItems] = useState<DoubanItem[]>([]);
  const [kind, setKind] = useState<'movie' | 'tv'>('tv');
  const [pageStart, setPageStart] = useState(0);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (nextKind: 'movie' | 'tv', start: number, watched: Set<string>) => {
      setLoading(true);
      try {
        const [hot, top] = await Promise.all([
          getDoubanCategories({
            kind: nextKind,
            category: nextKind === 'movie' ? '热门' : 'tv',
            type: nextKind === 'movie' ? '全部' : 'tv',
            pageLimit: 20,
            pageStart: start,
          }),
          getDoubanCategories({
            kind: nextKind,
            category: nextKind === 'movie' ? '豆瓣高分' : 'tv',
            type: nextKind === 'movie' ? '全部' : 'tv',
            pageLimit: 20,
            pageStart: start,
          }),
        ]);
        const merged: DoubanItem[] = [];
        const seen = new Set<string>();
        for (const item of [...(hot.list || []), ...(top.list || [])]) {
          const title = (item.title || '').trim();
          if (!title || seen.has(title) || watched.has(title)) continue;
          seen.add(title);
          merged.push(item);
        }
        // 高分优先排前面
        merged.sort(
          (a, b) => parseFloat(b.rate || '0') - parseFloat(a.rate || '0')
        );
        setItems(merged.slice(0, 12));
      } catch {
        setItems([]);
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    (async () => {
      try {
        const [records, favorites] = await Promise.all([
          getAllPlayRecords(),
          getAllFavorites(),
        ]);
        const recordList = Object.values(records || {});
        const favoriteList = Object.values(favorites || {});
        if (recordList.length === 0 && favoriteList.length === 0) return;
        const watched = new Set<string>();
        let tvCount = 0;
        let movieCount = 0;
        for (const r of recordList) {
          if (r.title) watched.add(r.title.trim());
          if ((r.total_episodes || 0) > 1) tvCount += 1;
          else movieCount += 1;
        }
        for (const f of favoriteList) {
          if (f.title) watched.add(f.title.trim());
        }
        const nextKind = tvCount >= movieCount ? 'tv' : 'movie';
        setKind(nextKind);
        await load(nextKind, 0, watched);
      } catch {
        /* 无历史或读取失败则不显示 */
      }
    })();
  }, [load]);

  const shuffle = async () => {
    const nextStart = pageStart + 20;
    setPageStart(nextStart);
    try {
      const [records, favorites] = await Promise.all([
        getAllPlayRecords(),
        getAllFavorites(),
      ]);
      const watched = new Set<string>();
      for (const r of Object.values(records || {})) {
        if (r.title) watched.add(r.title.trim());
      }
      for (const f of Object.values(favorites || {})) {
        if (f.title) watched.add(f.title.trim());
      }
      await load(kind, nextStart, watched);
    } catch {
      /* ignore */
    }
  };

  if (items.length === 0) return null;

  return (
    <section className='mb-8'>
      <div className='mb-4 flex items-center justify-between'>
        <h2 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
          猜你喜欢
        </h2>
        <button
          onClick={shuffle}
          disabled={loading}
          className='flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 disabled:opacity-50'
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          换一批
        </button>
      </div>
      <ScrollableRow>
        {items.map((item) => (
          <div
            key={item.id}
            className='min-w-[96px] w-24 sm:min-w-[180px] sm:w-44'
          >
            <VideoCard
              from='douban'
              title={item.title}
              poster={item.poster}
              douban_id={item.id}
              rate={item.rate}
              year={item.year}
              type={kind}
            />
          </div>
        ))}
      </ScrollableRow>
    </section>
  );
}
