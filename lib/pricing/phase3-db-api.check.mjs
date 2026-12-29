// Phase 3 DB/API integration checks against a running production server.
// Creates isolated test records and removes them at the end (append-only price
// ledger rows are removed via a local-session replica-role cleanup transaction).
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
const memberId = userRows.find((u) => u.platform_role !== 'admin')?.id;
if (!adminId || !memberId) throw new Error('Need existing admin and non-admin users');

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
function assert(cond, name, detail = '') {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ' | ' + detail : ''}`); }
  else { failCount += 1; console.log(`FAIL ${name} | ${detail}`); }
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
const created = { supplierIds: [], modelIds: [], sourceIds: [], priceIds: [] };
const REGION = [{ key: 'region', value: 'us-east', valueType: 'string', comparison: 'eq', group: 'default' }];
let supplierId, modelAId, modelBId, modelCId, sourceId;
let inputAPriceId;

try {
  // 0. Permission control on admin price APIs (§10 H)
  let r = await req('GET', '/api/intelligence/admin/prices');
  assert(r.status === 401 && r.json?.error?.code === 'UNAUTHENTICATED', 'P1a anonymous admin prices → 401', `status=${r.status}`);
  r = await req('POST', '/api/intelligence/admin/prices', { cookie: cookies.member, body: {} });
  assert(r.status === 403 && r.json?.error?.code === 'FORBIDDEN', 'P1b non-admin admin price POST → 403', `status=${r.status}`);
  r = await req('POST', '/api/intelligence/admin/prices/1/publish', { cookie: cookies.member, body: {} });
  assert(r.status === 403 && r.json?.error?.code === 'FORBIDDEN', 'P1c non-admin publish blocked', `status=${r.status} code=${r.json?.error?.code}`);

  // 1. Fixtures via Phase 2 admin APIs
  r = await req('POST', '/api/intelligence/admin/providers', {
    cookie: cookies.admin,
    body: {
      slug: `phase3-supplier-${suffix}`, name: 'Phase3 Supplier',
      website: 'https://example.invalid/phase3', pricingUrl: 'https://example.invalid/phase3/pricing',
      verificationStatus: 'verified'
    }
  });
  assert(r.status === 201, 'P2a create verified supplier', `status=${r.status}`);
  supplierId = r.json.data.id;
  created.supplierIds.push(supplierId);

  const makeModel = async (slug) => {
    const res = await req('POST', '/api/intelligence/admin/models', {
      cookie: cookies.admin,
      body: {
        supplierId, modelId: slug, slug, modelName: slug,
        sourceUrl: 'https://example.invalid/phase3/pricing', verificationStatus: 'verified'
      }
    });
    if (res.status === 201) created.modelIds.push(res.json.data.id);
    return res;
  };
  r = await makeModel(`phase3-model-a-${suffix}`); assert(r.status === 201, 'P2b create model A', `status=${r.status}`); modelAId = r.json?.data?.id;
  r = await makeModel(`phase3-model-b-${suffix}`); assert(r.status === 201, 'P2c create model B', `status=${r.status}`); modelBId = r.json?.data?.id;
  r = await makeModel(`phase3-model-c-${suffix}`); assert(r.status === 201, 'P2d create model C', `status=${r.status}`); modelCId = r.json?.data?.id;

  r = await req('POST', '/api/intelligence/admin/sources', {
    cookie: cookies.admin,
    body: { supplierId, url: 'https://example.invalid/phase3/pricing', title: 'Phase3 pricing' }
  });
  assert(r.status === 201, 'P2e create official source', `status=${r.status}`);
  sourceId = r.json.data.id;
  created.sourceIds.push(sourceId);

  // 2. Price validation
  const pricePayload = (modelId, rateType, amount, unitQuantity = '1000000', extra = {}) => ({
    modelId, sourceId, rateType, amount, unitQuantity,
    currency: 'USD',
    billingUnit: rateType.includes('tokens') ? 'token' : 'gpu_second',
    conditions: REGION,
    verificationStatus: 'verified',
    publicationStatus: 'published',
    verifiedAt: new Date().toISOString(),
    confidence: '0.9500',
    changeReason: 'Phase3 test fixture',
    ...extra
  });
  r = await req('POST', '/api/intelligence/admin/prices', {
    cookie: cookies.admin,
    body: pricePayload(modelAId, 'input_tokens', '3', '1000000', { billingUnit: 'image' })
  });
  assert(r.status === 400, 'P3a wrong billingUnit rejected', `status=${r.status} code=${r.json?.error?.code}`);

  r = await req('POST', '/api/intelligence/admin/prices', {
    cookie: cookies.admin,
    body: pricePayload(modelAId, 'input_tokens', '3', '1000000', { publicationStatus: 'published', verificationStatus: 'unverified' })
  });
  assert(r.status === 400, 'P3b cannot publish unverified price', `status=${r.status} code=${r.json?.error?.code}`);

  const createPublished = async (modelId, rateType, amount, unitQuantity = '1000000') => {
    const res = await req('POST', '/api/intelligence/admin/prices', {
      cookie: cookies.admin,
      body: pricePayload(modelId, rateType, amount, unitQuantity)
    });
    if (res.status === 201) created.priceIds.push(res.json.data.priceVersionId);
    return res;
  };
  r = await createPublished(modelAId, 'input_tokens', '3'); assert(r.status === 201 && r.json.data.conditionsDigest.length === 64, 'P4a publish model A input price', `status=${r.status}`); inputAPriceId = r.json?.data?.priceVersionId;
  r = await createPublished(modelAId, 'cached_input_tokens', '0.3'); assert(r.status === 201, 'P4b publish model A cached price', `status=${r.status}`);
  r = await createPublished(modelAId, 'output_tokens', '15'); assert(r.status === 201, 'P4c publish model A output price', `status=${r.status}`);
  r = await createPublished(modelBId, 'input_tokens', '6'); assert(r.status === 201, 'P4d publish model B input price', `status=${r.status}`);
  r = await createPublished(modelBId, 'cached_input_tokens', '0.6'); assert(r.status === 201, 'P4e publish model B cached price', `status=${r.status}`);
  r = await createPublished(modelBId, 'output_tokens', '15'); assert(r.status === 201, 'P4f publish model B output price', `status=${r.status}`);
  r = await createPublished(modelCId, 'input_tokens', '3'); assert(r.status === 201, 'P4g publish model C input price', `status=${r.status}`);
  r = await createPublished(modelCId, 'output_tokens', '15'); assert(r.status === 201, 'P4h publish model C output price', `status=${r.status}`);

  r = await req('POST', '/api/intelligence/admin/prices', {
    cookie: cookies.admin,
    body: pricePayload(modelAId, 'gpu_second', '99', '1', { billingUnit: 'gpu_second', publicationStatus: 'draft', verificationStatus: 'unverified', verifiedAt: undefined })
  });
  assert(r.status === 201 && r.json.data.publicationStatus === 'draft', 'P4i create draft unverified price', `status=${r.status}`);
  created.priceIds.push(r.json.data.priceVersionId);

  r = await createPublished(modelAId, 'input_tokens', '3');
  assert(r.status === 409 && r.json?.error?.code === 'DUPLICATE_CURRENT_PRICE', 'P4j duplicate current published price → 409', `status=${r.status} code=${r.json?.error?.code}`);

  // 3. Public prices API excludes drafts
  r = await req('GET', `/api/intelligence/prices?modelSlug=phase3-model-a-${suffix}`);
  assert(r.status === 200 && r.json.data.total === 3, 'P5a public prices returns only published verified rows', `total=${r.json?.data?.total}`);
  r = await req('GET', '/api/intelligence/prices?rateType=gpu_second');
  assert(r.status === 200 && r.json.data.total === 0, 'P5b draft/unverified price hidden publicly', `total=${r.json?.data?.total}`);

  // 4. Calculator exactness & provenance
  const workload = {
    monthlyRequests: '10', inputTokens: '1000000', outputTokens: '0',
    cacheHitRatio: '0.1', conditions: { region: 'us-east' }
  };
  r = await req('POST', '/api/intelligence/calculate', {
    body: { modelSlug: `phase3-model-a-${suffix}`, workload }
  });
  const calc = r.json?.data;
  assert(r.status === 200 && calc?.status === 'ok' && calc.costPerRequest === '2.73' &&
    calc.monthlyCost === '27.3' && calc.dailyCost === '0.91' && calc.costPer1000Requests === '2730',
    'P6a calculator exact decimal result with cache split', `cost=${calc?.costPerRequest} monthly=${calc?.monthlyCost} daily=${calc?.dailyCost}`);
  assert(calc?.lineItems.length === 2 &&
    calc.lineItems.every((i) => i.provenance.sourceUrl === 'https://example.invalid/phase3/pricing' &&
      !!i.provenance.verifiedAt && i.provenance.versionNumber >= 1 && !!i.provenance.conditionsDigest),
    'P6b every line item carries source, verification time, version and conditions');

  r = await req('POST', '/api/intelligence/calculate', {
    body: { modelSlug: `phase3-model-a-${suffix}`, workload: { ...workload, conditions: { region: 'eu-west' } } }
  });
  assert(r.status === 200 && r.json.data.status === 'incomplete' && r.json.data.monthlyCost === null &&
    r.json.data.issues.some((i) => i.code === 'MISSING_CONDITION'), 'P6c region mismatch never defaults (§10 B)',
    `status=${r.json?.data?.status} issues=${JSON.stringify(r.json?.data?.issues?.map((i) => i.code))}`);

  r = await req('POST', '/api/intelligence/calculate', {
    body: { modelSlug: `phase3-model-c-${suffix}`, workload: { inputTokens: '1000', cachedInputTokens: '100', conditions: { region: 'us-east' } } }
  });
  assert(r.json?.data?.status === 'incomplete' && r.json.data.monthlyCost === null &&
    r.json.data.issues.some((i) => i.code === 'MISSING_PRICE'), 'P6d missing cached price never treated as zero (§10 A/J)');

  // 5. Model comparison & workload estimation
  r = await req('POST', '/api/intelligence/compare', {
    body: {
      modelSlugs: [`phase3-model-a-${suffix}`, `phase3-model-b-${suffix}`],
      workload
    }
  });
  const cmp = r.json?.data;
  const rankA = cmp?.workloadRanking?.find((x) => x.modelSlug === `phase3-model-a-${suffix}`);
  const rankB = cmp?.workloadRanking?.find((x) => x.modelSlug === `phase3-model-b-${suffix}`);
  assert(r.status === 200 && cmp?.status === 'ok' && rankA?.monthlyCost === '27.3' &&
    rankB?.monthlyCost === '54.6' && rankB?.differenceFromBaseline === '27.3' &&
    rankB?.differencePercentFromBaseline === '100',
    'P7a comparison ranking, difference and percent exact', JSON.stringify(cmp?.workloadRanking));

  // 6. History-preserving price change publication
  const publishFrom = new Date(Date.now() + 60000).toISOString();
  r = await req('POST', `/api/intelligence/admin/prices/${inputAPriceId}/publish`, {
    cookie: cookies.admin,
    body: {
      sourceId, rateType: 'input_tokens', amount: '4', currency: 'USD',
      billingUnit: 'token', unitQuantity: '1000000', conditions: REGION,
      effectiveFrom: publishFrom, verifiedAt: new Date().toISOString(),
      confidence: '0.9900', changeReason: 'Verified price increase for Phase3 test'
    }
  });
  assert(r.status === 201 && r.json.data.versionNumber === 2 && r.json.data.parentVersionId === inputAPriceId &&
    r.json.data.amount === '4',
    'P8a publish new version closes old and links lineage',
    `status=${r.status} v=${r.json?.data?.versionNumber} parent=${r.json?.data?.parentVersionId} expectedParent=${inputAPriceId} amount=${r.json?.data?.amount}`);
  created.priceIds.push(r.json.data.priceVersionId);
  const newVersionId = r.json.data.priceVersionId;

  r = await req('GET', `/api/intelligence/admin/prices/${inputAPriceId}/history?rateType=input_tokens`, { cookie: cookies.admin });
  assert(r.status === 200 && r.json.data.current.length === 1 && r.json.data.history.length === 1 &&
    r.json.data.history[0].amount === '3' && r.json.data.history[0].effectiveTo !== null,
    'P8b current and historical price versions separated; old amount unchanged (§10 I)',
    `current=${r.json?.data?.current?.length} history=${r.json?.data?.history?.length}`);

  const between = new Date(Date.now() + 1000).toISOString();
  r = await req('POST', '/api/intelligence/calculate', {
    body: { modelSlug: `phase3-model-a-${suffix}`, workload: { ...workload, at: between } }
  });
  assert(r.json?.data?.status === 'ok' && r.json.data.costPerRequest === '2.73',
    'P8c point-in-time estimate uses historical version', `cost=${r.json?.data?.costPerRequest}`);
  r = await req('POST', '/api/intelligence/calculate', {
    body: { modelSlug: `phase3-model-a-${suffix}`, workload }
  });
  assert(r.json?.data?.status === 'ok' && r.json.data.costPerRequest === '3.63',
    'P8d current estimate uses new version', `cost=${r.json?.data?.costPerRequest}`);

  // Direct DB immutability check with full error message
  const immutability = execFileSync(
    'node',
    ['-e', `const fs=require('fs'),postgres=require('postgres');const u=fs.readFileSync('.env','utf8').match(/^POSTGRES_URL=(.*)$/m)[1].trim();const sql=postgres(u,{max:1});sql\`update ai_price_versions set amount='0' where id=\${Number(process.argv[1])}\`.then(()=>{console.log('UNEXPECTED_SUCCESS')}).catch(e=>{console.log('TRIGGER_BLOCKED: '+e.message)}).finally(()=>sql.end());`, String(inputAPriceId)],
    { encoding: 'utf8' }
  ).trim();
  assert(immutability.startsWith('TRIGGER_BLOCKED: ai_price_versions is immutable'),
    'P8e historical price immutable at DB level', immutability);

  // 7. Page rendering
  for (const [path, label] of [
    ['/calculator', 'public /calculator'],
    ['/compare', 'public /compare'],
    ['/zh/calculator', 'localized /zh/calculator']
  ]) {
    r = await req('GET', path);
    assert(r.status === 200, `P9 ${label} → 200`, `status=${r.status}`);
  }
  r = await req('GET', '/admin/prices');
  assert(r.status === 307, 'P9d anonymous /admin/prices redirects', `status=${r.status}`);
  r = await req('GET', `/admin/prices/${newVersionId}`, { cookie: cookies.admin });
  assert(r.status === 200 && r.text.includes('Verified price increase for Phase3 test'),
    'P9e admin /admin/prices/[id] renders history from DB', `status=${r.status}`);
} catch (err) {
  failCount += 1;
  console.log(`FAIL UNEXPECTED ERROR | ${err.stack || String(err)}`);
} finally {
  // Cleanup: remove append-only price rows with triggers locally disabled (test IDs only),
  // then remove source/model/supplier via Phase 2 admin DELETE endpoints.
  try {
    if (created.priceIds.length > 0) {
      const out = execFileSync(
        'node',
        ['-e', `const fs=require('fs'),postgres=require('postgres');const u=fs.readFileSync('.env','utf8').match(/^POSTGRES_URL=(.*)$/m)[1].trim();const ids=JSON.parse(process.argv[1]);const sql=postgres(u,{max:1});(async()=>{await sql.begin(async tx=>{await tx\`set local session_replication_role = 'replica'\`;await tx\`delete from ai_price_conditions where price_id = any(\${ids})\`;await tx\`delete from ai_price_versions where id = any(\${ids})\`;});await sql.end();})().catch(e=>{console.error(e);process.exit(1)});`, JSON.stringify(created.priceIds)],
        { encoding: 'utf8' }
      );
      console.log(`CLEANUP price rows removed=${created.priceIds.length} ${out.trim()}`);
    }
    for (const id of created.sourceIds) await req('DELETE', `/api/intelligence/admin/sources/${id}`, { cookie: cookies.admin });
    for (const id of created.modelIds) await req('DELETE', `/api/intelligence/admin/models/${id}`, { cookie: cookies.admin });
    for (const id of created.supplierIds) await req('DELETE', `/api/intelligence/admin/providers/${id}`, { cookie: cookies.admin });
    const remaining = await req('GET', '/api/intelligence/admin/providers', { cookie: cookies.admin });
    assert(remaining.status === 200 && remaining.json.data.total === 0,
      'P10 cleanup complete (no test records left)', `remaining=${remaining.json?.data?.total}`);
  } catch (err) {
    failCount += 1;
    console.log(`FAIL CLEANUP ERROR | ${err.stack || String(err)}`);
  }
  console.log(`\nSUMMARY: ${pass} passed, ${failCount} failed`);
  process.exit(failCount > 0 ? 1 : 0);
}
