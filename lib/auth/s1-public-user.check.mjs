// S1 regression check: /api/user and RootLayout SWR fallback must never expose
// passwordHash, oauthId, oauthProvider or deletedAt to browser clients.
// Requires a running production server on BASE_URL (default http://localhost:3000).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const env = fs.readFileSync('.env', 'utf8');
const secret = env.match(/^AUTH_SECRET=(.*)$/m)[1].trim();
const base = (env.match(/^BASE_URL=(.*)$/m)?.[1] ?? 'http://localhost:3000').trim();

const rows = JSON.parse(
  execFileSync(
    'node',
    ['-e', `const fs=require('fs'),postgres=require('postgres');const u=fs.readFileSync('.env','utf8').match(/^POSTGRES_URL=(.*)$/m)[1].trim();const sql=postgres(u,{max:1});sql\`select id,name,email,password_hash,oauth_provider,oauth_id,platform_role from users where deleted_at is null order by id limit 1\`.then(r=>{console.log(JSON.stringify(r));return sql.end()});`],
    { encoding: 'utf8' }
  )
);
const user = rows[0];
if (!user) throw new Error('Need an existing user in DB');

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const header = b64url({ alg: 'HS256', typ: 'JWT' });
const payload = b64url({
  user: { id: user.id },
  expires: new Date(Date.now() + 86400000).toISOString(),
  iat: Math.floor(Date.now() / 1000),
  exp: Math.floor(Date.now() / 1000) + 86400
});
const sig = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
const cookie = `session=${header}.${payload}.${sig}`;

let pass = 0;
let failCount = 0;
function assert(cond, name, detail = '') {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ' | ' + detail : ''}`); }
  else { failCount += 1; console.log(`FAIL ${name} | ${detail}`); }
}
async function req(path, withCookie = false) {
  const res = await fetch(`${base}${path}`, {
    headers: withCookie ? { cookie } : {},
    redirect: 'manual'
  });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

const SENSITIVE_KEYS = ['passwordHash', 'password_hash', 'oauthId', 'oauth_id', 'oauthProvider', 'oauth_provider', 'deletedAt', 'deleted_at'];
const ALLOWED_KEYS = ['createdAt', 'email', 'id', 'name', 'platformRole', 'role', 'updatedAt'];

try {
  let r = await req('/api/user');
  assert(r.status === 200 && r.text.trim() === 'null', 'S1a anonymous /api/user returns null', `status=${r.status} body=${r.text.slice(0, 80)}`);

  r = await req('/api/user', true);
  let json = null;
  try { json = JSON.parse(r.text); } catch {}
  const keys = json && typeof json === 'object' ? Object.keys(json).sort() : [];
  assert(r.status === 200 && json?.id === user.id && json?.email === user.email, 'S1b authenticated /api/user returns current user', `status=${r.status}`);
  assert(JSON.stringify(keys) === JSON.stringify(ALLOWED_KEYS), 'S1c /api/user keys match strict allowlist', `keys=${keys.join(',')}`);
  assert(!SENSITIVE_KEYS.some((k) => k in (json ?? {})) && !r.text.includes(user.password_hash ?? '__never__'), 'S1d no passwordHash / oauthId / oauthProvider / deletedAt in /api/user', '');
  assert(r.headers.get('cache-control') === 'private, no-store', 'S1e /api/user Cache-Control private, no-store', `cache-control=${r.headers.get('cache-control')}`);

  for (const path of ['/', '/providers', '/dashboard']) {
    r = await req(path, true);
    const leaked = SENSITIVE_KEYS.filter((k) => r.text.includes(`"${k}"`));
    const hashLeaked = !!user.password_hash && r.text.includes(user.password_hash);
    assert(r.status === 200 && leaked.length === 0 && !hashLeaked, `S1f RSC/SWR payload clean on ${path}`, `status=${r.status} leakedKeys=[${leaked.join(',')}] hashLeaked=${hashLeaked}`);
  }

  r = await req('/api/intelligence/admin/providers', true);
  assert(r.status === 200, 'S1g server-side getUser() still authorizes admin APIs', `status=${r.status}`);
} catch (err) {
  failCount += 1;
  console.log(`FAIL UNEXPECTED ERROR | ${err.stack || String(err)}`);
} finally {
  console.log(`\nSUMMARY: ${pass} passed, ${failCount} failed`);
  process.exit(failCount > 0 ? 1 : 0);
}
