/* eslint-disable @next/next/no-img-element */

'use client';

import { SearchResult } from '@/lib/types';
import { processImageUrl } from '@/lib/utils';

export function PlayDetailsCard({
  videoTitle,
  videoCover,
  videoYear,
  detail,
  totalEpisodes,
}: {
  videoTitle: string;
  videoCover: string;
  videoYear: string;
  detail: SearchResult | null;
  totalEpisodes: number;
}) {
  return (
    <div className='rounded-2xl bg-white/[0.04] border border-white/10 p-5 sm:p-6'>
      <div className='flex flex-col md:flex-row gap-5 sm:gap-6'>
        {/* 封面展示 */}
        <div className='hidden md:block w-36 lg:w-44 shrink-0'>
          <div className='bg-[#2f2f2f] aspect-[2/3] flex items-center justify-center rounded-xl overflow-hidden ring-1 ring-white/10 shadow-lg'>
            {videoCover ? (
              <img
                src={processImageUrl(videoCover)}
                alt={videoTitle}
                className='w-full h-full object-cover'
              />
            ) : (
              <span className='text-gray-400 text-xs'>暂无封面</span>
            )}
          </div>
        </div>

        {/* 文字区 */}
        <div className='flex-1 min-w-0 flex flex-col justify-center'>
          <h2 className='text-2xl sm:text-3xl font-bold mb-3 tracking-wide text-white'>
            {videoTitle || '影片标题'}
          </h2>

          {/* 关键信息标签 */}
          <div className='flex flex-wrap items-center gap-2 text-xs sm:text-sm mb-4'>
            {detail?.class && (
              <span className='rounded-full bg-[#e50914]/15 text-[#ff4d58] border border-[#e50914]/30 px-3 py-1 font-medium'>
                {detail.class}
              </span>
            )}
            {(detail?.year || videoYear) && (
              <span className='rounded-full bg-white/10 text-gray-200 px-3 py-1'>
                {detail?.year || videoYear}
              </span>
            )}
            {detail?.type_name && (
              <span className='rounded-full bg-white/10 text-gray-200 px-3 py-1'>
                {detail.type_name}
              </span>
            )}
            {detail?.source_name && (
              <span className='rounded-full border border-white/20 text-gray-300 px-3 py-1'>
                源：{detail.source_name}
              </span>
            )}
            {totalEpisodes > 1 && (
              <span className='rounded-full bg-white/10 text-gray-300 px-3 py-1'>
                共 {totalEpisodes} 集
              </span>
            )}
          </div>

          {/* 剧情简介 */}
          {detail?.desc ? (
            <div
              className='text-sm sm:text-base leading-relaxed text-gray-300 max-h-48 overflow-y-auto pr-2 scrollbar-hide'
              style={{ whiteSpace: 'pre-line' }}
            >
              {detail.desc}
            </div>
          ) : (
            <p className='text-sm text-gray-500'>暂无简介</p>
          )}
        </div>
      </div>
    </div>
  );
}
