/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/exhaustive-deps, no-console */

'use client';

import { ChevronRight, Info, Play } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';

// 客户端收藏 API
import {
  clearAllFavorites,
  getAllFavorites,
  getAllPlayRecords,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { getDoubanCategories } from '@/lib/douban.client';
import { DoubanItem } from '@/lib/types';
import { processImageUrl } from '@/lib/utils';

import ContinueWatching from '@/components/ContinueWatching';
import GuessYouLike from '@/components/GuessYouLike';
import PageLayout from '@/components/PageLayout';
import ScrollableRow from '@/components/ScrollableRow';
import { useSite } from '@/components/SiteProvider';
import { FollowUpdates, TodayUpdates } from '@/components/UpdatesSections';
import VideoCard from '@/components/VideoCard';

const CARD_W = 'w-[110px] sm:w-[160px] lg:w-[180px] shrink-0';

function RowSection({
  title,
  href,
  children,
}: {
  title: string;
  href?: string;
  children: React.ReactNode;
}) {
  return (
    <section className='group/section mb-6 sm:mb-10'>
      <div className='mb-2 flex items-baseline gap-2 px-[4%]'>
        <h2 className='text-base sm:text-xl font-semibold text-white'>
          {title}
        </h2>
        {href && (
          <Link
            href={href}
            className='flex items-center text-xs font-medium text-[#54b9c5] opacity-0 transition-all duration-300 group-hover/section:opacity-100'
          >
            浏览全部
            <ChevronRight className='h-3.5 w-3.5 transition-transform duration-300 group-hover/section:translate-x-0.5' />
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

function SkeletonRow() {
  return (
    <ScrollableRow>
      {Array.from({ length: 8 }).map((_, index) => (
        <div key={index} className={CARD_W}>
          <div className='relative aspect-[2/3] w-full overflow-hidden rounded-md bg-[#2f2f2f] animate-pulse' />
          <div className='mt-2 h-3.5 w-3/4 rounded bg-[#2f2f2f] animate-pulse' />
        </div>
      ))}
    </ScrollableRow>
  );
}

interface HeroItem extends DoubanItem {
  kindLabel: string;
  stype: string;
}

function HeroBillboard({ items }: { items: HeroItem[] }) {
  const router = useRouter();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (items.length < 2 || paused) return;
    const timer = setInterval(
      () => setIndex((i) => (i + 1) % items.length),
      7000
    );
    return () => clearInterval(timer);
  }, [items.length, paused]);

  if (items.length === 0) {
    return <div className='h-[62vh] min-h-[420px] w-full bg-[#1a1a1a] animate-pulse' />;
  }

  const item = items[index % items.length];

  return (
    <div
      className='relative h-[62vh] min-h-[420px] max-h-[86vh] w-full overflow-hidden'
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      {/* 背景：海报模糊氛围底（竖版海报直接放大裁切会糊） */}
      <div key={item.id + item.title} className='absolute inset-0 animate-hero-fade'>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={processImageUrl(item.poster)}
          alt=''
          aria-hidden
          className='h-full w-full scale-125 object-cover object-[center_18%] opacity-50 blur-3xl'
          referrerPolicy='no-referrer'
        />
        {/* 右侧清晰海报 */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={processImageUrl(item.poster)}
          alt={item.title}
          className='absolute right-[5%] top-[47%] hidden h-[56%] -translate-y-1/2 rounded-lg object-cover shadow-[0_24px_60px_rgba(0,0,0,0.8)] ring-1 ring-white/20 md:block'
          referrerPolicy='no-referrer'
        />
      </div>
      {/* 渐变遮罩：左暗、底融进页面底色 */}
      <div className='absolute inset-0 bg-gradient-to-r from-black/80 via-black/35 to-transparent' />
      <div className='absolute inset-x-0 bottom-0 h-48 bg-gradient-to-t from-[#141414] to-transparent' />
      <div className='absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-black/50 to-transparent' />

      {/* 内容 */}
      <div
        key={`content-${item.id}`}
        className='absolute inset-x-0 bottom-0 px-[4%] pb-24 sm:pb-28 animate-hero-content'
      >
        <div className='max-w-xl'>
          <div className='mb-3 flex items-center gap-2 text-xs font-bold tracking-[0.3em] text-gray-300'>
            <span className='text-[#e50914] text-base font-black tracking-normal'>
              M
            </span>
            今日热门{item.kindLabel}
          </div>
          <h1 className='text-4xl sm:text-6xl font-black leading-tight text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.8)]'>
            {item.title}
          </h1>
          <div className='mt-3 flex items-center gap-3 text-sm sm:text-base'>
            {item.rate && (
              <span className='font-bold text-[#46d369]'>{item.rate} 分</span>
            )}
            {item.year && <span className='text-gray-200'>{item.year}</span>}
            <span className='rounded border border-white/40 px-1.5 py-0.5 text-xs text-gray-200'>
              {item.kindLabel}
            </span>
          </div>
          <div className='mt-5 flex items-center gap-3'>
            <button
              onClick={() =>
                router.push(
                  `/play?title=${encodeURIComponent(item.title.trim())}${
                    item.year ? `&year=${item.year}` : ''
                  }&stype=${item.stype}`
                )
              }
              className='flex items-center gap-2 rounded bg-white px-5 sm:px-7 py-2 sm:py-2.5 text-base sm:text-lg font-bold text-black transition hover:bg-white/80'
            >
              <Play className='h-6 w-6 fill-black' />
              播放
            </button>
            <a
              href={`https://movie.douban.com/subject/${item.id}`}
              target='_blank'
              rel='noopener noreferrer'
              className='flex items-center gap-2 rounded bg-gray-500/70 px-5 sm:px-7 py-2 sm:py-2.5 text-base sm:text-lg font-bold text-white transition hover:bg-gray-500/50'
            >
              <Info className='h-6 w-6' />
              更多信息
            </a>
          </div>
        </div>
      </div>

      {/* 轮播指示点 */}
      {items.length > 1 && (
        <div className='absolute bottom-6 right-[4%] hidden sm:flex items-center gap-1.5'>
          {items.map((it, i) => (
            <button
              key={it.id + i}
              aria-label={`第 ${i + 1} 张`}
              onClick={() => setIndex(i)}
              className={`h-1 rounded-full transition-all duration-300 ${
                i === index % items.length
                  ? 'w-6 bg-[#e50914]'
                  : 'w-3 bg-white/40 hover:bg-white/70'
              }`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function HomeClient() {
  const searchParams = useSearchParams();
  const activeTab = searchParams.get('tab') === 'favorites' ? 'favorites' : 'home';
  const [hotMovies, setHotMovies] = useState<DoubanItem[]>([]);
  const [hotTvShows, setHotTvShows] = useState<DoubanItem[]>([]);
  const [hotVarietyShows, setHotVarietyShows] = useState<DoubanItem[]>([]);
  const [loading, setLoading] = useState(true);
  const { announcement } = useSite();

  const [showAnnouncement, setShowAnnouncement] = useState(false);

  // 检查公告弹窗状态
  useEffect(() => {
    if (typeof window !== 'undefined' && announcement) {
      const hasSeenAnnouncement = localStorage.getItem('hasSeenAnnouncement');
      if (hasSeenAnnouncement !== announcement) {
        setShowAnnouncement(true);
      } else {
        setShowAnnouncement(Boolean(!hasSeenAnnouncement && announcement));
      }
    }
  }, [announcement]);

  // 收藏夹数据
  type FavoriteItem = {
    id: string;
    source: string;
    title: string;
    poster: string;
    episodes: number;
    source_name: string;
    currentEpisode?: number;
    search_title?: string;
  };

  const [favoriteItems, setFavoriteItems] = useState<FavoriteItem[]>([]);

  useEffect(() => {
    const fetchDoubanData = async () => {
      try {
        setLoading(true);

        // 并行获取热门电影、热门剧集和热门综艺
        const [moviesData, tvShowsData, varietyShowsData] = await Promise.all([
          getDoubanCategories({
            kind: 'movie',
            category: '热门',
            type: '全部',
          }),
          getDoubanCategories({ kind: 'tv', category: 'tv', type: 'tv' }),
          getDoubanCategories({ kind: 'tv', category: 'show', type: 'show' }),
        ]);

        if (moviesData.code === 200) {
          setHotMovies(moviesData.list);
        }

        if (tvShowsData.code === 200) {
          setHotTvShows(tvShowsData.list);
        }

        if (varietyShowsData.code === 200) {
          setHotVarietyShows(varietyShowsData.list);
        }
      } catch (error) {
        console.error('获取豆瓣数据失败:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchDoubanData();
  }, []);

  // 处理收藏数据更新的函数
  const updateFavoriteItems = async (allFavorites: Record<string, any>) => {
    const allPlayRecords = await getAllPlayRecords();

    // 根据保存时间排序（从近到远）
    const sorted = Object.entries(allFavorites)
      .sort(([, a], [, b]) => b.save_time - a.save_time)
      .map(([key, fav]) => {
        const plusIndex = key.indexOf('+');
        const source = key.slice(0, plusIndex);
        const id = key.slice(plusIndex + 1);

        // 查找对应的播放记录，获取当前集数
        const playRecord = allPlayRecords[key];
        const currentEpisode = playRecord?.index;

        return {
          id,
          source,
          title: fav.title,
          year: fav.year,
          poster: fav.cover,
          episodes: fav.total_episodes,
          source_name: fav.source_name,
          currentEpisode,
          search_title: fav?.search_title,
        } as FavoriteItem;
      });
    setFavoriteItems(sorted);
  };

  // 当切换到收藏夹时加载收藏数据
  useEffect(() => {
    if (activeTab !== 'favorites') return;

    const loadFavorites = async () => {
      const allFavorites = await getAllFavorites();
      await updateFavoriteItems(allFavorites);
    };

    loadFavorites();

    // 监听收藏更新事件
    const unsubscribe = subscribeToDataUpdates(
      'favoritesUpdated',
      (newFavorites: Record<string, any>) => {
        updateFavoriteItems(newFavorites);
      }
    );

    return unsubscribe;
  }, [activeTab]);

  const handleCloseAnnouncement = (announcement: string) => {
    setShowAnnouncement(false);
    localStorage.setItem('hasSeenAnnouncement', announcement); // 记录已查看弹窗
  };

  const heroItems = useMemo<HeroItem[]>(() => {
    const movies = hotMovies
      .filter((m) => m.poster)
      .slice(0, 3)
      .map((m) => ({ ...m, kindLabel: '电影', stype: 'movie' }));
    const shows = hotTvShows
      .filter((m) => m.poster)
      .slice(0, 2)
      .map((m) => ({ ...m, kindLabel: '剧集', stype: 'tv' }));
    return [...movies, ...shows];
  }, [hotMovies, hotTvShows]);

  const renderRow = (items: DoubanItem[], type?: string) =>
    loading ? (
      <SkeletonRow />
    ) : (
      <ScrollableRow>
        {items.map((item, index) => (
          <div key={item.id + index} className={CARD_W}>
            <VideoCard
              from='douban'
              title={item.title}
              poster={item.poster}
              douban_id={item.id}
              rate={item.rate}
              year={item.year}
              type={type}
            />
          </div>
        ))}
      </ScrollableRow>
    );

  return (
    <PageLayout hero={activeTab === 'home'}>
      {activeTab === 'favorites' ? (
        // 我的收藏视图
        <section className='px-[4%] py-6 sm:py-8'>
          <div className='mb-6 flex items-center justify-between'>
            <h1 className='text-2xl sm:text-3xl font-bold text-white'>
              我的收藏
            </h1>
            {favoriteItems.length > 0 && (
              <button
                className='text-sm text-gray-400 hover:text-white transition-colors'
                onClick={async () => {
                  await clearAllFavorites();
                  setFavoriteItems([]);
                }}
              >
                清空
              </button>
            )}
          </div>
          <div className='grid grid-cols-3 gap-x-2 gap-y-8 sm:grid-cols-[repeat(auto-fill,_minmax(10rem,_1fr))] sm:gap-x-3'>
            {favoriteItems.map((item) => (
              <div key={item.id + item.source} className='w-full'>
                <VideoCard
                  query={item.search_title}
                  {...item}
                  from='favorite'
                  type={item.episodes > 1 ? 'tv' : ''}
                />
              </div>
            ))}
            {favoriteItems.length === 0 && (
              <div className='col-span-full py-16 text-center text-gray-500'>
                暂无收藏内容，去首页挑一部喜欢的吧
              </div>
            )}
          </div>
        </section>
      ) : (
        // 首页视图：Hero 横幅 + 片单行（行区上叠横幅底部，Netflix 式）
        <>
          <HeroBillboard items={heroItems} />

          <div className='relative z-10 -mt-16 sm:-mt-20 pb-4'>
            {/* 继续观看 */}
            <ContinueWatching />

            {/* 追更提醒 */}
            <FollowUpdates />

            {/* 今日热门 Top 10 */}
            {!loading && hotMovies.length > 0 && (
              <RowSection title='今日热门电影 Top 10' href='/douban?type=movie'>
                <ScrollableRow>
                  {hotMovies.slice(0, 10).map((movie, index) => (
                    <div
                      key={movie.id + index}
                      className='flex shrink-0 items-end'
                    >
                      <span className='text-outline relative z-0 mb-6 sm:mb-7 select-none font-black leading-[0.72] text-[110px] sm:text-[170px] -mr-1 sm:-mr-2'>
                        {index + 1}
                      </span>
                      <div className='relative z-10 w-[92px] sm:w-[124px] shrink-0'>
                        <VideoCard
                          from='douban'
                          title={movie.title}
                          poster={movie.poster}
                          douban_id={movie.id}
                          rate={movie.rate}
                          year={movie.year}
                          type='movie'
                        />
                      </div>
                    </div>
                  ))}
                </ScrollableRow>
              </RowSection>
            )}

            {/* 热门电影 */}
            <RowSection title='热门电影' href='/douban?type=movie'>
              {renderRow(hotMovies, 'movie')}
            </RowSection>

            {/* 热门剧集 */}
            <RowSection title='热门剧集' href='/douban?type=tv'>
              {renderRow(hotTvShows)}
            </RowSection>

            {/* 今日新更 */}
            <TodayUpdates />

            {/* 猜你喜欢 */}
            <GuessYouLike />

            {/* 热门综艺 */}
            <RowSection title='热门综艺' href='/douban?type=show'>
              {renderRow(hotVarietyShows)}
            </RowSection>

            {/* 智能筛选快捷入口 */}
            <section className='mb-6 sm:mb-10 px-[4%]'>
              <h2 className='mb-3 text-base sm:text-xl font-semibold text-white'>
                按口味找片
              </h2>
              <div className='flex flex-wrap gap-2'>
                {[
                  { label: '动作电影', href: '/browse?channel=movie&genre=动作' },
                  { label: '喜剧电影', href: '/browse?channel=movie&genre=喜剧' },
                  { label: '悬疑电影', href: '/browse?channel=movie&genre=悬疑' },
                  { label: '高分电影', href: '/browse?channel=movie&rating=8&sort=rating' },
                  { label: '国产剧', href: '/browse?channel=tv&area=cn' },
                  { label: '韩剧', href: '/browse?channel=tv&area=kr' },
                  { label: '古装剧', href: '/browse?channel=tv&genre=古装' },
                  { label: '悬疑剧', href: '/browse?channel=tv&genre=悬疑' },
                  { label: '真人秀', href: '/browse?channel=show&genre=真人秀' },
                  { label: '日本动漫', href: '/browse?channel=anime&area=jp' },
                  { label: '纪录片', href: '/browse?channel=doc' },
                  { label: '短剧', href: '/browse?channel=short' },
                  { label: '最新上映', href: '/browse?sort=latest' },
                ].map((chip) => (
                  <Link
                    key={chip.label}
                    href={chip.href}
                    className='rounded-full bg-white/10 px-4 py-2 text-sm text-gray-200 transition hover:bg-white hover:text-black'
                  >
                    {chip.label}
                  </Link>
                ))}
              </div>
            </section>
          </div>
        </>
      )}

      {announcement && showAnnouncement && (
        <div className='fixed inset-0 z-[100] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4'>
          <div className='w-full max-w-md rounded-lg bg-[#181818] p-6 shadow-2xl ring-1 ring-white/10'>
            <h3 className='mb-4 text-xl font-bold text-white'>提示</h3>
            <p className='mb-6 leading-relaxed text-gray-300'>{announcement}</p>
            <button
              onClick={() => handleCloseAnnouncement(announcement)}
              className='w-full rounded bg-[#e50914] px-4 py-3 font-bold text-white transition hover:bg-[#f6121d]'
            >
              我知道了
            </button>
          </div>
        </div>
      )}
    </PageLayout>
  );
}

export default function Home() {
  return (
    <Suspense>
      <HomeClient />
    </Suspense>
  );
}
