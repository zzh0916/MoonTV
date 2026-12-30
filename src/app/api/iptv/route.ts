import { NextResponse } from 'next/server';

import { getEdgeCache, setEdgeCache } from '@/lib/edge-cache';

import liveChannels from '../../../../ops/live-channels.json';
import liveProbe from '../../../../ops/live-probe.json';

export const runtime = 'edge';

/**
 * IPTV 直播频道接口：
 * 25 个公开播放列表的抓取、去重与域名多样性截取已迁移至 GitHub Actions
 * （scripts/build-live-channels.mjs -> ops/live-channels.json），
 * 边缘节点仅需读取静态快照（Edge Cache 6 小时）并合并探活结果（30 分钟），
 * 彻底消除冷启动子请求膨胀与 Worker CPU 解析压力。
 */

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

interface ChannelsData {
  groups: { name: string; channels: Channel[] }[];
  total: number;
  updatedAt: string;
}

const bundledChannels = liveChannels as ChannelsData;
const bundledProbeResults =
  (liveProbe as { results?: Record<string, ProbeEntry> }).results || {};

const CHANNELS_CACHE_KEY = 'iptv:channels:v3';
const CHANNELS_CACHE_TTL_SEC = 6 * 60 * 60;
const PROBE_CACHE_KEY = 'iptv:probe-results:v1';
const PROBE_CACHE_TTL_SEC = 30 * 60;

function cctvOrder(name: string): number {
  const m = name.match(/CCTV[-\s]?(\d{1,2})(\+)?/i);
  if (!m) return 999;
  return parseInt(m[1], 10) * 10 + (m[2] ? 1 : 0);
}

async function getChannels(): Promise<ChannelsData> {
  const cached = await getEdgeCache<ChannelsData>(CHANNELS_CACHE_KEY);
  if (cached && cached.total > 0) return cached;

  try {
    const resp = await fetch(
      'https://raw.githubusercontent.com/zzh0916/MoonTV/main/ops/live-channels.json',
      { signal: AbortSignal.timeout(8000) }
    );
    if (resp.ok) {
      const data = (await resp.json()) as ChannelsData;
      if (data && Array.isArray(data.groups) && data.total > 0) {
        await setEdgeCache(CHANNELS_CACHE_KEY, data, CHANNELS_CACHE_TTL_SEC);
        return data;
      }
    }
  } catch {
    // 忽略，回退到打包内静态快照
  }
  return bundledChannels;
}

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

export async function GET() {
  const [channels, probeResults] = await Promise.all([
    getChannels(),
    getProbeResults(),
  ]);
  return NextResponse.json(applyProbe(channels, probeResults), {
    headers: { 'Cache-Control': 'private, max-age=300' },
  });
}
