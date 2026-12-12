/* eslint-disable no-console,react-hooks/exhaustive-deps */

'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  FILTER_AREAS,
  FILTER_CHANNELS,
  FILTER_RATINGS,
  FILTER_SORTS,
  FILTER_YEARS,
} from '@/lib/filter-shared';
import { SearchResult } from '@/lib/types';

import DoubanCardSkeleton from '@/components/DoubanCardSkeleton';
import PageLayout from '@/components/PageLayout';
import VideoCard from '@/components/VideoCard';

interface FilterGroup {
  title: string;
  year: string;
  poster: string;
  rate: string;
  sourceCount: number;
  items: SearchResult[];
  doubanId?: string;
}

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
  options: { value: string; label: string; count?: number }[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className='flex items-start gap-2 py-1.5'>
      <span className='shrink-0 mt-1 px-2.5 py-1 rounded-full text-xs font-medium bg-[#e50914]/15 text-[#c11119] dark:text-[#f6121d]'>
        {label}
      </span>
      <div className='flex flex-wrap gap-x-1 gap-y-1'>
        {options.map((opt) => (
          <button
            key={opt.value}
            onClick={() => onChange(opt.value)}
            className={`px-2.5 py-1 rounded-full text-sm transition-colors ${
              value === opt.value
                ? 'bg-[#e50914] text-white font-medium'
                : opt.count === 0
                ? 'text-gray-400 dark:text-gray-600 hover:text-[#c11119] dark:hover:text-[#f6121d]'
                : 'text-gray-600 dark:text-gray-300 hover:text-[#c11119] dark:hover:text-[#f6121d]'
            }`}
          >
            {opt.label}
            {typeof opt.count === 'number' && opt.count > 0 && (
              <span
                className={`ml-1 text-[11px] ${
                  value === opt.value ? 'text-white/70' : 'text-gray-400 dark:text-gray-500'
                }`}
              >
                {opt.count}
              </span>
            )}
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
  // staged：正在编辑的条件；applied：已点「查询」生效的条件。改条件不自动查询。
  const [applied, setApplied] = useState<FilterState | null>(null);
  const [results, setResults] = useState<FilterGroup[]>([]);
  const [facets, setFacets] = useState<{
    genre: Record<string, number>;
    area: Record<string, number>;
    year: Record<string, number>;
    rating: Record<string, number>;
  } | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  const loadingRef = useRef<HTMLDivElement>(null);
  const requestSeq = useRef(0);
  const loadingMoreRef = useRef(false);
  const resultsRef = useRef<FilterGroup[]>([]);
  const panelRef = useRef<HTMLDivElement>(null);
  const resultsTopRef = useRef<HTMLDivElement>(null);

  // 筛选区滚出视野后才显示吸顶摘要条（避免挡住频道按钮）；滚动容器记录供回顶部用
  useEffect(() => {
    const onScroll = (e: Event) => {
      const t = e.target as HTMLElement | Document;
      if (t !== document && (t as HTMLElement).scrollTop > 0) {
        scrollContainerRef.current = t as HTMLElement;
      }
    };
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () =>
      window.removeEventListener('scroll', onScroll, { capture: true });
  }, []);
  const [panelVisible, setPanelVisible] = useState(true);
  useEffect(() => {
    const el = panelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => setPanelVisible(entries[0]?.isIntersecting ?? true),
      { threshold: 0.05 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const showBar = !panelVisible;

  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const scrollToTop = () => {
    // 页面可能在内部容器滚动，逐个候选都滚到顶
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    document.documentElement.scrollTo({ top: 0, behavior: 'smooth' });
    document.body.scrollTo({ top: 0, behavior: 'smooth' });
    window.scrollTo({ top: 0, behavior: 'smooth' });
    panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const scrollToPanel = () => {
    panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const channel =
    FILTER_CHANNELS.find((c) => c.value === filters.channel) ||
    FILTER_CHANNELS[0];

  const loadPage = useCallback(
    async (f: FilterState, targetPage: number, append: boolean) => {
      if (append && loadingMoreRef.current) return;
      const seq = ++requestSeq.current;
      if (append) {
        loadingMoreRef.current = true;
        setIsLoadingMore(true);
      }
      else {
        setLoading(true);
        setError(false);
      }
      try {
        // 增量分页：把已加载数量告诉服务端，服务端接着进度续查；
        // 本轮没拿到新结果但服务端说还有时自动重试（服务端会继续深挖）
        let attempts = 0;
        let added = 0;
        let more = false;
        while (attempts < 3) {
          attempts++;
          const known = append ? resultsRef.current.length : 0;
          const params = new URLSearchParams({
            channel: f.channel,
            genre: f.genre,
            area: f.area,
            year: f.year,
            rating: f.rating,
            sort: f.sort,
            page: String(targetPage),
            known: String(known),
          });
          const resp = await fetch(`/api/filter?${params.toString()}`);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const data = (await resp.json()) as {
            list?: FilterGroup[];
            hasMore?: boolean;
            total?: number;
            facets?: {
              genre: Record<string, number>;
              area: Record<string, number>;
              year: Record<string, number>;
              rating: Record<string, number>;
            };
          };
          if (seq !== requestSeq.current) return;
          if (data.facets) setFacets(data.facets);
          // 兼容旧版接口缓存返回的扁平结构，避免字段缺失导致整页崩溃
          const list = (data.list || []).map((raw) => {
            const item = raw as FilterGroup & { id?: string };
            return {
              title: item.title || '',
              year: item.year || '',
              poster: item.poster || '',
              rate: item.rate || '',
              sourceCount: item.sourceCount || 0,
              items: Array.isArray(item.items) ? item.items : [],
              doubanId: item.doubanId || item.id || '',
            } as FilterGroup;
          });
          more = Boolean(data.hasMore);
          if (!append) {
            resultsRef.current = list;
            setResults(list);
            added = list.length;
            setTotal(data.total || 0);
          } else {
            const seen = new Set(
              resultsRef.current.map((r) => `${r.title}|${r.year}`)
            );
            const fresh = list.filter((r) => !seen.has(`${r.title}|${r.year}`));
            added = fresh.length;
            if (added > 0) {
              resultsRef.current = [...resultsRef.current, ...fresh];
              setResults(resultsRef.current);
            }
          }
          if (added > 0 || !more) break;
          await new Promise((r) => setTimeout(r, 600));
        }
        setHasMore(more && (added > 0 || resultsRef.current.length === 0));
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
          loadingMoreRef.current = false;
        }
      }
    },
    []
  );

  // 首次进入自动查询一次；之后只有点「查询」才重新查
  useEffect(() => {
    setApplied(filters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (applied) loadPage(applied, 1, false);
  }, [applied]);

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
          if (applied) loadPage(applied, page + 1, true);
        }
      },
      { threshold: 0.1 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [applied, page, hasMore, loading, isLoadingMore]);

  const update = (patch: Partial<FilterState>) => {
    setFilters((prev) => {
      const next = { ...prev, ...patch };
      // 切频道时重置不在新频道维度集里的条件（各频道维度动态调整）
      if (patch.channel && patch.channel !== prev.channel) {
        next.genre = '全部';
        const ch =
          FILTER_CHANNELS.find((c) => c.value === patch.channel) ||
          FILTER_CHANNELS[0];
        if (!ch.areas.includes(next.area)) next.area = 'all';
        if (!ch.years.includes(next.year)) next.year = 'all';
        if (!ch.ratings.includes(next.rating)) next.rating = 'all';
      }
      return next;
    });
  };

  const activeCount =
    (filters.genre !== '全部' ? 1 : 0) +
    (filters.area !== 'all' ? 1 : 0) +
    (filters.year !== 'all' ? 1 : 0) +
    (filters.rating !== 'all' ? 1 : 0);

  const dirty =
    applied !== null &&
    (applied.channel !== filters.channel ||
      applied.genre !== filters.genre ||
      applied.area !== filters.area ||
      applied.year !== filters.year ||
      applied.rating !== filters.rating ||
      applied.sort !== filters.sort);

  const summaryParts = applied
    ? [
        FILTER_CHANNELS.find((c) => c.value === applied.channel)?.label || '',
        applied.genre !== '全部' ? applied.genre : '',
        FILTER_AREAS.find((a) => a.value === applied.area)?.label !== '全部'
          ? FILTER_AREAS.find((a) => a.value === applied.area)?.label || ''
          : '',
        FILTER_YEARS.find((y) => y.value === applied.year)?.label !== '全部'
          ? FILTER_YEARS.find((y) => y.value === applied.year)?.label || ''
          : '',
        FILTER_RATINGS.find((r) => r.value === applied.rating)?.label !== '全部'
          ? FILTER_RATINGS.find((r) => r.value === applied.rating)?.label || ''
          : '',
        FILTER_SORTS.find((s2) => s2.value === applied.sort)?.label || '',
      ].filter(Boolean)
    : [];

  const runQuery = () => {
    setApplied({ ...filters });
    // 查询后自动滚到结果区顶部，不用手动找
    requestAnimationFrame(() => {
      resultsTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  // ---------- 保存的筛选组合 ----------
  const [savedCombos, setSavedCombos] = useState<
    { name: string; state: FilterState }[]
  >([]);
  useEffect(() => {
    try {
      const raw = localStorage.getItem('moontv_saved_filters');
      if (raw) setSavedCombos(JSON.parse(raw));
    } catch {
      /* ignore */
    }
  }, []);
  const persistCombos = (list: { name: string; state: FilterState }[]) => {
    setSavedCombos(list);
    try {
      localStorage.setItem('moontv_saved_filters', JSON.stringify(list));
    } catch {
      /* ignore */
    }
  };
  const comboName = (f: FilterState) =>
    [
      FILTER_CHANNELS.find((c) => c.value === f.channel)?.label,
      f.genre !== '全部' ? f.genre : '',
      FILTER_AREAS.find((a) => a.value === f.area)?.label !== '全部'
        ? FILTER_AREAS.find((a) => a.value === f.area)?.label
        : '',
      FILTER_YEARS.find((y) => y.value === f.year)?.label !== '全部'
        ? FILTER_YEARS.find((y) => y.value === f.year)?.label
        : '',
      FILTER_RATINGS.find((r) => r.value === f.rating)?.label !== '全部'
        ? FILTER_RATINGS.find((r) => r.value === f.rating)?.label
        : '',
    ]
      .filter(Boolean)
      .join(' · ') || '全部';
  const saveCombo = () => {
    const name = comboName(filters);
    if (savedCombos.some((c) => c.name === name)) return;
    persistCombos([...savedCombos, { name, state: { ...filters } }].slice(-8));
  };
  const applyCombo = (combo: { name: string; state: FilterState }) => {
    setFilters({ ...combo.state });
    setApplied({ ...combo.state });
    requestAnimationFrame(() => {
      resultsTopRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    });
  };
  const removeCombo = (name: string) => {
    persistCombos(savedCombos.filter((c) => c.name !== name));
  };

  return (
    <PageLayout>
      <div className='px-4 sm:px-10 py-4 sm:py-8 overflow-visible'>
        {/* 吸顶摘要条：滑远后随时改条件/回顶部 */}
        {showBar &&
          createPortal(
        <div className='fixed top-14 md:top-16 left-0 right-0 z-[60]'>
          <div className='mx-auto max-w-6xl px-3 sm:px-6 pt-2'>
            <div className='flex items-center gap-2 rounded-full bg-white/85 dark:bg-gray-900/85 backdrop-blur-xl shadow-lg border border-gray-200/60 dark:border-gray-700/60 px-3 py-2'>
              <span className='flex-1 min-w-0 truncate text-sm text-gray-700 dark:text-gray-200'>
                {summaryParts.join(' · ') || '全部'}
                {results.length > 0 ? ` · 已加载 ${results.length} 部` : ''}
              </span>
              <button
                onClick={scrollToPanel}
                className='shrink-0 px-3 py-1.5 rounded-full bg-[#e50914] text-white text-sm font-medium hover:bg-[#c11119]'
              >
                改条件
              </button>
              <button
                onClick={scrollToTop}
                className='shrink-0 px-3 py-1.5 rounded-full bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-200 text-sm hover:bg-gray-200 dark:hover:bg-gray-700'
              >
                回顶部
              </button>
            </div>
          </div>
        </div>,
            document.body
          )}

        {/* 回顶部悬浮按钮 */}
        {showBar &&
          createPortal(
            <button
              onClick={scrollToTop}
              aria-label='回到顶部'
              className='fixed bottom-20 sm:bottom-8 right-4 sm:right-8 z-[9999] w-11 h-11 rounded-full bg-[#e50914] text-white shadow-lg flex items-center justify-center text-lg hover:bg-[#c11119]'
            >
              ↑
            </button>,
            document.body
          )}

        <div ref={panelRef} className='scroll-mt-20'>
        {/* 频道 */}
        <div className='flex flex-wrap gap-x-5 gap-y-2 mb-4'>
          {FILTER_CHANNELS.map((c) => (
            <button
              key={c.value}
              onClick={() => update({ channel: c.value })}
              className={`pb-1 text-base sm:text-lg transition-colors ${
                filters.channel === c.value
                  ? 'text-[#e50914] font-semibold border-b-2 border-[#e50914]'
                  : 'text-gray-600 dark:text-gray-300 hover:text-[#e50914]'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>

        {/* 筛选区 */}
        <div className='rounded-2xl bg-gray-50 dark:bg-white/5 px-3 py-2 mb-4'>
          <FilterRow
            label={channel.genreLabel}
            options={channel.genres.map((g) => ({
              value: g,
              label: g,
              count:
                !dirty && facets && g !== '全部'
                  ? facets.genre[g] || 0
                  : undefined,
            }))}
            value={filters.genre}
            onChange={(v) => update({ genre: v })}
          />
          <FilterRow
            label='地区'
            options={FILTER_AREAS.filter((a) =>
              channel.areas.includes(a.value)
            ).map((a) => ({
              value: a.value,
              label: a.label,
              count:
                !dirty && facets && a.value !== 'all'
                  ? facets.area[a.value] || 0
                  : undefined,
            }))}
            value={filters.area}
            onChange={(v) => update({ area: v })}
          />
          <FilterRow
            label='时间'
            options={FILTER_YEARS.filter((y) =>
              channel.years.includes(y.value)
            ).map((y) => ({
              value: y.value,
              label: y.label,
              count:
                !dirty && facets && y.value !== 'all'
                  ? facets.year[y.value] || 0
                  : undefined,
            }))}
            value={filters.year}
            onChange={(v) => update({ year: v })}
          />
          {channel.ratings.length > 0 && (
            <FilterRow
              label='评分'
              options={FILTER_RATINGS.filter((r) =>
                channel.ratings.includes(r.value)
              ).map((r) => ({
                value: r.value,
                label: r.label,
                count:
                  !dirty && facets && r.value !== 'all'
                    ? facets.rating[r.value] || 0
                    : undefined,
              }))}
              value={filters.rating}
              onChange={(v) => update({ rating: v })}
            />
          )}
          {!dirty && facets && (
            <p className='px-1 pt-1 text-[11px] text-gray-400 dark:text-gray-500'>
              选项旁数字为已查片库中的约数，变灰表示暂时没查到（深挖后可能有）
            </p>
          )}
          <div className='flex items-center justify-between pt-1.5 pb-1'>
            <div className='flex items-center gap-1'>
              {FILTER_SORTS.map((s) => (
                <button
                  key={s.value}
                  onClick={() => update({ sort: s.value })}
                  className={`px-2.5 py-1 rounded-full text-sm transition-colors ${
                    filters.sort === s.value
                      ? 'bg-[#e50914] text-white font-medium'
                      : 'text-gray-600 dark:text-gray-300 hover:text-[#c11119] dark:hover:text-[#f6121d]'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
            <div className='flex items-center gap-3'>
              {activeCount > 0 && (
                <button
                  onClick={() =>
                    update({ genre: '全部', area: 'all', year: 'all', rating: 'all' })
                  }
                  className='text-xs text-gray-500 dark:text-gray-400 hover:text-[#e50914]'
                >
                  已选 {activeCount} 个条件 · 清空
                </button>
              )}
              <button
                onClick={runQuery}
                className={`relative px-5 py-1.5 rounded-full text-sm font-medium transition-colors ${
                  dirty
                    ? 'bg-[#e50914] text-white hover:bg-[#f6121d]'
                    : 'bg-white/10 text-gray-300 hover:bg-white/20'
                }`}
              >
                查询
                {dirty && (
                  <span className='absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-orange-500' />
                )}
              </button>
            </div>
          </div>
          {/* 保存的筛选组合：一键直达常用组合 */}
          <div className='flex flex-wrap items-center gap-2 pt-2 pb-1'>
            <button
              onClick={saveCombo}
              className='px-2.5 py-1 rounded-full text-xs border border-dashed border-gray-300 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:text-[#c11119] hover:border-[#e50914] transition-colors'
            >
              + 保存当前组合
            </button>
            {savedCombos.map((combo) => (
              <span
                key={combo.name}
                className='inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs bg-[#e50914]/10 text-[#f6121d]'
              >
                <button
                  onClick={() => applyCombo(combo)}
                  className='hover:underline'
                >
                  {combo.name}
                </button>
                <button
                  onClick={() => removeCombo(combo.name)}
                  aria-label={`删除组合 ${combo.name}`}
                  className='text-gray-400 hover:text-red-500'
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>

        </div>

        {/* 结果 */}
        <div ref={resultsTopRef} className='scroll-mt-16' />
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
              onClick={() => applied && loadPage(applied, 1, false)}
              className='px-4 py-2 rounded-full bg-[#e50914] text-white text-sm'
            >
              重试
            </button>
          </div>
        ) : results.length === 0 ? (
          <div className='text-center py-16 text-gray-500 dark:text-gray-400'>
            <p className='mb-3'>这个组合下暂无内容，换个条件试试</p>
            <button
              onClick={() => {
                const cleared = {
                  ...filters,
                  genre: '全部',
                  area: 'all',
                  year: 'all',
                  rating: 'all',
                };
                setFilters(cleared);
                setApplied(cleared);
              }}
              className='px-4 py-2 rounded-full bg-[#e50914] text-white text-sm'
            >
              清空筛选
            </button>
          </div>
        ) : (
          <>
            <p className='text-xs text-gray-400 dark:text-gray-500 mb-3'>
              {total > 0 ? `片库共约 ${total} 部 · ` : ''}点击直接播放
            </p>
            <div className='grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-3'>
              {results.map((group, index) => (
                <div key={`${group.title}-${group.year}-${index}`} className='w-full'>
                  {(group.items?.length || 0) > 0 ? (
                    <VideoCard
                      from='search'
                      items={group.items}
                      title={group.title}
                      poster={group.poster}
                      rate={group.rate || undefined}
                      year={group.year}
                    />
                  ) : (
                    <VideoCard
                      from='douban'
                      title={group.title}
                      poster={group.poster}
                      douban_id={group.doubanId}
                      rate={group.rate}
                      year={group.year}
                      type={filters.channel === 'movie' ? 'movie' : ''}
                    />
                  )}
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
