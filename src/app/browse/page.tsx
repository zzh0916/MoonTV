/* eslint-disable no-console,react-hooks/exhaustive-deps */

'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';

import {
  FILTER_AREAS,
  FILTER_CHANNELS,
  FILTER_RATINGS,
  FILTER_SORTS,
  FILTER_YEARS,
} from '@/lib/filter-shared';
import { DoubanItem } from '@/lib/types';

import DoubanCardSkeleton from '@/components/DoubanCardSkeleton';
import PageLayout from '@/components/PageLayout';
import VideoCard from '@/components/VideoCard';

interface FilterState {
  channel: string;
  genre: string;
  area: string;
  year: string;
  rating: string;
  sort: string;
}

function FilterRow({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className='flex items-start gap-2 py-1.5'>
      <span className='shrink-0 mt-1 px-2.5 py-1 rounded-full text-xs font-medium bg-green-500/15 text-green-600 dark:text-green-400'>
        {label}
      </span>
      <div className='flex flex-wrap gap-x-1 gap-y-1'>
        {options.map((opt) => (
          <button
            key={opt.value}
            onClick={() => onChange(opt.value)}
            className={`px-2.5 py-1 rounded-full text-sm transition-colors ${
              value === opt.value
                ? 'bg-green-500 text-white font-medium'
                : 'text-gray-600 dark:text-gray-300 hover:text-green-600 dark:hover:text-green-400'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function BrowsePageClient() {
  const searchParams = useSearchParams();
  const [filters, setFilters] = useState<FilterState>(() => ({
    channel: searchParams.get('channel') || 'all',
    genre: searchParams.get('genre') || '全部',
    area: searchParams.get('area') || 'all',
    year: searchParams.get('year') || 'all',
    rating: searchParams.get('rating') || 'all',
    sort: searchParams.get('sort') || 'hot',
  }));
  const [results, setResults] = useState<DoubanItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  const loadingRef = useRef<HTMLDivElement>(null);
  const requestSeq = useRef(0);

  const channel =
    FILTER_CHANNELS.find((c) => c.value === filters.channel) ||
    FILTER_CHANNELS[0];

  const loadPage = useCallback(
    async (f: FilterState, targetPage: number, append: boolean) => {
      const seq = ++requestSeq.current;
      if (append) setIsLoadingMore(true);
      else {
        setLoading(true);
        setError(false);
      }
      try {
        const params = new URLSearchParams({
          channel: f.channel,
          genre: f.genre,
          area: f.area,
          year: f.year,
          rating: f.rating,
          sort: f.sort,
          page: String(targetPage),
        });
        const resp = await fetch(`/api/filter?${params.toString()}`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = (await resp.json()) as {
          list?: DoubanItem[];
          total?: number;
          hasMore?: boolean;
        };
        if (seq !== requestSeq.current) return;
        const list = data.list || [];
        setResults((prev) => {
          if (!append) return list;
          const seen = new Set(prev.map((r) => r.id));
          return [...prev, ...list.filter((r) => !seen.has(r.id))];
        });
        setTotal(data.total || 0);
        setHasMore(Boolean(data.hasMore) && list.length > 0);
        setPage(targetPage);
      } catch (err) {
        console.error(err);
        if (seq !== requestSeq.current) return;
        if (!append) setError(true);
        setHasMore(false);
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false);
          setIsLoadingMore(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    loadPage(filters, 1, false);
  }, [filters]);

  // 无限滚动
  useEffect(() => {
    const el = loadingRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          entries[0].isIntersecting &&
          hasMore &&
          !loading &&
          !isLoadingMore
        ) {
          loadPage(filters, page + 1, true);
        }
      },
      { threshold: 0.1 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [filters, page, hasMore, loading, isLoadingMore]);

  const update = (patch: Partial<FilterState>) => {
    setFilters((prev) => {
      const next = { ...prev, ...patch };
      // 切频道时类型重置为全部（各频道类型集不同）
      if (patch.channel && patch.channel !== prev.channel) {
        next.genre = '全部';
      }
      return next;
    });
  };

  const activeCount =
    (filters.genre !== '全部' ? 1 : 0) +
    (filters.area !== 'all' ? 1 : 0) +
    (filters.year !== 'all' ? 1 : 0) +
    (filters.rating !== 'all' ? 1 : 0);

  return (
    <PageLayout>
      <div className='px-4 sm:px-10 py-4 sm:py-8 overflow-visible'>
        {/* 频道 */}
        <div className='flex flex-wrap gap-x-5 gap-y-2 mb-4'>
          {FILTER_CHANNELS.map((c) => (
            <button
              key={c.value}
              onClick={() => update({ channel: c.value })}
              className={`pb-1 text-base sm:text-lg transition-colors ${
                filters.channel === c.value
                  ? 'text-green-500 font-semibold border-b-2 border-green-500'
                  : 'text-gray-600 dark:text-gray-300 hover:text-green-500'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>

        {/* 筛选区 */}
        <div className='rounded-2xl bg-gray-50 dark:bg-white/5 px-3 py-2 mb-4'>
          <FilterRow
            label='类型'
            options={channel.genres.map((g) => ({ value: g, label: g }))}
            value={filters.genre}
            onChange={(v) => update({ genre: v })}
          />
          <FilterRow
            label='地区'
            options={FILTER_AREAS}
            value={filters.area}
            onChange={(v) => update({ area: v })}
          />
          <FilterRow
            label='时间'
            options={FILTER_YEARS}
            value={filters.year}
            onChange={(v) => update({ year: v })}
          />
          <FilterRow
            label='评分'
            options={FILTER_RATINGS}
            value={filters.rating}
            onChange={(v) => update({ rating: v })}
          />
          <div className='flex items-center justify-between pt-1.5 pb-1'>
            <div className='flex items-center gap-1'>
              {FILTER_SORTS.map((s) => (
                <button
                  key={s.value}
                  onClick={() => update({ sort: s.value })}
                  className={`px-2.5 py-1 rounded-full text-sm transition-colors ${
                    filters.sort === s.value
                      ? 'bg-green-500 text-white font-medium'
                      : 'text-gray-600 dark:text-gray-300 hover:text-green-600 dark:hover:text-green-400'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
            {activeCount > 0 && (
              <button
                onClick={() =>
                  update({ genre: '全部', area: 'all', year: 'all', rating: 'all' })
                }
                className='text-xs text-gray-500 dark:text-gray-400 hover:text-green-500'
              >
                已选 {activeCount} 个条件 · 清空
              </button>
            )}
          </div>
        </div>

        {/* 结果 */}
        {loading ? (
          <div className='grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-3'>
            {Array.from({ length: 21 }).map((_, i) => (
              <DoubanCardSkeleton key={i} />
            ))}
          </div>
        ) : error ? (
          <div className='text-center py-16 text-gray-500 dark:text-gray-400'>
            <p className='mb-3'>筛选数据获取失败</p>
            <button
              onClick={() => loadPage(filters, 1, false)}
              className='px-4 py-2 rounded-full bg-green-500 text-white text-sm'
            >
              重试
            </button>
          </div>
        ) : results.length === 0 ? (
          <div className='text-center py-16 text-gray-500 dark:text-gray-400'>
            <p className='mb-3'>这个组合下暂无内容，换个条件试试</p>
            <button
              onClick={() =>
                update({ genre: '全部', area: 'all', year: 'all', rating: 'all' })
              }
              className='px-4 py-2 rounded-full bg-green-500 text-white text-sm'
            >
              清空筛选
            </button>
          </div>
        ) : (
          <>
            <p className='text-xs text-gray-400 dark:text-gray-500 mb-3'>
              共 {total} 部 · 数据来自豆瓣，点击后自动匹配播放源
            </p>
            <div className='grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-3'>
              {results.map((item) => (
                <div key={item.id} className='w-full'>
                  <VideoCard
                    from='douban'
                    title={item.title}
                    poster={item.poster}
                    douban_id={item.id}
                    rate={item.rate}
                    year={item.year}
                    type={filters.channel === 'movie' ? 'movie' : ''}
                  />
                </div>
              ))}
            </div>
            <div ref={loadingRef} className='py-6 text-center'>
              {isLoadingMore && (
                <span className='text-sm text-gray-400'>加载中…</span>
              )}
              {!hasMore && results.length > 0 && (
                <span className='text-sm text-gray-400'>没有更多了</span>
              )}
            </div>
          </>
        )}
      </div>
    </PageLayout>
  );
}

export default function BrowsePage() {
  return (
    <Suspense>
      <BrowsePageClient />
    </Suspense>
  );
}
