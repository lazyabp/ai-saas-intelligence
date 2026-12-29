// Phase 2 HTTP API & page verification against a running server.
// Uses existing users (admin id from DB, non-admin id from DB) and cleans up
// every created record via admin DELETE endpoints.
import fs from 'node:fs';
import crypto from 'node:crypto';

const env = fs.readFileSync('.env', 'utf8');
const secret = env.match(/^AUTH_SECRET=(.*)$/m)[1].trim();
const base = (env.match(/^BASE_URL=(.*)$/m)?.[1] ?? 'http://localhost:3000').trim();

const userRows = JSON.parse(
  (await import('node:child_process')).execFileSync(
    'node',
    ['-e', `const fs=require('fs'),postgres=require('postgres');const u=fs.readFileSync('.env','utf8').match(/^POSTGRES_URL=(.*)$/m)[1].trim();const sql=postgres(u,{max:1});sql\`select id,platform_role from users where deleted_at is null order by id\`.then(r=>{console.log(JSON.stringify(r));return sql.end()});`],
    { encoding: 'utf8' }
  )
);
const adminId = userRows.find((u) => u.platform_role === 'admin')?.id;
const memberId = userRows.find((u) => u.platform_role !== 'admin')?.id;
if (!adminId || !memberId) throw new Error('Need existing admin and non-admin users in DB');

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
function mintToken(userId) {
  const header = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({
    user: { id: userId },
    expires: new Date(Date.now() + 86400000).toISOString(),
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 86400
  });
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

const cookies = {
  admin: `session=${mintToken(adminId)}`,
  member: `session=${mintToken(memberId)}`
};

let pass = 0;
let failCount = 0;
const created = { supplierIds: [], modelIds: [], sourceIds: [] };

function ok(name, detail = '') {
  pass += 1;
  console.log(`PASS ${name}${detail ? ' | ' + detail : ''}`);
}
function bad(name, detail = '') {
  failCount += 1;
  console.log(`FAIL ${name} | ${detail}`);
}
function assert(cond, name, detail = '') {
  cond ? ok(name, detail) : bad(name, detail);
}

async function req(method, path, { cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual'
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

const suffix = crypto.randomBytes(3).toString('hex');
const supplierA = {
  slug: `phase2-alpha-${suffix}`, name: 'Phase2 Alpha',
  website: 'https://example.invalid/alpha', pricingUrl: 'https://example.invalid/alpha/pricing',
  verificationStatus: 'verified'
};
const supplierB = {
  slug: `phase2-beta-${suffix}`, name: 'Phase2 Beta',
  website: 'https://example.invalid/beta', pricingUrl: 'https://example.invalid/beta/pricing',
  verificationStatus: 'draft'
};

try {
  // 1. Permission control
  let r = await req('GET', '/api/intelligence/admin/providers');
  assert(r.status === 401 && r.json?.error?.code === 'UNAUTHENTICATED', 'P1a anonymous admin GET → 401', `status=${r.status} code=${r.json?.error?.code}`);
  r = await req('GET', '/api/intelligence/admin/providers', { cookie: cookies.member });
  assert(r.status === 403 && r.json?.error?.code === 'FORBIDDEN', 'P1b non-admin admin GET → 403', `status=${r.status} code=${r.json?.error?.code}`);
  r = await req('POST', '/api/intelligence/admin/providers', { cookie: cookies.member, body: supplierA });
  assert(r.status === 403, 'P1c non-admin admin POST → 403', `status=${r.status}`);
  r = await req('GET', '/api/intelligence/admin/models', { cookie: cookies.admin });
  assert(r.status === 200, 'P1d admin GET models → 200', `status=${r.status}`);
  r = await req('GET', '/api/intelligence/admin/sources', { cookie: cookies.admin });
  assert(r.status === 200, 'P1e admin GET sources → 200', `status=${r.status}`);

  // 2. Create supplier, verified status requires source URL
  r = await req('POST', '/api/intelligence/admin/providers', { cookie: cookies.admin, body: supplierA });
  assert(r.status === 201 && r.json?.data?.verificationStatus === 'verified' && !!r.json?.data?.lastVerifiedAt,
    'P2a create verified supplier', `status=${r.status} status=${r.json?.data?.verificationStatus}`);
  created.supplierIds.push(r.json?.data?.id);
  const supplierAId = r.json?.data?.id;

  r = await req('POST', '/api/intelligence/admin/providers', { cookie: cookies.admin, body: supplierB });
  assert(r.status === 201 && r.json?.data?.verificationStatus === 'draft',
    'P2b default status is draft (never auto-verified)', `status=${r.status} status=${r.json?.data?.verificationStatus}`);
  created.supplierIds.push(r.json?.data?.id);
  const supplierBId = r.json?.data?.id;

  r = await req('POST', '/api/intelligence/admin/providers', {
    cookie: cookies.admin,
    body: { ...supplierA, slug: `phase2-nosrc-${suffix}`, pricingUrl: 'https://example.invalid/no-source' }
  });
  // pricingUrl present so creation succeeds; verify status-only change to verified requires pricingUrl cannot happen by removing it
  if (r.status === 201) created.supplierIds.push(r.json.data.id);

  // 3. Duplicate supplier slug
  r = await req('POST', '/api/intelligence/admin/providers', { cookie: cookies.admin, body: supplierA });
  assert(r.status === 409 && r.json?.error?.code === 'DUPLICATE', 'P3 duplicate supplier slug → 409', `status=${r.status} code=${r.json?.error?.code}`);

  // 4. Invalid source URL rejection
  for (const [i, badUrl] of ['javascript:alert(1)', 'http://127.0.0.1/pricing', 'http://localhost/pricing', 'ftp://example.invalid/p'].entries()) {
    r = await req('POST', '/api/intelligence/admin/providers', {
      cookie: cookies.admin,
      body: { ...supplierA, slug: `phase2-badurl-${suffix}-${i}`, pricingUrl: badUrl }
    });
    assert(r.status === 400, `P4.${i + 1} invalid URL rejected (${badUrl})`, `status=${r.status} msg=${r.json?.error?.message}`);
  }

  // 5. Public visibility excludes draft/pending_verification
  r = await req('GET', `/api/intelligence/providers/${supplierB.slug}`);
  assert(r.status === 404, 'P5a draft supplier hidden from public detail', `status=${r.status}`);
  r = await req('GET', `/api/intelligence/providers/${supplierA.slug}`);
  assert(r.status === 200 && r.json?.data?.slug === supplierA.slug, 'P5b verified supplier visible publicly', `status=${r.status}`);
  r = await req('GET', '/api/intelligence/providers?verificationStatus=draft');
  assert(r.status === 200 && r.json?.data?.rows?.length === 0, 'P5c public draft filter returns 0 rows', `rows=${r.json?.data?.rows?.length}`);

  // 6. Wrong supplier association
  r = await req('POST', '/api/intelligence/admin/models', {
    cookie: cookies.admin,
    body: { supplierId: 9999999, modelId: 'orphan-model', slug: `phase2-orphan-${suffix}`, modelName: 'Orphan' }
  });
  assert(r.status === 400 && r.json?.error?.code === 'INVALID_SUPPLIER', 'P6 nonexistent supplierId → 400 INVALID_SUPPLIER', `status=${r.status} code=${r.json?.error?.code}`);

  // 7. Model CRUD + duplicate model_id + cross-supplier same model_id
  const modelPayload = (supplierId, slug, modelId = 'shared-model-id') => ({
    supplierId, modelId, slug, modelName: slug,
    sourceUrl: 'https://example.invalid/models/docs', verificationStatus: 'draft'
  });
  r = await req('POST', '/api/intelligence/admin/models', { cookie: cookies.admin, body: modelPayload(supplierAId, `phase2-m1-${suffix}`) });
  assert(r.status === 201 && r.json?.data?.verificationStatus === 'draft', 'P7a create model (draft)', `status=${r.status}`);
  created.modelIds.push(r.json?.data?.id);
  const modelAId = r.json?.data?.id;

  r = await req('POST', '/api/intelligence/admin/models', { cookie: cookies.admin, body: modelPayload(supplierAId, `phase2-m2-${suffix}`) });
  assert(r.status === 409 && r.json?.error?.code === 'DUPLICATE', 'P7b duplicate model_id in same supplier → 409', `status=${r.status} code=${r.json?.error?.code}`);

  r = await req('POST', '/api/intelligence/admin/models', { cookie: cookies.admin, body: modelPayload(supplierBId, `phase2-m3-${suffix}`) });
  assert(r.status === 201, 'P7c same model_id under different supplier allowed', `status=${r.status}`);
  created.modelIds.push(r.json?.data?.id);
  const modelBId = r.json?.data?.id;

  r = await req('POST', '/api/intelligence/admin/models', {
    cookie: cookies.admin,
    body: { ...modelPayload(supplierAId, `phase2-badurl-model-${suffix}`), sourceUrl: 'http://10.0.0.1/docs' }
  });
  assert(r.status === 400, 'P7d invalid model sourceUrl → 400', `status=${r.status}`);

  r = await req('POST', '/api/intelligence/admin/models', {
    cookie: cookies.admin,
    body: { ...modelPayload(supplierAId, `phase2-verified-nosrc-${suffix}`), sourceUrl: null, verificationStatus: 'verified' }
  });
  assert(r.status === 400 && r.json?.error?.code === 'SOURCE_REQUIRED', 'P7e verified model without sourceUrl → 400', `status=${r.status} code=${r.json?.error?.code}`);

  // 8. Verification status update + public visibility
  r = await req('PATCH', `/api/intelligence/admin/models/${modelAId}`, { cookie: cookies.admin, body: { verificationStatus: 'verified' } });
  assert(r.status === 200 && r.json?.data?.verificationStatus === 'verified' && !!r.json?.data?.lastVerifiedAt,
    'P8a PATCH model status → verified', `status=${r.status}`);
  r = await req('GET', `/api/intelligence/models/${modelPayload(supplierAId, `phase2-m1-${suffix}`).slug}`);
  assert(r.status === 200 && r.json?.data?.id === modelAId, 'P8b verified model visible publicly', `status=${r.status}`);
  r = await req('GET', `/api/intelligence/models/${modelPayload(supplierBId, `phase2-m3-${suffix}`).slug}`);
  assert(r.status === 404, 'P8c draft model hidden publicly (also draft supplier)', `status=${r.status}`);

  // 9. Source URL management
  r = await req('POST', '/api/intelligence/admin/sources', {
    cookie: cookies.admin,
    body: { supplierId: supplierAId, url: 'https://example.invalid/alpha/pricing', title: 'Alpha pricing' }
  });
  assert(r.status === 201 && /^[a-f0-9]{64}$/.test(r.json?.data?.urlHash ?? ''), 'P9a create source with sha256 urlHash', `status=${r.status}`);
  created.sourceIds.push(r.json?.data?.id);
  const sourceId = r.json?.data?.id;
  r = await req('POST', '/api/intelligence/admin/sources', {
    cookie: cookies.admin,
    body: { supplierId: supplierAId, url: 'https://example.invalid/alpha/pricing' }
  });
  assert(r.status === 409, 'P9b duplicate source URL for supplier → 409', `status=${r.status}`);
  r = await req('POST', '/api/intelligence/admin/sources', {
    cookie: cookies.admin,
    body: { supplierId: supplierAId, url: 'http://169.254.169.254/latest/meta-data' }
  });
  assert(r.status === 400, 'P9c SSRF/metadata URL rejected → 400', `status=${r.status}`);
  r = await req('PATCH', `/api/intelligence/admin/sources/${sourceId}`, { cookie: cookies.admin, body: { isActive: false } });
  assert(r.status === 200 && r.json?.data?.isActive === false, 'P9d PATCH source active', `status=${r.status}`);

  // 10. Search / filter / sort / pagination
  for (let i = 0; i < 5; i++) {
    r = await req('POST', '/api/intelligence/admin/providers', {
      cookie: cookies.admin,
      body: { ...supplierA, slug: `phase2-page-${suffix}-${i}`, name: `Phase2 Page ${i}`, verificationStatus: 'draft' }
    });
    if (r.status === 201) created.supplierIds.push(r.json.data.id);
  }
  const p1 = await req('GET', '/api/intelligence/admin/providers?sort=name&order=asc&page=1&pageSize=2', { cookie: cookies.admin });
  const p2 = await req('GET', '/api/intelligence/admin/providers?sort=name&order=asc&page=2&pageSize=2', { cookie: cookies.admin });
  const idSet1 = new Set((p1.json?.data?.rows ?? []).map((x) => x.id));
  const overlap = (p2.json?.data?.rows ?? []).filter((x) => idSet1.has(x.id));
  assert(
    p1.status === 200 && p1.json.data.rows.length === 2 && p2.json.data.rows.length === 2 &&
    p1.json.data.total >= 7 && p1.json.data.totalPages === Math.ceil(p1.json.data.total / 2) && overlap.length === 0,
    'P10a admin pagination + sort disjoint pages',
    `total=${p1.json?.data?.total} totalPages=${p1.json?.data?.totalPages} overlap=${overlap.length}`
  );
  const sortedNames = (p1.json?.data?.rows ?? []).map((x) => x.name);
  assert(sortedNames[0] <= sortedNames[1], 'P10b ascending name order', sortedNames.join(', '));
  r = await req('GET', '/api/intelligence/admin/providers?page=0', { cookie: cookies.admin });
  assert(r.status === 400, 'P10c invalid page=0 → 400', `status=${r.status}`);
  r = await req('GET', `/api/intelligence/admin/providers?q=phase2-page-${suffix}-3`, { cookie: cookies.admin });
  assert(r.status === 200 && r.json.data.rows.length === 1 && r.json.data.rows[0].slug === `phase2-page-${suffix}-3`,
    'P10d search filter', `rows=${r.json?.data?.rows?.length}`);
  r = await req('GET', `/api/intelligence/providers?q=phase2-page-${suffix}-3`);
  assert(r.status === 200 && r.json.data.rows.length === 0, 'P10e public search excludes drafts', `rows=${r.json?.data?.rows?.length}`);

  // 11. Public & admin page rendering
  for (const [path, label] of [
    ['/providers', 'public /providers'],
    ['/models', 'public /models'],
    [`/providers/${supplierA.slug}`, 'public /providers/[slug]'],
    [`/models/${modelPayload(supplierAId, `phase2-m1-${suffix}`).slug}`, 'public /models/[slug]'],
    ['/zh/providers', 'localized /zh/providers']
  ]) {
    r = await req('GET', path);
    assert(r.status === 200 && !r.text.includes('__NEXT_DATA__ERR__'), `P11 ${label} → 200`, `status=${r.status}`);
  }
  r = await req('GET', `/providers/${supplierA.slug}`);
  assert(r.text.includes(supplierA.name), 'P11f public detail renders DB data', `contains name=${r.text.includes(supplierA.name)}`);
  r = await req('GET', '/admin/providers');
  assert(r.status === 307 || r.status === 302, 'P11g unauthenticated /admin/providers redirects', `status=${r.status}`);
  r = await req('GET', '/admin/providers', { cookie: cookies.admin });
  assert(r.status === 200 && r.text.includes('Phase2 Alpha'), 'P11h admin /admin/providers renders DB data', `status=${r.status}`);

  // 12. Cleanup via admin DELETE endpoints
  for (const id of created.modelIds) await req('DELETE', `/api/intelligence/admin/models/${id}`, { cookie: cookies.admin });
  for (const id of created.sourceIds) await req('DELETE', `/api/intelligence/admin/sources/${id}`, { cookie: cookies.admin });
  for (const id of created.supplierIds) await req('DELETE', `/api/intelligence/admin/providers/${id}`, { cookie: cookies.admin });
  r = await req('GET', '/api/intelligence/admin/providers', { cookie: cookies.admin });
  assert(r.status === 200 && r.json.data.total === 0, 'P12 cleanup complete (no test records left)', `remaining=${r.json?.data?.total}`);
} catch (err) {
  bad('UNEXPECTED ERROR', err.stack || String(err));
} finally {
  console.log(`\nSUMMARY: ${pass} passed, ${failCount} failed`);
  process.exit(failCount > 0 ? 1 : 0);
}
