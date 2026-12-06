/**
 * 豆瓣接口服务端拉取：重试 + bid cookie + 内存兜底缓存。
 * 豆瓣会对机房 IP 间歇性返回 302/403 或慢响应，单次失败不应直接让页面报错：
 * - 最多 3 次尝试，间隔递增；每次带随机 bid cookie（豆瓣反爬常用校验）。
 * - 成功结果写入内存缓存（30 分钟新鲜期）；全部失败时回退到最近一次成功结果（最长 24 小时）。
 */

const FRESH_TTL = 30 * 60 * 1000;
const STALE_TTL = 24 * 60 * 60 * 1000;

const cache = new Map<string, { data: unknown; fetchedAt: number }>();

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
    // 豆瓣反爬会返回 HTML 验证页或 302 落地页，不是 JSON 就视为失败重试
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
  const cached = cache.get(url);
  if (cached && Date.now() - cached.fetchedAt < FRESH_TTL) {
    return cached.data as T;
  }

  const delays = [0, 400, 1000];
  for (const delay of delays) {
    if (delay > 0) await sleep(delay);
    const data = await attemptFetch(url);
    if (data !== null) {
      cache.set(url, { data, fetchedAt: Date.now() });
      return data as T;
    }
  }

  if (cached && Date.now() - cached.fetchedAt < STALE_TTL) {
    return cached.data as T;
  }
  return null;
}
