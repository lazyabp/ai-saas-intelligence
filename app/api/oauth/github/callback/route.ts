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
  if (!hasOAuthConfigured('github')) {
    return NextResponse.json(
      { error: 'GitHub OAuth is not configured.' },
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

  if (!state || !savedState || state !== savedState) {
    console.error('GitHub OAuth state mismatch', { state, savedState });
    return NextResponse.json({ error: 'Invalid OAuth state' }, { status: 400 });
  }

  if (!code) {
    const err = searchParams.get('error');
    console.error('GitHub OAuth error:', err);
    return NextResponse.json({ error: err ?? 'OAuth code missing' }, { status: 400 });
  }

  let user;
  try {
    const { accessToken } = await exchangeCode('github', code);
    const info = await fetchUserInfo('github', accessToken);
    user = await resolveOAuthUser('github', info);
  } catch (err: any) {
    console.error('GitHub OAuth exchange failed:', err);
    return NextResponse.json(
      { error: err?.message ?? 'OAuth callback failed' },
      { status: 500 }
    );
  }

  await completeOAuthAndRedirect(user, 'GitHub', redirectTo);
}
