/* 配置订阅：从远程 URL 拉取 config.json 格式的配置（明文 JSON 或 base58 编码 JSON，兼容 LunaTV 订阅格式）。
 * 拉取或校验失败时返回 null，由调用方回退到内置配置，保证站点可用性。
 * 本文件无外部依赖，便于独立测试。 */

export interface RemoteApiSite {
  api: string;
  name: string;
  detail?: string;
}

export interface RemoteConfigStruct {
  cache_time?: number;
  api_site: {
    [key: string]: RemoteApiSite;
  };
  custom_category?: {
    name?: string;
    type: 'movie' | 'tv';
    query: string;
  }[];
}

const BASE58_ALPHABET =
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** base58 解码为 UTF-8 字符串，失败返回 null */
export function base58DecodeToString(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  const bytes: number[] = [0];
  for (const ch of text) {
    const idx = BASE58_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    let carry = idx;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  // 前导 '1' 对应前导零字节
  let leadingZeros = 0;
  while (leadingZeros < text.length && text[leadingZeros] === '1') {
    leadingZeros++;
  }
  const all = new Uint8Array(leadingZeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    all[leadingZeros + i] = bytes[bytes.length - 1 - i];
  }
  try {
    return new TextDecoder().decode(all);
  } catch {
    return null;
  }
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * 校验并清洗远程配置：只保留结构合法的源与分类。
 * 合法源少于 5 个时视为不可信（防止截断/错误配置清空数据源），返回 null。
 */
export function validateRemoteConfig(
  raw: unknown
): RemoteConfigStruct | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const apiSiteRaw = obj.api_site;
  if (!apiSiteRaw || typeof apiSiteRaw !== 'object') return null;

  const api_site: RemoteConfigStruct['api_site'] = {};
  for (const [key, value] of Object.entries(
    apiSiteRaw as Record<string, unknown>
  )) {
    if (!key || typeof key !== 'string') continue;
    if (!value || typeof value !== 'object') continue;
    const site = value as Record<string, unknown>;
    if (!isHttpUrl(site.api)) continue;
    const name =
      typeof site.name === 'string' && site.name.trim()
        ? site.name.trim()
        : key;
    const entry: RemoteApiSite = { api: site.api, name };
    if (isHttpUrl(site.detail)) entry.detail = site.detail;
    api_site[key] = entry;
  }
  if (Object.keys(api_site).length < 5) return null;

  const custom_category: RemoteConfigStruct['custom_category'] = [];
  if (Array.isArray(obj.custom_category)) {
    for (const item of obj.custom_category) {
      if (!item || typeof item !== 'object') continue;
      const c = item as Record<string, unknown>;
      if (c.type !== 'movie' && c.type !== 'tv') continue;
      if (typeof c.query !== 'string' || !c.query.trim()) continue;
      custom_category.push({
        name: typeof c.name === 'string' ? c.name : undefined,
        type: c.type,
        query: c.query,
      });
    }
  }

  const cache_time =
    typeof obj.cache_time === 'number' && obj.cache_time > 0
      ? obj.cache_time
      : undefined;

  return { cache_time, api_site, custom_category };
}

/** 解析订阅文本：先按 JSON 解析，失败再按 base58 编码的 JSON 解析 */
export function parseRemoteConfigText(
  text: string
): RemoteConfigStruct | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return validateRemoteConfig(JSON.parse(trimmed));
  } catch {
    // 继续尝试 base58
  }
  const decoded = base58DecodeToString(trimmed);
  if (!decoded) return null;
  try {
    return validateRemoteConfig(JSON.parse(decoded));
  } catch {
    return null;
  }
}

/** 拉取远程配置，带超时；任何失败返回 null */
export async function fetchRemoteConfig(
  url: string,
  timeoutMs = 8000
): Promise<RemoteConfigStruct | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'application/json, text/plain, */*',
      },
    });
    if (!resp.ok) return null;
    const text = await resp.text();
    // 配置文件不应超过 2MB，防异常响应
    if (text.length > 2_000_000) return null;
    return parseRemoteConfigText(text);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
