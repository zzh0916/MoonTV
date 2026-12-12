'use client';

import { Search } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';

import { BackButton } from './BackButton';
import { useSite } from './SiteProvider';
import { UserMenu } from './UserMenu';

interface TopNavProps {
  activePath?: string;
}

const NAV_LINKS = [
  { label: '首页', href: '/' },
  { label: '电影', href: '/douban?type=movie' },
  { label: '剧集', href: '/douban?type=tv' },
  { label: '筛选', href: '/browse' },
  { label: '直播', href: '/live' },
  { label: '我的收藏', href: '/?tab=favorites' },
  { label: '历史', href: '/history' },
];

/**
 * Netflix 式顶部导航：透明渐变压在 Hero 上，滚动后变实底。
 * 滚动监听用捕获阶段，兼容页面内部滚动容器。
 */
export default function TopNav({ activePath = '/' }: TopNavProps) {
  const { siteName } = useSite();
  const pathname = usePathname();
  const [scrolled, setScrolled] = useState(false);
  const [search, setSearch] = useState('');

  useEffect(() => {
    setSearch(window.location.search);
    const onScroll = (e: Event) => {
      const target = e.target as HTMLElement | Document;
      const top =
        target instanceof Document
          ? window.scrollY
          : (target as HTMLElement).scrollTop || 0;
      setScrolled(top > 10 || window.scrollY > 10);
    };
    const onPop = () => setSearch(window.location.search);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('popstate', onPop);
    };
  }, [pathname]);

  const isActive = (href: string) => {
    if (href === '/') return pathname === '/' && !search.includes('tab=');
    if (href === '/?tab=favorites')
      return pathname === '/' && search.includes('tab=favorites');
    if (href.startsWith('/douban'))
      return pathname === '/douban' && search.includes(href.split('?')[1]);
    return pathname === href || activePath === href;
  };

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 transition-colors duration-500 ${
        scrolled
          ? 'bg-[#141414]'
          : 'bg-gradient-to-b from-black/70 via-black/30 to-transparent'
      }`}
    >
      <div className='flex h-14 md:h-16 items-center gap-4 md:gap-10 px-[4%]'>
        {activePath === '/play' && (
          <div className='shrink-0'>
            <BackButton />
          </div>
        )}
        <Link
          href='/'
          className='flex shrink-0 select-none items-center gap-2 text-2xl md:text-[28px] font-black tracking-tight text-[#e50914] hover:opacity-90 transition-opacity'
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src='/brand/logo.png' alt='' className='h-8 w-8 rounded-lg md:h-9 md:w-9' />
          {siteName}
        </Link>

        <nav className='hidden lg:flex items-center gap-5 text-sm'>
          {NAV_LINKS.map((link) => (
            <Link
              key={link.label}
              href={link.href}
              onClick={() =>
                setSearch(link.href.includes('?') ? `?${link.href.split('?')[1]}` : '')
              }
              className={`transition-colors duration-300 ${
                isActive(link.href)
                  ? 'font-semibold text-white'
                  : 'text-gray-200 hover:text-gray-400'
              }`}
            >
              {link.label}
            </Link>
          ))}
        </nav>

        <div className='ml-auto flex items-center gap-1 md:gap-3'>
          <Link
            href='/search'
            aria-label='搜索'
            className='flex h-10 w-10 items-center justify-center rounded-full text-white transition-colors hover:bg-white/10'
          >
            <Search className='h-5 w-5 md:h-6 md:w-6' />
          </Link>
          <UserMenu />
        </div>
      </div>
    </header>
  );
}
