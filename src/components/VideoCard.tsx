/* eslint-disable @typescript-eslint/no-explicit-any */

import { CheckCircle, Heart, Link, PlayCircleIcon } from 'lucide-react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import React, { useCallback, useEffect, useMemo, useState } from 'react';

import {
  deleteFavorite,
  deletePlayRecord,
  generateStorageKey,
  isFavorited,
  saveFavorite,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { SearchResult } from '@/lib/types';
import { getProxiedImageUrl, processImageUrl } from '@/lib/utils';

import { ImagePlaceholder } from '@/components/ImagePlaceholder';

interface VideoCardProps {
  id?: string;
  source?: string;
  title?: string;
  query?: string;
  poster?: string;
  episodes?: number;
  source_name?: string;
  progress?: number;
  year?: string;
  from: 'playrecord' | 'favorite' | 'search' | 'douban';
  currentEpisode?: number;
  douban_id?: string;
  onDelete?: () => void;
  rate?: string;
  items?: SearchResult[];
  type?: string;
}

export default function VideoCard({
  id,
  title = '',
  query = '',
  poster = '',
  episodes,
  source,
  source_name,
  progress = 0,
  year,
  from,
  currentEpisode,
  douban_id,
  onDelete,
  rate,
  items,
  type = '',
}: VideoCardProps) {
  const router = useRouter();
  const [favorited, setFavorited] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const isAggregate = from === 'search' && !!items?.length;

  const aggregateData = useMemo(() => {
    if (!isAggregate || !items) return null;
    const countMap = new Map<string | number, number>();
    const episodeCountMap = new Map<number, number>();
    items.forEach((item) => {
      if (item.douban_id && item.douban_id !== 0) {
        countMap.set(item.douban_id, (countMap.get(item.douban_id) || 0) + 1);
      }
      const len = item.episodes?.length || 0;
      if (len > 0) {
        episodeCountMap.set(len, (episodeCountMap.get(len) || 0) + 1);
      }
    });

    const getMostFrequent = <T extends string | number>(
      map: Map<T, number>
    ) => {
      let maxCount = 0;
      let result: T | undefined;
      map.forEach((cnt, key) => {
        if (cnt > maxCount) {
          maxCount = cnt;
          result = key;
        }
      });
      return result;
    };

    return {
      first: items[0],
      mostFrequentDoubanId: getMostFrequent(countMap),
      mostFrequentEpisodes: getMostFrequent(episodeCountMap) || 0,
    };
  }, [isAggregate, items]);

  const actualTitle = aggregateData?.first.title ?? title;
  const actualPoster = aggregateData?.first.poster ?? poster;
  const actualSource = aggregateData?.first.source ?? source;
  const actualId = aggregateData?.first.id ?? id;
  const actualDoubanId = String(
    aggregateData?.mostFrequentDoubanId ?? douban_id
  );
  const actualEpisodes = aggregateData?.mostFrequentEpisodes ?? episodes;
  const actualYear = aggregateData?.first.year ?? year;

  // 海报直连失败时回退到本站图片代理再试一次（代理会带正确 Referer 并转 https）
  const [imgSrc, setImgSrc] = useState(() => processImageUrl(actualPoster));
  useEffect(() => {
    setImgSrc(processImageUrl(actualPoster));
    setIsLoading(false);
  }, [actualPoster]);
  const handleImageError = useCallback(() => {
    const proxied = getProxiedImageUrl(actualPoster);
    setImgSrc((current) => (current === proxied ? current : proxied));
  }, [actualPoster]);

  const actualQuery = query || '';
  const actualSearchType = isAggregate
    ? aggregateData?.first.episodes?.length === 1
      ? 'movie'
      : 'tv'
    : type;

  // 获取收藏状态
  useEffect(() => {
    if (from === 'douban' || !actualSource || !actualId) return;

    const fetchFavoriteStatus = async () => {
      try {
        const fav = await isFavorited(actualSource, actualId);
        setFavorited(fav);
      } catch (err) {
        // 收藏状态检查失败只影响爱心图标，不打断页面
        setFavorited(false);
      }
    };

    fetchFavoriteStatus();

    // 监听收藏状态更新事件
    const storageKey = generateStorageKey(actualSource, actualId);
    const unsubscribe = subscribeToDataUpdates(
      'favoritesUpdated',
      (newFavorites: Record<string, any>) => {
        // 检查当前项目是否在新的收藏列表中
        const isNowFavorited = !!newFavorites[storageKey];
        setFavorited(isNowFavorited);
      }
    );

    return unsubscribe;
  }, [from, actualSource, actualId]);

  const handleToggleFavorite = useCallback(
    async (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (from === 'douban' || !actualSource || !actualId) return;
      try {
        if (favorited) {
          // 如果已收藏，删除收藏
          await deleteFavorite(actualSource, actualId);
          setFavorited(false);
        } else {
          // 如果未收藏，添加收藏
          await saveFavorite(actualSource, actualId, {
            title: actualTitle,
            source_name: source_name || '',
            year: actualYear || '',
            cover: actualPoster,
            total_episodes: actualEpisodes ?? 1,
            save_time: Date.now(),
          });
          setFavorited(true);
        }
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('切换收藏状态失败', err);
      }
    },
    [
      from,
      actualSource,
      actualId,
      actualTitle,
      source_name,
      actualYear,
      actualPoster,
      actualEpisodes,
      favorited,
    ]
  );

  const handleDeleteRecord = useCallback(
    async (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (from !== 'playrecord' || !actualSource || !actualId) return;
      try {
        await deletePlayRecord(actualSource, actualId);
        onDelete?.();
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('删除播放记录失败', err);
      }
    },
    [from, actualSource, actualId, onDelete]
  );

  const handleClick = useCallback(() => {
    if (from === 'douban') {
      router.push(
        `/play?title=${encodeURIComponent(actualTitle.trim())}${
          actualYear ? `&year=${actualYear}` : ''
        }${actualSearchType ? `&stype=${actualSearchType}` : ''}`
      );
    } else if (actualSource && actualId) {
      router.push(
        `/play?source=${actualSource}&id=${actualId}&title=${encodeURIComponent(
          actualTitle
        )}${actualYear ? `&year=${actualYear}` : ''}${
          isAggregate ? '&prefer=true' : ''
        }${
          actualQuery ? `&stitle=${encodeURIComponent(actualQuery.trim())}` : ''
        }${actualSearchType ? `&stype=${actualSearchType}` : ''}`
      );
    }
  }, [
    from,
    actualSource,
    actualId,
    router,
    actualTitle,
    actualYear,
    isAggregate,
    actualQuery,
    actualSearchType,
  ]);

  const config = useMemo(() => {
    const configs = {
      playrecord: {
        showSourceName: true,
        showProgress: true,
        showPlayButton: true,
        showHeart: true,
        showCheckCircle: true,
        showDoubanLink: false,
        showRating: false,
      },
      favorite: {
        showSourceName: true,
        showProgress: false,
        showPlayButton: true,
        showHeart: true,
        showCheckCircle: false,
        showDoubanLink: false,
        showRating: false,
      },
      search: {
        showSourceName: true,
        showProgress: false,
        showPlayButton: true,
        showHeart: !isAggregate,
        showCheckCircle: false,
        showDoubanLink: !!actualDoubanId,
        showRating: false,
      },
      douban: {
        showSourceName: false,
        showProgress: false,
        showPlayButton: true,
        showHeart: false,
        showCheckCircle: false,
        showDoubanLink: true,
        showRating: !!rate,
      },
    };
    return configs[from] || configs.search;
  }, [from, isAggregate, actualDoubanId, rate]);

  return (
    <div
      className='group relative w-full cursor-pointer'
      onClick={handleClick}
    >
      {/* 海报容器：Netflix 式悬停放大 + 阴影 */}
      <div className='relative aspect-[2/3] overflow-hidden rounded-md bg-[#2f2f2f] transition-all duration-300 ease-out group-hover:scale-[1.06] group-hover:z-40 group-hover:shadow-[0_18px_40px_rgba(0,0,0,0.85)] group-hover:ring-1 group-hover:ring-white/25'>
        {!isLoading && <ImagePlaceholder aspectRatio='aspect-[2/3]' />}
        <Image
          src={imgSrc}
          alt={actualTitle}
          fill
          className='object-cover'
          referrerPolicy='no-referrer'
          onLoadingComplete={() => setIsLoading(true)}
          onError={handleImageError}
        />

        {/* 悬浮遮罩 */}
        <div className='absolute inset-0 bg-gradient-to-t from-black/85 via-black/10 to-transparent opacity-0 transition-opacity duration-300 group-hover:opacity-100' />

        {/* 播放按钮 + 元信息（悬停浮现） */}
        {config.showPlayButton && (
          <div className='absolute inset-x-0 bottom-0 p-2.5 opacity-0 translate-y-1 transition-all duration-300 group-hover:opacity-100 group-hover:translate-y-0'>
            <div className='flex items-center gap-2'>
              <span className='flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-black transition-transform duration-200 hover:scale-110'>
                <PlayCircleIcon size={20} strokeWidth={2} />
              </span>
              <span className='min-w-0 truncate text-xs text-gray-200'>
                {[actualYear, source_name].filter(Boolean).join(' · ')}
              </span>
            </div>
          </div>
        )}

        {/* 操作按钮 */}
        {(config.showHeart || config.showCheckCircle) && (
          <div className='absolute top-2 right-2 flex gap-2 opacity-0 transition-opacity duration-300 group-hover:opacity-100'>
            {config.showCheckCircle && (
              <button
                onClick={handleDeleteRecord}
                aria-label='删除记录'
                className='flex h-7 w-7 items-center justify-center rounded-full border border-white/50 bg-black/60 text-white transition hover:border-white'
              >
                <CheckCircle size={15} />
              </button>
            )}
            {config.showHeart && (
              <button
                onClick={handleToggleFavorite}
                aria-label='收藏'
                className='flex h-7 w-7 items-center justify-center rounded-full border border-white/50 bg-black/60 transition hover:border-white'
              >
                <Heart
                  size={15}
                  className={
                    favorited
                      ? 'fill-[#e50914] stroke-[#e50914]'
                      : 'fill-transparent stroke-white'
                  }
                />
              </button>
            )}
          </div>
        )}

        {/* 评分徽章（左上，深底绿字） */}
        {config.showRating && rate && (
          <div className='absolute top-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-xs font-bold text-[#46d369] backdrop-blur-sm'>
            {rate}
          </div>
        )}

        {/* 集数徽章（右上） */}
        {actualEpisodes && actualEpisodes > 1 && (
          <div className='absolute top-2 right-2 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm group-hover:opacity-0 transition-opacity duration-200'>
            {currentEpisode
              ? `${currentEpisode}/${actualEpisodes}`
              : `${actualEpisodes}集`}
          </div>
        )}

        {/* 豆瓣链接 */}
        {config.showDoubanLink && actualDoubanId && (
          <a
            href={`https://movie.douban.com/subject/${actualDoubanId}`}
            target='_blank'
            rel='noopener noreferrer'
            onClick={(e) => e.stopPropagation()}
            className='absolute bottom-2.5 right-2.5 opacity-0 transition-opacity duration-300 group-hover:opacity-100'
            aria-label='豆瓣页面'
          >
            <span className='flex h-7 w-7 items-center justify-center rounded-full border border-white/50 bg-black/60 text-white transition hover:border-white'>
              <Link size={14} />
            </span>
          </a>
        )}

        {/* 观看进度（贴海报底部，Netflix 红） */}
        {config.showProgress && progress !== undefined && progress > 0 && (
          <div className='absolute inset-x-0 bottom-0 h-[3px] bg-[#4d4d4d]'>
            <div
              className='h-full bg-[#e50914] transition-all duration-500'
              style={{ width: `${Math.min(100, progress)}%` }}
            />
          </div>
        )}
      </div>

      {/* 标题与来源 */}
      <div className='mt-2 px-0.5 text-left'>
        <span
          className='block truncate text-[13px] text-gray-300 transition-colors duration-200 group-hover:text-white'
          title={actualTitle}
        >
          {actualTitle}
        </span>
        {config.showSourceName && source_name && (
          <span className='mt-0.5 block truncate text-[11px] text-gray-500'>
            {source_name}
          </span>
        )}
      </div>
    </div>
  );
}
