/* eslint-disable no-console,react-hooks/exhaustive-deps */

'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';

import { CATEGORY_GROUPS } from '@/lib/category-shared';
import { SearchResult } from '@/lib/types';

import DoubanCardSkeleton from '@/components/DoubanCardSkeleton';
import PageLayout from '@/components/PageLayout';
import VideoCard from '@/components/VideoCard';

interface CategoryGroupResult extends SearchResult {
  items: SearchResult[];
}

function BrowsePageClient() {
  const searchParams = useSearchParams();
  const initialCat = searchParams.get('cat') || '动作片';
  const [activeGroup, setActiveGroup] = useState<string>(() => {
    const g = CATEGORY_GROUPS.find((x) => x.categories.includes(initialCat));
    return g ? g.group : CATEGORY_GROUPS[0].group;
  });
  const [activeCat, setActiveCat] = useState<string>(initialCat);
  const [results, setResults] = useState<CategoryGroupResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const loadingRef = useRef<HTMLDivElement>(null);

  const loadPage = useCallback(
    async (cat: string, targetPage: number, append: boolean) => {
      if (append) setIsLoadingMore(true);
      else setLoading(true);
      try {
        const resp = await fetch(
          `/api/category?name=${encodeURIComponent(cat)}&page=${targetPage}`
        );
        const data = (await resp.json()) as {
          results?: CategoryGroupResult[];
          hasMore?: boolean;
        };
        const list = data.results || [];
        setResults((prev) => {
          if (!append) return list;
          const seen = new Set(prev.map((r) => `${r.title}__${r.year}`));
          return [
            ...prev,
            ...list.filter((r) => !seen.has(`${r.title}__${r.year}`)),
          ];
        });
        setHasMore(Boolean(data.hasMore) && list.length > 0);
      } catch (err) {
        console.error(err);
        setHasMore(false);
      } finally {
        setLoading(false);
        setIsLoadingMore(false);
      }
    },
    []
  );

  useEffect(() => {
    setResults([]);
    setPage(1);
    setHasMore(true);
    loadPage(activeCat, 1, false);
  }, [activeCat, loadPage]);

  useEffect(() => {
    if (page > 1) loadPage(activeCat, page, true);
  }, [page]);

  useEffect(() => {
    if (!hasMore || isLoadingMore || loading || !loadingRef.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) setPage((p) => p + 1);
      },
      { threshold: 0.1 }
    );
    observer.observe(loadingRef.current);
    return () => observer.disconnect();
  }, [hasMore, isLoadingMore, loading]);

  const skeletonData = Array.from({ length: 25 }, (_, i) => i);
  const activeCategories =
    CATEGORY_GROUPS.find((g) => g.group === activeGroup)?.categories || [];

  return (
    <PageLayout activePath='/browse'>
      <div className='px-4 sm:px-10 py-4 sm:py-8 overflow-visible'>
        <div className='mb-6 sm:mb-8 space-y-4 sm:space-y-6'>
          <div>
            <h1 className='text-2xl sm:text-3xl font-bold text-gray-800 mb-1 sm:mb-2 dark:text-gray-200'>
              分类浏览
            </h1>
            <p className='text-sm sm:text-base text-gray-600 dark:text-gray-400'>
              按类型聚合全部资源站的最新内容
            </p>
          </div>

          <div className='bg-white/60 dark:bg-gray-800/40 rounded-2xl p-4 sm:p-6 border border-gray-200/30 dark:border-gray-700/30 backdrop-blur-sm space-y-3 sm:space-y-4'>
            <div className='flex flex-wrap gap-2'>
              {CATEGORY_GROUPS.map((g) => (
                <button
                  key={g.group}
                  onClick={() => {
                    setActiveGroup(g.group);
                    setActiveCat(g.categories[0]);
                  }}
                  className={`px-3 py-1.5 sm:px-4 sm:py-2 text-xs sm:text-sm font-medium rounded-full transition-all duration-200 ${
                    activeGroup === g.group
                      ? 'bg-green-500 text-white shadow-sm'
                      : 'bg-gray-200/60 dark:bg-gray-700/60 text-gray-700 dark:text-gray-300 hover:bg-gray-300/60 dark:hover:bg-gray-600/60'
                  }`}
                >
                  {g.group}
                </button>
              ))}
            </div>
            <div className='flex flex-wrap gap-2'>
              {activeCategories.map((cat) => (
                <button
                  key={cat}
                  onClick={() => setActiveCat(cat)}
                  className={`px-3 py-1.5 sm:px-4 sm:py-2 text-xs sm:text-sm font-medium rounded-full transition-all duration-200 ${
                    activeCat === cat
                      ? 'bg-gray-800 dark:bg-gray-100 text-white dark:text-gray-900 shadow-sm'
                      : 'bg-gray-200/60 dark:bg-gray-700/60 text-gray-700 dark:text-gray-300 hover:bg-gray-300/60 dark:hover:bg-gray-600/60'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className='max-w-[95%] mx-auto mt-8 overflow-visible'>
          <div className='justify-start grid grid-cols-3 gap-x-2 gap-y-14 sm:gap-y-20 px-0 sm:px-2 sm:grid-cols-[repeat(auto-fill,_minmax(11rem,_1fr))] sm:gap-x-8'>
            {loading
              ? skeletonData.map((i) => <DoubanCardSkeleton key={i} />)
              : results.map((item) => (
                  <div
                    key={`${item.source}-${item.id}`}
                    className='w-full'
                  >
                    <VideoCard
                      from='search'
                      items={item.items}
                      query=''
                    />
                  </div>
                ))}
          </div>

          {!loading && results.length === 0 && (
            <div className='text-center text-gray-500 py-8'>
              该分类暂时没有内容，换个分类试试
            </div>
          )}

          {hasMore && !loading && (
            <div ref={loadingRef} className='flex justify-center mt-12 py-8'>
              {isLoadingMore && (
                <div className='flex items-center gap-2'>
                  <div className='animate-spin rounded-full h-6 w-6 border-b-2 border-green-500'></div>
                  <span className='text-gray-600'>加载中...</span>
                </div>
              )}
            </div>
          )}
          {!hasMore && results.length > 0 && (
            <div className='text-center text-gray-500 py-8'>已加载全部内容</div>
          )}
        </div>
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
