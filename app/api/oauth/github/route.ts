import { NextResponse, type NextRequest } from 'next/server';
import {
  buildAuthUrl,
  generateState,
  hasOAuthConfigured,
  saveState
} from '@/lib/auth/oauth';

export async function GET(request: NextRequest) {
  if (!hasOAuthConfigured('github')) {
    return NextResponse.json(
      { error: 'GitHub OAuth is not configured. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.' },
      { status: 503 }
    );
  }

  const redirectTo = request.nextUrl.searchParams.get('redirectTo');
  const state = generateState();
  await saveState(state);

  const url = buildAuthUrl('github', state, redirectTo);
  return NextResponse.redirect(url);
}
