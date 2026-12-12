/* eslint-disable @typescript-eslint/no-explicit-any */

'use client';

import { Heart, Home, Search, SlidersHorizontal, Tv } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';

interface MobileBottomNavProps {
  /**
   * 主动指定当前激活的路径。当未提供时，自动使用 usePathname() 获取的路径。
   */
  activePath?: string;
}

const MobileBottomNav = ({ activePath }: MobileBottomNavProps) => {
  const pathname = usePathname();

  // 当前激活路径：优先使用传入的 activePath，否则回退到浏览器地址
  const currentActive = activePath ?? pathname;

  // 导航：首页/搜索/直播/筛选/收藏（历史在顶部导航与继续观看里）
  const [navItems] = useState([
    { icon: Home, label: '首页', href: '/' },
    { icon: Search, label: '搜索', href: '/search' },
    { icon: Tv, label: '直播', href: '/live' },
    {
      icon: SlidersHorizontal,
      label: '筛选',
      href: '/browse',
    },
    {
      icon: Heart,
      label: '收藏',
      href: '/?tab=favorites',
    },
  ]);

  const [search, setSearch] = useState('');
  useEffect(() => {
    setSearch(window.location.search);
    const onPop = () => setSearch(window.location.search);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [pathname]);

  const isActive = (href: string) => {
    if (href === '/?tab=favorites') {
      return currentActive === '/' && search.includes('tab=favorites');
    }
    if (href === '/') {
      return currentActive === '/' && !search.includes('tab=favorites');
    }
    return currentActive === href;
  };

  return (
    <nav
      className='md:hidden fixed left-0 right-0 z-[600] bg-[#141414]/95 backdrop-blur-xl border-t border-white/10 overflow-hidden'
      style={{
        /* 紧贴视口底部，同时在内部留出安全区高度 */
        bottom: 0,
        paddingBottom: 'env(safe-area-inset-bottom)',
        minHeight: 'calc(3.5rem + env(safe-area-inset-bottom))',
      }}
    >
      <ul className='flex items-center overflow-x-auto scrollbar-hide'>
        {navItems.map((item) => {
          const active = isActive(item.href);
          return (
            <li
              key={item.href}
              className='flex-shrink-0'
              style={{ width: '20vw', minWidth: '20vw' }}
            >
              <Link
                href={item.href}
                onClick={() =>
                  setSearch(item.href.includes('?') ? `?${item.href.split('?')[1]}` : '')
                }
                className='flex flex-col items-center justify-center w-full h-14 gap-1 text-xs'
              >
                <item.icon
                  className={`h-6 w-6 ${
                    active ? 'text-white' : 'text-gray-400'
                  }`}
                />
                <span
                  className={
                    active ? 'text-white font-medium' : 'text-gray-400'
                  }
                >
                  {item.label}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
};

export default MobileBottomNav;
