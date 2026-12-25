// VLESS over WebSocket 隧道：用用户订阅里的 CF-WS 节点拉 http 直播流。
// 订阅地址只从环境变量 SUB_URL 读取，仓库内无任何明文凭据。
// 仅支持 http 目标（https 目标在隧道内还需 TLS 客户端，不在范围内）。

interface VlessNode {
  uuid: string;
  host: string;
  port: string;
  path: string;
  hostHeader: string;
}

let nodeCache: { node: VlessNode; at: number } | null = null;

function parseSubscription(text: string): VlessNode | null {
  let decoded = text;
  try {
    decoded = atob(text.trim());
  } catch {
    // 已是明文
  }
  for (const line of decoded.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('vless://')) continue;
    try {
      const u = new URL(t);
      const q = u.searchParams;
      if (q.get('type') !== 'ws') continue;
      return {
        uuid: u.username,
        host: u.hostname,
        port: u.port || '443',
        path: q.get('path') || '/',
        hostHeader: q.get('host') || u.hostname,
      };
    } catch {
      continue;
    }
  }
  return null;
}

async function getNode(): Promise<VlessNode | null> {
  const subUrl = process.env.SUB_URL;
  if (!subUrl) return null;
  if (nodeCache && Date.now() - nodeCache.at < 60 * 60 * 1000) {
    return nodeCache.node;
  }
  try {
    const resp = await fetch(subUrl, {
      headers: { 'User-Agent': 'v2rayN/6.0' },
    });
    if (!resp.ok) return nodeCache?.node ?? null;
    const node = parseSubscription(await resp.text());
    if (node) nodeCache = { node, at: Date.now() };
    return node ?? nodeCache?.node ?? null;
  } catch {
    return nodeCache?.node ?? null;
  }
}

function uuidBytes(s: string): number[] {
  const hex = s.replace(/-/g, '');
  const out: number[] = [];
  for (let i = 0; i < 16; i++) out.push(parseInt(hex.substr(i * 2, 2), 16));
  return out;
}

function vlessHeader(uuid: string, host: string, port: number): Uint8Array {
  const isV4 = /^\d+\.\d+\.\d+\.\d+$/.test(host);
  const isV6 = host.includes(':');
  let addrBytes: number[];
  let type: number;
  if (isV4) {
    type = 1;
    addrBytes = host.split('.').map(Number);
  } else if (isV6) {
    type = 3;
    addrBytes = [];
    const parts = host.split('::');
    const expand = (s: string) =>
      s ? s.split(':').map((p) => parseInt(p || '0', 16)) : [];
    const left = expand(parts[0]);
    const right = parts.length > 1 ? expand(parts[1]) : [];
    const groups = [...left];
    while (groups.length + right.length < 8) groups.push(0);
    groups.push(...right);
    for (const g of groups.slice(0, 8)) {
      addrBytes.push((g >> 8) & 255, g & 255);
    }
  } else {
    type = 2;
    addrBytes = Array.from(new TextEncoder().encode(host));
  }
  const head = [
    0,
    ...uuidBytes(uuid),
    0,
    1,
    (port >> 8) & 255,
    port & 255,
    type,
  ];
  if (type === 2) head.push(addrBytes.length);
  return new Uint8Array([...head, ...addrBytes]);
}

export interface TunnelResponse {
  status: number;
  headers: Map<string, string>;
  body: ReadableStream<Uint8Array>;
  finalUrl: string;
}

async function tunnelOnce(
  node: VlessNode,
  target: URL,
  range: string | null,
  timeoutMs = 20000
): Promise<TunnelResponse> {
  const port = target.port ? parseInt(target.port) : 80;
  const wsResp = await fetch(
    `https://${node.host}:${node.port}${node.path}`,
    {
      headers: {
        Upgrade: 'websocket',
        Host: node.hostHeader,
      },
    }
  );
  const ws = (
    wsResp as unknown as {
      webSocket?: WebSocket & { accept: () => void };
    }
  ).webSocket;
  if (!ws) throw new Error('ws_upgrade_failed');
  ws.accept();

  const reqHead =
    `GET ${target.pathname}${target.search} HTTP/1.1\r\n` +
    `Host: ${target.host}\r\n` +
    'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36\r\n' +
    `Referer: ${target.origin}/\r\n` +
    'Accept: */*\r\n' +
    (range ? `Range: ${range}\r\n` : '') +
    'Connection: close\r\n\r\n';
  const head = vlessHeader(node.uuid, target.hostname, port);
  const payload = new TextEncoder().encode(reqHead);
  const first = new Uint8Array(head.length + payload.length);
  first.set(head);
  first.set(payload, head.length);
  ws.send(first);

  return await new Promise<TunnelResponse>((resolve, reject) => {
    let firstMsg = true;
    let headBuf = new Uint8Array(0);
    let headDone = false;
    let status = 0;
    const headers = new Map<string, string>();
    let chunked = false;
    let contentLength = -1;
    let bodyBytesSent = 0;
    let chunkState: 'size' | 'data' | 'crlf' = 'size';
    let chunkRemaining = 0;
    let pending = new Uint8Array(0);
    let settled = false;

    const transform = new TransformStream<Uint8Array, Uint8Array>();
    const writer = transform.writable.getWriter();
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const reader = transform.readable.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) {
              controller.close();
              break;
            }
            controller.enqueue(value);
          }
        } catch (err) {
          controller.error(err);
        } finally {
          reader.releaseLock();
        }
      },
      cancel() {
        try {
          ws.close();
        } catch {
          // ignore
        }
      },
    });

    const fail = (e: Error) => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(e);
    };

    const timer = setTimeout(() => fail(new Error('tunnel_timeout')), timeoutMs);

    const emitBody = async (bytes: Uint8Array) => {
      if (bytes.length === 0) return;
      bodyBytesSent += bytes.length;
      await writer.write(bytes);
    };

    const processBody = async (bytes: Uint8Array) => {
      if (!chunked) {
        await emitBody(bytes);
        return;
      }
      pending = concat(pending, bytes);
      for (;;) {
        if (chunkState === 'size') {
          const idx = findCrlf(pending);
          if (idx < 0) return;
          const sizeText = new TextDecoder().decode(pending.slice(0, idx));
          const sizePart = sizeText.split(';')[0].trim();
          chunkRemaining = parseInt(sizePart, 16) || 0;
          pending = pending.slice(idx + 2);
          if (chunkRemaining === 0) {
            chunkState = 'crlf';
          } else {
            chunkState = 'data';
          }
        } else if (chunkState === 'data') {
          if (pending.length === 0) return;
          const take = Math.min(pending.length, chunkRemaining);
          await emitBody(pending.slice(0, take));
          pending = pending.slice(take);
          chunkRemaining -= take;
          if (chunkRemaining === 0) chunkState = 'crlf';
        } else {
          if (pending.length < 2) return;
          pending = pending.slice(2);
          chunkState = 'size';
        }
      }
    };

    ws.addEventListener('message', async (event: MessageEvent) => {
      try {
        let data = new Uint8Array(event.data as ArrayBuffer);
        if (firstMsg) {
          firstMsg = false;
          data = data.slice(2 + data[1]);
        }
        if (!headDone) {
          headBuf = concat(headBuf, data);
          const sep = findDoubleCrlf(headBuf);
          if (sep < 0) return;
          const headText = new TextDecoder().decode(headBuf.slice(0, sep));
          const lines = headText.split('\r\n');
          status = parseInt(lines[0].split(' ')[1] || '0');
          for (const line of lines.slice(1)) {
            const i = line.indexOf(':');
            if (i > 0) {
              headers.set(
                line.slice(0, i).trim().toLowerCase(),
                line.slice(i + 1).trim()
              );
            }
          }
          chunked = (headers.get('transfer-encoding') || '').includes(
            'chunked'
          );
          contentLength = parseInt(headers.get('content-length') || '-1');
          headDone = true;
          clearTimeout(timer);
          settled = true;
          resolve({ status, headers, body: stream, finalUrl: target.toString() });
          const rest = headBuf.slice(sep + 4);
          if (rest.length > 0) await processBody(rest);
          return;
        }
        await processBody(data);
        if (
          contentLength >= 0 &&
          bodyBytesSent >= contentLength
        ) {
          try {
            ws.close();
          } catch {
            // ignore
          }
        }
      } catch (e) {
        fail(e as Error);
      }
    });

    ws.addEventListener('close', async () => {
      if (!headDone) {
        fail(new Error('ws_closed_early'));
        return;
      }
      try {
        await writer.close();
      } catch {
        // ignore
      }
    });
    ws.addEventListener('error', () => {
      if (!headDone) fail(new Error('ws_error'));
    });
  });
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

function findCrlf(buf: Uint8Array): number {
  for (let i = 0; i + 1 < buf.length; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10) return i;
  }
  return -1;
}

function findDoubleCrlf(buf: Uint8Array): number {
  for (let i = 0; i + 3 < buf.length; i++) {
    if (
      buf[i] === 13 &&
      buf[i + 1] === 10 &&
      buf[i + 2] === 13 &&
      buf[i + 3] === 10
    ) {
      return i;
    }
  }
  return -1;
}

/** 经 VLESS 隧道抓取 http 目标，自动跟随重定向（最多 3 次）。 */
export async function tunnelFetch(
  target: URL,
  range: string | null = null,
  timeoutMs = 20000
): Promise<TunnelResponse | null> {
  if (target.protocol !== 'http:') return null;
  const node = await getNode();
  if (!node) return null;
  let current = target;
  for (let hop = 0; hop <= 3; hop++) {
    let resp: TunnelResponse;
    try {
      resp = await tunnelOnce(node, current, range, timeoutMs);
    } catch {
      return null;
    }
    resp.finalUrl = current.toString();
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      // 排空重定向响应体
      try {
        const reader = resp.body.getReader();
        for (;;) {
          const { done } = await reader.read();
          if (done) break;
        }
      } catch {
        // ignore
      }
      if (!loc) return resp;
      try {
        current = new URL(loc, current);
      } catch {
        return resp;
      }
      if (current.protocol !== 'http:') return null;
      continue;
    }
    return resp;
  }
  return null;
}

export async function tunnelProbe(url: string): Promise<boolean> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  const resp = await tunnelFetch(target, null, 10000);
  if (!resp || resp.status !== 200) return false;
  const reader = resp.body.getReader();
  let text = '';
  const decoder = new TextDecoder();
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    text += decoder.decode(value, { stream: true });
    if (total > 200000) break;
  }
  try {
    await reader.cancel();
  } catch {
    // ignore
  }
  if (!text.includes('#EXTM3U')) return false;
  let finalBase = target;
  try {
    finalBase = new URL(resp.finalUrl);
  } catch {
    // ignore
  }
  let playlistText = text;
  let base = finalBase;
  if (playlistText.includes('#EXT-X-STREAM-INF')) {
    const variant = playlistText
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'));
    if (!variant) return false;
    try {
      base = new URL(variant, finalBase);
    } catch {
      return false;
    }
    const vresp = await tunnelFetch(base, null, 10000);
    if (!vresp || vresp.status !== 200) return false;
    playlistText = await new Response(vresp.body).text();
    try {
      base = new URL(vresp.finalUrl);
    } catch {
      // ignore
    }
  }
  const segment = playlistText
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));
  if (!segment) return false;
  try {
    const segUrl = new URL(segment, base);
    const sresp = await tunnelFetch(segUrl, 'bytes=0-65535', 10000);
    if (!sresp) return false;
    const ok = sresp.status === 200 || sresp.status === 206;
    try {
      await sresp.body.cancel();
    } catch {
      // ignore
    }
    return ok;
  } catch {
    return false;
  }
}
