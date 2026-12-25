import { getEdgeCache, setEdgeCache } from '@/lib/edge-cache';

/**
 * 豆瓣接口服务端拉取：重试 + bid cookie + 边缘/兜底缓存。
 * - 最多 3 次尝试，间隔递增；每次带随机 bid cookie。
 * - 成功结果写入 Edge Cache（30 分钟新鲜期，24 小时陈旧兜底期）。
 */

const FRESH_TTL_SEC = 30 * 60;
const STALE_TTL_SEC = 24 * 60 * 60;

interface CachedPayload {
  data: unknown;
  fetchedAt: number;
}

function randomBid(): string {
  const chars =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let bid = '';
  for (let i = 0; i < 11; i++) {
    bid += chars[Math.floor(Math.random() * chars.length)];
  }
  return bid;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function attemptFetch(url: string): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
        Referer: 'https://movie.douban.com/',
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        Origin: 'https://movie.douban.com',
        Cookie: `bid=${randomBid()}`,
      },
    });
    if (!resp.ok) return null;
    const text = await resp.text();
    const trimmed = text.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
    return JSON.parse(trimmed) as unknown;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 拉取豆瓣 JSON。成功返回数据；全部尝试失败时返回兜底缓存（可能为 null）。
 */
export async function fetchDoubanJson<T>(url: string): Promise<T | null> {
  const cacheKey = `douban:${url}`;
  const cached = await getEdgeCache<CachedPayload>(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < FRESH_TTL_SEC * 1000) {
    return cached.data as T;
  }

  const delays = [0, 400, 1000];
  for (const delay of delays) {
    if (delay > 0) await sleep(delay);
    const data = await attemptFetch(url);
    if (data !== null) {
      await setEdgeCache(
        cacheKey,
        { data, fetchedAt: Date.now() },
        STALE_TTL_SEC
      );
      return data as T;
    }
  }

  if (cached && Date.now() - cached.fetchedAt < STALE_TTL_SEC * 1000) {
    return cached.data as T;
  }
  return null;
}
