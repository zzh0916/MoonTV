/* eslint-disable no-console */
import { NextRequest, NextResponse } from 'next/server';

import {
  createSignedAuthCookieValue,
  isHttpsRequest,
  SESSION_TTL_MS,
} from '@/lib/auth';
import { getConfig } from '@/lib/config';
import { timingSafeEqualStrings } from '@/lib/crypto';
import { db } from '@/lib/db';

export const runtime = 'edge';

const STORAGE_TYPE =
  (process.env.NEXT_PUBLIC_STORAGE_TYPE as
    | 'localstorage'
    | 'redis'
    | 'd1'
    | 'upstash'
    | undefined) || 'localstorage';

function setAuthCookie(
  response: NextResponse,
  cookieValue: string,
  req: NextRequest
) {
  const expires = new Date(Date.now() + SESSION_TTL_MS);
  response.cookies.set('auth', cookieValue, {
    path: '/',
    expires,
    sameSite: 'lax', // 支持 PWA
    httpOnly: false, // 客户端读取用户名和角色展示菜单
    secure: isHttpsRequest(req),
  });
}

export async function POST(req: NextRequest) {
  try {
    // 本地 / localStorage 模式——仅校验固定密码，Cookie 内不存放明文密码
    if (STORAGE_TYPE === 'localstorage') {
      const envPassword = process.env.PASSWORD;

      if (!envPassword) {
        const response = NextResponse.json({ ok: true });
        response.cookies.set('auth', '', {
          path: '/',
          expires: new Date(0),
          sameSite: 'lax',
          httpOnly: false,
          secure: isHttpsRequest(req),
        });
        return response;
      }

      const { password } = await req.json();
      if (typeof password !== 'string') {
        return NextResponse.json({ error: '密码不能为空' }, { status: 400 });
      }

      if (!timingSafeEqualStrings(password, envPassword)) {
        return NextResponse.json(
          { ok: false, error: '密码错误' },
          { status: 401 }
        );
      }

      const response = NextResponse.json({ ok: true });
      const cookieValue = await createSignedAuthCookieValue({
        mode: 'localstorage',
        role: 'user',
      });
      setAuthCookie(response, cookieValue, req);
      return response;
    }

    // 数据库 / redis 模式
    const { username, password } = await req.json();

    if (!username || typeof username !== 'string') {
      return NextResponse.json({ error: '用户名不能为空' }, { status: 400 });
    }
    if (!password || typeof password !== 'string') {
      return NextResponse.json({ error: '密码不能为空' }, { status: 400 });
    }

    const ownerUsername = process.env.USERNAME || '';
    const ownerPassword = process.env.PASSWORD || '';

    // 站长账号校验（恒定时间比较）
    if (ownerUsername && timingSafeEqualStrings(username, ownerUsername)) {
      if (!ownerPassword || !timingSafeEqualStrings(password, ownerPassword)) {
        return NextResponse.json(
          { error: '用户名或密码错误' },
          { status: 401 }
        );
      }
      const response = NextResponse.json({ ok: true });
      const cookieValue = await createSignedAuthCookieValue({
        mode: 'db',
        username,
        role: 'owner',
      });
      setAuthCookie(response, cookieValue, req);
      return response;
    }

    const config = await getConfig();
    const user = config.UserConfig.Users.find((u) => u.username === username);
    if (user && user.banned) {
      return NextResponse.json({ error: '用户被封禁' }, { status: 401 });
    }

    try {
      const pass = await db.verifyUser(username, password);
      if (!pass) {
        return NextResponse.json(
          { error: '用户名或密码错误' },
          { status: 401 }
        );
      }

      const response = NextResponse.json({ ok: true });
      const cookieValue = await createSignedAuthCookieValue({
        mode: 'db',
        username,
        role: user?.role || 'user',
      });
      setAuthCookie(response, cookieValue, req);
      return response;
    } catch (err) {
      console.error('数据库验证失败', err);
      return NextResponse.json({ error: '数据库错误' }, { status: 500 });
    }
  } catch (error) {
    console.error('登录接口异常', error);
    return NextResponse.json({ error: '服务器错误' }, { status: 500 });
  }
}
