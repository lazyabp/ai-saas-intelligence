import { NextResponse, type NextRequest } from 'next/server';
import {
  buildAuthUrl,
  generateState,
  hasOAuthConfigured,
  saveState
} from '@/lib/auth/oauth';

export async function GET(request: NextRequest) {
  if (!hasOAuthConfigured('google')) {
    return NextResponse.json(
      { error: 'Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.' },
      { status: 503 }
    );
  }

  const redirectTo = request.nextUrl.searchParams.get('redirectTo');
  const state = generateState();
  await saveState(state);

  const url = buildAuthUrl('google', state, redirectTo);
  return NextResponse.redirect(url);
}
