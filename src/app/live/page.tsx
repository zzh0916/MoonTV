/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/exhaustive-deps */

'use client';

import Artplayer from 'artplayer';
import Hls from 'hls.js';
import { Search, Star, Tv } from 'lucide-react';
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import PageLayout from '@/components/PageLayout';

interface LiveChannel {
  name: string;
  logo: string;
  urls: string[];
  playable?: boolean;
  probeMs?: number;
}

interface LiveGroup {
  name: string;
  channels: LiveChannel[];
}

const FAV_KEY = 'moontv_live_favs';
const LAST_KEY = 'moontv_live_last';

const WORKING_KEY = 'moontv_live_working';

function playCandidates(urls: string[], channelName: string): string[] {
  const out: string[] = [];
  for (const u of urls) {
    if (u.startsWith('https://')) {
      out.push(u);
      out.push(`/api/iptv-proxy?u=${encodeURIComponent(u)}`);
    } else {
      out.push(`/api/iptv-proxy?u=${encodeURIComponent(u)}`);
    }
  }
  // 上次播通的线路排最前，下次秒开
  try {
    const working = JSON.parse(
      localStorage.getItem(WORKING_KEY) || '{}'
    ) as Record<string, string>;
    const good = working[channelName];
    if (good && out.includes(good)) {
      return [good, ...out.filter((u) => u !== good)];
    }
  } catch {
    /* ignore */
  }
  return out;
}

function rememberWorking(channelName: string, url: string) {
  try {
    const working = JSON.parse(
      localStorage.getItem(WORKING_KEY) || '{}'
    ) as Record<string, string>;
    working[channelName] = url;
    localStorage.setItem(WORKING_KEY, JSON.stringify(working));
  } catch {
    /* ignore */
  }
}

export default function LivePage() {
  return (
    <Suspense>
      <LiveContent />
    </Suspense>
  );
}

function LiveContent() {
  const [groups, setGroups] = useState<LiveGroup[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [activeGroup, setActiveGroup] = useState('央视');
  const [query, setQuery] = useState('');
  const [current, setCurrent] = useState<LiveChannel | null>(null);
  const [channelError, setChannelError] = useState('');
  const [switching, setSwitching] = useState(false);
  const [favs, setFavs] = useState<string[]>([]);
  const [failed, setFailed] = useState<Set<string>>(new Set());

  const artRef = useRef<HTMLDivElement>(null);
  const artPlayerRef = useRef<any>(null);
  const candidatesRef = useRef<string[]>([]);
  const candidateIdxRef = useRef(0);
  const currentRef = useRef<LiveChannel | null>(null);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const candidateStartRef = useRef(0);
  const selectSeqRef = useRef(0);
  const playingRef = useRef(false);

  // ---------- 频道数据 ----------
  const loadChannels = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const resp = await fetch('/api/iptv');
      const data = (await resp.json()) as {
        groups?: LiveGroup[];
        total?: number;
      };
      if (!data.groups || data.groups.length === 0) {
        setLoadError(true);
        return;
      }
      setGroups(data.groups);
      setTotal(data.total || 0);
      // 恢复上次观看的频道
      try {
        const last = localStorage.getItem(LAST_KEY);
        if (last) {
          for (const g of data.groups) {
            const ch = g.channels.find((c) => c.name === last);
            if (ch) {
              setActiveGroup(g.name);
              selectChannel(ch);
              break;
            }
          }
        }
      } catch {
        /* ignore */
      }
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadChannels();
    try {
      const raw = localStorage.getItem(FAV_KEY);
      if (raw) setFavs(JSON.parse(raw));
    } catch {
      /* ignore */
    }
    return () => {
      if (watchdogRef.current) clearTimeout(watchdogRef.current);
      if (artPlayerRef.current) {
        try {
          artPlayerRef.current.destroy();
        } catch {
          /* ignore */
        }
        artPlayerRef.current = null;
      }
    };
  }, [loadChannels]);

  // ---------- 播放 ----------
  const tryCandidate = useCallback((idx: number) => {
    const candidates = candidatesRef.current;
    if (idx >= candidates.length) {
      const ch = currentRef.current;
      if (ch) {
        setFailed((prev) => new Set(prev).add(ch.name));
      }
      setChannelError('该频道暂时不可用，换个频道试试');
      setSwitching(false);
      return;
    }
    candidateIdxRef.current = idx;
    playingRef.current = false;
    candidateStartRef.current = Date.now();
    if (watchdogRef.current) clearTimeout(watchdogRef.current);
    watchdogRef.current = setTimeout(() => {
      if (!playingRef.current) tryCandidate(idx + 1);
    }, 12000);

    const url = candidates[idx];
    if (!artPlayerRef.current) {
      if (!artRef.current) return;
      artPlayerRef.current = new Artplayer({
        container: artRef.current,
        url,
        isLive: true,
        autoplay: true,
        pip: true,
        fullscreen: true,
        fullscreenWeb: true,
        setting: true,
        playbackRate: false,
        aspectRatio: false,
        theme: '#e50914',
        lang: 'zh-cn',
        hotkey: false,
        playsInline: true,
        airplay: true,
        moreVideoAttr: { crossOrigin: 'anonymous' },
        customType: {
          m3u8: function (video: HTMLVideoElement, u: string) {
            if ((video as any).hls) (video as any).hls.destroy();
            const hls = new Hls({
              maxBufferLength: 30,
              liveSyncDurationCount: 3,
              enableWorker: true,
              manifestLoadingTimeOut: 8000,
              levelLoadingTimeOut: 8000,
              fragLoadingTimeOut: 20000,
              manifestLoadingMaxRetry: 1,
              levelLoadingMaxRetry: 1,
              fragLoadingMaxRetry: 4,
            });
            (video as any).hls = hls;
            hls.loadSource(u);
            hls.attachMedia(video);
            const onProgress = () => {
              // 有加载进度就续命（慢线路起播可能要十几秒），单线路总上限 45 秒
              if (playingRef.current) return;
              if (Date.now() - candidateStartRef.current > 45000) return;
              if (watchdogRef.current) clearTimeout(watchdogRef.current);
              watchdogRef.current = setTimeout(() => {
                if (!playingRef.current) {
                  tryCandidate(candidateIdxRef.current + 1);
                }
              }, 10000);
            };
            hls.on(Hls.Events.MANIFEST_PARSED, onProgress);
            hls.on(Hls.Events.FRAG_LOADED, onProgress);
            let networkRetries = 0;
            hls.on(Hls.Events.ERROR, (_e: any, data: any) => {
              if (!data.fatal) return;
              if (
                data.type === Hls.ErrorTypes.NETWORK_ERROR &&
                networkRetries < 1
              ) {
                networkRetries += 1;
                hls.startLoad();
                return;
              }
              tryCandidate(candidateIdxRef.current + 1);
            });
          },
        },
      });
      artPlayerRef.current.on('video:playing', () => {
        playingRef.current = true;
        setSwitching(false);
        setChannelError('');
        if (watchdogRef.current) clearTimeout(watchdogRef.current);
        const ch = currentRef.current;
        const good = candidatesRef.current[candidateIdxRef.current];
        if (ch && good) rememberWorking(ch.name, good);
        if (ch) {
          setFailed((prev) => {
            if (!prev.has(ch.name)) return prev;
            const next = new Set(prev);
            next.delete(ch.name);
            return next;
          });
        }
      });
    } else {
      artPlayerRef.current.switchUrl(url);
    }
  }, []);

  const selectChannel = useCallback(
    async (ch: LiveChannel) => {
      setCurrent(ch);
      currentRef.current = ch;
      setSwitching(true);
      setChannelError('');
      try {
        localStorage.setItem(LAST_KEY, ch.name);
      } catch {
        /* ignore */
      }
      // 播放器吸顶常驻，选台不滚页面，方便接着挑附近频道
      const seq = ++selectSeqRef.current;
      // 先并行预检各线路，把能播的排最前，避免逐条试错
      let ordered = playCandidates(ch.urls, ch.name);
      try {
        const resp = await fetch('/api/iptv-probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ urls: ch.urls }),
        });
        const data = (await resp.json()) as {
          results?: { url: string; ok: boolean; cors: boolean }[];
        };
        if (seq !== selectSeqRef.current) return; // 已切到别的频道
        if (data.results && data.results.length > 0) {
          const byUrl = new Map(data.results.map((r) => [r.url, r]));
          const scored = ch.urls.map((u) => {
            const r = byUrl.get(u);
            const direct =
              u.startsWith('https://') && r?.ok && r?.cors
                ? u
                : null;
            const proxied = r?.ok
              ? `/api/iptv-proxy?u=${encodeURIComponent(u)}`
              : null;
            return { u, direct, proxied, ok: !!r?.ok };
          });
          const front: string[] = [];
          for (const item of scored) if (item.direct) front.push(item.direct);
          for (const item of scored) {
            if (item.proxied && !front.includes(item.proxied)) {
              front.push(item.proxied);
            }
          }
          ordered = [
            ...front,
            ...ordered.filter((c) => !front.includes(c)),
          ];
        }
      } catch {
        /* 预检失败就按原顺序试 */
      }
      if (seq !== selectSeqRef.current) return;
      candidatesRef.current = ordered;
      tryCandidate(0);
    },
    [tryCandidate]
  );

  const toggleFav = (name: string) => {
    setFavs((prev) => {
      const next = prev.includes(name)
        ? prev.filter((n) => n !== name)
        : [...prev, name];
      try {
        localStorage.setItem(FAV_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  // ---------- 展示数据 ----------
  const favChannels = useMemo(() => {
    if (favs.length === 0) return [];
    const all = groups.flatMap((g) => g.channels);
    return favs
      .map((name) => all.find((c) => c.name === name))
      .filter(Boolean) as LiveChannel[];
  }, [favs, groups]);

  const [onlyPlayable, setOnlyPlayable] = useState<boolean>(() => {
    try {
      return localStorage.getItem('moontv_live_only_playable') === '1';
    } catch {
      return false;
    }
  });
  const toggleOnlyPlayable = () => {
    setOnlyPlayable((prev) => {
      try {
        localStorage.setItem('moontv_live_only_playable', prev ? '0' : '1');
      } catch {
        /* ignore */
      }
      return !prev;
    });
  };

  const displayGroups = useMemo(() => {
    let base = favChannels.length
      ? [{ name: '收藏', channels: favChannels }, ...groups]
      : groups;
    if (onlyPlayable) {
      base = base
        .map((g) => ({
          ...g,
          channels: g.channels.filter((c) => c.playable),
        }))
        .filter((g) => g.channels.length > 0);
    }
    if (!query.trim()) return base;
    const q = query.trim().toLowerCase();
    return base
      .map((g) => ({
        ...g,
        channels: g.channels.filter((c) =>
          c.name.toLowerCase().includes(q)
        ),
      }))
      .filter((g) => g.channels.length > 0);
  }, [groups, favChannels, query, onlyPlayable]);

  const activeChannels =
    displayGroups.find((g) => g.name === activeGroup)?.channels ||
    displayGroups[0]?.channels ||
    [];

  return (
    <PageLayout activePath='/live'>
      <div className='px-4 sm:px-10 py-4 sm:py-8 overflow-visible mb-10'>
        <div className='flex items-center gap-3 mb-4'>
          <Tv className='w-6 h-6 text-[#e50914]' />
          <h1 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
            电视直播
          </h1>
          {total > 0 && (
            <span className='text-sm text-gray-400'>共 {total} 个频道</span>
          )}
          <button
            onClick={toggleOnlyPlayable}
            className={`ml-auto shrink-0 h-9 px-3 rounded-full text-sm border transition-colors ${
              onlyPlayable
                ? 'bg-[#e50914] text-white border-[#e50914]'
                : 'text-gray-400 border-gray-700 hover:text-gray-200'
            }`}
          >
            只看可播
          </button>
          <div className='relative w-36 sm:w-64'>
            <Search className='absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400' />
            <input
              type='text'
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder='搜索频道...'
              className='w-full h-9 rounded-full bg-gray-50/80 py-2 pl-9 pr-3 text-sm text-gray-700 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-white/40 border border-gray-200/50 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-700'
            />
          </div>
        </div>

        <div className='lg:flex lg:items-start lg:gap-6'>
        {/* 播放器：吸顶常驻，选台时不用滑回顶部 */}
        <div className='sticky top-14 lg:top-20 z-20 bg-[#141414] pb-2 lg:flex-1 lg:min-w-0'>
          <div className='relative w-full aspect-video bg-black rounded-lg overflow-hidden'>
            <div ref={artRef} className='w-full h-full' />
            {switching && current && (
              <div className='absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black/60 text-gray-200 pointer-events-none'>
                <div className='animate-spin rounded-full h-10 w-10 border-b-2 border-[#e50914]'></div>
                <p className='text-sm'>正在切换到 {current.name}…</p>
              </div>
            )}
            {!current && !loading && (
              <div className='absolute inset-0 flex flex-col items-center justify-center text-gray-400 gap-2 pointer-events-none'>
                <Tv className='w-10 h-10' />
                <p className='text-sm'>点下方频道开始看电视</p>
              </div>
            )}
          </div>
          <div className='flex items-center gap-2 mt-2 min-h-[28px]'>
            {current && (
              <>
                <span className='font-medium text-gray-800 dark:text-gray-200'>
                  {current.name}
                </span>
                <span className='text-xs text-gray-400'>
                  {current.urls.length} 条线路 · 失败自动切换
                </span>
                <button
                  onClick={() => toggleFav(current.name)}
                  className='ml-auto flex items-center gap-1 text-sm text-gray-500 hover:text-yellow-500'
                >
                  <Star
                    className={`w-4 h-4 ${
                      favs.includes(current.name)
                        ? 'fill-yellow-400 text-yellow-400'
                        : ''
                    }`}
                  />
                  {favs.includes(current.name) ? '已收藏' : '收藏'}
                </button>
              </>
            )}
            {channelError && (
              <span className='text-sm text-red-500'>{channelError}</span>
            )}
          </div>
        </div>

        {/* 分组与频道 */}
        <div className='lg:w-[400px] lg:shrink-0'>
        {loading ? (
          <div className='flex justify-center items-center h-40'>
            <div className='animate-spin rounded-full h-8 w-8 border-b-2 border-[#e50914]'></div>
          </div>
        ) : loadError ? (
          <div className='text-center py-16 text-gray-500 dark:text-gray-400'>
            <p className='mb-3'>频道列表加载失败</p>
            <button
              onClick={loadChannels}
              className='px-4 py-2 rounded-full bg-[#e50914] text-white text-sm'
            >
              重试
            </button>
          </div>
        ) : (
          <>
            <div className='sticky top-[calc(56.25vw+4.9rem)] lg:top-20 z-10 flex gap-2 overflow-x-auto scrollbar-hide bg-[#141414] py-3 -mx-1 px-1 [mask-image:linear-gradient(to_right,black_92%,transparent)]'>
              {displayGroups.map((g) => (
                <button
                  key={g.name}
                  onClick={() => setActiveGroup(g.name)}
                  className={`shrink-0 px-3 py-1.5 rounded-full text-sm transition-colors ${
                    (displayGroups.find((x) => x.name === activeGroup)
                      ? activeGroup
                      : displayGroups[0]?.name) === g.name
                      ? 'bg-white text-black font-medium'
                      : 'bg-gray-100 text-gray-600 hover:text-white dark:bg-gray-800 dark:text-gray-300'
                  }`}
                >
                  {g.name} · {g.channels.length}
                </button>
              ))}
            </div>
            {activeChannels.length === 0 ? (
              <p className='text-center py-12 text-gray-400 text-sm'>
                没有匹配的频道
              </p>
            ) : (
              <div className='grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-3 xl:grid-cols-4 gap-3'>
                {activeChannels.map((ch) => {
                  const isCurrent = current?.name === ch.name;
                  const isFailed = failed.has(ch.name);
                  return (
                    <button
                      key={ch.name}
                      onClick={() => selectChannel(ch)}
                      className={`relative flex h-[116px] flex-col items-center gap-2 p-3 rounded-lg border bg-white/[0.03] transition-colors ${
                        isCurrent
                          ? 'border-white bg-white/10'
                          : 'border-gray-200/60 dark:border-gray-700/60 hover:border-white/40'
                      } ${isFailed ? 'opacity-50' : ''}`}
                    >
                      {ch.logo ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={ch.logo}
                          alt=''
                          loading='lazy'
                          className='w-12 h-12 shrink-0 rounded bg-white/10 object-contain p-1'
                          onError={(e) => {
                            (e.target as HTMLImageElement).style.display =
                              'none';
                          }}
                        />
                      ) : (
                        <span className='w-12 h-12 flex items-center justify-center rounded-full bg-white/10 text-gray-300 font-bold'>
                          {ch.name.slice(0, 1)}
                        </span>
                      )}
                      <span className='flex min-h-[2rem] items-start justify-center text-xs text-center text-gray-300 leading-tight line-clamp-2'>
                        {ch.name}
                      </span>
                      {isFailed && (
                        <span className='absolute top-1 right-1 text-[10px] px-1 rounded bg-red-500/15 text-red-500'>
                          不可用
                        </span>
                      )}
                      {isCurrent && !isFailed && (
                        <span className='absolute top-1 right-1 text-[10px] px-1 rounded bg-[#e50914] text-white'>
                          播放中
                        </span>
                      )}
                      {!isCurrent && !isFailed && ch.playable && (
                        <span className='absolute top-1 right-1 text-[10px] px-1 rounded bg-green-500/15 text-green-600 dark:text-green-400'>
                          可播
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            <p className='mt-6 text-xs text-gray-400'>
              频道来自 GitHub 公开播放列表（iptv-org 等），部分频道可能因地区或源站问题不可用，系统会自动尝试备用线路。频道列表每 6 小时自动更新。
            </p>
          </>
        )}
        </div>
        </div>
      </div>
    </PageLayout>
  );
}
