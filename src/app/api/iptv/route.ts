import { NextResponse } from 'next/server';

import { getEdgeCache, setEdgeCache } from '@/lib/edge-cache';

import liveProbe from '../../../../ops/live-probe.json';

export const runtime = 'edge';

/**
 * IPTV 直播频道聚合：合并多个 GitHub 公开播放列表，去重后按
 * 央视 / 卫视 / 广东 / 香港 / 澳门 / 台湾 / 海外 分组返回。
 * 每个频道保留最多 5 条线路（https 优先），前端播放失败自动切下一条。
 * 服务端缓存 6 小时；单个数据源拉取失败不影响其他源。
 */

interface RawEntry {
  name: string;
  logo: string;
  group: string;
  url: string;
  source: string;
}

interface Channel {
  name: string;
  logo: string;
  urls: string[];
  playable?: boolean;
  probeMs?: number;
}

interface ProbeEntry {
  ok: boolean;
  ms?: number;
  okUrls?: string[];
}

const bundledProbeResults =
  (liveProbe as { results?: Record<string, ProbeEntry> }).results || {};

// 探活结果运行时从仓库读取（避免构建缓存把旧数据打进包），Edge Cache 30 分钟缓存
const PROBE_CACHE_KEY = 'iptv:probe-results:v1';
const PROBE_CACHE_TTL_SEC = 30 * 60;

async function getProbeResults(): Promise<Record<string, ProbeEntry>> {
  const cached = await getEdgeCache<Record<string, ProbeEntry>>(
    PROBE_CACHE_KEY
  );
  if (cached) return cached;

  try {
    const resp = await fetch(
      'https://raw.githubusercontent.com/zzh0916/MoonTV/main/ops/live-probe.json',
      { signal: AbortSignal.timeout(8000) }
    );
    if (resp.ok) {
      const data = (await resp.json()) as {
        results?: Record<string, ProbeEntry>;
      };
      const results = data.results || {};
      await setEdgeCache(PROBE_CACHE_KEY, results, PROBE_CACHE_TTL_SEC);
      return results;
    }
  } catch {
    // 忽略，回退到打包内数据
  }
  return bundledProbeResults;
}

interface ChannelsData {
  groups: { name: string; channels: Channel[] }[];
  total: number;
  updatedAt: string;
}

function applyProbe(
  data: ChannelsData,
  probeResults: Record<string, ProbeEntry>
): ChannelsData {
  return {
    ...data,
    groups: data.groups.map((g) => ({
      name: g.name,
      channels: g.channels
        .map((c) => {
          const probe = probeResults[c.name];
          if (!probe) return c;
          const okSet = new Set(probe.okUrls || []);
          const urls = [...c.urls].sort((a, b) => {
            const ao = okSet.has(a) ? 1 : 0;
            const bo = okSet.has(b) ? 1 : 0;
            return bo - ao;
          });
          return { ...c, urls, playable: probe.ok, probeMs: probe.ms };
        })
        .sort((a, b) => {
          const pa = a.playable ? 0 : a.playable === false ? 2 : 1;
          const pb = b.playable ? 0 : b.playable === false ? 2 : 1;
          if (pa !== pb) return pa - pb;
          return g.name === '央视'
            ? cctvOrder(a.name) - cctvOrder(b.name)
            : a.name.localeCompare(b.name, 'zh-CN');
        }),
    })),
  };
}

const CHANNELS_CACHE_KEY = 'iptv:channels:v2';
const CACHE_TTL_SEC = 6 * 60 * 60;

const SOURCES: { tag: string; url: string; cap?: number; groupFilter?: string }[] = [
  { tag: 'cn', url: 'https://iptv-org.github.io/iptv/countries/cn.m3u' },
  { tag: 'hk', url: 'https://iptv-org.github.io/iptv/countries/hk.m3u' },
  { tag: 'mo', url: 'https://iptv-org.github.io/iptv/countries/mo.m3u' },
  { tag: 'tw', url: 'https://iptv-org.github.io/iptv/countries/tw.m3u' },
  { tag: 'jp', url: 'https://iptv-org.github.io/iptv/countries/jp.m3u' },
  { tag: 'kr', url: 'https://iptv-org.github.io/iptv/countries/kr.m3u' },
  { tag: 'news', url: 'https://iptv-org.github.io/iptv/categories/news.m3u', cap: 40 },
  { tag: 'movies', url: 'https://iptv-org.github.io/iptv/categories/movies.m3u', cap: 30 },
  { tag: 'sports', url: 'https://iptv-org.github.io/iptv/categories/sports.m3u', cap: 30 },
  { tag: 'kids', url: 'https://iptv-org.github.io/iptv/categories/kids.m3u', cap: 20 },
  { tag: 'music', url: 'https://iptv-org.github.io/iptv/categories/music.m3u', cap: 20 },
  { tag: 'zho', url: 'https://iptv-org.github.io/iptv/languages/zho.m3u' },
  { tag: 'cn', url: 'https://raw.githubusercontent.com/iptv-org/iptv/master/streams/cn.m3u' },
  { tag: 'hk', url: 'https://raw.githubusercontent.com/iptv-org/iptv/master/streams/hk.m3u' },
  { tag: 'mo', url: 'https://raw.githubusercontent.com/iptv-org/iptv/master/streams/mo.m3u' },
  { tag: 'tw', url: 'https://raw.githubusercontent.com/iptv-org/iptv/master/streams/tw.m3u' },
  { tag: 'burning', url: 'https://raw.githubusercontent.com/BurningC4/Chinese-IPTV/master/TV-IPV4.m3u' },
  { tag: 'cn', url: 'https://raw.githubusercontent.com/jk2024988/TV2024/main/A005HB.m3u' },
  { tag: 'cn', url: 'https://raw.githubusercontent.com/jk2024988/TV2024/main/02655.m3u' },
  { tag: 'yuechan', url: 'https://raw.githubusercontent.com/YueChan/Live/main/IPTV.m3u' },
  { tag: 'fan', url: 'https://raw.githubusercontent.com/fanmingming/live/main/tv/m3u/index.m3u' },
  // 广东/广州动态源：iptv-api 的 fork 每日自动更新并提交 result.m3u，
  // 只取广东分组，随本站 6 小时缓存自动刷新。
  // 2026-12-16 实测换源：原 80947108/guovin 与 xiongjian83/TV1 广东组仅 3/14 频道可达；
  // XinMan939/iptv-api 10/13 可达（广州综合/新闻/南国都市、广东民生/影视/少儿等），
  // JE668 补南国都市4K，xiongjian83 保留补大湾区卫视/广东体育。
  {
    tag: 'gd-dynamic',
    url: 'https://raw.githubusercontent.com/XinMan939/iptv-api/master/output/result.m3u',
    groupFilter: '广东',
  },
  {
    tag: 'gd-dynamic',
    url: 'https://raw.githubusercontent.com/xiongjian83/TV1/master/output/result.m3u',
    groupFilter: '广东',
  },
  {
    tag: 'gd-dynamic',
    url: 'https://raw.githubusercontent.com/JE668/iptv-api/master/output/result.m3u',
    groupFilter: '广东',
  },
  {
    // 2026-12-19 广东卫视连续两天全灭后实测补回：此源广东卫视 2/6 可达
    tag: 'gd-dynamic',
    url: 'https://raw.githubusercontent.com/80947108/guovin/master/output/result.m3u',
    groupFilter: '广东',
  },
];

// iptv-org 英文名 → 中文名（主要频道）
const NAME_MAP: Record<string, string> = {
  'Guangdong Satellite TV': '广东卫视',
  'Guangzhou TV': '广州台',
  '广州综合': '广州台',
  '广州影视频道': '广州影视',
  '广州竞赛频道': '广州竞赛',
  'Shenzhen Satellite TV': '深圳卫视',
  Jade: '翡翠台',
  'Golden Jade': '翡翠台',
  'Phoenix Chinese Channel': '凤凰卫视中文台',
  'Phoenix InfoNews Channel': '凤凰卫视资讯台',
  'HOY TV': 'HOY TV',
  'HOY Infotainment': 'HOY资讯台',
  ViuTV: 'ViuTV',
  'RTHK TV 31': '港台电视31',
  'RTHK TV 32': '港台电视32',
  'RTHK TV 33': '港台电视33',
  'RTHK TV 34': '港台电视34',
  'RTHK TV 35': '港台电视35',
  'Canal Macau': '澳门台',
  'Lotus TV': '莲花卫视',
  'TDM Ou Mun': '澳视澳门',
  'TDM-Macau Satellite': '澳门卫视',
  'TDM Entertainment': '澳视娱乐',
  'TDM Information': '澳视资讯',
  'TDM Sports': '澳视体育',
  'Anhui TV': '安徽卫视',
  'Beijing Satellite TV': '北京卫视',
  'Beijing Satellite TV HD': '北京卫视',
  'Hunan Satellite TV': '湖南卫视',
  'Zhejiang Satellite TV': '浙江卫视',
  'Jiangsu Satellite TV': '江苏卫视',
  'Dragon Television': '东方卫视',
  'Sichuan Satellite TV': '四川卫视',
  'Henan Satellite TV': '河南卫视',
  'Hubei Satellite TV': '湖北卫视',
  'Shandong Satellite TV': '山东卫视',
  'Liaoning Satellite TV': '辽宁卫视',
  'Heilongjiang Satellite TV': '黑龙江卫视',
  'Jilin Satellite TV': '吉林卫视',
  'Hebei Satellite TV': '河北卫视',
  'Shanxi Satellite TV': '山西卫视',
  'Shaanxi Satellite TV': '陕西卫视',
  'Gansu Satellite TV': '甘肃卫视',
  'Qinghai Satellite TV': '青海卫视',
  'Ningxia Satellite TV': '宁夏卫视',
  'Xinjiang Satellite TV': '新疆卫视',
  'Xizang Satellite TV': '西藏卫视',
  'Inner Mongolia Satellite TV': '内蒙古卫视',
  'Guangxi Satellite TV': '广西卫视',
  'Yunnan Satellite TV': '云南卫视',
  'Guizhou Satellite TV': '贵州卫视',
  'Jiangxi Satellite TV': '江西卫视',
  'Fujian Satellite TV': '东南卫视',
  'Hainan Satellite TV': '海南卫视',
  'Chongqing Satellite TV': '重庆卫视',
  'Tianjin Satellite TV': '天津卫视',
  'Bingtuan Satellite TV': '兵团卫视',
  'Yanbian Satellite TV': '延边卫视',
  'Xiamen Satellite TV': '厦门卫视',
  'Sanmenxia Satellite TV': '三门峡卫视',
};

function cleanName(raw: string): string {
  return raw
    .replace(/\[(Geo-blocked|Not 24\/7)\]/gi, '')
    .replace(/\((\d{3,4}p|4K|8K|HD|SD|576i|1080i)\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function dedupKey(name: string): string {
  const cctv = name.match(/CCTV[-\s]?(\d{1,2}\+?|4K|8K|\+)/i);
  if (cctv) return `CCTV-${cctv[1].toUpperCase()}`;
  return name
    .toLowerCase()
    .replace(/[\s\-_·]/g, '')
    .replace(/(高清|hd|综合|财经|综艺|中文国际|体育|电影|电视剧|纪录|科教|戏曲|社会与法|新闻|少儿|音乐|奥林匹克|农业农村)$/, '');
}

const STANDARD_PORTS = new Set(['', '80', '443', '8080', '8443', '2052', '2053', '2082', '2083', '2086', '2087', '2095', '2096']);

/** 线路可用性评分：https 标准端口最高；http 非标准端口浏览器与边缘代理都连不上，直接丢弃 */
function lineScore(url: string): number {
  try {
    const u = new URL(url);
    const std = STANDARD_PORTS.has(u.port);
    if (u.protocol === 'https:') return std ? 3 : 1;
    return std ? 2 : 0;
  } catch {
    return 0;
  }
}

function parseM3u(text: string, source: string): RawEntry[] {
  const lines = text.split(/\r?\n/);
  const out: RawEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXTINF')) continue;
    const url = (lines[i + 1] || '').trim();
    if (!url.startsWith('http')) continue;
    const logo = line.match(/tvg-logo="([^"]*)"/)?.[1] || '';
    const group = line.match(/group-title="([^"]*)"/)?.[1] || '';
    const tvgName = line.match(/tvg-name="([^"]*)"/)?.[1] || '';
    const display = line.split(',').pop()?.trim() || '';
    const rawName = /[\u4e00-\u9fff]/.test(tvgName) ? tvgName : display;
    const cleaned = cleanName(rawName);
    if (!cleaned) continue;
    // score 0 = http 非标准端口：浏览器与 CF 都连不上，但 VPS 中继可以，保留排最后
    // 已知挂错台标的线路（标称 CCTV-1 实为花垣综合），直接丢弃
    if (url.includes('liveplay-srs.voc.com.cn/hls/tv/134_180adf')) continue;
    out.push({
      name: NAME_MAP[cleaned] || cleaned,
      logo,
      group,
      url,
      source,
    });
  }
  return out;
}

function categorize(entry: RawEntry): string {
  const n = entry.name;
  if (entry.source === 'gd-dynamic') return '广东';
  if (
    /广东|广州|深圳|珠江|南方|大湾区|佛山|东莞|中山|珠海|汕头|潮汕|潮州|惠州|江门|肇庆|湛江|茂名|阳江|清远|韶关|梅州|汕尾|河源|揭阳|云浮|guangdong|guangzhou|shenzhen|dongguan|foshan|zhuhai|zhongshan|huizhou|jiangmen|chaozhou|shantou|zhanjiang|maoming|zhaoqing|shaoguan|qingyuan|meizhou|heyuan|shanwei|jieyang|yunfu|yangjiang/i.test(
      n
    )
  ) {
    return '广东';
  }
  if (
    entry.source === 'hk' ||
    /凤凰|翡翠|viu|hoy|rthk|港台|tvb|香港|jade|phoenix|明珠/i.test(n)
  ) {
    return '香港';
  }
  if (entry.source === 'mo' || /澳视|澳门|莲花|tdm|macau/i.test(n)) {
    return '澳门';
  }
  if (entry.source === 'tw') return '台湾';
  if (/^CCTV|央视|中央/i.test(n)) return '央视';
  if (entry.source === 'news') return '海外·新闻';
  if (entry.source === 'movies') return '海外·影视';
  if (entry.source === 'sports') return '海外·体育';
  if (['jp', 'kr', 'kids', 'music'].includes(entry.source)) return '海外·其他';
  if (/卫视|satellite/i.test(n)) return '卫视';
  if (['cn', 'yuechan', 'fan', 'burning'].includes(entry.source)) return '地方台';
  return '其他';
}

const GROUP_ORDER = [
  '央视',
  '卫视',
  '广东',
  '香港',
  '澳门',
  '台湾',
  '地方台',
  '海外·新闻',
  '海外·影视',
  '海外·体育',
  '海外·其他',
  '其他',
];

async function fetchSource(
  src: (typeof SOURCES)[number]
): Promise<RawEntry[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const resp = await fetch(src.url, {
      headers: { 'User-Agent': 'Mozilla/5.0 MoonTV-IPTV' },
      signal: controller.signal,
    });
    if (!resp.ok) return [];
    const text = (await resp.text()).slice(0, 3_000_000);
    let entries = parseM3u(text, src.tag);
    if (src.groupFilter) {
      // 广东动态源的广东卫视/深圳卫视等常被放在「卫视频道」分组，
      // 只按分组过滤会把可达线路（实测 kylintv https 线）滤掉，故广东频道名也放行
      entries = entries.filter(
        (e) =>
          e.group.includes(src.groupFilter!) ||
          /广东|广州|深圳|珠江|南方|大湾区|佛山|东莞|中山|珠海|汕头|江门/.test(
            e.name
          )
      );
    }
    if (src.cap) {
      // 海外分类源量大：https 优先，截取上限
      entries = [
        ...entries.filter((e) => e.url.startsWith('https://')),
        ...entries.filter((e) => !e.url.startsWith('https://')),
      ].slice(0, src.cap);
    }
    return entries;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function cctvOrder(name: string): number {
  const m = name.match(/CCTV[-\s]?(\d{1,2})(\+)?/i);
  if (!m) return 999;
  return parseInt(m[1], 10) * 10 + (m[2] ? 1 : 0);
}

async function buildChannels() {
  const all = (await Promise.all(SOURCES.map(fetchSource))).flat();
  const byKey = new Map<string, { channel: Channel; category: string }>();
  // 中文源优先（名称更友好）：yuechan/fan 先入，其余后补线路
  const ordered = [
    ...all.filter((e) => ['yuechan', 'fan', 'burning'].includes(e.source)),
    ...all.filter((e) => !['yuechan', 'fan', 'burning'].includes(e.source)),
  ];
  for (const entry of ordered) {
    const key = dedupKey(entry.name);
    const existing = byKey.get(key);
    if (existing) {
      // 先多收线路，最后统一按评分+域名多样性截取，避免靠前源把名额占满
      // （2026-12-19 广东卫视补源后线路进不来就是这个原因）
      if (
        existing.channel.urls.length <
          (existing.category === '广东' ? 60 : 24) &&
        !existing.channel.urls.includes(entry.url)
      ) {
        existing.channel.urls.push(entry.url);
      }
      if (!existing.channel.logo && entry.logo) {
        existing.channel.logo = entry.logo;
      }
      // 中文名优先展示
      if (
        /[\u4e00-\u9fff]/.test(entry.name) &&
        !/[\u4e00-\u9fff]/.test(existing.channel.name)
      ) {
        existing.channel.name = entry.name;
      }
    } else {
      byKey.set(key, {
        channel: { name: entry.name, logo: entry.logo, urls: [entry.url] },
        category: categorize(entry),
      });
    }
  }

  for (const { channel, category } of Array.from(byKey.values())) {
    const cap = category === '广东' ? 12 : 5;
    const sorted = [...channel.urls].sort((a, b) => lineScore(b) - lineScore(a));
    const picked: string[] = [];
    const perHost = new Map<string, number>();
    for (const url of sorted) {
      if (picked.length >= cap) break;
      let host = '';
      try {
        host = new URL(url).host;
      } catch {
        continue;
      }
      if ((perHost.get(host) || 0) >= 2) continue;
      perHost.set(host, (perHost.get(host) || 0) + 1);
      picked.push(url);
    }
    channel.urls = picked;
  }

  const groups = new Map<string, Channel[]>();
  for (const { channel, category } of Array.from(byKey.values())) {
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category)!.push(channel);
  }
  const result = GROUP_ORDER.filter((g) => groups.has(g)).map((g) => {
    const channels = groups.get(g)!;
    channels.sort((a, b) =>
      g === '央视'
        ? cctvOrder(a.name) - cctvOrder(b.name)
        : a.name.localeCompare(b.name, 'zh-CN')
    );
    return { name: g, channels };
  });
  return {
    groups: result,
    total: result.reduce((sum, g) => sum + g.channels.length, 0),
    updatedAt: new Date().toISOString(),
  };
}

export async function GET() {
  let data = await getEdgeCache<ChannelsData>(CHANNELS_CACHE_KEY);
  if (!data) {
    data = await buildChannels();
    if (data.total > 0) {
      await setEdgeCache(CHANNELS_CACHE_KEY, data, CACHE_TTL_SEC);
    }
  }
  const probeResults = await getProbeResults();
  return NextResponse.json(applyProbe(data, probeResults), {
    headers: { 'Cache-Control': 'private, max-age=300' },
  });
}
