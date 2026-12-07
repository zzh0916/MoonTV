// 每周探活：经生产站预检接口测全部频道线路，结果写入 ops/live-probe.json
// 由 GitHub Actions 运行；令牌走 PROBE_TOKEN 环境变量（Actions Secret）。
import { writeFileSync } from 'node:fs';

const BASE = process.env.SITE_BASE || 'https://zzh0916.dpdns.org';
const TOKEN = process.env.PROBE_TOKEN;
if (!TOKEN) {
  console.error('PROBE_TOKEN missing');
  process.exit(1);
}

const headers = { 'x-probe-token': TOKEN };

async function fetchChannels() {
  const resp = await fetch(`${BASE}/api/iptv`, { headers });
  if (!resp.ok) throw new Error(`iptv ${resp.status}`);
  const data = await resp.json();
  if (Array.isArray(data.channels)) return data.channels;
  const out = [];
  for (const g of data.groups || []) {
    for (const c of g.channels || []) out.push(c);
  }
  return out;
}

function linesToProbe(channel) {
  const picked = [];
  for (const url of channel.urls.slice(0, 3)) picked.push(url);
  for (const url of channel.urls) {
    if (url.includes('74.91.26.218:82') && !picked.includes(url)) {
      picked.push(url);
    }
  }
  return picked.slice(0, 4);
}

async function probeBatch(urls) {
  const resp = await fetch(`${BASE}/api/iptv-probe`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ urls }),
  });
  if (!resp.ok) throw new Error(`probe ${resp.status}`);
  const data = await resp.json();
  return data.results || [];
}

async function main() {
  const channels = await fetchChannels();
  console.log(`channels: ${channels.length}`);
  if (channels.length === 0) {
    throw new Error('no channels returned, abort without overwriting results');
  }
  const jobs = [];
  for (const ch of channels) {
    for (const url of linesToProbe(ch)) {
      jobs.push({ name: ch.name, url });
    }
  }
  console.log(`probe jobs: ${jobs.length}`);

  const results = {};
  const BATCH = 12;
  const PARALLEL = 3;
  let done = 0;
  for (let i = 0; i < jobs.length; i += BATCH * PARALLEL) {
    const slice = jobs.slice(i, i + BATCH * PARALLEL);
    const batches = [];
    for (let j = 0; j < slice.length; j += BATCH) {
      batches.push(slice.slice(j, j + BATCH));
    }
    await Promise.all(
      batches.map(async (batch) => {
        try {
          const probed = await probeBatch(batch.map((b) => b.url));
          const byUrl = new Map(probed.map((r) => [r.url, r]));
          for (const job of batch) {
            const r = byUrl.get(job.url);
            if (!results[job.name]) {
              results[job.name] = { ok: false, okUrls: [] };
            }
            if (r?.ok) {
              results[job.name].ok = true;
              results[job.name].okUrls.push(job.url);
              if (
                results[job.name].ms === undefined ||
                (r.ms ?? 99999) < results[job.name].ms
              ) {
                results[job.name].ms = r.ms;
              }
            }
          }
        } catch (e) {
          console.error('batch failed:', e.message);
        }
      })
    );
    done += slice.length;
    console.log(`progress: ${done}/${jobs.length}`);
    await new Promise((r) => setTimeout(r, 2000));
  }

  const playable = Object.values(results).filter((r) => r.ok).length;
  console.log(`playable: ${playable}/${channels.length}`);
  writeFileSync(
    'ops/live-probe.json',
    JSON.stringify(
      { generatedAt: new Date().toISOString(), results },
      null,
      2
    ) + '\n'
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
