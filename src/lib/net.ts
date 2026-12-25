const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isPrivateIpv4Parts(parts: number[]): boolean {
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

export function isPrivateHost(hostname: string): boolean {
  const raw = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!raw) return true;
  if (
    raw === 'localhost' ||
    raw.endsWith('.localhost') ||
    raw.endsWith('.local') ||
    raw.endsWith('.internal')
  ) {
    return true;
  }

  // Reject integer / hex / octal IPv4 obfuscation (e.g. 2130706433, 0x7f000001)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(raw)) {
    return true;
  }

  // IPv6 checks
  if (raw.includes(':')) {
    if (raw === '::' || raw === '::1') return true;
    const mapped = raw.match(/::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (mapped) {
      return isPrivateIpv4Parts(mapped[1].split('.').map((n) => parseInt(n, 10)));
    }
    const firstHextet = raw.split(':')[0] || '0';
    const val = parseInt(firstHextet, 16);
    if (!Number.isNaN(val)) {
      if ((val & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
      if ((val & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
      if ((val & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    }
    // Reject IPv6 literals by default to avoid NAT64 / DNS64 / hex-mapped bypasses
    return true;
  }

  // Dotted IPv4 (including octal-like leading zeros)
  const segments = raw.split('.');
  if (segments.length === 4 && segments.every((s) => /^\d+$/.test(s))) {
    if (segments.some((s) => s.length > 1 && s.startsWith('0'))) {
      return true;
    }
    return isPrivateIpv4Parts(segments.map((s) => parseInt(s, 10)));
  }

  return false;
}

export function isIpLiteral(hostname: string): boolean {
  const raw = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    raw.includes(':') ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(raw) ||
    /^(0x[0-9a-f]+|\d+)$/i.test(raw)
  );
}

export function validatePublicHttpUrl(
  raw: string,
  options?: { allowIpLiteral?: boolean }
): URL | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (isPrivateHost(url.hostname)) return null;
    if (options?.allowIpLiteral === false && isIpLiteral(url.hostname)) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

export interface SafeFetchOptions extends RequestInit {
  timeoutMs?: number;
  maxRedirects?: number;
  allowIpLiteral?: boolean;
}

/**
 * Fetch that validates both the initial URL and every HTTP redirect hop
 * against private/loopback/reserved hosts to prevent SSRF via 3xx redirects.
 */
export async function safeFetch(
  inputUrl: string | URL,
  options: SafeFetchOptions = {}
): Promise<{ response: Response; finalUrl: string }> {
  const {
    timeoutMs = 10_000,
    maxRedirects = 5,
    allowIpLiteral = true,
    ...fetchInit
  } = options;

  let current =
    inputUrl instanceof URL
      ? validatePublicHttpUrl(inputUrl.toString(), { allowIpLiteral })
      : validatePublicHttpUrl(inputUrl, { allowIpLiteral });

  if (!current) {
    throw new Error('Blocked unsafe URL');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const resp = await fetch(current.toString(), {
        ...fetchInit,
        redirect: 'manual',
        signal: fetchInit.signal ?? controller.signal,
      });

      if (!REDIRECT_STATUSES.has(resp.status)) {
        return { response: resp, finalUrl: current.toString() };
      }

      const location = resp.headers.get('location');
      try {
        await resp.body?.cancel();
      } catch {
        // ignore body cancel error
      }
      if (!location) {
        return { response: resp, finalUrl: current.toString() };
      }

      let nextUrl: URL;
      try {
        nextUrl = new URL(location, current);
      } catch {
        throw new Error('Invalid redirect URL');
      }

      const validated = validatePublicHttpUrl(nextUrl.toString(), {
        allowIpLiteral,
      });
      if (!validated) {
        throw new Error('Blocked unsafe redirect target');
      }
      current = validated;
    }
    throw new Error('Too many redirects');
  } finally {
    clearTimeout(timer);
  }
}
