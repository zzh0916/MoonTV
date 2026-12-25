const MAX_MEMORY_ENTRIES = 200;

interface MemoryEntry<T> {
  value: T;
  expiresAt: number;
}

const memoryStore = new Map<string, MemoryEntry<unknown>>();

function getDefaultCache(): Cache | null {
  try {
    const c = (globalThis as unknown as { caches?: { default?: Cache } }).caches
      ?.default;
    return c ?? null;
  } catch {
    return null;
  }
}

function toCacheUrl(key: string): string {
  return `https://moontv-edge-cache.internal/${encodeURIComponent(key)}`;
}

function setMemoryEntry<T>(key: string, value: T, ttlSeconds: number): void {
  if (ttlSeconds <= 0) return;
  if (memoryStore.has(key)) {
    memoryStore.delete(key);
  }
  memoryStore.set(key, {
    value,
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
  while (memoryStore.size > MAX_MEMORY_ENTRIES) {
    const oldest = memoryStore.keys().next().value;
    if (!oldest) break;
    memoryStore.delete(oldest);
  }
}

export async function getEdgeCache<T>(key: string): Promise<T | null> {
  const mem = memoryStore.get(key) as MemoryEntry<T> | undefined;
  if (mem) {
    if (Date.now() < mem.expiresAt) {
      return mem.value;
    }
    memoryStore.delete(key);
  }

  const cfCache = getDefaultCache();
  if (!cfCache) return null;

  try {
    const match = await cfCache.match(toCacheUrl(key));
    if (!match) return null;
    const parsed = (await match.json()) as { value: T; expiresAt?: number };
    if (parsed.expiresAt && Date.now() >= parsed.expiresAt) {
      return null;
    }
    const remainingSec = parsed.expiresAt
      ? Math.max(1, Math.floor((parsed.expiresAt - Date.now()) / 1000))
      : 60;
    setMemoryEntry(key, parsed.value, remainingSec);
    return parsed.value;
  } catch {
    return null;
  }
}

export async function setEdgeCache<T>(
  key: string,
  value: T,
  ttlSeconds: number
): Promise<void> {
  if (ttlSeconds <= 0) return;
  setMemoryEntry(key, value, ttlSeconds);

  const cfCache = getDefaultCache();
  if (!cfCache) return;

  try {
    const payload = JSON.stringify({
      value,
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
    const resp = new Response(payload, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${ttlSeconds}`,
      },
    });
    await cfCache.put(toCacheUrl(key), resp);
  } catch {
    // Cache API put failure should never break request flow
  }
}

export async function deleteEdgeCache(key: string): Promise<void> {
  memoryStore.delete(key);
  const cfCache = getDefaultCache();
  if (!cfCache) return;
  try {
    await cfCache.delete(toCacheUrl(key));
  } catch {
    // ignore
  }
}
