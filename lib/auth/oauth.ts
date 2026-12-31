import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import {
  users,
  teams,
  teamMembers,
  activityLogs,
  type NewUser,
  type NewTeam,
  type NewTeamMember,
  type NewActivityLog,
  ActivityType
} from '@/lib/db/schema';
import { setSession } from './session';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getServerLocale } from '@/lib/i18n-server';
import { notifyUser } from '@/lib/email/service';

// ---------- Node fetch 代理（只影响 OAuth 模块内的 fetch 调用） ----------
// Node v22 原生 fetch（undici）不认系统代理，也不认 HTTP_PROXY 环境变量。
// 如果设置了 OAUTH_PROXY，就给全局 fetch 注入代理 dispatcher。
// 只影响本模块加载后的 fetch，不影响 Stripe SDK / Postgres。
const _proxyUrl = process.env.OAUTH_PROXY;
if (_proxyUrl) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { ProxyAgent, setGlobalDispatcher } = require('undici');
    setGlobalDispatcher(new ProxyAgent(_proxyUrl));
    console.log(`[oauth] fetch proxy enabled → ${_proxyUrl}`);
  } catch (e) {
    console.warn('[oauth] OAUTH_PROXY set but undici failed:', e);
  }
}

export type OAuthProvider = 'google' | 'github';

type OAuthEnv = {
  clientId: string;
  clientSecret: string;
};

function getEnv(provider: OAuthProvider): OAuthEnv | null {
  const prefix = provider.toUpperCase();
  const clientId = process.env[`${prefix}_CLIENT_ID`];
  const clientSecret = process.env[`${prefix}_CLIENT_SECRET`];

  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function hasOAuthConfigured(provider: OAuthProvider) {
  return getEnv(provider) !== null;
}

export function getOAuthRedirectUri(provider: OAuthProvider) {
  const base = (process.env.BASE_URL ?? 'http://localhost:3000').replace(
    /\/$/,
    ''
  );
  return `${base}/api/oauth/${provider}/callback`;
}

// ---------- 授权 URL 生成 ----------

const AUTH_ENDPOINTS: Record<OAuthProvider, string> = {
  google: 'https://accounts.google.com/o/oauth2/v2/auth',
  github: 'https://github.com/login/oauth/authorize'
};

export function buildAuthUrl(
  provider: OAuthProvider,
  state: string,
  redirectTo?: string | null
) {
  const env = getEnv(provider);
  if (!env) throw new Error(`${provider} OAuth not configured`);

  const redirectUri = getOAuthRedirectUri(provider);

  const params = new URLSearchParams({
    client_id: env.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    state: `${state}${redirectTo ? `:${redirectTo}` : ''}`
  });

  if (provider === 'google') {
    params.set('scope', 'openid email profile');
    params.set('access_type', 'offline');
    params.set('prompt', 'consent');
  } else if (provider === 'github') {
    params.set('scope', 'read:user user:email');
  }

  return `${AUTH_ENDPOINTS[provider]}?${params.toString()}`;
}

// ---------- State ----------

const STATE_COOKIE = 'oauth_state';
const STATE_TTL_SECONDS = 600; // 10 分钟

export async function saveState(state: string) {
  const expires = new Date(Date.now() + STATE_TTL_SECONDS * 1000);
  (await cookies()).set(STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    expires
  });
}

export async function readState() {
  const raw = (await cookies()).get(STATE_COOKIE)?.value ?? '';
  const [state, redirectTo] = raw.split(':');
  return { state: state ?? '', redirectTo: redirectTo ?? null };
}

export async function clearStateCookie() {
  (await cookies()).delete(STATE_COOKIE);
}

export function generateState() {
  // Node crypto
  const crypto = require('node:crypto');
  return crypto.randomBytes(16).toString('hex');
}

// ---------- Code 换 Token ----------

const TOKEN_ENDPOINTS: Record<OAuthProvider, string> = {
  google: 'https://oauth2.googleapis.com/token',
  github: 'https://github.com/login/oauth/access_token'
};

type TokenResponse = {
  accessToken: string;
};

export async function exchangeCode(
  provider: OAuthProvider,
  code: string
): Promise<TokenResponse> {
  const env = getEnv(provider)!;
  const redirectUri = getOAuthRedirectUri(provider);

  const body = new URLSearchParams({
    client_id: env.clientId,
    client_secret: env.clientSecret,
    code,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code'
  });

  const resp = await fetch(TOKEN_ENDPOINTS[provider], {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json'
    },
    body: body.toString()
  });

  if (!resp.ok) {
    const detail = await resp.text();
    throw new Error(`${provider} token exchange failed: ${detail}`);
  }

  const json: any = await resp.json();

  if (!json.access_token) {
    throw new Error(`${provider} returned no access_token: ${JSON.stringify(json)}`);
  }

  return { accessToken: json.access_token };
}

// ---------- 拿用户信息 ----------

type OAuthUserInfo = {
  oauthId: string; // provider 里的唯一 ID
  email: string;
  name: string | null;
};

const USERINFO_ENDPOINTS: Record<OAuthProvider, string> = {
  google: 'https://openidconnect.googleapis.com/v1/userinfo',
  github: 'https://api.github.com/user'
};

const USEREMAIL_ENDPOINT = 'https://api.github.com/user/emails';

export async function fetchUserInfo(
  provider: OAuthProvider,
  accessToken: string
): Promise<OAuthUserInfo> {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
    'User-Agent': 'saas-starter'
  };

  const resp = await fetch(USERINFO_ENDPOINTS[provider], { headers });
  if (!resp.ok) {
    const detail = await resp.text();
    throw new Error(`${provider} userinfo failed: ${detail}`);
  }
  const json: any = await resp.json();

  if (provider === 'google') {
    return {
      oauthId: json.sub,
      email: json.email,
      name: json.name ?? null
    };
  }

  // GitHub：userinfo 里可能没 email（如果用户设了 private email）
  if (provider === 'github') {
    let email = json.email;

    if (!email) {
      const emailsResp = await fetch(USEREMAIL_ENDPOINT, { headers });
      if (emailsResp.ok) {
        const emails: any[] = await emailsResp.json();
        const primary = emails.find((e) => e.primary && e.verified);
        email = primary?.email ?? emails[0]?.email;
      }
    }

    if (!email) throw new Error('GitHub account has no email');

    return {
      oauthId: String(json.id),
      email,
      name: json.name ?? json.login ?? null
    };
  }

  throw new Error(`Unknown provider: ${provider}`);
}

// ---------- 查找或创建本地用户 ----------

export async function resolveOAuthUser(
  provider: OAuthProvider,
  info: OAuthUserInfo
) {
  // 1. 按 provider + oauthId 找（最精确）
  const [byOAuth] = await db
    .select()
    .from(users)
    .where(
      and(
        eq(users.oauthProvider, provider),
        eq(users.oauthId, info.oauthId)
      )
    )
    .limit(1);

  if (byOAuth) return byOAuth;

  // 2. 按 email 找（邮箱密码注册的用户 → 绑定 OAuth）
  const [byEmail] = await db
    .select()
    .from(users)
    .where(eq(users.email, info.email))
    .limit(1);

  if (byEmail) {
    // 绑定 OAuth 信息
    await db
      .update(users)
      .set({
        oauthProvider: provider,
        oauthId: info.oauthId,
        name: info.name ?? byEmail.name,
        updatedAt: new Date()
      })
      .where(eq(users.id, byEmail.id));
    return { ...byEmail, oauthProvider: provider, oauthId: info.oauthId };
  }

  // 3. 全新用户 → 走完整注册链路（user + team + teamMember）
  const { signupEnabled } = await getAppSettings();
  if (!signupEnabled) {
    throw new Error('Sign-ups are currently disabled.');
  }

  const locale = await getServerLocale().catch(() => 'en' as const);
  const newUser: NewUser = {
    email: info.email,
    name: info.name,
    oauthProvider: provider,
    oauthId: info.oauthId,
    role: 'owner',
    locale
  };

  const [createdUser] = await db.insert(users).values(newUser).returning();
  if (!createdUser) throw new Error('Failed to create user');

  const newTeam: NewTeam = { name: `${info.email}'s Team` };
  const [createdTeam] = await db.insert(teams).values(newTeam).returning();
  if (!createdTeam) throw new Error('Failed to create team');

  const newMember: NewTeamMember = {
    userId: createdUser.id,
    teamId: createdTeam.id,
    role: 'owner'
  };
  await db.insert(teamMembers).values(newMember);

  // 活动日志
  const activity: NewActivityLog = {
    teamId: createdTeam.id,
    userId: createdUser.id,
    action: ActivityType.SIGN_UP,
    ipAddress: ''
  };
  await db.insert(activityLogs).values(activity);

  await notifyUser(createdUser.id, 'welcome', {}, locale);

  return createdUser;
}

// ---------- 登录完成：setSession + 跳 ----------

export async function completeOAuthAndRedirect(
  user: { id: number; email: string },
  providerLabel: string,
  redirectTo: string | null
) {
  await setSession(user as any);

  const [teamMember] = await db
    .select()
    .from(teamMembers)
    .where(eq(teamMembers.userId, user.id))
    .limit(1);

  if (teamMember) {
    await db.insert(activityLogs).values({
      teamId: teamMember.teamId,
      userId: user.id,
      action: ActivityType.SIGN_IN,
      ipAddress: ''
    });
  }

  const target = redirectTo === 'checkout' ? '/pricing' : redirectTo || '/dashboard';
  redirect(target);
}

// 懒加载 settings（避免循环 import）
function getAppSettings() {
  return require('@/lib/settings').getAppSettings();
}
