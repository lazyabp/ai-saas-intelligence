// Phase 5 parser test suite: loads the real TypeScript parsers via the existing
// `typescript` package (no new dependencies) and exercises all five provider
// fixtures plus validation failures and content-hash semantics.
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
      const candidate = path.join(root, `${spec.slice(2)}.ts`);
      if (fs.existsSync(candidate)) return loadTs(candidate);
    }
    if (spec.startsWith('.')) {
      const candidate = path.resolve(path.dirname(absPath), `${spec}.ts`);
      if (fs.existsSync(candidate)) return loadTs(candidate);
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', outputText)(localRequire, mod, mod.exports);
  return mod.exports;
}

const { PARSERS, DEFAULT_OFFICIAL_PRICING_URLS } = loadTs(
  path.join(root, 'lib/collection/parsers/index.ts')
);
const { candidateHashOf, contentHashOf } = loadTs(
  path.join(root, 'lib/collection/validation.ts')
);
const { assertAllowedOfficialUrl } = loadTs(path.join(root, 'lib/collection/fetcher.ts'));

const fixtureDir = path.join(root, 'fixtures/collection');
const read = (name) => fs.readFileSync(path.join(fixtureDir, name), 'utf8');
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
    console.error(`FAIL: ${label}${detail ? ` -> ${detail}` : ''}`);
  }
}

function expectThrows(label, fn, messageIncludes) {
  try {
    fn();
    check(label, false, 'expected an error but none was thrown');
  } catch (err) {
    check(
      label,
      err instanceof Error &&
        (!messageIncludes || err.message.includes(messageIncludes) || err.code === messageIncludes),
      err instanceof Error ? `${err.code ?? ''} ${err.message}` : String(err)
    );
  }
}

const expectations = {
  openai: {
    file: 'openai.html',
    minCandidates: 5,
    models: ['fixture-openai-alpha', 'fixture-openai-beta'],
    rateTypes: ['input_tokens', 'output_tokens', 'cached_input_tokens'],
    conditions: ['region=us-east', 'batch_mode=true']
  },
  anthropic: {
    file: 'anthropic.html',
    minCandidates: 8,
    models: ['fixture-anthropic-alpha', 'fixture-anthropic-beta'],
    rateTypes: ['input_tokens', 'output_tokens', 'cache_write_tokens', 'cached_input_tokens'],
    conditions: ['context_length_band=0-128k', 'service_tier=priority']
  },
  'google-gemini': {
    file: 'google-gemini.html',
    minCandidates: 5,
    models: ['fixture-gemini-alpha', 'fixture-gemini-beta'],
    rateTypes: ['input_tokens', 'output_tokens', 'cached_input_tokens'],
    conditions: ['region=global', 'context_length_band=over-200k']
  },
  deepseek: {
    file: 'deepseek.html',
    minCandidates: 5,
    models: ['fixture-deepseek-alpha', 'fixture-deepseek-beta'],
    rateTypes: ['input_tokens', 'output_tokens', 'cached_input_tokens'],
    conditions: ['cache_state=miss', 'peak_or_off_peak=off_peak']
  },
  mistral: {
    file: 'mistral.html',
    minCandidates: 5,
    models: ['fixture-mistral-alpha', 'fixture-mistral-beta'],
    rateTypes: ['input_tokens', 'output_tokens', 'characters'],
    conditions: ['region=eu-west', 'batch_mode=true']
  }
};

const parsedBySlug = {};
for (const [slug, spec] of Object.entries(expectations)) {
  const parser = PARSERS[slug];
  const ctx = ctxFor(slug);
  const html = read(spec.file);
  const result = parser.parse(html, ctx);
  parsedBySlug[slug] = result;
  console.log(
    `[${slug}] parser=${result.parserName}@${result.parserVersion} models=${result.rawModelIds.length} candidates=${result.candidates.length} warnings=${result.warnings.length}`
  );
  for (const w of result.warnings) console.log(`  warning: ${w}`);

  check(`${slug}: candidate count >= ${spec.minCandidates}`, result.candidates.length >= spec.minCandidates, String(result.candidates.length));
  for (const model of spec.models) {
    check(`${slug}: recognizes model ${model}`, result.rawModelIds.includes(model));
  }
  for (const rateType of spec.rateTypes) {
    check(`${slug}: recognizes rateType ${rateType}`, result.candidates.some((c) => c.rateType === rateType));
  }
  for (const cond of spec.conditions) {
    const [key, value] = cond.split('=');
    check(
      `${slug}: recognizes condition ${cond}`,
      result.candidates.some((c) => c.conditions.some((x) => x.key === key && String(x.value) === value)),
      JSON.stringify(result.candidates.map((c) => c.conditions))
    );
  }
  check(
    `${slug}: all candidates pass schema with official source URL`,
    result.candidates.every((c) => c.sourceUrl === ctx.sourceUrl && /^\d+(?:\.\d+)?$/.test(c.amount))
  );
  check(
    `${slug}: parser declares official hosts`,
    parser.officialHosts.length > 0 && assertAllowedOfficialUrl(ctx.sourceUrl, slug).hostname.length > 0
  );
  check(
    `${slug}: candidate hashes are deterministic`,
    result.candidates.every((c) => candidateHashOf(c) === candidateHashOf(c))
  );
  check(
    `${slug}: empty page throws ParserError`,
    (() => {
      try {
        parser.parse('', ctx);
        return false;
      } catch {
        return true;
      }
    })()
  );
  expectThrows(
    `${slug}: irrelevant page is rejected`,
    () => parser.parse('<html><body>unrelated marketing page</body></html>', ctx)
  );
}

// Per-provider failure cases
const openaiCtx = ctxFor('openai');
expectThrows(
  'openai: malformed page fails closed with ParserError',
  () => PARSERS.openai.parse(read('openai-malformed.html'), openaiCtx),
  'No OpenAI data-model rows found'
);
check('openai: malformed price cell produces warning, not candidate',
  parsedBySlug.openai.warnings.some((w) => w.includes('no monetary amount')));
expectThrows(
  'openai: fetcher rejects non-official domain',
  () => assertAllowedOfficialUrl('https://example.com/pricing', 'openai'),
  'DOMAIN_NOT_ALLOWED'
);
expectThrows(
  'openai: fetcher rejects SSRF private address',
  () => assertAllowedOfficialUrl('http://127.0.0.1/pricing', 'openai'),
  'INVALID_URL'
);

// Scenario D: content hash changed, parsed candidate set identical
const baselineHtml = read('openai.html');
const pageChangedHtml = read('openai-page-changed.html');
const priceChangedHtml = read('openai-price-changed.html');
check('D1: page-edit fixture has different content hash', contentHashOf(baselineHtml) !== contentHashOf(pageChangedHtml));
const baselineHashes = parsedBySlug.openai.candidates.map(candidateHashOf).sort().join('|');
const pageChangedHashes = PARSERS.openai.parse(pageChangedHtml, openaiCtx).candidates.map(candidateHashOf).sort().join('|');
check('D2: page edit produces identical candidate hashes', baselineHashes === pageChangedHashes);
const priceChangedHashes = PARSERS.openai.parse(priceChangedHtml, openaiCtx).candidates.map(candidateHashOf).sort().join('|');
check('D3: real price edit produces different candidate hashes', baselineHashes !== priceChangedHashes);

console.log(`\nPhase 5 parser checks: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
