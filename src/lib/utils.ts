/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import Hls from 'hls.js';

/**
 * 获取图片代理 URL 设置
 */
export function getImageProxyUrl(): string | null {
  if (typeof window === 'undefined') return null;

  // 本地未开启图片代理，则不使用代理
  const enableImageProxy = localStorage.getItem('enableImageProxy');
  if (enableImageProxy !== null) {
    try {
      if (!JSON.parse(enableImageProxy) as boolean) {
        return null;
      }
    } catch {
      // 本地存储值损坏时忽略，按默认处理
    }
  }

  const localImageProxy = localStorage.getItem('imageProxyUrl');
  if (localImageProxy != null) {
    return localImageProxy.trim() ? localImageProxy.trim() : null;
  }

  // 如果未设置，则使用全局对象
  const serverImageProxy = (window as any).RUNTIME_CONFIG?.IMAGE_PROXY;
  return serverImageProxy && serverImageProxy.trim()
    ? serverImageProxy.trim()
    : null;
}

/**
 * 是否应默认走本站图片代理：
 * - 豆瓣图片（doubanio.com）对无 Referer 返回 418、对本站 Referer 部分返回 403，
 *   只有带豆瓣 Referer 才能加载，必须经服务端代理；
 * - http 图片在 https 页面会被浏览器按混合内容拦截，也必须经代理转 https。
 * 该判断只依赖 URL 本身，服务端与浏览器端结果一致，不会造成水合不一致。
 */
export function shouldProxyImageByDefault(originalUrl: string): boolean {
  try {
    const url = new URL(originalUrl);
    if (url.protocol === 'http:') return true;
    return /(^|\.)doubanio\.com$/.test(url.hostname);
  } catch {
    return false;
  }
}

/**
 * 本站图片代理地址（直连失败时的回退也用它）
 */
export function getProxiedImageUrl(originalUrl: string): string {
  if (!originalUrl) return originalUrl;
  const proxyUrl = getImageProxyUrl();
  if (proxyUrl) {
    return `${proxyUrl}${encodeURIComponent(originalUrl)}`;
  }
  return `/api/image-proxy?url=${encodeURIComponent(originalUrl)}`;
}

/**
 * 处理图片 URL：如果设置了自定义图片代理则使用它；
 * 否则豆瓣图片与 http 图片默认走本站图片代理，其余直连。
 */
export function processImageUrl(originalUrl: string): string {
  if (!originalUrl) return originalUrl;
  // 归一化异常海报地址，避免图片组件因非法 src 抛错
  originalUrl = originalUrl.trim();
  if (originalUrl.startsWith('//')) originalUrl = `https:${originalUrl}`;
  if (!/^(https?:)?\/\//.test(originalUrl) && !originalUrl.startsWith('/')) {
    return `/api/image-proxy?url=${encodeURIComponent(originalUrl)}`;
  }

  const proxyUrl = getImageProxyUrl();
  if (proxyUrl) {
    return `${proxyUrl}${encodeURIComponent(originalUrl)}`;
  }

  if (shouldProxyImageByDefault(originalUrl)) {
    return `/api/image-proxy?url=${encodeURIComponent(originalUrl)}`;
  }

  return originalUrl;
}

/**
 * 获取豆瓣代理 URL 设置
 */
export function getDoubanProxyUrl(): string | null {
  if (typeof window === 'undefined') return null;

  // 本地未开启豆瓣代理，则不使用代理
  const enableDoubanProxy = localStorage.getItem('enableDoubanProxy');
  if (enableDoubanProxy !== null) {
    if (!JSON.parse(enableDoubanProxy) as boolean) {
      return null;
    }
  }

  const localDoubanProxy = localStorage.getItem('doubanProxyUrl');
  if (localDoubanProxy != null) {
    return localDoubanProxy.trim() ? localDoubanProxy.trim() : null;
  }

  // 如果未设置，则使用全局对象
  const serverDoubanProxy = (window as any).RUNTIME_CONFIG?.DOUBAN_PROXY;
  return serverDoubanProxy && serverDoubanProxy.trim()
    ? serverDoubanProxy.trim()
    : null;
}

/**
 * 处理豆瓣 URL，如果设置了豆瓣代理则使用代理
 */
export function processDoubanUrl(originalUrl: string): string {
  if (!originalUrl) return originalUrl;

  const proxyUrl = getDoubanProxyUrl();
  if (!proxyUrl) return originalUrl;

  return `${proxyUrl}${encodeURIComponent(originalUrl)}`;
}

export function cleanHtmlTags(text: string): string {
  if (!text) return '';
  return text
    .replace(/<[^>]+>/g, '\n') // 将 HTML 标签替换为换行
    .replace(/\n+/g, '\n') // 将多个连续换行合并为一个
    .replace(/[ \t]+/g, ' ') // 将多个连续空格和制表符合并为一个空格，但保留换行符
    .replace(/^\n+|\n+$/g, '') // 去掉首尾换行
    .replace(/&nbsp;/g, ' ') // 将 &nbsp; 替换为空格
    .trim(); // 去掉首尾空格
}

export interface VideoProbeInfo {
  quality: string;
  loadSpeed: string;
  pingTime: number;
  hasError?: boolean;
}

/** 解析 "1.2 MB/s" / "512.0 KB/s" 为 KB/s 数值，未知返回 0 */
export function parseSpeedKbps(loadSpeed: string): number {
  const match = loadSpeed.match(/^([\d.]+)\s*(KB\/s|MB\/s)$/);
  if (!match) return 0;
  const value = parseFloat(match[1]);
  return match[2] === 'MB/s' ? value * 1024 : value;
}

export function formatSpeedKbps(kbps: number): string {
  if (kbps <= 0) return '未知';
  return kbps >= 1024
    ? `${(kbps / 1024).toFixed(1)} MB/s`
    : `${kbps.toFixed(1)} KB/s`;
}

/** 播放源综合评分（0-100）：清晰度 40% + 速度 40% + 延迟 20% */
export function scoreVideoInfo(
  info: VideoProbeInfo,
  maxSpeedKbps: number
): number {
  if (info.hasError) return -1;
  const qualityScore =
    info.quality === '4K'
      ? 100
      : info.quality === '2K'
      ? 85
      : info.quality === '1080p'
      ? 75
      : info.quality === '720p'
      ? 60
      : info.quality === '480p'
      ? 40
      : info.quality === 'SD'
      ? 20
      : 30;
  const speedKbps = parseSpeedKbps(info.loadSpeed);
  const speedScore =
    speedKbps > 0 && maxSpeedKbps > 0
      ? Math.min(100, (speedKbps / maxSpeedKbps) * 100)
      : 30;
  const pingScore =
    info.pingTime > 0
      ? Math.max(0, Math.min(100, 100 - (info.pingTime - 50) / 10))
      : 30;
  return qualityScore * 0.4 + speedScore * 0.4 + pingScore * 0.2;
}

// ---------- 播放失败学习（localStorage） ----------
// 记录每个源站的实际播放失败次数：越失败的源选源时排得越靠后，
// 播放成功一次减一，7 天前的记录自动失效。只存源 key 与次数，不含个人信息。
const SOURCE_FAIL_KEY = 'moontv_source_fails_v1';
const SOURCE_FAIL_TTL = 7 * 24 * 60 * 60 * 1000;

interface SourceFailRecord {
  fails: number;
  last: number;
}

function readSourceFails(): Record<string, SourceFailRecord> {
  try {
    const raw = localStorage.getItem(SOURCE_FAIL_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, SourceFailRecord>;
    const now = Date.now();
    const fresh: Record<string, SourceFailRecord> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v && now - v.last < SOURCE_FAIL_TTL && v.fails > 0) fresh[k] = v;
    }
    return fresh;
  } catch {
    return {};
  }
}

export function recordSourceFail(sourceKey: string): void {
  try {
    const all = readSourceFails();
    const prev = all[sourceKey];
    all[sourceKey] = { fails: (prev?.fails || 0) + 1, last: Date.now() };
    localStorage.setItem(SOURCE_FAIL_KEY, JSON.stringify(all));
  } catch {
    /* ignore */
  }
}

export function recordSourceSuccess(sourceKey: string): void {
  try {
    const all = readSourceFails();
    const prev = all[sourceKey];
    if (!prev) return;
    if (prev.fails <= 1) delete all[sourceKey];
    else all[sourceKey] = { fails: prev.fails - 1, last: Date.now() };
    localStorage.setItem(SOURCE_FAIL_KEY, JSON.stringify(all));
  } catch {
    /* ignore */
  }
}

/** 失败惩罚分：每次失败扣 15 分，最多扣 45 分 */
export function sourceFailPenalty(sourceKey: string): number {
  const rec = readSourceFails()[sourceKey];
  return rec ? Math.min(45, rec.fails * 15) : 0;
}

/** 综合评分减去失败惩罚后的排序分 */
export function adjustedScore(
  info: VideoProbeInfo,
  maxSpeedKbps: number,
  sourceKey: string
): number {
  const base = scoreVideoInfo(info, maxSpeedKbps);
  return base < 0 ? base : base - sourceFailPenalty(sourceKey);
}

// 按主机缓存测速结果（sessionStorage，30 分钟有效），重复选源时秒开
const SPEED_CACHE_KEY = 'moontv_speed_cache_v1';
const SPEED_CACHE_TTL = 30 * 60 * 1000;

export function getCachedSpeed(host: string): VideoProbeInfo | null {
  try {
    const raw = sessionStorage.getItem(SPEED_CACHE_KEY);
    if (!raw) return null;
    const cache = JSON.parse(raw) as Record<
      string,
      VideoProbeInfo & { ts: number }
    >;
    const entry = cache[host];
    if (!entry || Date.now() - entry.ts > SPEED_CACHE_TTL) return null;
    return {
      quality: entry.quality,
      loadSpeed: entry.loadSpeed,
      pingTime: entry.pingTime,
    };
  } catch {
    return null;
  }
}

export function setCachedSpeed(host: string, info: VideoProbeInfo): void {
  try {
    const raw = sessionStorage.getItem(SPEED_CACHE_KEY);
    const cache = raw ? JSON.parse(raw) : {};
    cache[host] = { ...info, ts: Date.now() };
    sessionStorage.setItem(SPEED_CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* ignore */
  }
}

function qualityFromHeight(height: number): string {
  if (height >= 2160) return '4K';
  if (height >= 1440) return '2K';
  if (height >= 1080) return '1080p';
  if (height >= 720) return '720p';
  if (height >= 480) return '480p';
  return 'SD';
}

async function fetchTextWithTimeout(
  url: string,
  timeoutMs: number
): Promise<{ text: string; latencyMs: number } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = performance.now();
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) return null;
    const latencyMs = performance.now() - start;
    const text = await resp.text();
    return { text, latencyMs };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 快速测速：直接拉播放列表解析清晰度，下载首个分片测吞吐，
 * 不创建播放器实例，通常 0.5-1.5 秒完成。失败返回 null。
 */
async function probeM3u8Fast(
  m3u8Url: string
): Promise<VideoProbeInfo | null> {
  const master = await fetchTextWithTimeout(m3u8Url, 4000);
  if (!master || !master.text.includes('#EXTM3U')) return null;
  const pingTime = Math.round(master.latencyMs);

  let playlistText = master.text;
  let playlistUrl = m3u8Url;
  let quality = '未知';

  if (playlistText.includes('#EXT-X-STREAM-INF')) {
    // 主播放列表：选码率最高的变体
    const lines = playlistText.split('\n');
    let best: { bandwidth: number; height: number; uri: string } | null =
      null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line.startsWith('#EXT-X-STREAM-INF')) continue;
      const bandwidth = Number(
        line.match(/BANDWIDTH=(\d+)/)?.[1] || 0
      );
      const res = line.match(/RESOLUTION=(\d+)x(\d+)/);
      const height = res ? Number(res[2]) : 0;
      const uri = (lines[i + 1] || '').trim();
      if (!uri || uri.startsWith('#')) continue;
      if (!best || bandwidth > best.bandwidth) {
        best = { bandwidth, height, uri };
      }
    }
    if (!best) return null;
    quality = best.height > 0 ? qualityFromHeight(best.height) : '未知';
    playlistUrl = new URL(best.uri, m3u8Url).toString();
    const media = await fetchTextWithTimeout(playlistUrl, 4000);
    if (!media) return null;
    playlistText = media.text;
  }

  // 媒体播放列表：取首个分片测吞吐（最多下载 384KB）
  const segmentLine = playlistText
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));
  if (!segmentLine) return null;
  const segmentUrl = new URL(segmentLine, playlistUrl).toString();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  const start = performance.now();
  let bytes = 0;
  try {
    const resp = await fetch(segmentUrl, { signal: controller.signal });
    if (!resp.ok || !resp.body) return null;
    const reader = resp.body.getReader();
    while (bytes < 384 * 1024) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value?.byteLength || 0;
    }
    try {
      await reader.cancel();
    } catch {
      /* ignore */
    }
  } catch {
    if (bytes === 0) return null;
  } finally {
    clearTimeout(timer);
  }
  const elapsedSec = (performance.now() - start) / 1000;
  if (bytes === 0 || elapsedSec <= 0) return null;
  const kbps = bytes / 1024 / elapsedSec;
  return {
    quality,
    loadSpeed: formatSpeedKbps(kbps),
    pingTime,
  };
}

/**
 * 从m3u8地址获取视频质量等级和网络信息
 * 优先快速探测（拉列表+分片），失败时回退到 HLS 播放器实测。
 */
export async function getVideoResolutionFromM3u8(
  m3u8Url: string
): Promise<VideoProbeInfo> {
  const fast = await probeM3u8Fast(m3u8Url).catch(() => null);
  if (fast) return fast;
  return getVideoResolutionFromM3u8Legacy(m3u8Url);
}

async function getVideoResolutionFromM3u8Legacy(
  m3u8Url: string
): Promise<VideoProbeInfo> {
  try {
    // 直接使用m3u8 URL作为视频源，避免CORS问题
    return new Promise((resolve, reject) => {
      const video = document.createElement('video');
      video.muted = true;
      video.preload = 'metadata';

      // 测量网络延迟（ping时间） - 使用m3u8 URL而不是ts文件
      const pingStart = performance.now();
      let pingTime = 0;

      // 测量ping时间（使用m3u8 URL）
      fetch(m3u8Url, { method: 'HEAD', mode: 'no-cors' })
        .then(() => {
          pingTime = performance.now() - pingStart;
        })
        .catch(() => {
          pingTime = performance.now() - pingStart; // 记录到失败为止的时间
        });

      // 固定使用hls.js加载
      const hls = new Hls();

      // 设置超时处理
      const timeout = setTimeout(() => {
        hls.destroy();
        video.remove();
        reject(new Error('Timeout loading video metadata'));
      }, 4000);

      video.onerror = () => {
        clearTimeout(timeout);
        hls.destroy();
        video.remove();
        reject(new Error('Failed to load video metadata'));
      };

      let actualLoadSpeed = '未知';
      let hasSpeedCalculated = false;
      let hasMetadataLoaded = false;

      let fragmentStartTime = 0;

      // 检查是否可以返回结果
      const checkAndResolve = () => {
        if (
          hasMetadataLoaded &&
          (hasSpeedCalculated || actualLoadSpeed !== '未知')
        ) {
          clearTimeout(timeout);
          const width = video.videoWidth;
          if (width && width > 0) {
            hls.destroy();
            video.remove();

            // 根据视频宽度判断视频质量等级，使用经典分辨率的宽度作为分割点
            const quality =
              width >= 3840
                ? '4K' // 4K: 3840x2160
                : width >= 2560
                ? '2K' // 2K: 2560x1440
                : width >= 1920
                ? '1080p' // 1080p: 1920x1080
                : width >= 1280
                ? '720p' // 720p: 1280x720
                : width >= 854
                ? '480p'
                : 'SD'; // 480p: 854x480

            resolve({
              quality,
              loadSpeed: actualLoadSpeed,
              pingTime: Math.round(pingTime),
            });
          } else {
            // webkit 无法获取尺寸，直接返回
            resolve({
              quality: '未知',
              loadSpeed: actualLoadSpeed,
              pingTime: Math.round(pingTime),
            });
          }
        }
      };

      // 监听片段加载开始
      hls.on(Hls.Events.FRAG_LOADING, () => {
        fragmentStartTime = performance.now();
      });

      // 监听片段加载完成，只需首个分片即可计算速度
      hls.on(Hls.Events.FRAG_LOADED, (event: any, data: any) => {
        if (
          fragmentStartTime > 0 &&
          data &&
          data.payload &&
          !hasSpeedCalculated
        ) {
          const loadTime = performance.now() - fragmentStartTime;
          const size = data.payload.byteLength || 0;

          if (loadTime > 0 && size > 0) {
            const speedKBps = size / 1024 / (loadTime / 1000);

            // 立即计算速度，无需等待更多分片
            const avgSpeedKBps = speedKBps;

            if (avgSpeedKBps >= 1024) {
              actualLoadSpeed = `${(avgSpeedKBps / 1024).toFixed(1)} MB/s`;
            } else {
              actualLoadSpeed = `${avgSpeedKBps.toFixed(1)} KB/s`;
            }
            hasSpeedCalculated = true;
            checkAndResolve(); // 尝试返回结果
          }
        }
      });

      hls.loadSource(m3u8Url);
      hls.attachMedia(video);

      // 监听hls.js错误
      hls.on(Hls.Events.ERROR, (event: any, data: any) => {
        console.error('HLS错误:', data);
        if (data.fatal) {
          clearTimeout(timeout);
          hls.destroy();
          video.remove();
          reject(new Error(`HLS播放失败: ${data.type}`));
        }
      });

      // 监听视频元数据加载完成
      video.onloadedmetadata = () => {
        hasMetadataLoaded = true;
        checkAndResolve(); // 尝试返回结果
      };
    });
  } catch (error) {
    throw new Error(
      `Error getting video resolution: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}
