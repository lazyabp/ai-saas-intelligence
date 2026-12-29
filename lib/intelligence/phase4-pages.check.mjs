// Phase 4 per-page verification: 10 public pages x 2 locales + SEO + DB-driven
// price tables, conditions, provenance, responsive markup and no template gradients.
// Creates an isolated DB fixture via admin APIs and removes it at the end.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const env = fs.readFileSync('.env', 'utf8');
const secret = env.match(/^AUTH_SECRET=(.*)$/m)[1].trim();
const dbUrl = env.match(/^POSTGRES_URL=(.*)$/m)[1].trim();
const base = (env.match(/^BASE_URL=(.*)$/m)?.[1] ?? 'http://localhost:3000').trim();

const userRows = JSON.parse(
  execFileSync(
    'node',
    ['-e', `const fs=require('fs'),postgres=require('postgres');const u=fs.readFileSync('.env','utf8').match(/^POSTGRES_URL=(.*)$/m)[1].trim();const sql=postgres(u,{max:1});sql\`select id,platform_role from users where deleted_at is null order by id\`.then(r=>{console.log(JSON.stringify(r));return sql.end()});`],
    { encoding: 'utf8' }
  )
);
const adminId = userRows.find((u) => u.platform_role === 'admin')?.id;
if (!adminId) throw new Error('Need an existing admin user');

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const header = b64url({ alg: 'HS256', typ: 'JWT' });
const payload = b64url({
  user: { id: adminId },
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
async function req(method, path, { body, useCookie = false } = {}) {
  const headers = {};
  if (useCookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual'
  });
  return { status: res.status, text: await res.text() };
}

const suffix = crypto.randomBytes(3).toString('hex');
const providerSlug = `phase4-provider-${suffix}`;
const providerName = `Phase4 Provider ${suffix}`;
const modelSlug = `phase4-model-${suffix}`;
const modelName = `Phase4 Model ${suffix}`;
const sourceUrl = `https://example.invalid/phase4/${suffix}/pricing`;
const created = { supplierIds: [], modelIds: [], sourceIds: [], priceIds: [] };

try {
  // Fixture setup via admin APIs
  let r = await req('POST', '/api/intelligence/admin/providers', {
    useCookie: true,
    body: {
      slug: providerSlug, name: providerName,
      website: `https://example.invalid/phase4/${suffix}`,
      pricingUrl: sourceUrl,
      verificationStatus: 'verified'
    }
  });
  assert(r.status === 201, 'FIX provider created', `status=${r.status}`);
  const supplierId = JSON.parse(r.text).data.id;
  created.supplierIds.push(supplierId);

  r = await req('POST', '/api/intelligence/admin/models', {
    useCookie: true,
    body: {
      supplierId, modelId: modelSlug, slug: modelSlug, modelName,
      modality: 'text', contextWindow: 128000,
      sourceUrl, verificationStatus: 'verified'
    }
  });
  assert(r.status === 201, 'FIX model created', `status=${r.status}`);
  const modelId = JSON.parse(r.text).data.id;
  created.modelIds.push(modelId);

  r = await req('POST', '/api/intelligence/admin/sources', {
    useCookie: true,
    body: { supplierId, url: sourceUrl, title: 'Phase4 source' }
  });
  assert(r.status === 201, 'FIX source created', `status=${r.status}`);
  const sourceId = JSON.parse(r.text).data.id;
  created.sourceIds.push(sourceId);

  const conditions = [{ key: 'region', value: 'us-east', valueType: 'string', comparison: 'eq', group: 'default' }];
  const priceBody = (amount) => ({
    modelId, sourceId, rateType: 'input_tokens', amount, currency: 'USD',
    billingUnit: 'token', unitQuantity: '1000000', conditions,
    verificationStatus: 'verified', publicationStatus: 'published',
    verifiedAt: new Date().toISOString(), confidence: '0.9900',
    changeReason: 'Phase4 page verification'
  });
  r = await req('POST', '/api/intelligence/admin/prices', { useCookie: true, body: priceBody('3.25') });
  assert(r.status === 201, 'FIX published price v1', `status=${r.status}`);
  const v1Id = JSON.parse(r.text).data.priceVersionId;
  created.priceIds.push(v1Id);

  r = await req('POST', `/api/intelligence/admin/prices/${v1Id}/publish`, {
    useCookie: true,
    body: { ...priceBody('4.5'), effectiveFrom: new Date(Date.now() + 60000).toISOString() }
  });
  assert(r.status === 201, 'FIX published price v2 (change)', `status=${r.status}`);
  created.priceIds.push(JSON.parse(r.text).data.priceVersionId);

  // 10 pages x 2 locales
  const pages = [
    { path: '/', label: 'Homepage', hasData: ['latestPrices'] },
    { path: '/providers', label: 'Providers', hasData: ['provider'] },
    { path: `/providers/${providerSlug}`, label: 'Provider Detail', hasData: ['provider', 'price'] },
    { path: '/models', label: 'Models', hasData: ['model'] },
    { path: `/models/${modelSlug}`, label: 'Model Detail', hasData: ['model', 'price'] },
    { path: '/compare', label: 'Compare', hasData: [] },
    { path: '/calculator', label: 'Calculator', hasData: [] },
    { path: '/changes', label: 'Changes', hasData: ['price'] },
    { path: '/methodology', label: 'Methodology', hasData: [] },
    { path: '/about', label: 'About', hasData: [] }
  ];

  for (const locale of ['en', 'zh']) {
    const prefix = locale === 'en' ? '' : '/zh';
    for (const page of pages) {
      const path = `${prefix}${page.path === '/' ? '' : page.path}` || '/';
      const canonical = page.path === '/' ? (prefix || '/') : `${prefix}${page.path}`;
      r = await req('GET', path);
      const html = r.text;
      const hasTitle = /<title[^>]*>[^<]+<\/title>/.test(html);
      const hasCanonical = html.includes(`rel="canonical"`) && html.includes(canonical);
      const hasLang = html.includes(`lang="${locale}"`);
      const noGradient = !html.includes('bg-gradient-');
      const noTemplate = !html.includes('Build Your SaaS') && !html.includes('Faster Than Ever');
      const details = [];
      if (!hasTitle) details.push('no-title');
      if (!hasCanonical) details.push('no-canonical');
      if (!hasLang) details.push('no-lang');
      if (!noGradient) details.push('gradient');
      if (!noTemplate) details.push('template-leftover');
      let dataOk = true;
      if (page.hasData.includes('provider') && !html.includes(providerName)) { dataOk = false; details.push('missing-provider'); }
      if (page.hasData.includes('model') && !html.includes(modelName)) { dataOk = false; details.push('missing-model'); }
      if (page.hasData.includes('price') && !html.includes('4.5')) { dataOk = false; details.push('missing-price'); }
      assert(r.status === 200 && hasTitle && hasCanonical && hasLang && noGradient && noTemplate && dataOk,
        `PAGE ${locale} ${page.label} (${path})`, details.length ? details.join(',') : `status=200 canonical=${canonical}`);
    }
  }

  // Data visibility: conditions, source URL, verified timestamp on data pages
  for (const path of ['/', `/providers/${providerSlug}`, `/models/${modelSlug}`, '/changes']) {
    r = await req('GET', path);
    const checks = {
      condition: r.text.includes('region') && r.text.includes('us-east'),
      source: r.text.includes(sourceUrl),
      verified: /verifiedAt|Verified at|已核实/.test(r.text) || /2026-\d\d-\d\d/.test(r.text),
      responsive: r.text.includes('overflow-x-auto')
    };
    assert(checks.condition && checks.source && checks.verified && checks.responsive,
      `DATA ${path} shows conditions + source + verifiedAt + responsive table`,
      JSON.stringify(checks));
  }

  // SEO routes
  r = await req('GET', '/sitemap.xml');
  assert(r.status === 200 && r.text.includes('<urlset') &&
    r.text.includes(`/providers/${providerSlug}`) && r.text.includes(`/models/${modelSlug}`) &&
    r.text.includes('/methodology') && r.text.includes('/zh/about'),
    'SEO sitemap.xml includes static and DB-driven localized URLs', `status=${r.status}`);
  r = await req('GET', '/robots.txt');
  assert(r.status === 200 && r.text.includes('Sitemap:') && r.text.includes('Disallow: /admin'),
    'SEO robots.txt exposes sitemap and blocks admin', `status=${r.status}`);
} catch (err) {
  failCount += 1;
  console.log(`FAIL UNEXPECTED ERROR | ${err.stack || String(err)}`);
} finally {
  try {
    if (created.priceIds.length > 0) {
      execFileSync(
        'node',
        ['-e', `const fs=require('fs'),postgres=require('postgres');const u=fs.readFileSync('.env','utf8').match(/^POSTGRES_URL=(.*)$/m)[1].trim();const ids=JSON.parse(process.argv[1]);(async()=>{const sql=postgres(u,{max:1});await sql.begin(async tx=>{await tx\`set local session_replication_role = 'replica'\`;await tx\`delete from ai_price_conditions where price_id = any(\${ids})\`;await tx\`delete from ai_price_versions where id = any(\${ids})\`;});await sql.end();})().catch(e=>{console.error(e);process.exit(1)});`, JSON.stringify(created.priceIds)],
        { encoding: 'utf8' }
      );
    }
    for (const id of created.sourceIds) await req('DELETE', `/api/intelligence/admin/sources/${id}`, { useCookie: true });
    for (const id of created.modelIds) await req('DELETE', `/api/intelligence/admin/models/${id}`, { useCookie: true });
    for (const id of created.supplierIds) await req('DELETE', `/api/intelligence/admin/providers/${id}`, { useCookie: true });
    const dbCheck = execFileSync(
      'node',
      ['-e', `const fs=require('fs'),postgres=require('postgres');const u=fs.readFileSync('.env','utf8').match(/^POSTGRES_URL=(.*)$/m)[1].trim();(async()=>{const sql=postgres(u,{max:1});const r=await Promise.all(['ai_suppliers','ai_models','ai_price_sources','ai_price_versions','ai_price_conditions'].map(t=>sql.unsafe('select count(*)::int as n from '+t)));console.log(r.map(x=>x[0].n).join('/'));await sql.end();})();`],
      { encoding: 'utf8' }
    ).trim();
    assert(dbCheck === '0/0/0/0/0', 'CLEANUP database fixture fully removed', `counts=${dbCheck}`);
  } catch (err) {
    failCount += 1;
    console.log(`FAIL CLEANUP ERROR | ${err.stack || String(err)}`);
  }
  console.log(`\nSUMMARY: ${pass} passed, ${failCount} failed`);
  process.exit(failCount > 0 ? 1 : 0);
}
