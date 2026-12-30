// Repeatable synthetic seed data for all 9 AI Pricing Intelligence modules.
// Every table receives 50 rows (except users, which is intentionally excluded).
// Usage:
//   node lib/db/seed-intelligence-test-data.mjs          # clean + seed 50/module
//   node lib/db/seed-intelligence-test-data.mjs --clean  # remove only [SEED TEST] rows
//   node lib/db/seed-intelligence-test-data.mjs --verify # print per-module counts
//
// All rows are explicitly marked [SEED TEST] / seed-* with RFC 2606 .invalid
// source domains. A small verified/published subset is included so public pages
// and the calculator can be exercised; remove it with --clean before production.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import ts from 'typescript';
import postgres from 'postgres';

const require = createRequire(import.meta.url);
const root = process.cwd();
const tsCache = new Map();

function loadTs(absPath) {
  if (tsCache.has(absPath)) return tsCache.get(absPath).exports;
  const src = fs.readFileSync(absPath, 'utf8');
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    }
  });
  const mod = { exports: {} };
  tsCache.set(absPath, mod);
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

const { conditionsDigest } = loadTs(path.join(root, 'lib/pricing/conditions.ts'));
const { eqCondition } = loadTs(path.join(root, 'lib/collection/parsers/shared.ts'));
const { RATE_TYPE_META } = loadTs(path.join(root, 'lib/pricing/domain.ts'));
const { parsedCandidateSchema } = loadTs(path.join(root, 'lib/collection/validation.ts'));

const env = fs.readFileSync('.env', 'utf8');
const dbUrl = env.match(/^POSTGRES_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) throw new Error('POSTGRES_URL not found in .env');
const sql = postgres(dbUrl, { max: 1 });

const TABLES = [
  'ai_suppliers',
  'ai_models',
  'ai_price_sources',
  'ai_collection_runs',
  'ai_price_snapshots',
  'ai_price_versions',
  'ai_price_conditions',
  'ai_change_candidates',
  'ai_review_logs'
];

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const pad = (n) => String(n).padStart(2, '0');
const baseTime = new Date('2026-12-01T00:00:00.000Z').getTime();
const at = (hours) => new Date(baseTime + hours * 3600_000);

async function cleanSeedRows(tx) {
  // Disabling triggers inside this local transaction allows removing immutable
  // test snapshots/price versions; no non-seed rows are ever matched.
  await tx`SET LOCAL session_replication_role = 'replica'`;
  await tx`delete from ai_review_logs where reason like '[SEED TEST]%' or candidate_id in (select id from ai_change_candidates where proposed_price::text like '%[SEED TEST]%')`;
  await tx`delete from ai_change_candidates where proposed_price::text like '%[SEED TEST]%'`;
  await tx`delete from ai_price_conditions where price_id in (select id from ai_price_versions where change_reason like '[SEED TEST]%')`;
  await tx`delete from ai_price_versions where change_reason like '[SEED TEST]%'`;
  await tx`delete from ai_price_snapshots where parser_name = 'seed-parser-v1'`;
  await tx`delete from ai_collection_runs where error_message like '[SEED TEST]%' or source_id in (select id from ai_price_sources where title like '[SEED TEST]%')`;
  await tx`delete from ai_models where model_id like 'seed-model-%' or slug like 'seed-model-%'`;
  await tx`delete from ai_price_sources where title like '[SEED TEST]%'`;
  await tx`delete from ai_suppliers where slug like 'seed-provider-%' or name like '[SEED TEST]%'`;
}

async function printCounts() {
  console.log('Per-module row counts (all rows in database):');
  for (const table of TABLES) {
    const [row] = await sql.unsafe(`select count(*)::int as c from ${table}`);
    console.log(`  ${table.padEnd(26)} ${row.c}`);
  }
}

async function seed() {
  const [admin] = await sql`select id from users where platform_role = 'admin' and deleted_at is null order by id limit 1`;
  if (!admin) throw new Error('An admin user is required to attribute seed review decisions');

  await sql.begin(cleanSeedRows);

  const supplierIds = [];
  const modelIds = [];
  const sourceIds = [];
  const runIds = [];
  const snapshotIds = [];
  const priceIds = [];
  const candidateIds = [];

  const rateTypes = [
    'input_tokens',
    'output_tokens',
    'cached_input_tokens',
    'cache_write_tokens',
    'characters',
    'image_output',
    'audio_minute',
    'gpu_second',
    'request',
    'other'
  ];

  const conditionFor = (i) => {
    if (i % 4 === 0) return eqCondition('batch_mode', true);
    if (i % 4 === 1) return eqCondition('region', 'us-east');
    if (i % 4 === 2) return eqCondition('service_tier', 'priority');
    return eqCondition('other.seed_segment', `tier-${pad(i)}`);
  };

  await sql.begin(async (tx) => {
    for (let i = 1; i <= 50; i++) {
      const tag = pad(i);
      const published = i <= 10;
      const supplierStatus = published ? 'verified' : i <= 20 ? 'pending_verification' : 'draft';
      const url = `https://seed-${tag}.invalid/pricing`;

      const [sup] = await tx`
        insert into ai_suppliers (slug, name, website, pricing_url, documentation_url,
          provider_category, supported_modalities, verification_status, last_verified_at)
        values (${`seed-provider-${tag}`}, ${`[SEED TEST] Provider ${tag}`},
          ${`https://seed-${tag}.invalid/`}, ${url}, ${`https://seed-${tag}.invalid/docs`},
          'api', ${tx.json(['text'])}, ${supplierStatus},
          ${published ? at(i) : null})
        returning id`;
      supplierIds.push(sup.id);

      const [model] = await tx`
        insert into ai_models (supplier_id, model_id, slug, model_name, modality,
          input_modalities, output_modalities, model_status, context_window, source_url,
          verification_status, last_verified_at)
        values (${sup.id}, ${`seed-model-${tag}`}, ${`seed-model-${tag}`},
          ${`[SEED TEST] Model ${tag}`}, 'text', ${tx.json(['text'])},
          ${tx.json(['text'])}, 'active', 128000, ${url},
          ${published ? 'verified' : 'draft'}, ${published ? at(i) : null})
        returning id`;
      modelIds.push(model.id);

      const contentHash = sha256(`[SEED TEST] synthetic pricing content ${tag}`);
      const [source] = await tx`
        insert into ai_price_sources (supplier_id, url, url_hash, title, source_type,
          is_active, fetch_interval_seconds, last_fetched_at, last_content_hash, last_http_status)
        values (${sup.id}, ${url}, ${sha256(url)}, ${`[SEED TEST] Pricing Page ${tag}`},
          'pricing_page', true, 86400, ${at(i)}, ${contentHash}, 200)
        returning id`;
      sourceIds.push(source.id);

      const failed = i > 45;
      const [run] = await tx`
        insert into ai_collection_runs (supplier_id, source_id, trigger_type, triggered_by_user_id,
          status, content_hash, content_changed, candidates_created, error_message, started_at, finished_at)
        values (${sup.id}, ${source.id}, ${i % 2 === 0 ? 'scheduled' : 'manual'}, ${admin.id},
          ${failed ? 'failed' : 'completed'}, ${failed ? null : contentHash}, ${i % 3 === 0},
          ${failed ? 0 : 5}, ${failed ? `[SEED TEST] PARSE_ERROR: synthetic failure ${tag}` : null},
          ${at(100 + i)}, ${at(100 + i + 1)})
        returning id`;
      runIds.push(run.id);

      const rawContent = `<html><!-- [SEED TEST] Synthetic snapshot ${tag} --><body>seed pricing fixture</body></html>`;
      const [snapshot] = await tx`
        insert into ai_price_snapshots (source_id, collection_run_id, content_hash, raw_content,
          content_type, http_status, byte_size, fetched_at, parser_name, parser_version,
          parse_status, parse_error)
        values (${source.id}, ${run.id}, ${contentHash}, ${rawContent}, 'text/html; charset=utf-8',
          200, ${Buffer.byteLength(rawContent, 'utf8')}, ${at(100 + i)},
          'seed-parser-v1', '1.0.0', ${i === 50 ? 'failed' : 'parsed'},
          ${i === 50 ? '[SEED TEST] No seed price rows found' : null})
        returning id`;
      snapshotIds.push(snapshot.id);
    }

    // 50 price versions: models 1..5 have v1 (historical, closed) + v2 (current),
    // models 6..45 have v1 (current). All 50 get exactly one matching condition row.
    let priceSeq = 0;
    for (let i = 1; i <= 50; i++) {
      const tag = pad(i);
      const published = i <= 10;
      const rateType = rateTypes[(i - 1) % rateTypes.length];
      const unit = RATE_TYPE_META[rateType].canonicalBillingUnit;
      const unitQuantity =
        ['input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_write_tokens', 'characters'].includes(rateType)
          ? '1000000'
          : '1';
      const amount = `0.000${String(100 + i)}`;
      const currency = i % 5 === 0 ? 'EUR' : 'USD';
      const condition = conditionFor(i);
      const digest = conditionsDigest([condition]);
      const versionsForModel = i <= 5 ? 2 : i <= 45 ? 1 : 0;

      let parentVersionId = null;
      for (let v = 1; v <= versionsForModel; v++) {
        priceSeq += 1;
        const isHistorical = v === 1 && versionsForModel === 2;
        const versionAmount = isHistorical ? `0.000${String(200 + i)}` : amount;
        const [price] = await tx`
          insert into ai_price_versions (model_id, supplier_id, source_id, snapshot_id, collection_run_id,
            parent_version_id, version_number, rate_type, amount, currency, billing_unit, unit_quantity,
            conditions_digest, effective_from, effective_to, verified_at,
            verification_status, source_url, publication_status, reviewer_user_id,
            created_by_user_id, change_reason)
          values (${modelIds[i - 1]}, ${supplierIds[i - 1]}, ${sourceIds[i - 1]},
            ${snapshotIds[i - 1]}, ${runIds[i - 1]}, ${parentVersionId}, ${v}, ${rateType},
            ${versionAmount}, ${currency}, ${unit}, ${unitQuantity}, ${digest},
            ${at(200 + i + v)}, ${isHistorical ? at(200 + i + 2) : null}, ${at(200 + i + v)},
            ${published ? 'verified' : 'unverified'}, ${`https://seed-${tag}.invalid/pricing`},
            ${published ? 'published' : 'draft'}, ${published ? admin.id : null},
            ${admin.id}, ${`[SEED TEST] Synthetic seed version ${priceSeq}`})
          returning id`;
        parentVersionId = price.id;
        priceIds.push({ id: price.id, modelIndex: i, rateType, amount: versionAmount, currency, unit, unitQuantity, condition, digest });
      }
    }
    if (priceIds.length !== 50) throw new Error(`Expected 50 price versions, got ${priceIds.length}`);

    for (let i = 0; i < priceIds.length; i++) {
      const p = priceIds[i];
      await tx`
        insert into ai_price_conditions (price_id, condition_key, condition_value, value_type,
          comparison, condition_group)
        values (${p.id}, ${p.condition.key}, ${tx.json(p.condition.value)},
          ${p.condition.valueType}, ${p.condition.comparison}, ${p.condition.group})`;
    }

    for (let i = 1; i <= 50; i++) {
      const tag = pad(i);
      const sourceUrl = `https://seed-${tag}.invalid/pricing`;
      const rateType = rateTypes[(i - 1) % rateTypes.length];
      const unit = RATE_TYPE_META[rateType].canonicalBillingUnit;
      const unitQuantity =
        ['input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_write_tokens', 'characters'].includes(rateType)
          ? '1000000'
          : '1';
      const condition = conditionFor(i);
      const proposed = parsedCandidateSchema.parse({
        rawModelId: `seed-model-${tag}`,
        rawModelName: `[SEED TEST] Model ${tag}`,
        rateType,
        amount: `0.000${String(300 + i)}`,
        currency: i % 5 === 0 ? 'EUR' : 'USD',
        billingUnit: unit,
        unitQuantity,
        conditions: [condition],
        sourceUrl,
        rawSnippet: `[SEED TEST] candidate ${tag}`
      });
      const status = i <= 20 ? 'pending' : i <= 35 ? 'approved' : 'rejected';
      const candidateHash = sha256(`seed-candidate-${tag}-${tx.json(proposed)}`);
      const [cand] = await tx`
        insert into ai_change_candidates (supplier_id, model_id, source_id, snapshot_id,
          collection_run_id, proposed_price, candidate_hash, change_type, status,
          reviewer_user_id, reviewed_at, review_note, resulting_price_version_id, created_at)
        values (${supplierIds[i - 1]}, ${modelIds[i - 1]}, ${sourceIds[i - 1]},
          ${snapshotIds[i - 1]}, ${runIds[i - 1]}, ${tx.json(proposed)},
          ${candidateHash}, ${['new', 'price_changed', 'unchanged'][(i - 1) % 3]},
          ${status}, ${status === 'pending' ? null : admin.id},
          ${status === 'pending' ? null : at(400 + i)},
          ${`[SEED TEST] ${status} candidate ${tag}`},
          ${status === 'approved' ? priceIds[i - 1]?.id ?? null : null}, ${at(400 + i)})
        returning id`;
      candidateIds.push(cand.id);
    }

    for (let i = 1; i <= 50; i++) {
      const candidateId = candidateIds[i - 1];
      const decision = i % 3 === 0 ? 'rejected' : 'approved';
      await tx`
        insert into ai_review_logs (candidate_id, reviewer_user_id, decision, reason,
          resulting_price_version_id, created_at)
        values (${candidateId}, ${admin.id}, ${decision},
          ${`[SEED TEST] Review decision for seed candidate ${pad(i)}`},
          ${decision === 'approved' ? priceIds[i - 1]?.id ?? null : null}, ${at(500 + i)})`;
    }
  });

  await printCounts();
}

const mode = process.argv[2] ?? 'seed';
if (mode === '--clean') {
  await sql.begin(cleanSeedRows);
  console.log('Removed all [SEED TEST] rows.');
  await printCounts();
} else if (mode === '--verify') {
  await printCounts();
} else if (mode === 'seed') {
  await seed();
  console.log('Seed complete: 50 rows per AI Pricing module (users untouched).');
} else {
  throw new Error(`Unknown option: ${mode}`);
}
await sql.end();
