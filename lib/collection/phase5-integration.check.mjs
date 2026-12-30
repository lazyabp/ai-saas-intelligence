// Phase 5 end-to-end DB/API integration tests for collection, snapshot history,
// candidate diffing, review state machine, idempotency and failure isolation.
// Uses the real running Next.js server with COLLECTION_FIXTURE_DIR configured,
// and cleans up every row it creates.
import fs from 'node:fs';
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const env = fs.readFileSync('.env', 'utf8');
const secret = env.match(/^AUTH_SECRET=(.*)$/m)[1].trim();
const dbUrl = env.match(/^POSTGRES_URL=(.*)$/m)[1].trim();
const base = (env.match(/^BASE_URL=(.*)$/m)?.[1] ?? 'http://localhost:3000').trim();
const fixturePath = 'fixtures/collection/openai.html';
const originalFixture = fs.readFileSync(fixturePath, 'utf8');

const userRows = JSON.parse(
  execFileSync(
    'node',
    [
      '-e',
      `const fs=require('fs'),postgres=require('postgres');const u=fs.readFileSync('.env','utf8').match(/^POSTGRES_URL=(.*)$/m)[1].trim();const sql=postgres(u,{max:1});sql\`select id,platform_role from users where deleted_at is null order by id\`.then(r=>{console.log(JSON.stringify(r));return sql.end()});`
    ],
    { encoding: 'utf8' }
  )
);
const adminId = userRows.find((u) => u.platform_role === 'admin')?.id;
if (!adminId) throw new Error('Need an existing admin user');
const normalUserId = userRows.find((u) => u.platform_role !== 'admin')?.id;

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
function tokenFor(id) {
  const header = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({
    user: { id },
    expires: new Date(Date.now() + 86400000).toISOString(),
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 86400
  });
  return `${header}.${payload}.${createHmac('sha256', secret)
    .update(`${header}.${payload}`)
    .digest('base64url')}`;
}
const adminToken = tokenFor(adminId);
const normalToken = normalUserId ? tokenFor(normalUserId) : null;

let passed = 0;
let failed = 0;
function check(label, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`PASS: ${label}`);
  } else {
    failed += 1;
    console.error(`FAIL: ${label}${detail !== undefined ? ` -> ${JSON.stringify(detail)}` : ''}`);
  }
}

async function api(pathname, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (options.token) headers.cookie = `session=${options.token}`;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${pathname}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

const priceRows = (res) => (Array.isArray(res?.json?.data) ? res.json.data : res?.json?.data?.rows ?? []);

const condition = (key, value) => ({
  key,
  value,
  valueType: typeof value === 'boolean' ? 'boolean' : 'string',
  comparison: 'eq',
  group: 'default'
});

let created = null;
try {
  // 1. Create isolated fixture supplier, official source, models and baseline prices.
  const sup = await api('/api/intelligence/admin/providers', {
    method: 'POST',
    token: adminToken,
    body: {
      slug: 'openai',
      name: 'Fixture OpenAI',
      website: 'https://openai.com/',
      pricingUrl: 'https://openai.com/api/pricing/',
      providerCategory: 'api',
      supportedModalities: ['text'],
      verificationStatus: 'verified'
    }
  });
  check('setup: supplier created', sup.status === 201, sup.json);
  const supplierId = sup.json?.data?.id;
  if (!supplierId) throw new Error(`Supplier creation failed: ${JSON.stringify(sup.json)}`);

  const src = await api('/api/intelligence/admin/sources', {
    method: 'POST',
    token: adminToken,
    body: {
      supplierId,
      url: 'https://openai.com/api/pricing/',
      title: 'Fixture pricing page',
      sourceType: 'pricing_page',
      isActive: true
    }
  });
  check('setup: official source created', src.status === 201, src.json);
  const sourceId = src.json?.data?.id;
  if (!sourceId) throw new Error(`Source creation failed: ${JSON.stringify(src.json)}`);

  const models = {};
  for (const [key, modelId, slug] of [
    ['alpha', 'fixture-openai-alpha', 'fixture-openai-alpha'],
    ['beta', 'fixture-openai-beta', 'fixture-openai-beta']
  ]) {
    const res = await api('/api/intelligence/admin/models', {
      method: 'POST',
      token: adminToken,
      body: {
        supplierId,
        modelId,
        slug,
        modelName: `Fixture ${key}`,
        modality: 'text',
        inputModalities: ['text'],
        outputModalities: ['text'],
        modelStatus: 'active',
        verificationStatus: 'verified',
        sourceUrl: 'https://openai.com/api/pricing/'
      }
    });
    check(`setup: model ${modelId} created`, res.status === 201, res.json);
    models[key] = res.json?.data?.id;
  }

  const baselinePrices = [
    { modelId: models.alpha, rateType: 'input_tokens', amount: '0.000111', conditions: [condition('region', 'us-east')] },
    { modelId: models.alpha, rateType: 'output_tokens', amount: '0.000222', conditions: [condition('region', 'us-east')] },
    { modelId: models.alpha, rateType: 'cached_input_tokens', amount: '0.000033', conditions: [condition('region', 'us-east')] },
    { modelId: models.beta, rateType: 'input_tokens', amount: '0.000055', conditions: [condition('region', 'eu-west'), condition('batch_mode', true)] },
    { modelId: models.beta, rateType: 'output_tokens', amount: '0.000077', conditions: [condition('region', 'eu-west'), condition('batch_mode', true)] }
  ];
  const priceIds = [];
  for (const p of baselinePrices) {
    const res = await api('/api/intelligence/admin/prices', {
      method: 'POST',
      token: adminToken,
      body: {
        ...p,
        currency: 'USD',
        billingUnit: 'token',
        unitQuantity: '1000000',
        verificationStatus: 'verified',
        publicationStatus: 'published',
        verifiedAt: new Date().toISOString(),
        sourceId
      }
    });
    check(`setup: published baseline ${p.modelId}/${p.rateType}`, res.status === 201, res.json);
    priceIds.push(res.json?.data?.priceVersionId);
  }
  created = { supplierId, sourceId, priceIds };

  // 2. Scenario F: identical collection run creates no duplicate candidates.
  const run1 = await api('/api/intelligence/admin/collection-runs', {
    method: 'POST',
    token: adminToken,
    body: { supplierSlug: 'openai', triggerType: 'test', useFixture: true }
  });
  check('F1: baseline run completed', run1.status === 200, run1.json);
  check('F2: baseline run created zero candidates', run1.json?.data?.candidatesCreated === 0, run1.json?.data);
  check('F3: baseline run contentChanged is true on first snapshot', run1.json?.data?.contentChanged === true);

  const run2 = await api('/api/intelligence/admin/collection-runs', {
    method: 'POST',
    token: adminToken,
    body: { supplierSlug: 'openai', triggerType: 'test', useFixture: true }
  });
  check('F4: duplicate run completed', run2.status === 200, run2.json);
  check('F5: duplicate run created zero candidates', run2.json?.data?.candidatesCreated === 0, run2.json?.data);
  check('F6: duplicate run contentChanged is false', run2.json?.data?.contentChanged === false);
  check('F7: duplicate run content hash matches first run', run2.json?.data?.contentHash === run1.json?.data?.contentHash);

  // 3. Scenario D: page hash changed but parsed prices identical -> no candidate / no published change.
  fs.writeFileSync(fixturePath, fs.readFileSync('fixtures/collection/openai-page-changed.html', 'utf8'));
  const runPageEdit = await api('/api/intelligence/admin/collection-runs', {
    method: 'POST',
    token: adminToken,
    body: { supplierSlug: 'openai', triggerType: 'test', useFixture: true }
  });
  check('D1: page-edit run completed', runPageEdit.status === 200, runPageEdit.json);
  check('D2: page-edit contentChanged true', runPageEdit.json?.data?.contentChanged === true);
  check('D3: page-edit created zero candidates', runPageEdit.json?.data?.candidatesCreated === 0, runPageEdit.json?.data);
  check('D4: page-edit hash differs from baseline', runPageEdit.json?.data?.contentHash !== run1.json?.data?.contentHash);

  // 4. Real price change -> exactly one pending candidate, no price published yet.
  fs.writeFileSync(fixturePath, fs.readFileSync('fixtures/collection/openai-price-changed.html', 'utf8'));
  const runPriceEdit = await api('/api/intelligence/admin/collection-runs', {
    method: 'POST',
    token: adminToken,
    body: { supplierSlug: 'openai', triggerType: 'test', useFixture: true }
  });
  check('C1: price-change run completed', runPriceEdit.status === 200, runPriceEdit.json);
  check('C2: exactly one price_changed candidate', runPriceEdit.json?.data?.candidatesCreated === 1, runPriceEdit.json?.data);

  const queue = await api(`/api/intelligence/admin/candidates?status=pending&supplierId=${supplierId}`, { token: adminToken });
  check('C3: review queue contains pending candidate', queue.status === 200 && queue.json?.data?.length >= 1, queue.json);
  const candidate = queue.json?.data?.[0];
  check('C4: candidate changeType is price_changed', candidate?.changeType === 'price_changed', candidate);
  check('C5: candidate proposed amount is 0.000199', candidate?.proposedPrice?.amount === '0.000199', candidate?.proposedPrice);
  check('C6: candidate is linked to alpha model', candidate?.modelId === models.alpha, candidate?.modelId);

  const currentBefore = await api(`/api/intelligence/prices?modelSlug=fixture-openai-alpha`);
  const currentAmount = priceRows(currentBefore).find((p) => p.rateType === 'input_tokens')?.amount;
  check('C7: collection alone does not publish new price', currentAmount === '0.000111', currentAmount);

  // 5. Scenario H: unauthorized and non-admin cannot trigger collection or review.
  const anonRun = await api('/api/intelligence/admin/collection-runs', {
    method: 'POST',
    body: { supplierSlug: 'openai', useFixture: true }
  });
  check('H1: anonymous collection returns 401', anonRun.status === 401, anonRun.json);
  const anonReview = await api(`/api/intelligence/admin/candidates/${candidate.id}/review`, {
    method: 'POST',
    body: { decision: 'approved' }
  });
  check('H2: anonymous review returns 401', anonReview.status === 401, anonReview.json);
  if (normalToken) {
    const userRun = await api('/api/intelligence/admin/collection-runs', {
      method: 'POST',
      token: normalToken,
      body: { supplierSlug: 'openai', useFixture: true }
    });
    check('H3: non-admin collection returns 403', userRun.status === 403, userRun.json);
    const userReview = await api(`/api/intelligence/admin/candidates/${candidate.id}/review`, {
      method: 'POST',
      token: normalToken,
      body: { decision: 'approved' }
    });
    check('H4: non-admin review returns 403', userReview.status === 403, userReview.json);
  }

  // 6. Scenario G: rejecting candidate leaves current prices unchanged.
  const rejected = await api(`/api/intelligence/admin/candidates/${candidate.id}/review`, {
    method: 'POST',
    token: adminToken,
    body: { decision: 'rejected', reason: 'Fixture rejection test' }
  });
  check('G1: rejection succeeded', rejected.status === 200 && rejected.json?.data?.decision === 'rejected', rejected.json);
  check('G2: rejection created no price version', rejected.json?.data?.resultingPriceVersionId === null, rejected.json?.data);
  const afterReject = await api(`/api/intelligence/prices?modelSlug=fixture-openai-alpha`);
  check('G3: current published price unchanged after rejection',
    priceRows(afterReject).find((p) => p.rateType === 'input_tokens')?.amount === '0.000111');
  const secondReview = await api(`/api/intelligence/admin/candidates/${candidate.id}/review`, {
    method: 'POST',
    token: adminToken,
    body: { decision: 'approved' }
  });
  check('G4: terminal candidate cannot be re-reviewed', secondReview.status === 409, secondReview.json);

  // 7. Re-run same changed fixture after rejection -> new candidate -> approve publishes v2.
  const runPriceEdit2 = await api('/api/intelligence/admin/collection-runs', {
    method: 'POST',
    token: adminToken,
    body: { supplierSlug: 'openai', triggerType: 'test', useFixture: true }
  });
  check('A1: rerun after rejection creates one candidate', runPriceEdit2.json?.data?.candidatesCreated === 1, runPriceEdit2.json?.data);
  const queue2 = await api(`/api/intelligence/admin/candidates?status=pending&supplierId=${supplierId}`, { token: adminToken });
  const candidate2 = queue2.json?.data?.[0];
  check('A2: second candidate is pending', candidate2?.status === 'pending' && candidate2?.id !== candidate.id);
  const approved = await api(`/api/intelligence/admin/candidates/${candidate2.id}/review`, {
    method: 'POST',
    token: adminToken,
    body: { decision: 'approved', reason: 'Fixture approval test' }
  });
  check('A3: approval succeeds', approved.status === 200 && approved.json?.data?.decision === 'approved', approved.json);
  const newPriceId = approved.json?.data?.resultingPriceVersionId;
  check('A4: approval publishes new price version', typeof newPriceId === 'number', approved.json?.data);
  check('A5: new price version differs from old', newPriceId !== priceIds[0]);
  const afterApprove = await api(`/api/intelligence/prices?modelSlug=fixture-openai-alpha`);
  check('A6: current price now 0.000199',
    priceRows(afterApprove).find((p) => p.rateType === 'input_tokens')?.amount === '0.000199',
    afterApprove.json?.data);
  const history = await api(`/api/intelligence/admin/prices/${priceIds[0]}/history`, { token: adminToken });
  check('I1: history still contains original version', history.status === 200 && Array.isArray(history.json?.data?.all), history.json);
  check('I2: history includes v1 and v2',
    (history.json?.data?.all ?? []).some((r) => r.priceVersionId === priceIds[0]) &&
    (history.json?.data?.all ?? []).some((r) => r.priceVersionId === newPriceId),
    (history.json?.data?.all ?? []).map((r) => r.priceVersionId));
  check('I3: v2 lineage points to v1',
    (history.json?.data?.all ?? []).find((r) => r.priceVersionId === newPriceId)?.parentVersionId === priceIds[0]);

  // 8. Scenario E: parser failure must not overwrite existing prices.
  fs.writeFileSync(fixturePath, fs.readFileSync('fixtures/collection/openai-malformed.html', 'utf8'));
  const failedRun = await api('/api/intelligence/admin/collection-runs', {
    method: 'POST',
    token: adminToken,
    body: { supplierSlug: 'openai', triggerType: 'test', useFixture: true }
  });
  check('E1: malformed page returns failed status', failedRun.status === 502 && failedRun.json?.data?.status === 'failed', failedRun.json);
  check('E2: failure code is PARSE_ERROR', failedRun.json?.data?.errorCode === 'PARSE_ERROR', failedRun.json?.data);
  const afterFailure = await api(`/api/intelligence/prices?modelSlug=fixture-openai-alpha`);
  check('E3: current price unchanged after parser failure',
    priceRows(afterFailure).find((p) => p.rateType === 'input_tokens')?.amount === '0.000199');

  // 9. Snapshot history, review logs and admin pages (scoped to this fixture's IDs).
  const snapshots = await api(`/api/intelligence/admin/snapshots?sourceId=${sourceId}`, { token: adminToken });
  check('S1: snapshots recorded for every run', snapshots.status === 200 && snapshots.json?.data?.length === 6, snapshots.json?.data?.length);
  const failedSnap = snapshots.json?.data?.find((s) => s.parseStatus === 'failed');
  const failedSnapDetail = failedSnap
    ? await api(`/api/intelligence/admin/snapshots/${failedSnap.id}`, { token: adminToken })
    : { json: { data: null } };
  check('S2: failed snapshot preserves raw content and parse error',
    Boolean(failedSnapDetail.json?.data?.rawContent?.includes('No model attributes here')) &&
      Boolean(failedSnapDetail.json?.data?.parseError),
    failedSnapDetail.json?.data ? { ...failedSnapDetail.json.data, rawContent: failedSnapDetail.json.data.rawContent.slice(0, 120) } : null);
  const logs1 = await api(`/api/intelligence/admin/review-logs?candidateId=${candidate.id}`, { token: adminToken });
  const logs2 = await api(`/api/intelligence/admin/review-logs?candidateId=${candidate2.id}`, { token: adminToken });
  const logs = [...(logs1.json?.data ?? []), ...(logs2.json?.data ?? [])];
  check('L1: review logs recorded both rejection and approval',
    logs1.status === 200 && logs2.status === 200 && logs.length === 2 &&
    logs.some((l) => l.decision === 'rejected') &&
    logs.some((l) => l.decision === 'approved'), logs);
  const runs = await api(`/api/intelligence/admin/collection-runs?supplierId=${supplierId}`, { token: adminToken });
  check('R1: collection runs list includes all runs', runs.status === 200 && runs.json?.data?.runs?.length === 6, runs.json?.data?.runs?.length);
  const monitoringPage = await fetch(`${base}/admin/monitoring`, { headers: { cookie: `session=${adminToken}` } });
  const monitoringHtml = await monitoringPage.text();
  check('P1: /admin/monitoring renders 200 with run data',
    monitoringPage.status === 200 && monitoringHtml.includes('Collection runs') && monitoringHtml.includes('Snapshot history'),
    monitoringPage.status === 200 ? monitoringHtml.slice(0, 300) : monitoringHtml.slice(0, 800));
  const reviewsPage = await fetch(`${base}/admin/reviews`, { headers: { cookie: `session=${adminToken}` } });
  const reviewsHtml = await reviewsPage.text();
  check('P2: /admin/reviews renders 200 with review queue and separate logs menu',
    reviewsPage.status === 200 && reviewsHtml.includes('status=pending') && reviewsHtml.includes('/admin/review-logs'));
  const reviewLogsPage = await fetch(`${base}/admin/review-logs`, { headers: { cookie: `session=${adminToken}` } });
  const reviewLogsHtml = await reviewLogsPage.text();
  check('P2b: /admin/review-logs renders 200 with decision rows',
    reviewLogsPage.status === 200 && reviewLogsHtml.includes('Decision'));
} finally {
  fs.writeFileSync(fixturePath, originalFixture, 'utf8');
  if (created) {
    const dbScript = `
      const fs=require('fs'),postgres=require('postgres');
      (async()=>{
        const u=fs.readFileSync('.env','utf8').match(/^POSTGRES_URL=(.*)$/m)[1].trim();
        const sql=postgres(u,{max:1});
        const sup=${created.supplierId}, src=${created.sourceId};
        await sql.begin(async (tx) => {
          await tx\`SET LOCAL session_replication_role = 'replica'\`;
          await tx\`delete from ai_review_logs where candidate_id in (select id from ai_change_candidates where supplier_id=\${sup})\`;
          await tx\`delete from ai_change_candidates where supplier_id=\${sup}\`;
          await tx\`delete from ai_price_conditions where price_id in (select id from ai_price_versions where supplier_id=\${sup})\`;
          await tx\`delete from ai_price_versions where supplier_id=\${sup}\`;
          await tx\`delete from ai_price_snapshots where source_id=\${src}\`;
          await tx\`delete from ai_collection_runs where supplier_id=\${sup}\`;
          await tx\`delete from ai_models where supplier_id=\${sup}\`;
          await tx\`delete from ai_price_sources where id=\${src}\`;
          await tx\`delete from ai_suppliers where id=\${sup}\`;
        });
        await sql.end();
      })().catch(e=>{console.error(e);process.exit(1)});
    `;
    execFileSync('node', ['-e', dbScript], { stdio: 'inherit' });
    console.log('Cleaned up Phase 5 integration fixture rows.');
  }
}

console.log(`\nPhase 5 integration checks: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
