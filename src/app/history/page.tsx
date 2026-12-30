'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';

import type { Favorite, PlayRecord } from '@/lib/db.client';
import {
  clearAllFavorites,
  clearAllPlayRecords,
  getAllFavorites,
  getAllPlayRecords,
  subscribeToDataUpdates,
} from '@/lib/db.client';

import PageLayout from '@/components/PageLayout';
import VideoCard from '@/components/VideoCard';

type Tab = 'history' | 'favorites';

function formatTime(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (sameDay) return `今天 ${hm}`;
  const yesterday = new Date(now.getTime() - 86400000);
  if (d.toDateString() === yesterday.toDateString()) return `昨天 ${hm}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

function progressPct(record: PlayRecord): number {
  if (!record.total_time) return 0;
  return Math.min(100, Math.round((record.play_time / record.total_time) * 100));
}

export default function HistoryPage() {
  return (
    <Suspense>
      <HistoryContent />
    </Suspense>
  );
}

function HistoryContent() {
  const [tab, setTab] = useState<Tab>('history');
  const [records, setRecords] = useState<(PlayRecord & { key: string })[]>([]);
  const [favorites, setFavorites] = useState<(Favorite & { key: string })[]>([]);
  const [loading, setLoading] = useState(true);
  const [keyword, setKeyword] = useState('');

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [allRecords, allFavorites] = await Promise.all([
          getAllPlayRecords(),
          getAllFavorites(),
        ]);
        if (cancelled) return;
        setRecords(
          Object.entries(allRecords)
            .map(([key, record]) => ({ ...record, key }))
            .sort((a, b) => b.save_time - a.save_time)
        );
        setFavorites(
          Object.entries(allFavorites)
            .map(([key, favorite]) => ({ ...favorite, key }))
            .sort((a, b) => b.save_time - a.save_time)
        );
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('获取历史记录失败:', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    const unsubRecords = subscribeToDataUpdates('playRecordsUpdated', load);
    const unsubFavorites = subscribeToDataUpdates('favoritesUpdated', load);
    return () => {
      cancelled = true;
      unsubRecords?.();
      unsubFavorites?.();
    };
  }, []);

  const filteredRecords = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return records;
    return records.filter((r) => r.title.toLowerCase().includes(kw));
  }, [records, keyword]);

  const filteredFavorites = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return favorites;
    return favorites.filter((f) => f.title.toLowerCase().includes(kw));
  }, [favorites, keyword]);

  const handleClear = async () => {
    if (tab === 'history') {
      if (!window.confirm('确定清空全部观看历史吗？')) return;
      await clearAllPlayRecords();
      setRecords([]);
    } else {
      if (!window.confirm('确定清空全部收藏吗？')) return;
      await clearAllFavorites();
      setFavorites([]);
    }
  };

  const parseKey = (key: string): { source: string; id: string } => {
    const [source, id] = key.split('+');
    return { source: source || '', id: id || '' };
  };

  const currentCount =
    tab === 'history' ? filteredRecords.length : filteredFavorites.length;
  const totalCount = tab === 'history' ? records.length : favorites.length;

  return (
    <PageLayout>
      <div className='px-4 sm:px-10 py-4 sm:py-8'>
        <div className='flex flex-wrap items-center gap-3 mb-5'>
          <div className='flex items-center gap-2'>
            <button
              onClick={() => setTab('history')}
              className={`px-4 py-2 rounded-full text-sm font-medium transition-colors ${
                tab === 'history'
                  ? 'bg-[#e50914] text-white'
                  : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'
              }`}
            >
              观看历史{records.length > 0 ? ` (${records.length})` : ''}
            </button>
            <button
              onClick={() => setTab('favorites')}
              className={`px-4 py-2 rounded-full text-sm font-medium transition-colors ${
                tab === 'favorites'
                  ? 'bg-[#e50914] text-white'
                  : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'
              }`}
            >
              我的收藏{favorites.length > 0 ? ` (${favorites.length})` : ''}
            </button>
          </div>
          <input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder='在记录中搜索…'
            className='px-3 py-2 rounded-full text-sm bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-200 outline-none focus:ring-2 focus:ring-[#e50914] w-44'
          />
          {totalCount > 0 && (
            <button
              onClick={handleClear}
              className='ml-auto px-4 py-2 rounded-full text-sm text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors'
            >
              {tab === 'history' ? '清空历史' : '清空收藏'}
            </button>
          )}
        </div>

        {loading ? (
          <p className='text-center text-gray-500 dark:text-gray-400 py-16'>
            加载中…
          </p>
        ) : currentCount === 0 ? (
          <p className='text-center text-gray-500 dark:text-gray-400 py-16'>
            {keyword
              ? '没有匹配的记录'
              : tab === 'history'
                ? '还没有观看历史，去首页挑一部开始看吧'
                : '还没有收藏，看到喜欢的点爱心收藏'}
          </p>
        ) : tab === 'history' ? (
          <div className='grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-3 sm:gap-4'>
            {filteredRecords.map((record) => {
              const { source, id } = parseKey(record.key);
              return (
                <div key={record.key}>
                  <VideoCard
                    id={id}
                    source={source}
                    title={record.title}
                    poster={record.cover}
                    year={record.year}
                    from='playrecord'
                    source_name={record.source_name}
                    currentEpisode={record.index}
                    episodes={record.total_episodes}
                    progress={progressPct(record)}
                    query={record.search_title}
                    type={record.total_episodes > 1 ? 'tv' : ''}
                    onDelete={() =>
                      setRecords((prev) => prev.filter((r) => r.key !== record.key))
                    }
                  />
                  <p className='text-[11px] text-gray-400 dark:text-gray-500 mt-1 text-center'>
                    {formatTime(record.save_time)}
                  </p>
                </div>
              );
            })}
          </div>
        ) : (
          <div className='grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-3 sm:gap-4'>
            {filteredFavorites.map((favorite) => {
              const { source, id } = parseKey(favorite.key);
              return (
                <div key={favorite.key}>
                  <VideoCard
                    id={id}
                    source={source}
                    title={favorite.title}
                    poster={favorite.cover}
                    year={favorite.year}
                    from='favorite'
                    source_name={favorite.source_name}
                    episodes={favorite.total_episodes}
                    query={favorite.search_title}
                    type={favorite.total_episodes > 1 ? 'tv' : ''}
                    onDelete={() =>
                      setFavorites((prev) =>
                        prev.filter((f) => f.key !== favorite.key)
                      )
                    }
                  />
                  <p className='text-[11px] text-gray-400 dark:text-gray-500 mt-1 text-center'>
                    {formatTime(favorite.save_time)}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </PageLayout>
  );
}
