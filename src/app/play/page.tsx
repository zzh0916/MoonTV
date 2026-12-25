/* eslint-disable @typescript-eslint/ban-ts-comment, @typescript-eslint/no-explicit-any, react-hooks/exhaustive-deps, no-console, @next/next/no-img-element */

'use client';

import Artplayer from 'artplayer';
import Hls from 'hls.js';
import { Heart } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';

import {
  deleteFavorite,
  deletePlayRecord,
  deleteSkipConfig,
  generateStorageKey,
  getAllPlayRecords,
  getSkipConfig,
  isFavorited,
  saveFavorite,
  savePlayRecord,
  saveSkipConfig,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { SearchResult } from '@/lib/types';
import {
  getCachedSpeed,
  getVideoResolutionFromM3u8,
  parseSpeedKbps,
  processImageUrl,
  adjustedScore,
  recordSourceFail,
  recordSourceSuccess,
  scoreVideoInfo,
  setCachedSpeed,
  VideoProbeInfo,
} from '@/lib/utils';

import EpisodeSelector from '@/components/EpisodeSelector';
import PageLayout from '@/components/PageLayout';

// 扩展 HTMLVideoElement 类型以支持 hls 属性
declare global {
  interface HTMLVideoElement {
    hls?: any;
  }
}

function PlayPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();

  // -----------------------------------------------------------------------------
  // 状态变量（State）
  // -----------------------------------------------------------------------------
  const [loading, setLoading] = useState(true);
  const [loadingStage, setLoadingStage] = useState<
    'searching' | 'preferring' | 'fetching' | 'ready'
  >('searching');
  const [loadingMessage, setLoadingMessage] = useState('正在搜索播放源...');
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<SearchResult | null>(null);

  // 收藏状态
  const [favorited, setFavorited] = useState(false);

  // 跳过片头片尾配置
  const [skipConfig, setSkipConfig] = useState<{
    enable: boolean;
    intro_time: number;
    outro_time: number;
  }>({
    enable: false,
    intro_time: 0,
    outro_time: 0,
  });
  const skipConfigRef = useRef(skipConfig);
  useEffect(() => {
    skipConfigRef.current = skipConfig;
  }, [
    skipConfig,
    skipConfig.enable,
    skipConfig.intro_time,
    skipConfig.outro_time,
  ]);

  // 跳过检查的时间间隔控制
  const lastSkipCheckRef = useRef(0);
  const preloadedForRef = useRef('');
  const lastPreloadCheckRef = useRef(0);

  // 去广告开关（从 localStorage 继承，默认 true）
  const [blockAdEnabled, setBlockAdEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const v = localStorage.getItem('enable_blockad');
      if (v !== null) return v === 'true';
    }
    return true;
  });
  const blockAdEnabledRef = useRef(blockAdEnabled);
  useEffect(() => {
    blockAdEnabledRef.current = blockAdEnabled;
  }, [blockAdEnabled]);

  // 视频基本信息
  const [videoTitle, setVideoTitle] = useState(searchParams.get('title') || '');
  const [videoYear, setVideoYear] = useState(searchParams.get('year') || '');
  const [videoCover, setVideoCover] = useState('');
  // 当前源和ID
  const [currentSource, setCurrentSource] = useState(
    searchParams.get('source') || ''
  );
  const [currentId, setCurrentId] = useState(searchParams.get('id') || '');

  // 搜索所需信息
  const [searchTitle] = useState(searchParams.get('stitle') || '');
  const [searchType] = useState(searchParams.get('stype') || '');

  // 是否需要优选
  const [needPrefer, setNeedPrefer] = useState(
    searchParams.get('prefer') === 'true'
  );
  const needPreferRef = useRef(needPrefer);
  useEffect(() => {
    needPreferRef.current = needPrefer;
  }, [needPrefer]);
  // 集数相关
  const [currentEpisodeIndex, setCurrentEpisodeIndex] = useState(0);

  const currentSourceRef = useRef(currentSource);
  const currentIdRef = useRef(currentId);
  const videoTitleRef = useRef(videoTitle);
  const videoYearRef = useRef(videoYear);
  const detailRef = useRef<SearchResult | null>(detail);
  const currentEpisodeIndexRef = useRef(currentEpisodeIndex);

  // 同步最新值到 refs
  useEffect(() => {
    currentSourceRef.current = currentSource;
    currentIdRef.current = currentId;
    detailRef.current = detail;
    currentEpisodeIndexRef.current = currentEpisodeIndex;
    videoTitleRef.current = videoTitle;
    videoYearRef.current = videoYear;
  }, [
    currentSource,
    currentId,
    detail,
    currentEpisodeIndex,
    videoTitle,
    videoYear,
  ]);

  // 视频播放地址
  const [videoUrl, setVideoUrl] = useState('');

  // 总集数
  const totalEpisodes = detail?.episodes?.length || 0;

  // 用于记录是否需要在播放器 ready 后跳转到指定进度
  const resumeTimeRef = useRef<number | null>(null);
  // 上次使用的音量，默认 0.7
  const lastVolumeRef = useRef<number>(0.7);
  // 上次使用的播放速率，默认 1.0
  const lastPlaybackRateRef = useRef<number>(1.0);
  // 所选播放源的实测速度（KB/s），供 HLS 初始码率估计
  const chosenSpeedKbpsRef = useRef<number>(0);

  // 换源相关状态
  const [availableSources, setAvailableSources] = useState<SearchResult[]>([]);
  const [sourceSearchLoading, setSourceSearchLoading] = useState(false);
  const [sourceSearchError, setSourceSearchError] = useState<string | null>(
    null
  );

  // 优选和测速开关
  const [optimizationEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('enableOptimization');
      if (saved !== null) {
        try {
          return JSON.parse(saved);
        } catch {
          /* ignore */
        }
      }
    }
    return true;
  });

  // 保存优选时的测速结果，避免EpisodeSelector重复测速
  const [precomputedVideoInfo, setPrecomputedVideoInfo] = useState<
    Map<
      string,
      { quality: string; loadSpeed: string; pingTime: number; hasError?: boolean }
    >
  >(new Map());
  // 自动换源兜底：记录已试过的源与致命错误次数
  const triedSourcesRef = useRef<Set<string>>(new Set());
  const fatalErrorCountRef = useRef(0);
  const availableSourcesRef = useRef<SearchResult[]>([]);
  const precomputedVideoInfoRef = useRef<Map<string, any>>(new Map());
  const handleSourceChangeRef = useRef<
    ((s: string, id: string, t: string) => Promise<void>) | null
  >(null);
  useEffect(() => {
    availableSourcesRef.current = availableSources;
  }, [availableSources]);
  useEffect(() => {
    precomputedVideoInfoRef.current = precomputedVideoInfo;
  }, [precomputedVideoInfo]);


  // 折叠状态（仅在 lg 及以上屏幕有效）
  const [isEpisodeSelectorCollapsed, setIsEpisodeSelectorCollapsed] =
    useState(false);

  // 换源加载状态
  const [isVideoLoading, setIsVideoLoading] = useState(true);
  const [videoLoadingStage, setVideoLoadingStage] = useState<
    'initing' | 'sourceChanging'
  >('initing');

  // 播放进度保存相关
  const saveIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const lastSaveTimeRef = useRef<number>(0);

  const artPlayerRef = useRef<any>(null);
  const artRef = useRef<HTMLDivElement | null>(null);

  // -----------------------------------------------------------------------------
  // 工具函数（Utils）
  // -----------------------------------------------------------------------------

  // 播放源优选：并发池测速 + 渐进更新 + 达标即播（后台继续测完）
  const preferBestSource = async (
    sources: SearchResult[]
  ): Promise<SearchResult> => {
    if (sources.length === 1) return sources[0];

    type TestResult = VideoProbeInfo;
    const results = new Map<string, { source: SearchResult; testResult: TestResult }>();
    const infoMap = new Map<string, TestResult>();

    const hostOf = (url: string) => {
      try {
        return new URL(url).hostname;
      } catch {
        return '';
      }
    };

    const publish = () => setPrecomputedVideoInfo(new Map(infoMap));

    const pickBest = (): SearchResult | null => {
      const ok = Array.from(results.values()).filter(
        (r) => !r.testResult.hasError
      );
      if (ok.length === 0) return null;
      const maxSpeed = Math.max(
        1,
        ...ok.map((r) => parseSpeedKbps(r.testResult.loadSpeed))
      );
      ok.sort(
        (a, b) =>
          adjustedScore(b.testResult, maxSpeed, b.source.source) -
          adjustedScore(a.testResult, maxSpeed, a.source.source)
      );
      return ok[0].source;
    };

    return new Promise<SearchResult>((resolve) => {
      let settled = false;
      const settle = (source: SearchResult) => {
        if (settled) return;
        settled = true;
        // 记录所选源的实测速度，供播放器设置初始码率估计
        const info = infoMap.get(`${source.source}-${source.id}`);
        if (info) {
          chosenSpeedKbpsRef.current = parseSpeedKbps(info.loadSpeed);
        }
        resolve(source);
      };

      // 先用主机缓存秒填结果
      sources.forEach((source) => {
        const url = source.episodes?.[1] || source.episodes?.[0];
        if (!url) return;
        const cached = getCachedSpeed(hostOf(url));
        if (cached) {
          const key = `${source.source}-${source.id}`;
          infoMap.set(key, cached);
          results.set(key, { source, testResult: cached });
        }
      });
      publish();

      // 缓存里已有达标源就直接播
      const cachedBest = pickBest();
      if (cachedBest) {
        const info = infoMap.get(
          `${cachedBest.source}-${cachedBest.id}`
        );
        if (
          info &&
          parseSpeedKbps(info.loadSpeed) >= 2560 &&
          info.pingTime > 0 &&
          info.pingTime <= 300
        ) {
          settle(cachedBest);
        }
      }

      // 3 秒内有可用结果就先播最优的，后台继续测完更新列表
      const deadline = setTimeout(() => {
        const best = pickBest();
        if (best) settle(best);
      }, 3000);

      const queue = [...sources];
      let active = 0;
      const CONCURRENCY = 8;

      const testOne = async (source: SearchResult) => {
        const key = `${source.source}-${source.id}`;
        try {
          if (!source.episodes || source.episodes.length === 0) return;
          const episodeUrl =
            source.episodes.length > 1
              ? source.episodes[1]
              : source.episodes[0];
          const testResult = await getVideoResolutionFromM3u8(episodeUrl);
          infoMap.set(key, testResult);
          results.set(key, { source, testResult });
          setCachedSpeed(hostOf(episodeUrl), testResult);
          publish();
          // 达标即播：速度够快、延迟低、清晰度达标
          if (
            !settled &&
            parseSpeedKbps(testResult.loadSpeed) >= 2560 &&
            testResult.pingTime > 0 &&
            testResult.pingTime <= 300 &&
            ['4K', '2K', '1080p', '720p'].includes(testResult.quality)
          ) {
            clearTimeout(deadline);
            settle(source);
          }
        } catch {
          infoMap.set(key, {
            quality: '错误',
            loadSpeed: '未知',
            pingTime: 0,
            hasError: true,
          });
          publish();
        }
      };

      const pump = () => {
        while (active < CONCURRENCY && queue.length > 0) {
          const source = queue.shift()!;
          active++;
          testOne(source).finally(() => {
            active--;
            if (queue.length === 0 && active === 0) {
              clearTimeout(deadline);
              const best = pickBest();
              settle(best || sources[0]);
            } else {
              pump();
            }
          });
        }
      };
      pump();
    });
  };

  // 更新视频地址
  const updateVideoUrl = (
    detailData: SearchResult | null,
    episodeIndex: number
  ) => {
    if (
      !detailData ||
      !detailData.episodes ||
      episodeIndex >= detailData.episodes.length
    ) {
      setVideoUrl('');
      return;
    }
    const newUrl = detailData?.episodes[episodeIndex] || '';
    if (newUrl !== videoUrl) {
      setVideoUrl(newUrl);
    }
  };

  const ensureVideoSource = (video: HTMLVideoElement | null, url: string) => {
    if (!video || !url) return;
    const sources = Array.from(video.getElementsByTagName('source'));
    const existed = sources.some((s) => s.src === url);
    if (!existed) {
      // 移除旧的 source，保持唯一
      sources.forEach((s) => s.remove());
      const sourceEl = document.createElement('source');
      sourceEl.src = url;
      video.appendChild(sourceEl);
    }

    // 始终允许远程播放（AirPlay / Cast）
    video.disableRemotePlayback = false;
    // 如果曾经有禁用属性，移除之
    if (video.hasAttribute('disableRemotePlayback')) {
      video.removeAttribute('disableRemotePlayback');
    }
  };

  // 去广告相关函数
  function filterAdsFromM3U8(m3u8Content: string, playlistUrl = ''): string {
    if (!m3u8Content || !m3u8Content.includes('#EXT-X-DISCONTINUITY')) {
      return m3u8Content;
    }
    const lines = m3u8Content.split('\n');

    // 按 DISCONTINUITY 切块（块首保留标记行下标）
    interface Block {
      start: number; // 块在 lines 中的起始下标（含 DISCONTINUITY 行，首块为 0）
      end: number; // 结束下标（不含）
      duration: number;
      segCount: number;
      prefix: string;
      firstSeg: string;
    }
    const segPrefix = (seg: string): string => {
      try {
        const url = new URL(seg, playlistUrl || 'https://placeholder.local/');
        const dir = url.pathname.split('/').slice(0, -1).join('/');
        return `${url.origin}${dir}`;
      } catch {
        return seg.split('/').slice(0, -1).join('/');
      }
    };

    const blocks: Block[] = [];
    let current: Block = {
      start: 0,
      end: lines.length,
      duration: 0,
      segCount: 0,
      prefix: '',
      firstSeg: '',
    };
    const prefixDurations = new Map<string, number>();
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (line === '#EXT-X-DISCONTINUITY') {
        current.end = i;
        blocks.push(current);
        current = {
          start: i,
          end: lines.length,
          duration: 0,
          segCount: 0,
          prefix: '',
          firstSeg: '',
        };
        continue;
      }
      if (line.startsWith('#EXTINF:')) {
        current.duration += parseFloat(line.slice(8)) || 0;
      } else if (line && !line.startsWith('#')) {
        current.segCount++;
        if (!current.firstSeg) {
          current.firstSeg = line;
          current.prefix = segPrefix(line);
        }
      }
    }
    blocks.push(current);
    if (blocks.length <= 1) return m3u8Content;

    for (const block of blocks) {
      if (block.prefix) {
        prefixDurations.set(
          block.prefix,
          (prefixDurations.get(block.prefix) || 0) + block.duration
        );
      }
    }
    let mainPrefix = '';
    let mainDuration = -1;
    prefixDurations.forEach((dur, prefix) => {
      if (dur > mainDuration) {
        mainDuration = dur;
        mainPrefix = prefix;
      }
    });
    if (!mainPrefix) return m3u8Content;

    // 广告块判定：路径与正片不同、时长短（<=90s）、分片少（<=40）
    // 或与另一块首分片相同（同一广告重复插入）
    const seenFirstSegs = new Map<string, number>();
    const adBlocks = new Set<Block>();
    for (const block of blocks) {
      if (block.segCount === 0) continue;
      const repeated =
        block.firstSeg !== '' &&
        (seenFirstSegs.get(block.firstSeg) || 0) > 0 &&
        block.prefix !== mainPrefix;
      seenFirstSegs.set(
        block.firstSeg,
        (seenFirstSegs.get(block.firstSeg) || 0) + 1
      );
      if (
        block.prefix !== mainPrefix &&
        block.duration <= 90 &&
        block.segCount <= 40
      ) {
        adBlocks.add(block);
      } else if (repeated && block.duration <= 90) {
        adBlocks.add(block);
      }
    }
    if (adBlocks.size === 0) return m3u8Content;

    // 删除广告块的分片相关行，保留 DISCONTINUITY 标记维持时间戳连续性
    const dropLines = new Set<number>();
    adBlocks.forEach((block) => {
      for (let i = block.start; i < block.end; i++) {
        const line = lines[i].trim();
        if (line === '#EXT-X-DISCONTINUITY') continue;
        if (
          line.startsWith('#EXTINF') ||
          line.startsWith('#EXT-X-KEY') ||
          line.startsWith('#EXT-X-MAP') ||
          line.startsWith('#EXT-X-BYTERANGE') ||
          (line && !line.startsWith('#'))
        ) {
          dropLines.add(i);
        }
      }
    });
    return lines.filter((_, i) => !dropLines.has(i)).join('\n');
  }

  // 跳过片头片尾配置相关函数
  const handleSkipConfigChange = async (newConfig: {
    enable: boolean;
    intro_time: number;
    outro_time: number;
  }) => {
    if (!currentSourceRef.current || !currentIdRef.current) return;

    try {
      setSkipConfig(newConfig);
      if (!newConfig.enable && !newConfig.intro_time && !newConfig.outro_time) {
        await deleteSkipConfig(currentSourceRef.current, currentIdRef.current);
        artPlayerRef.current.setting.update({
          name: '跳过片头片尾',
          html: '跳过片头片尾',
          switch: skipConfigRef.current.enable,
          onSwitch: function (item: any) {
            const newConfig = {
              ...skipConfigRef.current,
              enable: !item.switch,
            };
            handleSkipConfigChange(newConfig);
            return !item.switch;
          },
        });
        artPlayerRef.current.setting.update({
          name: '设置片头',
          html: '设置片头',
          icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="12" r="2" fill="#ffffff"/><path d="M9 12L17 12" stroke="#ffffff" stroke-width="2"/><path d="M17 6L17 18" stroke="#ffffff" stroke-width="2"/></svg>',
          tooltip:
            skipConfigRef.current.intro_time === 0
              ? '设置片头时间'
              : `${formatTime(skipConfigRef.current.intro_time)}`,
          onClick: function () {
            const currentTime = artPlayerRef.current?.currentTime || 0;
            if (currentTime > 0) {
              const newConfig = {
                ...skipConfigRef.current,
                intro_time: currentTime,
              };
              handleSkipConfigChange(newConfig);
              return `${formatTime(currentTime)}`;
            }
          },
        });
        artPlayerRef.current.setting.update({
          name: '设置片尾',
          html: '设置片尾',
          icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M7 6L7 18" stroke="#ffffff" stroke-width="2"/><path d="M7 12L15 12" stroke="#ffffff" stroke-width="2"/><circle cx="19" cy="12" r="2" fill="#ffffff"/></svg>',
          tooltip:
            skipConfigRef.current.outro_time >= 0
              ? '设置片尾时间'
              : `-${formatTime(-skipConfigRef.current.outro_time)}`,
          onClick: function () {
            const outroTime =
              -(
                artPlayerRef.current?.duration -
                artPlayerRef.current?.currentTime
              ) || 0;
            if (outroTime < 0) {
              const newConfig = {
                ...skipConfigRef.current,
                outro_time: outroTime,
              };
              handleSkipConfigChange(newConfig);
              return `-${formatTime(-outroTime)}`;
            }
          },
        });
      } else {
        await saveSkipConfig(
          currentSourceRef.current,
          currentIdRef.current,
          newConfig
        );
      }
      console.log('跳过片头片尾配置已保存:', newConfig);
    } catch (err) {
      console.error('保存跳过片头片尾配置失败:', err);
    }
  };

  const formatTime = (seconds: number): string => {
    if (seconds === 0) return '00:00';

    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainingSeconds = Math.round(seconds % 60);

    if (hours === 0) {
      // 不到一小时，格式为 00:00
      return `${minutes.toString().padStart(2, '0')}:${remainingSeconds
        .toString()
        .padStart(2, '0')}`;
    } else {
      // 超过一小时，格式为 00:00:00
      return `${hours.toString().padStart(2, '0')}:${minutes
        .toString()
        .padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}`;
    }
  };

  class CustomHlsJsLoader extends Hls.DefaultConfig.loader {
    constructor(config: any) {
      super(config);
      const load = this.load.bind(this);
      this.load = function (context: any, config: any, callbacks: any) {
        // 拦截manifest和level请求
        if (
          (context as any).type === 'manifest' ||
          (context as any).type === 'level'
        ) {
          const onSuccess = callbacks.onSuccess;
          callbacks.onSuccess = function (
            response: any,
            stats: any,
            context: any
          ) {
            // 如果是m3u8文件，处理内容以移除广告分段
            if (response.data && typeof response.data === 'string') {
              // 过滤掉广告段 - 实现更精确的广告过滤逻辑
              response.data = filterAdsFromM3U8(response.data, context.url);
            }
            return onSuccess(response, stats, context, null);
          };
        }
        // 执行原始load方法
        load(context, config, callbacks);
      };
    }
  }

  // 当集数索引变化时自动更新视频地址
  useEffect(() => {
    updateVideoUrl(detail, currentEpisodeIndex);
  }, [detail, currentEpisodeIndex]);

  // 进入页面时直接获取全部源信息
  useEffect(() => {
    const fetchSourceDetail = async (
      source: string,
      id: string
    ): Promise<SearchResult[]> => {
      try {
        const detailResponse = await fetch(
          `/api/detail?source=${source}&id=${id}`
        );
        if (!detailResponse.ok) {
          throw new Error('获取视频详情失败');
        }
        const detailData = (await detailResponse.json()) as SearchResult;
        setAvailableSources([detailData]);
        return [detailData];
      } catch (err) {
        console.error('获取视频详情失败:', err);
        return [];
      } finally {
        setSourceSearchLoading(false);
      }
    };
    const fetchSourcesData = async (query: string): Promise<SearchResult[]> => {
      // 根据搜索词获取全部源信息
      try {
        const response = await fetch(
          `/api/search?q=${encodeURIComponent(query.trim())}&v=2`
        );
        if (!response.ok) {
          throw new Error('搜索失败');
        }
        const data = await response.json();

        // 处理搜索结果，根据规则过滤
        const results = data.results.filter(
          (result: SearchResult) =>
            result.title.replaceAll(' ', '').toLowerCase() ===
              videoTitleRef.current.replaceAll(' ', '').toLowerCase() &&
            (videoYearRef.current
              ? result.year.toLowerCase() === videoYearRef.current.toLowerCase()
              : true) &&
            (searchType
              ? (searchType === 'tv' && result.episodes.length > 1) ||
                (searchType === 'movie' && result.episodes.length === 1)
              : true)
        );
        setAvailableSources(results);
        return results;
      } catch (err) {
        setSourceSearchError(err instanceof Error ? err.message : '搜索失败');
        setAvailableSources([]);
        return [];
      } finally {
        setSourceSearchLoading(false);
      }
    };

    const initAll = async () => {
      if (!currentSource && !currentId && !videoTitle && !searchTitle) {
        setError('缺少必要参数');
        setLoading(false);
        return;
      }
      setLoading(true);
      setLoadingStage(currentSource && currentId ? 'fetching' : 'searching');
      setLoadingMessage(
        currentSource && currentId
          ? '🎬 正在获取视频详情...'
          : '🔍 正在搜索播放源...'
      );

      let sourcesInfo = await fetchSourcesData(searchTitle || videoTitle);
      if (
        currentSource &&
        currentId &&
        !sourcesInfo.some(
          (source) => source.source === currentSource && source.id === currentId
        )
      ) {
        sourcesInfo = await fetchSourceDetail(currentSource, currentId);
      }
      if (sourcesInfo.length === 0) {
        setError('未找到匹配结果');
        setLoading(false);
        return;
      }

      let detailData: SearchResult = sourcesInfo[0];
      // 指定源和id且无需优选
      if (currentSource && currentId && !needPreferRef.current) {
        const target = sourcesInfo.find(
          (source) => source.source === currentSource && source.id === currentId
        );
        if (target) {
          detailData = target;
        } else {
          setError('未找到匹配结果');
          setLoading(false);
          return;
        }
      }

      // 未指定源和 id 或需要优选，且开启优选开关
      if (
        (!currentSource || !currentId || needPreferRef.current) &&
        optimizationEnabled
      ) {
        setLoadingStage('preferring');
        setLoadingMessage('⚡ 正在优选最佳播放源...');

        detailData = await preferBestSource(sourcesInfo);
      }

      console.log(detailData.source, detailData.id);

      setNeedPrefer(false);
      setCurrentSource(detailData.source);
      setCurrentId(detailData.id);
      setVideoYear(detailData.year);
      setVideoTitle(detailData.title || videoTitleRef.current);
      setVideoCover(detailData.poster);
      setDetail(detailData);
      if (currentEpisodeIndex >= detailData.episodes.length) {
        setCurrentEpisodeIndex(0);
      }

      // 规范URL参数
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.set('source', detailData.source);
      newUrl.searchParams.set('id', detailData.id);
      newUrl.searchParams.set('year', detailData.year);
      newUrl.searchParams.set('title', detailData.title);
      newUrl.searchParams.delete('prefer');
      window.history.replaceState({}, '', newUrl.toString());

      setLoadingStage('ready');
      setLoadingMessage('✨ 准备就绪，即将开始播放...');

      // 短暂延迟让用户看到完成状态
      setTimeout(() => {
        setLoading(false);
      }, 1000);
    };

    initAll();
  }, []);

  // 播放记录处理
  useEffect(() => {
    // 仅在初次挂载时检查播放记录
    const initFromHistory = async () => {
      if (!currentSource || !currentId) return;

      try {
        const allRecords = await getAllPlayRecords();
        const key = generateStorageKey(currentSource, currentId);
        const record = allRecords[key];

        if (record) {
          const targetIndex = record.index - 1;
          const targetTime = record.play_time;

          // 更新当前选集索引
          if (targetIndex !== currentEpisodeIndex) {
            setCurrentEpisodeIndex(targetIndex);
          }

          // 保存待恢复的播放进度，待播放器就绪后跳转
          resumeTimeRef.current = targetTime;
        }
      } catch (err) {
        console.error('读取播放记录失败:', err);
      }
    };

    initFromHistory();
  }, []);

  // 跳过片头片尾配置处理
  useEffect(() => {
    // 仅在初次挂载时检查跳过片头片尾配置
    const initSkipConfig = async () => {
      if (!currentSource || !currentId) return;

      try {
        const config = await getSkipConfig(currentSource, currentId);
        if (config) {
          setSkipConfig(config);
        }
      } catch (err) {
        console.error('读取跳过片头片尾配置失败:', err);
      }
    };

    initSkipConfig();
  }, []);

  // 处理换源
  const handleSourceChange = async (
    newSource: string,
    newId: string,
    newTitle: string
  ) => {
    try {
      // 显示换源加载状态
      setVideoLoadingStage('sourceChanging');
      setIsVideoLoading(true);

      // 记录当前播放进度（仅在同一集数切换时恢复）
      const currentPlayTime = artPlayerRef.current?.currentTime || 0;
      console.log('换源前当前播放时间:', currentPlayTime);

      // 清除前一个历史记录
      if (currentSourceRef.current && currentIdRef.current) {
        try {
          await deletePlayRecord(
            currentSourceRef.current,
            currentIdRef.current
          );
          console.log('已清除前一个播放记录');
        } catch (err) {
          console.error('清除播放记录失败:', err);
        }
      }

      // 清除并设置下一个跳过片头片尾配置
      if (currentSourceRef.current && currentIdRef.current) {
        try {
          await deleteSkipConfig(
            currentSourceRef.current,
            currentIdRef.current
          );
          await saveSkipConfig(newSource, newId, skipConfigRef.current);
        } catch (err) {
          console.error('清除跳过片头片尾配置失败:', err);
        }
      }

      const newDetail = availableSources.find(
        (source) => source.source === newSource && source.id === newId
      );
      if (!newDetail) {
        setError('未找到匹配结果');
        return;
      }

      // 同步新源的实测速度，供 HLS 初始码率估计
      const speedInfo = precomputedVideoInfo.get(`${newSource}-${newId}`);
      if (speedInfo) {
        chosenSpeedKbpsRef.current = parseSpeedKbps(speedInfo.loadSpeed);
      }

      // 尝试跳转到当前正在播放的集数
      let targetIndex = currentEpisodeIndex;

      // 如果当前集数超出新源的范围，则跳转到第一集
      if (!newDetail.episodes || targetIndex >= newDetail.episodes.length) {
        targetIndex = 0;
      }

      // 如果仍然是同一集数且播放进度有效，则在播放器就绪后恢复到原始进度
      if (targetIndex !== currentEpisodeIndex) {
        resumeTimeRef.current = 0;
      } else if (
        (!resumeTimeRef.current || resumeTimeRef.current === 0) &&
        currentPlayTime > 1
      ) {
        resumeTimeRef.current = currentPlayTime;
      }

      // 更新URL参数（不刷新页面）
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.set('source', newSource);
      newUrl.searchParams.set('id', newId);
      newUrl.searchParams.set('year', newDetail.year);
      window.history.replaceState({}, '', newUrl.toString());

      setVideoTitle(newDetail.title || newTitle);
      setVideoYear(newDetail.year);
      setVideoCover(newDetail.poster);
      setCurrentSource(newSource);
      setCurrentId(newId);
      setDetail(newDetail);
      setCurrentEpisodeIndex(targetIndex);
    } catch (err) {
      // 隐藏换源加载状态
      setIsVideoLoading(false);
      setError(err instanceof Error ? err.message : '换源失败');
    }
  };

  useEffect(() => {
    handleSourceChangeRef.current = handleSourceChange;
  });

  // 自动换源（组件级）：切到下一个测速可用的源，供 HLS 错误处理与测速失败即时切换共用
  const fallbackToNextSource = useCallback(() => {
    const curKey = `${currentSourceRef.current}-${currentIdRef.current}`;
    triedSourcesRef.current.add(curKey);
    // 记一次失败：这个源以后选源时排得更靠后
    if (currentSourceRef.current) recordSourceFail(currentSourceRef.current);
    const candidates = availableSourcesRef.current
      .filter((src) => !triedSourcesRef.current.has(`${src.source}-${src.id}`))
      .sort((a, b) => {
        const ia = precomputedVideoInfoRef.current.get(`${a.source}-${a.id}`);
        const ib = precomputedVideoInfoRef.current.get(`${b.source}-${b.id}`);
        const sa = ia
          ? adjustedScore(ia, parseSpeedKbps(ia.loadSpeed), a.source)
          : -1;
        const sb = ib
          ? adjustedScore(ib, parseSpeedKbps(ib.loadSpeed), b.source)
          : -1;
        return sb - sa;
      });
    const next = candidates[0];
    if (!next || !handleSourceChangeRef.current) {
      if (availableSourcesRef.current.length === 0) {
        setTimeout(() => fallbackRef.current?.(), 5000);
        return;
      }
      setError(
        '所有播放源暂时都无法播放，请稍后再试，或在换源列表里手动尝试其他源'
      );
      return;
    }
    if (artPlayerRef.current) {
      artPlayerRef.current.notice.show =
        '当前源无法播放，正在自动切换到其他源…';
    }
    fatalErrorCountRef.current = 0;
    void handleSourceChangeRef.current(next.source, next.id, next.title);
  }, []);
  const fallbackRef = useRef(fallbackToNextSource);
  fallbackRef.current = fallbackToNextSource;

  // 当前源测速失败且还没开始播放时，立即换源（不等起播看门狗）
  const probeFallbackDoneRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!currentSource || !currentId) return;
    const key = `${currentSource}-${currentId}`;
    if (probeFallbackDoneRef.current.has(key)) return;
    const info = precomputedVideoInfo.get(key);
    if (info?.hasError) {
      probeFallbackDoneRef.current.add(key);
      const t = setTimeout(() => fallbackRef.current(), 500);
      return () => clearTimeout(t);
    }
  }, [precomputedVideoInfo, currentSource, currentId]);

  useEffect(() => {
    document.addEventListener('keydown', handleKeyboardShortcuts);
    return () => {
      document.removeEventListener('keydown', handleKeyboardShortcuts);
    };
  }, []);

  // ---------------------------------------------------------------------------
  // 集数切换
  // ---------------------------------------------------------------------------
  // 处理集数切换
  const handleEpisodeChange = (episodeNumber: number) => {
    if (episodeNumber >= 0 && episodeNumber < totalEpisodes) {
      // 在更换集数前保存当前播放进度
      if (artPlayerRef.current && artPlayerRef.current.paused) {
        saveCurrentPlayProgress();
      }
      setCurrentEpisodeIndex(episodeNumber);
    }
  };

  const handlePreviousEpisode = () => {
    const d = detailRef.current;
    const idx = currentEpisodeIndexRef.current;
    if (d && d.episodes && idx > 0) {
      if (artPlayerRef.current && !artPlayerRef.current.paused) {
        saveCurrentPlayProgress();
      }
      setCurrentEpisodeIndex(idx - 1);
    }
  };

  const handleNextEpisode = () => {
    const d = detailRef.current;
    const idx = currentEpisodeIndexRef.current;
    if (d && d.episodes && idx < d.episodes.length - 1) {
      if (artPlayerRef.current && !artPlayerRef.current.paused) {
        saveCurrentPlayProgress();
      }
      setCurrentEpisodeIndex(idx + 1);
    }
  };

  // ---------------------------------------------------------------------------
  // 键盘快捷键
  // ---------------------------------------------------------------------------
  // 处理全局快捷键
  const handleKeyboardShortcuts = (e: KeyboardEvent) => {
    // 忽略输入框中的按键事件
    if (
      (e.target as HTMLElement).tagName === 'INPUT' ||
      (e.target as HTMLElement).tagName === 'TEXTAREA'
    )
      return;

    // Alt + 左箭头 = 上一集
    if (e.altKey && e.key === 'ArrowLeft') {
      if (detailRef.current && currentEpisodeIndexRef.current > 0) {
        handlePreviousEpisode();
        e.preventDefault();
      }
    }

    // Alt + 右箭头 = 下一集
    if (e.altKey && e.key === 'ArrowRight') {
      const d = detailRef.current;
      const idx = currentEpisodeIndexRef.current;
      if (d && idx < d.episodes.length - 1) {
        handleNextEpisode();
        e.preventDefault();
      }
    }

    // 左箭头 = 快退
    if (!e.altKey && e.key === 'ArrowLeft') {
      if (artPlayerRef.current && artPlayerRef.current.currentTime > 5) {
        artPlayerRef.current.currentTime -= 10;
        e.preventDefault();
      }
    }

    // 右箭头 = 快进
    if (!e.altKey && e.key === 'ArrowRight') {
      if (
        artPlayerRef.current &&
        artPlayerRef.current.currentTime < artPlayerRef.current.duration - 5
      ) {
        artPlayerRef.current.currentTime += 10;
        e.preventDefault();
      }
    }

    // 上箭头 = 音量+
    if (e.key === 'ArrowUp') {
      if (artPlayerRef.current && artPlayerRef.current.volume < 1) {
        artPlayerRef.current.volume =
          Math.round((artPlayerRef.current.volume + 0.1) * 10) / 10;
        artPlayerRef.current.notice.show = `音量: ${Math.round(
          artPlayerRef.current.volume * 100
        )}`;
        e.preventDefault();
      }
    }

    // 下箭头 = 音量-
    if (e.key === 'ArrowDown') {
      if (artPlayerRef.current && artPlayerRef.current.volume > 0) {
        artPlayerRef.current.volume =
          Math.round((artPlayerRef.current.volume - 0.1) * 10) / 10;
        artPlayerRef.current.notice.show = `音量: ${Math.round(
          artPlayerRef.current.volume * 100
        )}`;
        e.preventDefault();
      }
    }

    // 空格 = 播放/暂停
    if (e.key === ' ') {
      if (artPlayerRef.current) {
        artPlayerRef.current.toggle();
        e.preventDefault();
      }
    }

    // f 键 = 切换全屏
    if (e.key === 'f' || e.key === 'F') {
      if (artPlayerRef.current) {
        artPlayerRef.current.fullscreen = !artPlayerRef.current.fullscreen;
        e.preventDefault();
      }
    }
  };

  // ---------------------------------------------------------------------------
  // 播放记录相关
  // ---------------------------------------------------------------------------
  // 保存播放进度
  const saveCurrentPlayProgress = async () => {
    if (
      !artPlayerRef.current ||
      !currentSourceRef.current ||
      !currentIdRef.current ||
      !videoTitleRef.current ||
      !detailRef.current?.source_name
    ) {
      return;
    }

    const player = artPlayerRef.current;
    const currentTime = player.currentTime || 0;
    const duration = player.duration || 0;

    // 如果播放时间太短（少于5秒）或者视频时长无效，不保存
    if (currentTime < 1 || !duration) {
      return;
    }

    try {
      await savePlayRecord(currentSourceRef.current, currentIdRef.current, {
        title: videoTitleRef.current,
        source_name: detailRef.current?.source_name || '',
        year: detailRef.current?.year,
        cover: detailRef.current?.poster || '',
        index: currentEpisodeIndexRef.current + 1, // 转换为1基索引
        total_episodes: detailRef.current?.episodes.length || 1,
        play_time: Math.floor(currentTime),
        total_time: Math.floor(duration),
        save_time: Date.now(),
        search_title: searchTitle,
      });

      lastSaveTimeRef.current = Date.now();
      console.log('播放进度已保存:', {
        title: videoTitleRef.current,
        episode: currentEpisodeIndexRef.current + 1,
        year: detailRef.current?.year,
        progress: `${Math.floor(currentTime)}/${Math.floor(duration)}`,
      });
    } catch (err) {
      console.error('保存播放进度失败:', err);
    }
  };

  useEffect(() => {
    // 页面即将卸载时保存播放进度
    const handleBeforeUnload = () => {
      saveCurrentPlayProgress();
    };

    // 页面可见性变化时保存播放进度
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        saveCurrentPlayProgress();
      }
    };

    // 添加事件监听器
    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      // 清理事件监听器
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [currentEpisodeIndex, detail, artPlayerRef.current]);

  // 清理定时器
  useEffect(() => {
    return () => {
      if (saveIntervalRef.current) {
        clearInterval(saveIntervalRef.current);
      }
    };
  }, []);

  // ---------------------------------------------------------------------------
  // 收藏相关
  // ---------------------------------------------------------------------------
  // 每当 source 或 id 变化时检查收藏状态
  useEffect(() => {
    if (!currentSource || !currentId) return;
    (async () => {
      try {
        const fav = await isFavorited(currentSource, currentId);
        setFavorited(fav);
      } catch (err) {
        console.error('检查收藏状态失败:', err);
      }
    })();
  }, [currentSource, currentId]);

  // 监听收藏数据更新事件
  useEffect(() => {
    if (!currentSource || !currentId) return;

    const unsubscribe = subscribeToDataUpdates(
      'favoritesUpdated',
      (favorites: Record<string, any>) => {
        const key = generateStorageKey(currentSource, currentId);
        const isFav = !!favorites[key];
        setFavorited(isFav);
      }
    );

    return unsubscribe;
  }, [currentSource, currentId]);

  // 切换收藏
  const handleToggleFavorite = async () => {
    if (
      !videoTitleRef.current ||
      !detailRef.current ||
      !currentSourceRef.current ||
      !currentIdRef.current
    )
      return;

    try {
      if (favorited) {
        // 如果已收藏，删除收藏
        await deleteFavorite(currentSourceRef.current, currentIdRef.current);
        setFavorited(false);
      } else {
        // 如果未收藏，添加收藏
        await saveFavorite(currentSourceRef.current, currentIdRef.current, {
          title: videoTitleRef.current,
          source_name: detailRef.current?.source_name || '',
          year: detailRef.current?.year,
          cover: detailRef.current?.poster || '',
          total_episodes: detailRef.current?.episodes.length || 1,
          save_time: Date.now(),
          search_title: searchTitle,
        });
        setFavorited(true);
      }
    } catch (err) {
      console.error('切换收藏失败:', err);
    }
  };

  useEffect(() => {
    if (
      !Artplayer ||
      !Hls ||
      !videoUrl ||
      loading ||
      currentEpisodeIndex === null ||
      !artRef.current
    ) {
      return;
    }

    // 确保选集索引有效
    if (
      !detail ||
      !detail.episodes ||
      currentEpisodeIndex >= detail.episodes.length ||
      currentEpisodeIndex < 0
    ) {
      setError(`选集索引无效，当前共 ${totalEpisodes} 集`);
      return;
    }

    if (!videoUrl) {
      setError('视频地址无效');
      return;
    }
    console.log(videoUrl);

    // 检测是否为WebKit浏览器
    const isWebkit =
      typeof window !== 'undefined' &&
      typeof (window as any).webkitConvertPointFromNodeToPage === 'function';

    // 非WebKit浏览器且播放器已存在，使用switch方法切换
    if (!isWebkit && artPlayerRef.current) {
      artPlayerRef.current.switch = videoUrl;
      artPlayerRef.current.title = `${videoTitle} - 第${
        currentEpisodeIndex + 1
      }集`;
      artPlayerRef.current.poster = videoCover;
      if (artPlayerRef.current?.video) {
        ensureVideoSource(
          artPlayerRef.current.video as HTMLVideoElement,
          videoUrl
        );
      }
      return;
    }

    // WebKit浏览器或首次创建：销毁之前的播放器实例并创建新的
    if (artPlayerRef.current) {
      if (artPlayerRef.current.video && artPlayerRef.current.video.hls) {
        artPlayerRef.current.video.hls.destroy();
      }
      // 销毁播放器实例
      artPlayerRef.current.destroy();
      artPlayerRef.current = null;
    }

    try {
      // 创建新的播放器实例
      Artplayer.PLAYBACK_RATE = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
      Artplayer.USE_RAF = true;

      // 投屏：AirPlay（Safari）→ Chromecast 默认接收器 → Remote Playback → 复制地址兜底
      const castToTv = () => {
        const art = artPlayerRef.current;
        if (!art) return;
        const video = art.video as any;
        const notice = (msg: string) => {
          art.notice.show = msg;
        };
        // AirPlay
        if (typeof video.webkitShowPlaybackTargetPicker === 'function') {
          try {
            video.webkitShowPlaybackTargetPicker();
            return;
          } catch {
            /* 继续尝试其他方式 */
          }
        }
        const startCast = () => {
          const cast = (window as any).cast;
          const chromeCast = (window as any).chrome?.cast;
          if (!cast?.framework || !chromeCast) return false;
          try {
            const context = cast.framework.CastContext.getInstance();
            context.setOptions({
              receiverApplicationId: 'CC1AD845',
              autoJoinPolicy: chromeCast.AutoJoinPolicy.ORIGIN_SCOPED,
            });
            context
              .requestSession()
              .then((session: any) => {
                const mediaInfo = new chromeCast.media.MediaInfo(
                  videoUrl,
                  'application/x-mpegURL'
                );
                mediaInfo.metadata = new chromeCast.media.GenericMediaMetadata();
                mediaInfo.metadata.title = videoTitleRef.current || '光影小屋';
                const request = new chromeCast.media.LoadRequest(mediaInfo);
                request.currentTime = art.currentTime || 0;
                return session.loadMedia(request);
              })
              .then(() => {
                art.pause();
                notice('已投屏到电视，电视上继续播放');
              })
              .catch(() => notice('投屏失败，请确认电视与手机在同一 Wi-Fi'));
            return true;
          } catch {
            return false;
          }
        };
        if ((window as any).chrome?.cast) {
          if (startCast()) return;
        }
        // 尝试加载 Cast SDK 后再投屏
        if ((window as any).chrome && !(window as any).__castSdkLoading) {
          (window as any).__castSdkLoading = true;
          (window as any).__onGCastApiAvailable = (available: boolean) => {
            if (available && startCast()) return;
            fallbackCast();
          };
          const script = document.createElement('script');
          script.src =
            'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
          script.onerror = () => fallbackCast();
          document.head.appendChild(script);
          return;
        }
        fallbackCast();

        function fallbackCast() {
          if (video.remote && typeof video.remote.prompt === 'function') {
            video.remote
              .prompt()
              .then(() => notice('已连接投屏设备'))
              .catch(() => copyCastUrl());
            return;
          }
          copyCastUrl();
        }
        function copyCastUrl() {
          if (navigator.clipboard?.writeText) {
            navigator.clipboard
              .writeText(videoUrl)
              .then(() =>
                notice('已复制播放地址，可粘贴到电视的投屏应用播放')
              )
              .catch(() => notice('当前浏览器不支持投屏'));
          } else {
            notice('当前浏览器不支持投屏');
          }
        }
      };

      artPlayerRef.current = new Artplayer({
        container: artRef.current,
        url: videoUrl,
        poster: videoCover,
        volume: 0.7,
        isLive: false,
        muted: false,
        autoplay: true,
        pip: true,
        autoSize: false,
        autoMini: false,
        screenshot: false,
        setting: true,
        loop: false,
        flip: false,
        playbackRate: true,
        aspectRatio: false,
        fullscreen: true,
        fullscreenWeb: true,
        subtitleOffset: false,
        miniProgressBar: false,
        mutex: true,
        playsInline: true,
        autoPlayback: false,
        airplay: true,
        theme: '#22c55e',
        lang: 'zh-cn',
        hotkey: false,
        fastForward: true,
        autoOrientation: true,
        lock: true,
        moreVideoAttr: {
          crossOrigin: 'anonymous',
        },
        // HLS 支持配置
        customType: {
          m3u8: function (video: HTMLVideoElement, url: string) {
            if (!Hls) {
              console.error('HLS.js 未加载');
              return;
            }

            if (video.hls) {
              video.hls.destroy();
            }
            const hls = new Hls({
              debug: false, // 关闭日志
              enableWorker: true, // WebWorker 解码，降低主线程压力
              lowLatencyMode: false, // 点播场景关闭 LL-HLS，减少分片请求抖动
              capLevelToPlayerSize: true, // 按播放器尺寸封顶清晰度，省带宽更快起播
              // 用测速结果作为初始带宽估计，避免从最低码率慢慢爬升
              abrEwmaDefaultEstimate:
                chosenSpeedKbpsRef.current > 0
                  ? Math.round(chosenSpeedKbpsRef.current * 1024 * 8 * 0.8)
                  : 500000,
              abrEwmaFastLive: 3,
              abrEwmaSlowLive: 9,

              /* 缓冲/内存相关 */
              maxBufferLength: 60, // 前向缓冲 60s，抗网络抖动
              backBufferLength: 30, // 仅保留 30s 已播放内容，避免内存占用
              maxBufferSize: 60 * 1000 * 1000, // 约 60MB，超出后触发清理

              /* 自定义loader */
              loader: blockAdEnabledRef.current
                ? CustomHlsJsLoader
                : Hls.DefaultConfig.loader,
            });

            hls.loadSource(url);
            hls.attachMedia(video);
            video.hls = hls;

            ensureVideoSource(video, url);

            const fallbackToNextSource = () => fallbackRef.current();

            // 起播看门狗：15 秒还没开始播放就自动换源
            // 注意：不能用 emptied 事件取消（HLS 初始化时会触发），只在真正 playing 时取消
            const watchdogSource = currentSourceRef.current;
            const watchdogId = currentIdRef.current;
            let startedPlaying = false;
            const onPlaying = () => {
              startedPlaying = true;
              clearTimeout(watchdog);
              // 播放成功：这个源的失败计数减一
              if (currentSourceRef.current) {
                recordSourceSuccess(currentSourceRef.current);
              }
              video.removeEventListener('playing', onPlaying);
            };
            video.addEventListener('playing', onPlaying);
            const watchdog = setTimeout(() => {
              video.removeEventListener('playing', onPlaying);
              // 期间已手动换源/换集则不重复触发
              if (
                currentSourceRef.current !== watchdogSource ||
                currentIdRef.current !== watchdogId
              ) {
                return;
              }
              if (!startedPlaying) {
                console.log('起播超时，自动换源');
                fallbackToNextSource();
              }
            }, 15000);
            hls.on(Hls.Events.MANIFEST_PARSED, () => {
              fatalErrorCountRef.current = 0;
            });
            hls.on(Hls.Events.DESTROYING, () => {
              clearTimeout(watchdog);
              video.removeEventListener('playing', onPlaying);
            });

            hls.on(Hls.Events.ERROR, function (event: any, data: any) {
              console.error('HLS Error:', event, data);
              if (data.fatal) {
                fatalErrorCountRef.current += 1;
                switch (data.type) {
                  case Hls.ErrorTypes.NETWORK_ERROR:
                    if (fatalErrorCountRef.current <= 2) {
                      console.log('网络错误，尝试恢复...');
                      hls.startLoad();
                    } else {
                      console.log('网络错误反复出现，自动换源');
                      fallbackToNextSource();
                    }
                    break;
                  case Hls.ErrorTypes.MEDIA_ERROR:
                    if (fatalErrorCountRef.current <= 1) {
                      console.log('媒体错误，尝试恢复...');
                      hls.recoverMediaError();
                    } else {
                      console.log('媒体错误反复出现，自动换源');
                      fallbackToNextSource();
                    }
                    break;
                  default:
                    console.log('无法恢复的错误，自动换源');
                    fallbackToNextSource();
                    break;
                }
              }
            });
          },
        },
        icons: {
          loading:
            '<img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI1MCIgaGVpZ2h0PSI1MCIgdmlld0JveD0iMCAwIDUwIDUwIj48cGF0aCBkPSJNMjUuMjUxIDYuNDYxYy0xMC4zMTggMC0xOC42ODMgOC4zNjUtMTguNjgzIDE4LjY4M2g0LjA2OGMwLTguMDcgNi41NDUtMTQuNjE1IDE0LjYxNS0xNC42MTVWNi40NjF6IiBmaWxsPSIjMDA5Njg4Ij48YW5pbWF0ZVRyYW5zZm9ybSBhdHRyaWJ1dGVOYW1lPSJ0cmFuc2Zvcm0iIGF0dHJpYnV0ZVR5cGU9IlhNTCIgZHVyPSIxcyIgZnJvbT0iMCAyNSAyNSIgcmVwZWF0Q291bnQ9ImluZGVmaW5pdGUiIHRvPSIzNjAgMjUgMjUiIHR5cGU9InJvdGF0ZSIvPjwvcGF0aD48L3N2Zz4=">',
        },
        settings: [
          {
            html: '投屏到电视',
            icon: '<text x="50%" y="50%" font-size="16" font-weight="bold" text-anchor="middle" dominant-baseline="middle" fill="#ffffff">TV</text>',
            tooltip: 'AirPlay / Chromecast',
            onClick() {
              castToTv();
              return '选择投屏设备';
            },
          },
          {
            html: '去广告',
            icon: '<text x="50%" y="50%" font-size="20" font-weight="bold" text-anchor="middle" dominant-baseline="middle" fill="#ffffff">AD</text>',
            tooltip: blockAdEnabled ? '已开启' : '已关闭',
            onClick() {
              const newVal = !blockAdEnabled;
              try {
                localStorage.setItem('enable_blockad', String(newVal));
                if (artPlayerRef.current) {
                  resumeTimeRef.current = artPlayerRef.current.currentTime;
                  if (
                    artPlayerRef.current.video &&
                    artPlayerRef.current.video.hls
                  ) {
                    artPlayerRef.current.video.hls.destroy();
                  }
                  artPlayerRef.current.destroy();
                  artPlayerRef.current = null;
                }
                setBlockAdEnabled(newVal);
              } catch (_) {
                // ignore
              }
              return newVal ? '当前开启' : '当前关闭';
            },
          },
          {
            name: '跳过片头片尾',
            html: '跳过片头片尾',
            switch: skipConfigRef.current.enable,
            onSwitch: function (item) {
              const newConfig = {
                ...skipConfigRef.current,
                enable: !item.switch,
              };
              handleSkipConfigChange(newConfig);
              return !item.switch;
            },
          },
          {
            html: '删除跳过配置',
            onClick: function () {
              handleSkipConfigChange({
                enable: false,
                intro_time: 0,
                outro_time: 0,
              });
              return '';
            },
          },
          {
            name: '设置片头',
            html: '设置片头',
            icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="12" r="2" fill="#ffffff"/><path d="M9 12L17 12" stroke="#ffffff" stroke-width="2"/><path d="M17 6L17 18" stroke="#ffffff" stroke-width="2"/></svg>',
            tooltip:
              skipConfigRef.current.intro_time === 0
                ? '设置片头时间'
                : `${formatTime(skipConfigRef.current.intro_time)}`,
            onClick: function () {
              const currentTime = artPlayerRef.current?.currentTime || 0;
              if (currentTime > 0) {
                const newConfig = {
                  ...skipConfigRef.current,
                  intro_time: currentTime,
                };
                handleSkipConfigChange(newConfig);
                return `${formatTime(currentTime)}`;
              }
            },
          },
          {
            name: '设置片尾',
            html: '设置片尾',
            icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M7 6L7 18" stroke="#ffffff" stroke-width="2"/><path d="M7 12L15 12" stroke="#ffffff" stroke-width="2"/><circle cx="19" cy="12" r="2" fill="#ffffff"/></svg>',
            tooltip:
              skipConfigRef.current.outro_time >= 0
                ? '设置片尾时间'
                : `-${formatTime(-skipConfigRef.current.outro_time)}`,
            onClick: function () {
              const outroTime =
                -(
                  artPlayerRef.current?.duration -
                  artPlayerRef.current?.currentTime
                ) || 0;
              if (outroTime < 0) {
                const newConfig = {
                  ...skipConfigRef.current,
                  outro_time: outroTime,
                };
                handleSkipConfigChange(newConfig);
                return `-${formatTime(-outroTime)}`;
              }
            },
          },
        ],
        // 控制栏配置
        controls: [
          {
            position: 'left',
            index: 13,
            html: '<i class="art-icon flex"><svg width="22" height="22" viewBox="0 0 22 22" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" fill="currentColor"/></svg></i>',
            tooltip: '播放下一集',
            click: function () {
              handleNextEpisode();
            },
          },
        ],
      });

      // 监听播放器事件
      artPlayerRef.current.on('ready', () => {
        setError(null);
        const art = artPlayerRef.current;
        const video = art?.video as HTMLVideoElement | undefined;
        const container = artRef.current;
        if (!art || !video || !container) return;

        // 长按 2 倍速：按住 0.5 秒进入，松开恢复；长按后的点击不触发暂停
        let pressTimer: ReturnType<typeof setTimeout> | null = null;
        let longPressActive = false;
        let suppressClick = false;
        const startPress = () => {
          if (video.paused) return;
          pressTimer = setTimeout(() => {
            longPressActive = true;
            suppressClick = true;
            video.playbackRate = 2;
            art.notice.show = '2 倍速播放中，松开恢复';
          }, 500);
        };
        const endPress = () => {
          if (pressTimer) clearTimeout(pressTimer);
          pressTimer = null;
          if (longPressActive) {
            longPressActive = false;
            video.playbackRate = lastPlaybackRateRef.current || 1;
            setTimeout(() => {
              suppressClick = false;
            }, 350);
          }
        };
        const clickGuard = (e: Event) => {
          if (suppressClick) {
            e.stopPropagation();
            e.preventDefault();
          }
        };
        video.addEventListener('touchstart', startPress, { passive: true });
        video.addEventListener('touchend', endPress);
        video.addEventListener('touchcancel', endPress);
        video.addEventListener('mousedown', startPress);
        video.addEventListener('mouseup', endPress);
        video.addEventListener('mouseleave', endPress);
        container.addEventListener('click', clickGuard, true);
        art.on('destroy', () => {
          container.removeEventListener('click', clickGuard, true);
        });
      });

      // 下一集预加载：距结尾 90 秒时预热下一集播放列表与连接
      artPlayerRef.current.on('video:timeupdate', () => {
        const now = Date.now();
        if (now - lastPreloadCheckRef.current < 5000) return;
        lastPreloadCheckRef.current = now;
        const art = artPlayerRef.current;
        if (!art) return;
        const duration = art.duration || 0;
        const currentTime = art.currentTime || 0;
        if (duration < 120 || currentTime < duration - 90) return;
        const nextIndex = currentEpisodeIndexRef.current + 1;
        const nextUrl = detailRef.current?.episodes?.[nextIndex];
        if (!nextUrl) return;
        const key = `${currentSourceRef.current}-${currentIdRef.current}-${nextIndex}`;
        if (preloadedForRef.current === key) return;
        preloadedForRef.current = key;
        try {
          const host = new URL(nextUrl).origin;
          const link = document.createElement('link');
          link.rel = 'preconnect';
          link.href = host;
          document.head.appendChild(link);
        } catch {
          /* ignore */
        }
        fetch(nextUrl, { mode: 'no-cors', credentials: 'omit' }).catch(
          () => undefined
        );
      });

      artPlayerRef.current.on('video:volumechange', () => {
        lastVolumeRef.current = artPlayerRef.current.volume;
      });
      artPlayerRef.current.on('video:ratechange', () => {
        lastPlaybackRateRef.current = artPlayerRef.current.playbackRate;
      });

      // 监听视频可播放事件，这时恢复播放进度更可靠
      artPlayerRef.current.on('video:canplay', () => {
        // 若存在需要恢复的播放进度，则跳转
        if (resumeTimeRef.current && resumeTimeRef.current > 0) {
          try {
            const duration = artPlayerRef.current.duration || 0;
            let target = resumeTimeRef.current;
            if (duration && target >= duration - 2) {
              target = Math.max(0, duration - 5);
            }
            artPlayerRef.current.currentTime = target;
            console.log('成功恢复播放进度到:', resumeTimeRef.current);
          } catch (err) {
            console.warn('恢复播放进度失败:', err);
          }
        }
        resumeTimeRef.current = null;

        setTimeout(() => {
          if (
            Math.abs(artPlayerRef.current.volume - lastVolumeRef.current) > 0.01
          ) {
            artPlayerRef.current.volume = lastVolumeRef.current;
          }
          if (
            Math.abs(
              artPlayerRef.current.playbackRate - lastPlaybackRateRef.current
            ) > 0.01 &&
            isWebkit
          ) {
            artPlayerRef.current.playbackRate = lastPlaybackRateRef.current;
          }
          artPlayerRef.current.notice.show = '';
        }, 0);

        // 隐藏换源加载状态
        setIsVideoLoading(false);
      });

      // 监听视频时间更新事件，实现跳过片头片尾
      artPlayerRef.current.on('video:timeupdate', () => {
        if (!skipConfigRef.current.enable) return;

        const currentTime = artPlayerRef.current.currentTime || 0;
        const duration = artPlayerRef.current.duration || 0;
        const now = Date.now();

        // 限制跳过检查频率为1.5秒一次
        if (now - lastSkipCheckRef.current < 1500) return;
        lastSkipCheckRef.current = now;

        // 跳过片头
        if (
          skipConfigRef.current.intro_time > 0 &&
          currentTime < skipConfigRef.current.intro_time
        ) {
          artPlayerRef.current.currentTime = skipConfigRef.current.intro_time;
          artPlayerRef.current.notice.show = `已跳过片头 (${formatTime(
            skipConfigRef.current.intro_time
          )})`;
        }

        // 跳过片尾
        if (
          skipConfigRef.current.outro_time < 0 &&
          duration > 0 &&
          currentTime >
            artPlayerRef.current.duration + skipConfigRef.current.outro_time
        ) {
          if (
            currentEpisodeIndexRef.current <
            (detailRef.current?.episodes?.length || 1) - 1
          ) {
            handleNextEpisode();
          } else {
            artPlayerRef.current.pause();
          }
          artPlayerRef.current.notice.show = `已跳过片尾 (${formatTime(
            skipConfigRef.current.outro_time
          )})`;
        }
      });

      artPlayerRef.current.on('error', (err: any) => {
        console.error('播放器错误:', err);
        if (artPlayerRef.current.currentTime > 0) {
          return;
        }
      });

      // 监听视频播放结束事件，自动播放下一集
      artPlayerRef.current.on('video:ended', () => {
        const d = detailRef.current;
        const idx = currentEpisodeIndexRef.current;
        if (d && d.episodes && idx < d.episodes.length - 1) {
          setTimeout(() => {
            setCurrentEpisodeIndex(idx + 1);
          }, 1000);
        }
      });

      artPlayerRef.current.on('video:timeupdate', () => {
        const now = Date.now();
        let interval = 5000;
        if (process.env.NEXT_PUBLIC_STORAGE_TYPE === 'd1') {
          interval = 10000;
        }
        if (process.env.NEXT_PUBLIC_STORAGE_TYPE === 'upstash') {
          interval = 20000;
        }
        if (now - lastSaveTimeRef.current > interval) {
          saveCurrentPlayProgress();
          lastSaveTimeRef.current = now;
        }
      });

      artPlayerRef.current.on('pause', () => {
        saveCurrentPlayProgress();
      });

      if (artPlayerRef.current?.video) {
        ensureVideoSource(
          artPlayerRef.current.video as HTMLVideoElement,
          videoUrl
        );
      }
    } catch (err) {
      console.error('创建播放器失败:', err);
      setError('播放器初始化失败');
    }
  }, [Artplayer, Hls, videoUrl, loading, blockAdEnabled]);

  // 当组件卸载时清理定时器
  useEffect(() => {
    return () => {
      if (saveIntervalRef.current) {
        clearInterval(saveIntervalRef.current);
      }
    };
  }, []);

  if (loading) {
    return (
      <PageLayout activePath='/play'>
        <div className='flex items-center justify-center min-h-screen bg-transparent'>
          <div className='text-center max-w-md mx-auto px-6'>
            {/* 动画影院图标 */}
            <div className='relative mb-8'>
              <div className='relative mx-auto w-24 h-24 bg-gradient-to-r from-[#e50914] to-[#b20710] rounded-2xl shadow-2xl flex items-center justify-center transform hover:scale-105 transition-transform duration-300'>
                <div className='text-white text-4xl'>
                  {loadingStage === 'searching' && '🔍'}
                  {loadingStage === 'preferring' && '⚡'}
                  {loadingStage === 'fetching' && '🎬'}
                  {loadingStage === 'ready' && '✨'}
                </div>
                {/* 旋转光环 */}
                <div className='absolute -inset-2 bg-gradient-to-r from-[#e50914] to-[#b20710] rounded-2xl opacity-20 animate-spin'></div>
              </div>

              {/* 浮动粒子效果 */}
              <div className='absolute top-0 left-0 w-full h-full pointer-events-none'>
                <div className='absolute top-2 left-2 w-2 h-2 bg-green-400 rounded-full animate-bounce'></div>
                <div
                  className='absolute top-4 right-4 w-1.5 h-1.5 bg-emerald-400 rounded-full animate-bounce'
                  style={{ animationDelay: '0.5s' }}
                ></div>
                <div
                  className='absolute bottom-3 left-6 w-1 h-1 bg-lime-400 rounded-full animate-bounce'
                  style={{ animationDelay: '1s' }}
                ></div>
              </div>
            </div>

            {/* 进度指示器 */}
            <div className='mb-6 w-80 mx-auto'>
              <div className='flex justify-center space-x-2 mb-4'>
                <div
                  className={`w-3 h-3 rounded-full transition-all duration-500 ${
                    loadingStage === 'searching' || loadingStage === 'fetching'
                      ? 'bg-[#e50914] scale-125'
                      : loadingStage === 'preferring' ||
                        loadingStage === 'ready'
                      ? 'bg-[#e50914]'
                      : 'bg-gray-300'
                  }`}
                ></div>
                <div
                  className={`w-3 h-3 rounded-full transition-all duration-500 ${
                    loadingStage === 'preferring'
                      ? 'bg-[#e50914] scale-125'
                      : loadingStage === 'ready'
                      ? 'bg-[#e50914]'
                      : 'bg-gray-300'
                  }`}
                ></div>
                <div
                  className={`w-3 h-3 rounded-full transition-all duration-500 ${
                    loadingStage === 'ready'
                      ? 'bg-[#e50914] scale-125'
                      : 'bg-gray-300'
                  }`}
                ></div>
              </div>

              {/* 进度条 */}
              <div className='w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2 overflow-hidden'>
                <div
                  className='h-full bg-gradient-to-r from-[#e50914] to-[#b20710] rounded-full transition-all duration-1000 ease-out'
                  style={{
                    width:
                      loadingStage === 'searching' ||
                      loadingStage === 'fetching'
                        ? '33%'
                        : loadingStage === 'preferring'
                        ? '66%'
                        : '100%',
                  }}
                ></div>
              </div>
            </div>

            {/* 加载消息 */}
            <div className='space-y-2'>
              <p className='text-xl font-semibold text-gray-800 dark:text-gray-200 animate-pulse'>
                {loadingMessage}
              </p>
            </div>
          </div>
        </div>
      </PageLayout>
    );
  }

  if (error) {
    return (
      <PageLayout activePath='/play'>
        <div className='flex items-center justify-center min-h-screen bg-transparent'>
          <div className='text-center max-w-md mx-auto px-6'>
            {/* 错误图标 */}
            <div className='relative mb-8'>
              <div className='relative mx-auto w-24 h-24 bg-gradient-to-r from-red-500 to-orange-500 rounded-2xl shadow-2xl flex items-center justify-center transform hover:scale-105 transition-transform duration-300'>
                <div className='text-white text-4xl'>😵</div>
                {/* 脉冲效果 */}
                <div className='absolute -inset-2 bg-gradient-to-r from-red-500 to-orange-500 rounded-2xl opacity-20 animate-pulse'></div>
              </div>

              {/* 浮动错误粒子 */}
              <div className='absolute top-0 left-0 w-full h-full pointer-events-none'>
                <div className='absolute top-2 left-2 w-2 h-2 bg-red-400 rounded-full animate-bounce'></div>
                <div
                  className='absolute top-4 right-4 w-1.5 h-1.5 bg-orange-400 rounded-full animate-bounce'
                  style={{ animationDelay: '0.5s' }}
                ></div>
                <div
                  className='absolute bottom-3 left-6 w-1 h-1 bg-yellow-400 rounded-full animate-bounce'
                  style={{ animationDelay: '1s' }}
                ></div>
              </div>
            </div>

            {/* 错误信息 */}
            <div className='space-y-4 mb-8'>
              <h2 className='text-2xl font-bold text-gray-800 dark:text-gray-200'>
                哎呀，出现了一些问题
              </h2>
              <div className='bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4'>
                <p className='text-red-600 dark:text-red-400 font-medium'>
                  {error}
                </p>
              </div>
              <p className='text-sm text-gray-500 dark:text-gray-400'>
                请检查网络连接或尝试刷新页面
              </p>
            </div>

            {/* 操作按钮 */}
            <div className='space-y-3'>
              <button
                onClick={() =>
                  videoTitle
                    ? router.push(`/search?q=${encodeURIComponent(videoTitle)}`)
                    : router.back()
                }
                className='w-full px-6 py-3 bg-gradient-to-r from-[#e50914] to-[#b20710] text-white rounded-xl font-medium hover:from-[#f6121d] hover:to-[#c11119] transform hover:scale-105 transition-all duration-200 shadow-lg hover:shadow-xl'
              >
                {videoTitle ? '🔍 返回搜索' : '← 返回上页'}
              </button>

              <button
                onClick={() => window.location.reload()}
                className='w-full px-6 py-3 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-xl font-medium hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors duration-200'
              >
                🔄 重新尝试
              </button>
            </div>
          </div>
        </div>
      </PageLayout>
    );
  }

  return (
    <PageLayout activePath='/play'>
      <div className='max-w-[1600px] mx-auto flex flex-col gap-4 py-4 px-4 sm:px-6 lg:px-10'>
        {/* 第一行：影片标题与快捷操作栏 */}
        <div className='flex flex-wrap items-center justify-between gap-3 py-1'>
          <div className='flex items-center gap-2.5 min-w-0'>
            <h1 className='text-lg sm:text-2xl font-bold text-white truncate'>
              {videoTitle || '影片标题'}
            </h1>
            {totalEpisodes > 1 && (
              <span className='shrink-0 rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-medium text-gray-300'>
                第 {currentEpisodeIndex + 1} / {totalEpisodes} 集
              </span>
            )}
          </div>

          <div className='flex items-center gap-2 shrink-0'>
            {totalEpisodes > 1 && (
              <>
                <button
                  onClick={handlePreviousEpisode}
                  disabled={currentEpisodeIndex <= 0}
                  className='px-3 py-1.5 rounded-full text-xs font-medium bg-white/10 text-gray-200 hover:bg-white/20 disabled:opacity-40 disabled:cursor-not-allowed transition-colors'
                >
                  上一集
                </button>
                <button
                  onClick={handleNextEpisode}
                  disabled={currentEpisodeIndex >= totalEpisodes - 1}
                  className='px-3 py-1.5 rounded-full text-xs font-medium bg-white/10 text-gray-200 hover:bg-white/20 disabled:opacity-40 disabled:cursor-not-allowed transition-colors'
                >
                  下一集
                </button>
              </>
            )}
            <button
              onClick={(e) => {
                e.stopPropagation();
                handleToggleFavorite();
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                favorited
                  ? 'bg-[#e50914]/15 text-[#ff4d58] border-[#e50914]/40'
                  : 'bg-white/10 text-gray-200 border-white/10 hover:bg-white/20'
              }`}
            >
              <FavoriteIcon filled={favorited} small />
              <span>{favorited ? '已收藏' : '收藏'}</span>
            </button>
            <button
              onClick={() =>
                setIsEpisodeSelectorCollapsed(!isEpisodeSelectorCollapsed)
              }
              className='hidden lg:flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 border border-white/10 text-xs font-medium text-gray-200 transition-colors'
              title={
                isEpisodeSelectorCollapsed ? '显示选集面板' : '隐藏选集面板'
              }
            >
              <svg
                className={`w-3.5 h-3.5 transition-transform duration-200 ${
                  isEpisodeSelectorCollapsed ? 'rotate-180' : 'rotate-0'
                }`}
                fill='none'
                stroke='currentColor'
                viewBox='0 0 24 24'
              >
                <path
                  strokeLinecap='round'
                  strokeLinejoin='round'
                  strokeWidth='2'
                  d='M9 5l7 7-7 7'
                />
              </svg>
              <span>{isEpisodeSelectorCollapsed ? '显示选集' : '隐藏选集'}</span>
            </button>
          </div>
        </div>

        {/* 第二行：影院级播放器与选集/换源面板 */}
        <div className='rounded-2xl bg-black/60 border border-white/10 p-2 sm:p-3 shadow-2xl'>
          <div
            className={`grid gap-3 lg:h-[520px] xl:h-[640px] 2xl:h-[720px] transition-all duration-300 ease-in-out ${
              isEpisodeSelectorCollapsed
                ? 'grid-cols-1'
                : 'grid-cols-1 lg:grid-cols-4'
            }`}
          >
            {/* 播放器 */}
            <div
              className={`h-full transition-all duration-300 ease-in-out rounded-xl overflow-hidden border border-white/10 ${
                isEpisodeSelectorCollapsed ? 'col-span-1' : 'lg:col-span-3'
              }`}
            >
              <div className='relative w-full aspect-video lg:aspect-auto lg:h-full bg-black'>
                <div
                  ref={artRef}
                  className='bg-black w-full h-full rounded-xl overflow-hidden'
                ></div>

                {/* 换源加载蒙层 */}
                {isVideoLoading && (
                  <div className='absolute inset-0 bg-black/85 backdrop-blur-sm rounded-xl flex items-center justify-center z-[500] transition-all duration-300'>
                    <div className='text-center max-w-md mx-auto px-6'>
                      <div className='relative mb-6'>
                        <div className='relative mx-auto w-20 h-20 bg-gradient-to-r from-[#e50914] to-[#b20710] rounded-2xl shadow-2xl flex items-center justify-center'>
                          <div className='text-white text-3xl'>🎬</div>
                          <div className='absolute -inset-2 bg-gradient-to-r from-[#e50914] to-[#b20710] rounded-2xl opacity-20 animate-spin'></div>
                        </div>
                      </div>
                      <p className='text-lg font-semibold text-white animate-pulse'>
                        {videoLoadingStage === 'sourceChanging'
                          ? '切换播放源中…'
                          : '视频加载中…'}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 选集和换源 */}
            <div
              className={`h-[320px] lg:h-full lg:overflow-hidden transition-all duration-300 ease-in-out ${
                isEpisodeSelectorCollapsed
                  ? 'hidden'
                  : 'lg:col-span-1'
              }`}
            >
              <EpisodeSelector
                totalEpisodes={totalEpisodes}
                value={currentEpisodeIndex + 1}
                onChange={handleEpisodeChange}
                onSourceChange={handleSourceChange}
                currentSource={currentSource}
                currentId={currentId}
                videoTitle={searchTitle || videoTitle}
                availableSources={availableSources}
                sourceSearchLoading={sourceSearchLoading}
                sourceSearchError={sourceSearchError}
                precomputedVideoInfo={precomputedVideoInfo}
              />
            </div>
          </div>
        </div>

        {/* 第三行：影片详情卡片 */}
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
      </div>
    </PageLayout>
  );
}

// FavoriteIcon 组件
const FavoriteIcon = ({
  filled,
  small = false,
}: {
  filled: boolean;
  small?: boolean;
}) => {
  const sizeClass = small ? 'h-4 w-4' : 'h-7 w-7';
  if (filled) {
    return (
      <svg
        className={sizeClass}
        viewBox='0 0 24 24'
        xmlns='http://www.w3.org/2000/svg'
      >
        <path
          d='M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z'
          fill='#e50914'
          stroke='#e50914'
          strokeWidth='2'
          strokeLinecap='round'
          strokeLinejoin='round'
        />
      </svg>
    );
  }
  return <Heart className={`${sizeClass} stroke-[1.8] text-gray-300`} />;
};

export default function PlayPage() {
  return (
    <Suspense fallback={<div>Loading...</div>}>
      <PlayPageClient />
    </Suspense>
  );
}
