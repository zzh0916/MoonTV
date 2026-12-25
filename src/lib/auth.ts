import { NextRequest } from 'next/server';

import {
  buildAuthSignaturePayload,
  signHmacSha256,
  timingSafeEqualStrings,
  verifyHmacSha256,
} from '@/lib/crypto';

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface AuthInfo {
  password?: string;
  username?: string;
  signature?: string;
  timestamp?: number;
  role?: 'owner' | 'admin' | 'user';
  mode?: 'localstorage' | 'db';
}

function parseCookieHeader(cookieHeader: string | null): Record<string, string> {
  if (!cookieHeader) return {};
  return cookieHeader.split(';').reduce((acc, cookie) => {
    const trimmed = cookie.trim();
    const firstEqualIndex = trimmed.indexOf('=');
    if (firstEqualIndex > 0) {
      const key = trimmed.substring(0, firstEqualIndex);
      const value = trimmed.substring(firstEqualIndex + 1);
      if (key && value) {
        acc[key] = value;
      }
    }
    return acc;
  }, {} as Record<string, string>);
}

function decodeAuthCookieValue(rawValue: string): AuthInfo | null {
  try {
    let decoded = decodeURIComponent(rawValue);
    if (decoded.includes('%')) {
      decoded = decodeURIComponent(decoded);
    }
    const parsed = JSON.parse(decoded);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as AuthInfo;
  } catch {
    return null;
  }
}

// 从cookie获取认证信息 (服务端使用，仅解析)
export function getAuthInfoFromCookie(
  request: NextRequest | Request
): AuthInfo | null {
  if ('cookies' in request && typeof request.cookies?.get === 'function') {
    const authCookie = request.cookies.get('auth');
    if (!authCookie?.value) return null;
    return decodeAuthCookieValue(authCookie.value);
  }
  const cookies = parseCookieHeader(request.headers.get('cookie'));
  if (!cookies['auth']) return null;
  return decodeAuthCookieValue(cookies['auth']);
}

// 从cookie获取并严格验证签名与过期时间 (服务端使用)
export async function verifyAuthInfoFromCookie(
  request: NextRequest | Request
): Promise<AuthInfo | null> {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo) return null;

  const secret = process.env.PASSWORD || '';
  if (!secret) return null;

  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  const expectedMode: 'localstorage' | 'db' =
    storageType === 'localstorage' ? 'localstorage' : 'db';
  const mode = authInfo.mode || expectedMode;
  if (mode !== expectedMode) return null;

  if (mode === 'db' && !authInfo.username) {
    return null;
  }

  if (
    typeof authInfo.timestamp !== 'number' ||
    !Number.isFinite(authInfo.timestamp) ||
    typeof authInfo.signature !== 'string' ||
    !authInfo.signature
  ) {
    return null;
  }

  const age = Date.now() - authInfo.timestamp;
  if (age > SESSION_TTL_MS || age < -60_000) {
    return null;
  }

  const role = authInfo.role || 'user';
  const payload = buildAuthSignaturePayload({
    mode,
    username: authInfo.username,
    role,
    timestamp: authInfo.timestamp,
  });

  const valid = await verifyHmacSha256(payload, authInfo.signature, secret);
  if (!valid) return null;

  return {
    ...authInfo,
    role,
    mode,
  };
}

export async function createSignedAuthCookieValue(params: {
  mode: 'localstorage' | 'db';
  username?: string;
  role: 'owner' | 'admin' | 'user';
}): Promise<string> {
  const secret = process.env.PASSWORD || '';
  const timestamp = Date.now();
  const payload = buildAuthSignaturePayload({
    mode: params.mode,
    username: params.username,
    role: params.role,
    timestamp,
  });
  const signature = secret ? await signHmacSha256(payload, secret) : '';

  const authData: AuthInfo = {
    role: params.role,
    mode: params.mode,
    timestamp,
    signature,
  };
  if (params.username) {
    authData.username = params.username;
  }

  return encodeURIComponent(JSON.stringify(authData));
}

export function isHttpsRequest(request: NextRequest | Request): boolean {
  const proto = request.headers.get('x-forwarded-proto');
  if (proto) {
    return proto.split(',')[0].trim().toLowerCase() === 'https';
  }
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function hasValidProbeToken(request: NextRequest | Request): boolean {
  const expected = process.env.PROBE_TOKEN;
  if (!expected) return false;
  const actual = request.headers.get('x-probe-token') || '';
  return actual.length > 0 && timingSafeEqualStrings(actual, expected);
}

export function hasValidCronToken(request: NextRequest | Request): boolean {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const authHeader = request.headers.get('authorization') || '';
    const bearer = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const headerSecret = request.headers.get('x-cron-secret') || '';
    if (
      (bearer && timingSafeEqualStrings(bearer, cronSecret)) ||
      (headerSecret && timingSafeEqualStrings(headerSecret, cronSecret))
    ) {
      return true;
    }
  }
  return hasValidProbeToken(request);
}

// 从cookie获取认证信息 (客户端使用)
export function getAuthInfoFromBrowserCookie(): AuthInfo | null {
  if (typeof window === 'undefined') {
    return null;
  }

  const cookies = parseCookieHeader(document.cookie);
  const authCookie = cookies['auth'];
  if (!authCookie) {
    return null;
  }
  return decodeAuthCookieValue(authCookie);
}
