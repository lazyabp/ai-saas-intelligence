import { NextResponse, type NextRequest } from 'next/server';
import {
  completeOAuthAndRedirect,
  exchangeCode,
  fetchUserInfo,
  hasOAuthConfigured,
  readState,
  resolveOAuthUser
} from '@/lib/auth/oauth';

export async function GET(request: NextRequest) {
  if (!hasOAuthConfigured('google')) {
    return NextResponse.json(
      { error: 'Google OAuth is not configured.' },
      { status: 503 }
    );
  }

  const { searchParams } = new URL(request.url);
  const code = searchParams.get('code');
  const state = searchParams.get('state');

  const { state: savedState, redirectTo } = await readState();
  try {
    const nc = (await import('next/headers')).cookies;
    (await nc()).delete('oauth_state');
  } catch {}

  // State 校验防 CSRF
  if (!state || !savedState || state !== savedState) {
    console.error('Google OAuth state mismatch', { state, savedState });
    return NextResponse.json({ error: 'Invalid OAuth state' }, { status: 400 });
  }

  if (!code) {
    const err = searchParams.get('error');
    console.error('Google OAuth error:', err);
    return NextResponse.json({ error: err ?? 'OAuth code missing' }, { status: 400 });
  }

  // OAuth 数据获取阶段（可能真的出错）
  let user;
  try {
    const { accessToken } = await exchangeCode('google', code);
    const info = await fetchUserInfo('google', accessToken);
    user = await resolveOAuthUser('google', info);
  } catch (err: any) {
    console.error('Google OAuth exchange failed:', err);
    return NextResponse.json(
      { error: err?.message ?? 'OAuth callback failed' },
      { status: 500 }
    );
  }

  // redirect() 必须在 try-catch 外面 —— Next.js 用抛 NEXT_REDIRECT 来中断流程，
  // 不是真的错误，被 catch 住会变成 500。
  await completeOAuthAndRedirect(user, 'Google', redirectTo);
}
