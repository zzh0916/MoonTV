import { NextRequest, NextResponse } from 'next/server';

import {
  hasValidCronToken,
  hasValidProbeToken,
  verifyAuthInfoFromCookie,
} from '@/lib/auth';

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 跳过不需要认证的路径
  if (shouldSkipAuth(pathname)) {
    return NextResponse.next();
  }

  // 每周探活与源健康检查任务：带正确探活令牌时放行
  if (
    (pathname === '/api/iptv' ||
      pathname === '/api/iptv-probe' ||
      pathname === '/api/source-health') &&
    hasValidProbeToken(request)
  ) {
    return NextResponse.next();
  }

  // 定时刷新任务：带 CRON_SECRET 或 PROBE_TOKEN 时放行
  if (pathname === '/api/cron' && hasValidCronToken(request)) {
    return NextResponse.next();
  }

  if (!process.env.PASSWORD) {
    // 如果没有设置密码，重定向到警告页面
    const warningUrl = new URL('/warning', request.url);
    return NextResponse.redirect(warningUrl);
  }

  // 严格校验 Cookie 签名、模式与有效期
  const authInfo = await verifyAuthInfoFromCookie(request);
  if (!authInfo) {
    return handleAuthFailure(request, pathname);
  }

  return NextResponse.next();
}

// 处理认证失败的情况
function handleAuthFailure(
  request: NextRequest,
  pathname: string
): NextResponse {
  // 如果是 API 路由，返回 401 状态码
  if (pathname.startsWith('/api')) {
    return new NextResponse('Unauthorized', { status: 401 });
  }

  // 否则重定向到登录页面
  const loginUrl = new URL('/login', request.url);
  const fullUrl = `${pathname}${request.nextUrl.search}`;
  loginUrl.searchParams.set('redirect', fullUrl);
  return NextResponse.redirect(loginUrl);
}

// 判断是否需要跳过认证的路径
function shouldSkipAuth(pathname: string): boolean {
  const skipPaths = [
    '/_next',
    '/favicon.ico',
    '/robots.txt',
    '/manifest.json',
    '/icons/',
    '/logo.png',
    '/brand/',
    '/screenshot.png',
  ];

  return skipPaths.some((path) => pathname.startsWith(path));
}

// 配置middleware匹配规则
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|login|warning|api/login|api/register|api/logout|api/server-config).*)',
  ],
};
