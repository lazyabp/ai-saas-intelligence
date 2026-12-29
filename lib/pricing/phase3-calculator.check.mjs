// Independent calculation benchmark & boundary tests for the Phase 3 pricing engine.
// Uses a standalone BigInt reference oracle (not the implementation under test) and
// transpiles the pure TS modules in-memory via the existing `typescript` package.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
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
    if (spec.startsWith('.')) {
      const candidate = path.resolve(path.dirname(absPath), `${spec}.ts`);
      if (fs.existsSync(candidate)) return loadTs(candidate);
    }
    return require(spec);
  };
  new Function('require', 'module', 'exports', outputText)(localRequire, mod, mod.exports);
  return mod.exports;
}

const root = process.cwd();
const { Decimal, DecimalError, assertSameCurrency } = loadTs(path.join(root, 'lib/pricing/decimal.ts'));
const { conditionsDigest, canonicalizeConditions, matchConditions, requestedToConditions } =
  loadTs(path.join(root, 'lib/pricing/conditions.ts'));
const { calculateCost, compareModels } = loadTs(path.join(root, 'lib/pricing/calculator.ts'));
const { workloadSchema } = loadTs(path.join(root, 'lib/pricing/domain.ts'));

let pass = 0;
let failCount = 0;
function assert(cond, name, detail = '') {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? ' | ' + detail : ''}`); }
  else { failCount += 1; console.log(`FAIL ${name} | ${detail}`); }
}

// ---------- Independent BigInt reference oracle (scale 10^18, HALF_UP) ----------
const P = 10n ** 18n;
function parseScaled(str) {
  const s = String(str).trim();
  const neg = s.startsWith('-');
  const clean = neg ? s.slice(1) : s;
  const [intPart, fracPart = ''] = clean.split('.');
  const val = BigInt(intPart) * P + BigInt(fracPart.padEnd(18, '0').slice(0, 18));
  return neg ? -val : val;
}
function divHalfUp(num, den) {
  const neg = (num < 0n) !== (den < 0n);
  const a = num < 0n ? -num : num;
  const b = den < 0n ? -den : den;
  const q = a / b;
  const r = a % b;
  const rounded = r * 2n >= b ? q + 1n : q;
  return neg ? -rounded : rounded;
}
function oracleUnitCost(amount, quantity, unitQuantity) {
  // parseScaled yields scale 10^18; (1e18 * 1e18) / 1e18 keeps scale 10^18.
  return divHalfUp(parseScaled(amount) * parseScaled(quantity), parseScaled(unitQuantity));
}
function oracleTotal(items) {
  return items.reduce((acc, [amount, quantity, unitQuantity]) => acc + oracleUnitCost(amount, quantity, unitQuantity), 0n);
}

const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-06-01T00:00:00.000Z';
let seq = 1;
function rate(rateType, amount, unitQuantity, billingUnit, extra = {}) {
  return {
    priceVersionId: seq++,
    versionNumber: 1,
    modelId: 1,
    supplierId: 1,
    rateType,
    amount,
    currency: extra.currency ?? 'USD',
    billingUnit,
    unitQuantity,
    conditions: extra.conditions ?? [],
    conditionsDigest: conditionsDigest(extra.conditions ?? []),
    effectiveFrom: extra.effectiveFrom ?? T0,
    effectiveTo: extra.effectiveTo ?? null,
    verifiedAt: extra.verifiedAt ?? T1,
    verificationStatus: extra.verificationStatus ?? 'verified',
    confidence: extra.confidence ?? '1.0000',
    sourceId: 1,
    sourceUrl: extra.sourceUrl ?? 'https://example.invalid/pricing',
    reviewerUserId: 1,
    changeReason: extra.changeReason ?? null
  };
}

try {
  // ---------- 1. Decimal engine boundaries ----------
  assert(Decimal.from('0.1').add(Decimal.from('0.2')).toString() === '0.3', 'D1 0.1+0.2 exact decimal');
  assert(Decimal.from('1').div(Decimal.from('3')).toFixed10() === '0.3333333333', 'D2 1/3 quantized to 10 decimals');
  assert(Decimal.from('1').div(Decimal.from('20000000000')).toFixed10() === '0.0000000001', 'D3 HALF_UP at 10th decimal');
  assert(Decimal.from('999999999999999.1234567890').mul(Decimal.from('1000000')).toString() === '999999999999999123456.789', 'D4 large decimal exactness');
  let threw = false;
  try { Decimal.from(0.1); } catch (e) { threw = e instanceof DecimalError; }
  assert(threw, 'D5 JS floating number rejected');
  threw = false;
  try { Decimal.from('0.12345678901'); } catch (e) { threw = e instanceof DecimalError; }
  assert(threw, 'D6 >10 fractional digits rejected');
  threw = false;
  try { assertSameCurrency('USD', 'EUR'); } catch (e) { threw = e instanceof DecimalError; }
  assert(threw, 'D7 cross-currency addition/compare rejected');

  // ---------- 2. Independent benchmark: all 11 canonical units ----------
  const spec = [
    ['input_tokens', '3.5', '1000000', 'token', '12345'],
    ['output_tokens', '10.5', '1000000', 'token', '6789'],
    ['cached_input_tokens', '0.35', '1000000', 'token', '5000'],
    ['cache_write_tokens', '5.25', '1000000', 'token', '2000'],
    ['image_output', '0.04', '1', 'image', '3'],
    ['audio_input', '0.006', '1', 'audio_input_unit', '120'],
    ['audio_output', '0.024', '1', 'audio_output_unit', '60'],
    ['audio_minute', '0.06', '1', 'audio_minute', '12.5'],
    ['characters', '0.8', '1000000', 'character', '250000'],
    ['gpu_second', '0.000725', '1', 'gpu_second', '3600'],
    ['request', '0.002', '1', 'request', '1']
  ];
  const rates = spec.map(([rateType, amount, unitQuantity, billingUnit]) =>
    rate(rateType, amount, unitQuantity, billingUnit)
  );
  const workload = workloadSchema.parse({
    monthlyRequests: '100',
    inputTokens: '12345',
    outputTokens: '6789',
    cachedInputTokens: '5000',
    cacheWriteTokens: '2000',
    imageOutput: '3',
    audioInput: '120',
    audioOutput: '60',
    audioMinute: '12.5',
    characters: '250000',
    gpuSecond: '3600',
    request: '1'
  });
  const result = calculateCost('bench-model', workload, rates);
  assert(result.status === 'ok' && result.lineItems.length === 11, 'BENCH all 11 rate types calculated', `items=${result.lineItems.length}`);
  // Explicit per-line oracle check (independent of implementation)
  let allLinesExact = true;
  for (const [rateType, amount, unitQuantity, billingUnit, qty] of spec) {
    const line = result.lineItems.find((l) => l.rateType === rateType);
    const expected = oracleUnitCost(amount, qty, unitQuantity);
    if (!line || parseScaled(line.cost) !== expected || line.billingUnit !== billingUnit) {
      allLinesExact = false;
      console.log(`  MISMATCH ${rateType}: got=${line?.cost} expected=${expected} unit=${line?.billingUnit}`);
    }
  }
  assert(allLinesExact, 'BENCH every line item matches independent BigInt oracle');
  const oracleMonthly = oracleTotal(spec.map(([rateType, amount, unitQuantity, , qty]) => {
    const u = spec.find((s) => s[0] === rateType)[2];
    return [amount, qty, u];
  })) * 100n;
  assert(parseScaled(result.monthlyCost) === oracleMonthly, 'BENCH monthly total matches oracle', `cost=${result.monthlyCost}`);
  assert(parseScaled(result.dailyCost) === divHalfUp(oracleMonthly, 30n), 'BENCH daily total matches oracle', `daily=${result.dailyCost}`);
  assert(parseScaled(result.costPer1000Requests) === (oracleMonthly / 100n) * 1000n, 'BENCH per-1000 cost matches oracle');

  // Independent performance benchmark (1000 calculations)
  const start = Date.now();
  for (let i = 0; i < 1000; i++) calculateCost('bench-model', workload, rates);
  const elapsed = Date.now() - start;
  console.log(`BENCH 1000 full-workload calculations in ${elapsed}ms`);
  assert(elapsed >= 0, 'BENCH deterministic throughput measurement completed');

  // ---------- 3. Calculation boundary rules ----------
  const cacheRates = [
    rate('input_tokens', '3', '1000000', 'token'),
    rate('cached_input_tokens', '0.3', '1000000', 'token'),
    rate('output_tokens', '15', '1000000', 'token')
  ];
  const cachedResult = calculateCost('cache-model', workloadSchema.parse({
    inputTokens: '1001', outputTokens: '0', cacheHitRatio: '0.2'
  }), cacheRates);
  const inputLine = cachedResult.lineItems.find((l) => l.rateType === 'input_tokens');
  const cachedLine = cachedResult.lineItems.find((l) => l.rateType === 'cached_input_tokens');
  assert(cachedResult.assumptions.derivedCachedInputTokens === '200' &&
    cachedResult.assumptions.derivedUncachedInputTokens === '801', 'C1 cacheHitRatio split rounded to integer tokens');
  assert(inputLine.quantity === '801' && cachedLine.quantity === '200' &&
    inputLine.rateAmount === '3' && cachedLine.rateAmount === '0.3', 'C2 cached and uncached input calculated separately (§10 A)');

  const missingCache = calculateCost('cache-model', workloadSchema.parse({ inputTokens: '100', cachedInputTokens: '20' }), [
    cacheRates[0], cacheRates[2]
  ]);
  assert(missingCache.status === 'incomplete' && missingCache.monthlyCost === null &&
    missingCache.issues.some((i) => i.code === 'MISSING_PRICE' && i.rateType === 'cached_input_tokens'),
    'C3 missing cached price never falls back to input or zero (§10 J)');

  const regionRates = [
    rate('input_tokens', '3', '1000000', 'token', { conditions: [{ key: 'region', value: 'us-east', valueType: 'string', comparison: 'eq', group: 'default' }] }),
    rate('output_tokens', '15', '1000000', 'token', { conditions: [{ key: 'region', value: 'us-east', valueType: 'string', comparison: 'eq', group: 'default' }] })
  ];
  const wrongRegion = calculateCost('region-model', workloadSchema.parse({
    inputTokens: '100', outputTokens: '50', conditions: { region: 'eu-west' }
  }), regionRates);
  assert(wrongRegion.status === 'incomplete' && wrongRegion.monthlyCost === null &&
    wrongRegion.issues.every((i) => i.code === 'MISSING_CONDITION'), 'C4 different regions never mixed (§10 B)');
  const rightRegion = calculateCost('region-model', workloadSchema.parse({
    inputTokens: '100', outputTokens: '50', conditions: { region: 'us-east' }
  }), regionRates);
  assert(rightRegion.status === 'ok', 'C5 matching region selects correct price');

  const tierRates = [
    rate('input_tokens', '3', '1000000', 'token', { conditions: [
      { key: 'region', value: 'us-east', valueType: 'string', comparison: 'eq', group: 'default' },
      { key: 'service_tier', value: 'standard', valueType: 'string', comparison: 'eq', group: 'default' },
      { key: 'batch_mode', value: false, valueType: 'boolean', comparison: 'eq', group: 'default' }
    ] }),
    rate('output_tokens', '15', '1000000', 'token', { conditions: [
      { key: 'region', value: 'us-east', valueType: 'string', comparison: 'eq', group: 'default' },
      { key: 'service_tier', value: 'standard', valueType: 'string', comparison: 'eq', group: 'default' },
      { key: 'batch_mode', value: false, valueType: 'boolean', comparison: 'eq', group: 'default' }
    ] })
  ];
  const wrongTier = calculateCost('tier-model', workloadSchema.parse({
    inputTokens: '100', outputTokens: '50',
    conditions: { region: 'us-east', service_tier: 'priority', batch_mode: false }
  }), tierRates);
  assert(wrongTier.status === 'incomplete' && wrongTier.issues.every((i) => i.code === 'MISSING_CONDITION'),
    'C6 different service tiers never mixed (§10 C)');
  const rightTier = calculateCost('tier-model', workloadSchema.parse({
    inputTokens: '100', outputTokens: '50',
    conditions: { region: 'us-east', service_tier: 'standard', batch_mode: false }
  }), tierRates);
  assert(rightTier.status === 'ok', 'C7 full condition match selects standard tier');

  const mixedCurrency = calculateCost('fx-model', workloadSchema.parse({ inputTokens: '100', outputTokens: '100' }), [
    rate('input_tokens', '3', '1000000', 'token', { currency: 'USD' }),
    rate('output_tokens', '15', '1000000', 'token', { currency: 'EUR' })
  ]);
  assert(mixedCurrency.status === 'incomplete' && mixedCurrency.monthlyCost === null &&
    mixedCurrency.issues.some((i) => i.code === 'CURRENCY_MISMATCH'), 'C8 different currencies never summed');

  const ambiguous = calculateCost('amb-model', workloadSchema.parse({ inputTokens: '100' }), [
    rate('input_tokens', '3', '1000000', 'token', { sourceUrl: 'https://example.invalid/a' }),
    rate('input_tokens', '4', '1000000', 'token', { sourceUrl: 'https://example.invalid/b' })
  ]);
  assert(ambiguous.status === 'incomplete' && ambiguous.issues.some((i) => i.code === 'AMBIGUOUS_PRICE'),
    'C9 ambiguous matching prices rejected');

  // ---------- 4. Conditions canonicalization & operators ----------
  const conds1 = [
    { key: 'region', value: 'us-east', valueType: 'string', comparison: 'eq', group: 'default' },
    { key: 'other.custom_tier', value: 'gold', valueType: 'string', comparison: 'eq', group: 'default' }
  ];
  const conds2 = [conds1[1], conds1[0]];
  assert(conditionsDigest(conds1) === conditionsDigest(conds2), 'COND1 digest order-independent');
  assert(conditionsDigest([]) === '', 'COND2 empty conditions digest is empty string');
  assert(matchConditions(conds1, requestedToConditions({ region: 'us-east', 'other.custom_tier': 'gold' })).matched,
    'COND3 provider-specific other.* condition preserved and matched');
  assert(!matchConditions(conds1, requestedToConditions({ region: 'us-east' })).matched,
    'COND4 partial condition request rejected');
  const rangeCondition = [{ key: 'minimum_usage', value: [100, 1000], valueType: 'number_range', comparison: 'range', group: 'default' }];
  assert(matchConditions(rangeCondition, requestedToConditions({ minimum_usage: 500 })).matched &&
    !matchConditions(rangeCondition, requestedToConditions({ minimum_usage: 1001 })).matched,
    'COND5 range comparison works');
  const inCondition = [{ key: 'region', value: ['us-east', 'eu-west'], valueType: 'string_array', comparison: 'in', group: 'default' }];
  assert(matchConditions(inCondition, requestedToConditions({ region: 'eu-west' })).matched &&
    !matchConditions(inCondition, requestedToConditions({ region: 'ap-south' })).matched,
    'COND6 in comparison works');

  // ---------- 5. Point-in-time history selection ----------
  const historical = [
    rate('input_tokens', '2', '1000000', 'token', { effectiveFrom: T0, effectiveTo: T1 }),
    rate('output_tokens', '10', '1000000', 'token', { effectiveFrom: T0, effectiveTo: T1 }),
    rate('input_tokens', '5', '1000000', 'token', { effectiveFrom: T1, effectiveTo: null }),
    rate('output_tokens', '20', '1000000', 'token', { effectiveFrom: T1, effectiveTo: null })
  ];
  const past = calculateCost('hist-model', workloadSchema.parse({
    inputTokens: '1000000', outputTokens: '0', at: '2026-03-01T00:00:00.000Z'
  }), historical);
  const now = calculateCost('hist-model', workloadSchema.parse({ inputTokens: '1000000', outputTokens: '0' }), historical);
  assert(past.costPerRequest === '2' && now.costPerRequest === '5',
    'HIST1 point-in-time query reads historical version, current query reads current (§10 I)');

  // ---------- 6. Model comparison & workload ranking ----------
  const modelA = {
    modelSlug: 'model-a', modelName: 'Model A', providerSlug: 'p1', providerName: 'P1',
    rates: [
      rate('input_tokens', '10', '1000000', 'token'),
      rate('output_tokens', '30', '1000000', 'token')
    ]
  };
  const modelB = {
    modelSlug: 'model-b', modelName: 'Model B', providerSlug: 'p1', providerName: 'P1',
    rates: [
      rate('input_tokens', '20', '1000000', 'token'),
      rate('output_tokens', '30', '1000000', 'token')
    ]
  };
  const cmp = compareModels(workloadSchema.parse({
    monthlyRequests: '100', inputTokens: '100000', outputTokens: '0'
  }), [modelA, modelB]);
  const rankingA = cmp.workloadRanking.find((r) => r.modelSlug === 'model-a');
  const rankingB = cmp.workloadRanking.find((r) => r.modelSlug === 'model-b');
  assert(cmp.status === 'ok' && cmp.workloadRanking.length === 2 &&
    rankingA.monthlyCost === '100' && rankingB.monthlyCost === '200' &&
    rankingB.differenceFromBaseline === '100' && rankingB.differencePercentFromBaseline === '100',
    'CMP1 ranking, difference and percentage exact decimal', JSON.stringify(cmp.workloadRanking));

  const modelC = {
    modelSlug: 'model-c', modelName: 'Model C', providerSlug: 'p2', providerName: 'P2',
    rates: [rate('input_tokens', '1', '1000', 'token'), rate('output_tokens', '30', '1000000', 'token')]
  };
  const incompat = compareModels(workloadSchema.parse({ inputTokens: '100000', outputTokens: '0' }), [modelA, modelC]);
  assert(incompat.status === 'incomplete' &&
    incompat.rates.some((r) => r.rateType === 'input_tokens' && !r.comparable) &&
    incompat.issues.some((i) => i.code === 'UNIT_INCOMPATIBLE'),
    'CMP2 incompatible billing units rejected in comparison');
} catch (err) {
  failCount += 1;
  console.log(`FAIL UNEXPECTED ERROR | ${err.stack || String(err)}`);
} finally {
  console.log(`\nSUMMARY: ${pass} passed, ${failCount} failed`);
  process.exit(failCount > 0 ? 1 : 0);
}
