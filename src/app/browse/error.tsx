'use client';

import { useEffect } from 'react';

export default function BrowseError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // eslint-disable-next-line no-console
    console.error('筛选页错误:', error);
  }, [error]);

  return (
    <div className='px-4 sm:px-10 py-10'>
      <div className='max-w-xl mx-auto text-center'>
        <p className='text-lg font-semibold text-gray-800 dark:text-gray-200 mb-2'>
          筛选页出了点问题
        </p>
        <p className='text-sm text-gray-500 dark:text-gray-400 mb-4 break-all'>
          {error.message || '未知错误'}
          {error.digest ? `（${error.digest}）` : ''}
        </p>
        <button
          onClick={() => reset()}
          className='px-5 py-2 rounded-full bg-[#e50914] text-white text-sm font-medium hover:bg-[#c11119]'
        >
          重试
        </button>
      </div>
    </div>
  );
}
