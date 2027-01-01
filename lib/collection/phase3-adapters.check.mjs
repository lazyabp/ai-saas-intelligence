// Phase 3 provider adapter unit checks: verifies each provider adapter reuses
// the existing parser output exactly, exercises fixture collection modes, and
// tests fetcher hardening (bounded streaming, allowlist/SSRF, redirects,
// robots, DNS) plus the cross-worker provider rate limiter.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = process.cwd();
const moduleCache = new Map();

function loadTs(absPath) {
  if (moduleCache.has(absPath)) return moduleCache.get(absPath).exports;
  const src = fs.readFileSync(absPath, 'utf8');
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    }
  });
  const mod = { exports: {} };
  moduleCache.set(absPath, mod);
  const localRequire = (spec) => {
    if (spec.startsWith('@/')) {
      const base = path.join(root, spec.slice(2));
      const candidate = `${base}.ts`;
      if (fs.existsSync(candidate)) return loadTs(candidate);
      const indexCandidate = path.join(base, 'index.ts');
      if (fs.existsSync(indexCandidate)) return loadTs(indexCandidate);
    }
    if (spec.startsWith('.')) {
      const base = path.resolve(path.dirname(absPath), spec);
      const candidate = `${base}.ts`;
      if (fs.existsSync(candidate)) return loadTs(candidate);
      const indexCandidate = path.join(base, 'index.ts');
      if (fs.existsSync(indexCandidate)) return loadTs(indexCandidate);
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', outputText)(localRequire, mod, mod.exports);
  return mod.exports;
}

const { ADAPTERS, getAdapter } = loadTs(path.join(root, 'lib/collection/adapters/index.ts'));
const { PARSERS, DEFAULT_OFFICIAL_PRICING_URLS } = loadTs(
  path.join(root, 'lib/collection/parsers/index.ts')
);
const { candidateHashOf, contentHashOf } = loadTs(
  path.join(root, 'lib/collection/validation.ts')
);
const {
  assertAllowedOfficialUrl,
  fetchOfficialSource,
  isBlockedIpAddress,
  CollectionFetchError,
  MIN_REQUEST_INTERVAL_MS,
  MAX_RESPONSE_BYTES
} = loadTs(path.join(root, 'lib/collection/fetcher.ts'));

const fixtureDir = path.join(root, 'fixtures/collection');
const fixture = (name) => fs.readFileSync(path.join(fixtureDir, name), 'utf8');
const ctxFor = (slug) => ({
  sourceUrl: DEFAULT_OFFICIAL_PRICING_URLS[slug],
  contentType: 'text/html; charset=utf-8'
});

let passed = 0;
let failed = 0;
function check(label, condition, detail) {
  if (condition) {
    passed += 1;
  } else {
    failed += 1;
    console.error(`FAIL: ${label}${detail !== undefined ? ` -> ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
  }
}

function sortedHashes(candidates) {
  return candidates.map((c) => candidateHashOf(c)).sort();
}

function sameHashes(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

async function expectFetchError(label, fn, expectedCode) {
  try {
    await fn();
    check(label, false, 'expected CollectionFetchError but none was thrown');
  } catch (err) {
    const ok = err instanceof CollectionFetchError && err.code === expectedCode;
    check(label, ok, err instanceof Error ? `${err.code ?? err.name}: ${err.message}` : String(err));
  }
}

const providerExpectations = {
  openai: 'openai.html',
  anthropic: 'anthropic.html',
  'google-gemini': 'google-gemini.html',
  deepseek: 'deepseek.html',
  mistral: 'mistral.html'
};

// ---------------------------------------------------------------
// 1. Per-provider adapter checks (same output as existing parsers)
// ---------------------------------------------------------------
const adapterBase = {};
for (const [slug, fileName] of Object.entries(providerExpectations)) {
  const adapter = getAdapter(slug);
  const parser = PARSERS[slug];
  const raw = fixture(fileName);
  const ctx = ctxFor(slug);
  const parsed = parser.parse(raw, ctx);
  check(
    `${slug}: adapter registered with parser metadata`,
    Boolean(ADAPTERS[slug]) &&
      adapter.providerSlug === slug &&
      adapter.parserName === parser.name &&
      adapter.parserVersion === parser.version &&
      JSON.stringify(adapter.officialHosts) === JSON.stringify(parser.officialHosts) &&
      adapter.defaultPricingUrl === DEFAULT_OFFICIAL_PRICING_URLS[slug]
  );

  const parseResult = adapter.parsePricing(raw, ctx);
  check(
    `${slug}: adapter.parsePricing matches parser candidate hashes`,
    sameHashes(sortedHashes(parseResult.candidates), sortedHashes(parsed.candidates))
  );

  const collected = await adapter.collectPricing({ fixtureDir });
  check(
    `${slug}: collectPricing via fixture returns parsed result`,
    collected.status === 'parsed' &&
      collected.providerSlug === slug &&
      collected.parserName === parser.name &&
      collected.parserVersion === parser.version &&
      collected.fetch.fromFixture === true &&
      collected.fetch.contentHash === contentHashOf(raw) &&
      collected.fetch.requestedUrl === DEFAULT_OFFICIAL_PRICING_URLS[slug]
  );
  check(
    `${slug}: collectPricing candidates identical to existing parser`,
    sameHashes(sortedHashes(collected.candidates), sortedHashes(parsed.candidates))
  );
  check(
    `${slug}: collectPricing rawModelIds identical to existing parser`,
    JSON.stringify([...collected.rawModelIds].sort()) === JSON.stringify([...parsed.rawModelIds].sort())
  );

  const page = await adapter.collectSourcePage({ fixtureDir });
  check(
    `${slug}: collectSourcePage returns raw official fixture without parsing`,
    page.rawContent === raw &&
      page.contentHash === contentHashOf(raw) &&
      page.fromFixture === true &&
      page.httpStatus === 200
  );

  const models = await adapter.collectModels({ fixtureDir });
  check(
    `${slug}: collectModels derives model ids without inventing prices`,
    models.status === 'parsed' &&
      JSON.stringify([...models.models.map((m) => m.rawModelId)].sort()) ===
        JSON.stringify([...parsed.rawModelIds].sort()) &&
      models.models.every(
        (model) =>
          typeof model.rawModelId === 'string' &&
          !('amount' in model) &&
          !('rateType' in model) &&
          typeof model.sourceUrl === 'string'
      )
  );

  const normalized = adapter.normalizeResult(parsed);
  const validation = adapter.validateResult(normalized);
  check(
    `${slug}: normalizeResult/validateResult accept parser output`,
    validation.ok === true &&
      validation.errors.length === 0 &&
      sameHashes(validation.candidateHashes.sort(), sortedHashes(parsed.candidates))
  );

  adapterBase[slug] = {
    hashes: sortedHashes(collected.candidates),
    contentHash: collected.fetch.contentHash,
    candidateCount: collected.candidates.length,
    rawFallback: raw
  };
}

// ---------------------------------------------------------------
// 2. Malformed + page-changed vs price-changed fixtures (OpenAI adapter)
// ---------------------------------------------------------------
const tempFixtureDir = path.join(root, 'fixtures', `.phase3-tmp-adapters-${process.pid}`);
fs.mkdirSync(tempFixtureDir, { recursive: true });
try {
  const openaiAdapter = getAdapter('openai');
  const malformedRaw = fixture('openai-malformed.html');
  fs.writeFileSync(path.join(tempFixtureDir, 'openai.html'), malformedRaw, 'utf8');
  const malformed = await openaiAdapter.collectPricing({ fixtureDir: tempFixtureDir });
  check(
    'malformed fixture fails safely without inventing prices',
    malformed.status === 'failed' &&
      malformed.candidates.length === 0 &&
      typeof malformed.parseError === 'string' &&
      malformed.parseError.includes('No OpenAI data-model rows found') &&
      malformed.fetch.contentHash === contentHashOf(malformedRaw),
    JSON.stringify({ status: malformed.status, error: malformed.parseError })
  );

  fs.writeFileSync(
    path.join(tempFixtureDir, 'openai.html'),
    fixture('openai-page-changed.html'),
    'utf8'
  );
  const pageChanged = await openaiAdapter.collectPricing({ fixtureDir: tempFixtureDir });
  check(
    'page-changed fixture changes content hash but not candidate hashes',
    pageChanged.status === 'parsed' &&
      pageChanged.fetch.contentHash !== adapterBase.openai.contentHash &&
      sameHashes(sortedHashes(pageChanged.candidates), adapterBase.openai.hashes),
    JSON.stringify({
      contentChanged: pageChanged.fetch.contentHash !== adapterBase.openai.contentHash,
      candidatesSame: sameHashes(sortedHashes(pageChanged.candidates), adapterBase.openai.hashes)
    })
  );

  fs.writeFileSync(
    path.join(tempFixtureDir, 'openai.html'),
    fixture('openai-price-changed.html'),
    'utf8'
  );
  const priceChanged = await openaiAdapter.collectPricing({ fixtureDir: tempFixtureDir });
  check(
    'price-changed fixture changes content hash and candidate hashes',
    priceChanged.status === 'parsed' &&
      priceChanged.fetch.contentHash !== adapterBase.openai.contentHash &&
      pageChanged.fetch.contentHash !== priceChanged.fetch.contentHash &&
      !sameHashes(sortedHashes(priceChanged.candidates), adapterBase.openai.hashes),
    JSON.stringify({ candidateCount: priceChanged.candidates.length })
  );
  check(
    'price-changed candidates pass adapter validation',
    openaiAdapter.validateResult({
      parserName: priceChanged.parserName,
      parserVersion: priceChanged.parserVersion,
      candidates: priceChanged.candidates,
      rawModelIds: priceChanged.rawModelIds,
      warnings: priceChanged.warnings
    }).ok === true
  );
} finally {
  fs.rmSync(tempFixtureDir, { recursive: true, force: true });
}

// ---------------------------------------------------------------
// 3. Fetcher hardening: allowlist, SSRF/DNS, redirects, robots, size limits
// ---------------------------------------------------------------
check(
  'url allowlist: official host accepted',
  assertAllowedOfficialUrl('https://openai.com/api/pricing/', 'openai').hostname === 'openai.com'
);
for (const [label, url, slug, code] of [
  ['url allowlist: evil domain rejected', 'https://evil.example.com/pricing', 'openai', 'DOMAIN_NOT_ALLOWED'],
  ['url allowlist: subdomain spoof rejected', 'https://openai.com.evil.com/api/pricing/', 'openai', 'DOMAIN_NOT_ALLOWED'],
  ['url allowlist: private IP URL rejected', 'http://127.0.0.1/pricing', 'openai', 'INVALID_URL'],
  ['url allowlist: provider mismatch rejected', 'https://openai.com/api/pricing/', 'anthropic', 'DOMAIN_NOT_ALLOWED']
]) {
  try {
    assertAllowedOfficialUrl(url, slug);
    check(label, false, 'expected rejection');
  } catch (err) {
    check(label, err instanceof CollectionFetchError && err.code === code, err instanceof Error ? `${err.code}: ${err.message}` : String(err));
  }
}

for (const [address, blocked] of [
  ['127.0.0.1', true],
  ['10.1.2.3', true],
  ['172.16.0.5', true],
  ['192.168.1.1', true],
  ['169.254.169.254', true],
  ['::1', true],
  ['fe80::1', true],
  ['fd00::1', true],
  ['::ffff:127.0.0.1', true],
  ['8.8.8.8', false],
  ['104.18.6.192', false],
  ['2606:4700::1111', false],
  ['not-an-ip', true]
]) {
  check(`ip classification: ${address} -> ${blocked ? 'blocked' : 'public'}`, isBlockedIpAddress(address) === blocked);
}

function createMockResponse({ status = 200, headers = {}, body = null, text = '' }) {
  const headerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get: (name) => headerMap.has(String(name).toLowerCase()) ? headerMap.get(String(name).toLowerCase()) : null
    },
    body,
    text: async () => text
  };
}

function makeFetch(handler) {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    return handler(String(url), calls.length);
  };
  impl.calls = calls;
  return impl;
}

{
  const fetchImpl = makeFetch((url) => {
    if (url.endsWith('/robots.txt')) {
      return createMockResponse({ status: 200, text: 'User-agent: *\nDisallow: /api' });
    }
    return createMockResponse({ status: 200, headers: { 'content-type': 'text/html' }, text: '<html>ok</html>' });
  });
  await expectFetchError(
    'robots disallow blocks fetch before page request',
    () => fetchOfficialSource({ url: 'https://openai.com/api/pricing/', supplierSlug: 'openai', fetchImpl }),
    'ROBOTS_DISALLOWED'
  );
  check(
    'robots disallow: page was never fetched',
    fetchImpl.calls.length === 1 && fetchImpl.calls[0].endsWith('/robots.txt'),
    fetchImpl.calls
  );
}

await expectFetchError(
  'robots failure fails closed',
  () =>
    fetchOfficialSource({
      url: 'https://openai.com/api/pricing/',
      supplierSlug: 'openai',
      fetchImpl: makeFetch((url) => {
        if (url.endsWith('/robots.txt')) throw new Error('robots unavailable');
        return createMockResponse({ status: 200, text: '<html>ok</html>' });
      })
    }),
  'ROBOTS_FETCH_FAILED'
);

{
  const fetchImpl = makeFetch((url) => {
    if (url.endsWith('/robots.txt')) return createMockResponse({ status: 404 });
    if (url.includes('/old-pricing')) {
      return createMockResponse({ status: 302, headers: { location: 'https://platform.openai.com/new-pricing' } });
    }
    return createMockResponse({
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: {
        getReader() {
          let sent = false;
          return {
            async read() {
              if (sent) return { done: true };
              sent = true;
              return { done: false, value: Buffer.from('<html><body>new page</body></html>', 'utf8') };
            },
            async cancel() {},
            releaseLock() {}
          };
        }
      }
    });
  });
  const result = await fetchOfficialSource({
    url: 'https://openai.com/old-pricing',
    supplierSlug: 'openai',
    fetchImpl
  });
  check(
    'redirect within official hosts is followed and finalUrl updated',
    result.finalUrl === 'https://platform.openai.com/new-pricing' &&
      result.rawContent === '<html><body>new page</body></html>' &&
      result.httpStatus === 200,
    JSON.stringify({ finalUrl: result.finalUrl, status: result.httpStatus })
  );
}

await expectFetchError(
  'redirect to non-official host rejected',
  () =>
    fetchOfficialSource({
      url: 'https://openai.com/api/pricing/',
      supplierSlug: 'openai',
      fetchImpl: makeFetch((url) => {
        if (url.endsWith('/robots.txt')) return createMockResponse({ status: 404 });
        return createMockResponse({ status: 302, headers: { location: 'https://evil.example.com/pricing' } });
      })
    }),
  'DOMAIN_NOT_ALLOWED'
);

await expectFetchError(
  'redirect without location rejected',
  () =>
    fetchOfficialSource({
      url: 'https://api.openai.com/pricing',
      supplierSlug: 'openai',
      fetchImpl: makeFetch((url) => {
        if (url.endsWith('/robots.txt')) return createMockResponse({ status: 404 });
        return createMockResponse({ status: 302 });
      })
    }),
  'REDIRECT_WITHOUT_LOCATION'
);

await expectFetchError(
  'redirect loop exceeds redirect limit',
  () =>
    fetchOfficialSource({
      url: 'https://openai.com/loop-0',
      supplierSlug: 'openai',
      fetchImpl: makeFetch((url) => {
        if (url.endsWith('/robots.txt')) return createMockResponse({ status: 404 });
        if (url.includes('openai.com')) {
          return createMockResponse({ status: 302, headers: { location: 'https://platform.openai.com/loop-1' } });
        }
        if (url.includes('platform.openai.com')) {
          return createMockResponse({ status: 302, headers: { location: 'https://api.openai.com/loop-2' } });
        }
        if (url.includes('api.openai.com')) {
          return createMockResponse({ status: 302, headers: { location: 'https://platform.openai.com/loop-3' } });
        }
        return createMockResponse({ status: 302, headers: { location: 'https://openai.com/loop-4' } });
      })
    }),
  'TOO_MANY_REDIRECTS'
);

await expectFetchError(
  'non-2xx official response rejected',
  () =>
    fetchOfficialSource({
      url: 'https://www.anthropic.com/pricing',
      supplierSlug: 'anthropic',
      fetchImpl: makeFetch((url) => {
        if (url.endsWith('/robots.txt')) return createMockResponse({ status: 404 });
        return createMockResponse({ status: 500 });
      })
    }),
  'HTTP_ERROR'
);

{
  let bodyCancelled = false;
  let readerRequested = false;
  const fetchImpl = makeFetch((url) => {
    if (url.endsWith('/robots.txt')) return createMockResponse({ status: 404 });
    return createMockResponse({
      status: 200,
      headers: { 'content-type': 'text/html', 'content-length': String(3_000_000) },
      body: {
        async cancel() {
          bodyCancelled = true;
        },
        getReader() {
          readerRequested = true;
          throw new Error('body must not be read when Content-Length exceeds limit');
        }
      }
    });
  });
  await expectFetchError(
    'content-length over 2MB rejected before reading body',
    () =>
      fetchOfficialSource({
        url: 'https://www.deepseek.com/pricing',
        supplierSlug: 'deepseek',
        fetchImpl
      }),
    'RESPONSE_TOO_LARGE'
  );
  check(
    'content-length over 2MB: stream never read and body cancelled',
    readerRequested === false && bodyCancelled === true,
    JSON.stringify({ readerRequested, bodyCancelled })
  );
}

{
  let chunksRead = 0;
  let bodyCancelled = false;
  const chunk = new Uint8Array(64 * 1024).fill(65);
  const totalChunks = 48; // 3 MB
  const fetchImpl = makeFetch((url) => {
    if (url.endsWith('/robots.txt')) return createMockResponse({ status: 404 });
    return createMockResponse({
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: {
        getReader() {
          return {
            async read() {
              if (chunksRead >= totalChunks) return { done: true };
              chunksRead += 1;
              return { done: false, value: chunk };
            },
            async cancel() {
              bodyCancelled = true;
            },
            releaseLock() {}
          };
        }
      }
    });
  });
  await expectFetchError(
    'streaming response over 2MB aborted mid-stream',
    () =>
      fetchOfficialSource({
        url: 'https://deepseek.com/api-docs/pricing',
        supplierSlug: 'deepseek',
        fetchImpl
      }),
    'RESPONSE_TOO_LARGE'
  );
  const maxChunksBeforeAbort = Math.ceil(MAX_RESPONSE_BYTES / chunk.byteLength) + 1;
  check(
    'streaming response over 2MB not fully buffered',
    chunksRead > 0 && chunksRead <= maxChunksBeforeAbort && chunksRead < totalChunks && bodyCancelled === true,
    JSON.stringify({ chunksRead, totalChunks, bodyCancelled, maxChunksBeforeAbort })
  );
}

{
  let fetchCalls = 0;
  try {
    await fetchOfficialSource({
      url: 'https://mistral.ai/pricing',
      supplierSlug: 'mistral',
      fetchImpl: makeFetch(() => {
        fetchCalls += 1;
        return createMockResponse({ status: 200, text: 'should not be fetched' });
      }),
      lookupImpl: async () => [{ address: '10.0.0.5', family: 4 }]
    });
    check('private DNS answer blocked before any fetch', false, 'expected PRIVATE_ADDRESS_BLOCKED');
  } catch (err) {
    check(
      'private DNS answer blocked before any fetch',
      err instanceof CollectionFetchError && err.code === 'PRIVATE_ADDRESS_BLOCKED' && fetchCalls === 0,
      err instanceof Error ? `${err.code}: ${err.message} fetchCalls=${fetchCalls}` : String(err)
    );
  }
}

await expectFetchError(
  'DNS lookup failure fails closed',
  () =>
    fetchOfficialSource({
      url: 'https://mistral.ai/pricing',
      supplierSlug: 'mistral',
      fetchImpl: makeFetch(() => createMockResponse({ status: 404 })),
      lookupImpl: async () => {
        throw new Error('ENOTFOUND');
      }
    }),
  'DNS_LOOKUP_FAILED'
);

{
  const fetchImpl = makeFetch((url) => {
    if (url.endsWith('/robots.txt')) return createMockResponse({ status: 404 });
    return createMockResponse({ status: 200, headers: { 'content-type': 'text/html' }, text: '<html>public</html>' });
  });
  const result = await fetchOfficialSource({
    url: 'https://mistral.ai/pricing',
    supplierSlug: 'mistral',
    fetchImpl,
    lookupImpl: async () => [{ address: '104.18.6.192', family: 4 }]
  });
  check(
    'public DNS answer + 404 robots allows official fetch',
    result.rawContent === '<html>public</html>' &&
      result.httpStatus === 200 &&
      result.finalUrl === 'https://mistral.ai/pricing' &&
      result.fromFixture === false
  );
}

check(
  'fetcher exports preserve 1.5s rate limit and 2MB cap',
  MIN_REQUEST_INTERVAL_MS === 1500 && MAX_RESPONSE_BYTES === 2 * 1024 * 1024
);

// ---------------------------------------------------------------
// 4. Cross-worker provider rate limiter (shared Redis interval gate)
// ---------------------------------------------------------------
const envText = fs.readFileSync(path.join(root, '.env'), 'utf8');
const redisUrl = (envText.match(/^REDIS_URL=(.*)$/m)?.[1] ?? '').trim();
const workerRateLimiterPath = path.join(root, 'worker/dist/worker/src/rate-limiter.js');
if (!redisUrl || !fs.existsSync(workerRateLimiterPath)) {
  check('rate limiter: redis env + compiled worker present', false, JSON.stringify({ redisUrl: Boolean(redisUrl), compiled: fs.existsSync(workerRateLimiterPath) }));
} else {
  const IORedis = require('ioredis');
  const { createProviderRateLimiter } = require(workerRateLimiterPath);
  const runId = `${Date.now()}-${process.pid}`;
  const keyPrefix = `phase3-check-rate-${runId}`;
  const connA = new IORedis(redisUrl, { maxRetriesPerRequest: 1, connectTimeout: 3000 });
  const connB = new IORedis(redisUrl, { maxRetriesPerRequest: 1, connectTimeout: 3000 });
  try {
    const limiterA = createProviderRateLimiter({
      redis: connA,
      minIntervalMs: 1000,
      maxConcurrentPerProvider: 2,
      keyPrefix
    });
    const limiterB = createProviderRateLimiter({
      redis: connB,
      minIntervalMs: 1000,
      maxConcurrentPerProvider: 2,
      keyPrefix
    });
    const startedAt = Date.now();
    const [releaseA, releaseB] = await Promise.all([
      limiterA.acquire('openai'),
      limiterB.acquire('openai')
    ]);
    const sameProviderElapsed = Date.now() - startedAt;
    await releaseA();
    await releaseB();
    check(
      'rate limiter: two workers sharing provider wait for shared interval',
      sameProviderElapsed >= 850 && sameProviderElapsed <= 3000,
      `elapsedMs=${sameProviderElapsed}`
    );

    const otherStartedAt = Date.now();
    const releaseOther = await limiterA.acquire('anthropic');
    const otherElapsed = Date.now() - otherStartedAt;
    await releaseOther();
    check(
      'rate limiter: different provider is not blocked by another provider key',
      otherElapsed < 500,
      `elapsedMs=${otherElapsed}`
    );

    const freeStartedAt = Date.now();
    const releases = await Promise.all([
      limiterA.acquire('deepseek'),
      limiterA.acquire('mistral'),
      limiterB.acquire('google-gemini')
    ]);
    const freeElapsed = Date.now() - freeStartedAt;
    for (const release of releases) await release();
    check(
      'rate limiter: distinct providers acquire immediately in parallel',
      freeElapsed < 500,
      `elapsedMs=${freeElapsed}`
    );

    // Per-worker concurrency semaphore (WORKER_PROVIDER_LIMIT=1 behavior).
    const local = createProviderRateLimiter({
      redis: connA,
      minIntervalMs: 50,
      maxConcurrentPerProvider: 1,
      keyPrefix
    });
    let concurrentActive = 0;
    let maxActive = 0;
    const releaseFirst = await local.acquire('openai');
    concurrentActive += 1;
    maxActive = Math.max(maxActive, concurrentActive);
    const secondPromise = local.acquire('openai').then(async (releaseSecond) => {
      concurrentActive += 1;
      maxActive = Math.max(maxActive, concurrentActive);
      await new Promise((resolve) => setTimeout(resolve, 120));
      concurrentActive -= 1;
      await releaseSecond();
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    concurrentActive -= 1;
    await releaseFirst();
    await secondPromise;
    check(
      'rate limiter: provider concurrency limit serializes within worker',
      maxActive === 1,
      `maxActive=${maxActive}`
    );
  } finally {
    try {
      const keys = await connA.keys(`${keyPrefix}:*`);
      if (keys.length > 0) await connA.del(...keys);
    } catch {
      // ignore cleanup issues
    }
    connA.disconnect();
    connB.disconnect();
  }
}

console.log(`\nPhase 3 adapter checks: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
