// Phase 1 database verification: runs all checks inside a single transaction
// that is always rolled back, leaving existing data untouched.
import fs from 'node:fs';
import postgres from 'postgres';

const url = fs.readFileSync('.env', 'utf8').match(/^POSTGRES_URL=(.*)$/m)[1].trim();
const sql = postgres(url, { max: 1 });

let pass = 0;
let failCount = 0;
function ok(name, detail) {
  pass += 1;
  console.log('PASS ' + name + (detail ? ' | ' + detail : ''));
}
function bad(name, detail) {
  failCount += 1;
  console.log('FAIL ' + name + ' | ' + detail);
}
function assert(cond, name, detail) {
  cond ? ok(name, detail) : bad(name, detail || 'assertion failed');
}
async function expectError(tx, label, name, fn, match) {
  await tx.unsafe('SAVEPOINT ' + label);
  try {
    await fn();
    bad(name, 'expected rejection but statement succeeded');
  } catch (e) {
    if (match && !String(e.message).includes(match)) {
      bad(name, 'unexpected error: ' + String(e.message).split('\n')[0]);
    } else {
      ok(name, String(e.message).split('\n')[0].slice(0, 150));
    }
  } finally {
    await tx.unsafe('ROLLBACK TO SAVEPOINT ' + label);
    await tx.unsafe('RELEASE SAVEPOINT ' + label);
  }
}

const ROLLBACK_SENTINEL = '__PHASE1_TEST_ROLLBACK__';

try {
  await sql.begin(async (tx) => {
    // T1: schema inventory
    const tabs = (
      await tx`select table_name from information_schema.tables where table_schema='public' order by table_name`
    ).map((r) => r.table_name);
    const views = (
      await tx`select table_name from information_schema.views where table_schema='public' order by table_name`
    ).map((r) => r.table_name);
    const mig = await tx`select count(*)::int as c from drizzle.__drizzle_migrations`;
    const aiTables = [
      'ai_suppliers', 'ai_models', 'ai_price_sources', 'ai_collection_runs',
      'ai_price_snapshots', 'ai_price_versions', 'ai_price_conditions',
      'ai_change_candidates', 'ai_review_logs'
    ];
    const saasTables = [
      'users', 'teams', 'team_members', 'activity_logs', 'invitations',
      'plans', 'settings'
    ];
    const required = [...aiTables, ...saasTables, 'credit_accounts', 'credit_transactions'];
    const missingT = required.filter((n) => !tabs.includes(n));
    const missingV = ['ai_current_prices', 'ai_price_history'].filter((n) => !views.includes(n));
    assert(
      missingT.length === 0 && missingV.length === 0,
      'T1 inventory',
      `9 ai_* + 7 SaaS + 2 credit_* tables, 2 views, drizzle migrations=${mig[0].c}; missing=${JSON.stringify([...missingT, ...missingV])}`
    );

    // Fixture (entirely rolled back at the end)
    const [s1] = await tx`insert into ai_suppliers (slug,name,website,pricing_url) values ('__t_supplier_a','__t Supplier A','https://example.invalid/a','https://example.invalid/a/pricing') returning id`;
    const [s2] = await tx`insert into ai_suppliers (slug,name,website,pricing_url) values ('__t_supplier_b','__t Supplier B','https://example.invalid/b','https://example.invalid/b/pricing') returning id`;
    const [m1] = await tx`insert into ai_models (supplier_id,model_id,slug,model_name,verification_status) values (${s1.id},'__t-model-1','__t-s1-model-1','__t Model 1','verified') returning id`;
    const [m2] = await tx`insert into ai_models (supplier_id,model_id,slug,model_name,verification_status) values (${s2.id},'__t-model-1','__t-s2-model-1','__t Model 1','verified') returning id`;
    const [src] = await tx`insert into ai_price_sources (supplier_id,url,url_hash) values (${s1.id},'https://example.invalid/a/pricing','__t_hash_src') returning id`;
    const [run] = await tx`insert into ai_collection_runs (supplier_id,source_id) values (${s1.id},${src.id}) returning id`;
    const [snap] = await tx`insert into ai_price_snapshots (source_id,collection_run_id,content_hash,raw_content,http_status,byte_size,parse_status) values (${src.id},${run.id},'__t_hash_snap','pricing page raw',200,16,'parsed') returning id`;

    // T2: supplier and model uniqueness
    await expectError(
      tx, 'sp_t2a', 'T2a supplier slug unique',
      () => tx`insert into ai_suppliers (slug,name,website,pricing_url) values ('__t_supplier_a','Dup','https://example.invalid/x','https://example.invalid/x/p')`,
      'ai_suppliers_slug_unique'
    );
    await expectError(
      tx, 'sp_t2b', 'T2b model (supplier_id, model_id) unique',
      () => tx`insert into ai_models (supplier_id,model_id,slug,model_name) values (${s1.id},'__t-model-1','__t-dup-slug','Dup')`,
      'ai_models_supplier_model_unique'
    );
    assert(m1.id !== m2.id, 'T2c same model_id allowed under different suppliers', `m1=${m1.id}, m2=${m2.id}`);

    // T3: NUMERIC exactness
    const [p1] = await tx`insert into ai_price_versions (model_id,supplier_id,source_id,snapshot_id,rate_type,amount,currency,billing_unit,unit_quantity,conditions_digest,effective_from,verified_at,verification_status,source_url,publication_status,version_number)
      values (${m1.id},${s1.id},${src.id},${snap.id},'input_tokens','0.0000150000','USD','tokens','1000000.0000000000','',now() - interval '30 days',now(),'verified','https://example.invalid/a/pricing','published',1) returning *`;
    assert(
      p1.amount === '0.0000150000' && p1.unit_quantity === '1000000.0000000000',
      'T3 NUMERIC exactness',
      `amount='${p1.amount}' unit_quantity='${p1.unit_quantity}'`
    );

    // T4: current vs history, lineage, point-in-time
    const cur0 = await tx`select id,version_number,amount from ai_current_prices where model_id=${m1.id}`;
    const his0 = await tx`select id from ai_price_history where model_id=${m1.id}`;
    assert(cur0.length === 1 && his0.length === 0, 'T4a initial current/history split', `current=${cur0.length}, history=${his0.length}`);
    // Publish order: close the open version first, then insert its successor
    // in the same transaction (ai_price_current_unique permits only one open row).
    const newFrom = new Date(Date.now() - 24 * 3600 * 1000);
    await tx`update ai_price_versions set effective_to = ${newFrom} where id = ${p1.id}`;
    const [p2] = await tx`insert into ai_price_versions (model_id,supplier_id,source_id,snapshot_id,parent_version_id,version_number,rate_type,amount,currency,billing_unit,unit_quantity,conditions_digest,effective_from,verified_at,verification_status,source_url,publication_status,change_reason)
      values (${m1.id},${s1.id},${src.id},${snap.id},${p1.id},2,'input_tokens','0.0000250000','USD','tokens','1000000.0000000000','',${newFrom},now(),'verified','https://example.invalid/a/pricing','published','official price update') returning *`;
    const cur1 = await tx`select id,version_number,amount from ai_current_prices where model_id=${m1.id}`;
    const his1 = await tx`select id,version_number,amount from ai_price_history where model_id=${m1.id} order by version_number`;
    const pit = await tx`select id,version_number from ai_price_versions where model_id=${m1.id} and publication_status='published' and effective_from <= now() - interval '10 days' and (effective_to is null or effective_to > now() - interval '10 days')`;
    assert(
      cur1.length === 1 && cur1[0].id === p2.id && his1.length === 1 && his1[0].id === p1.id && pit[0].id === p1.id,
      'T4b current/history separation + lineage + point-in-time',
      `current=v${cur1[0].version_number}, history=v${his1[0].version_number}, point_in_time=v${pit[0].version_number}`
    );

    // T5: immutability guards
    await expectError(
      tx, 'sp_t5a', 'T5a UPDATE amount on open version rejected',
      () => tx`update ai_price_versions set amount='0.9999999999', effective_to = now() where id=${p2.id}`,
      'only effective_to'
    );
    await expectError(
      tx, 'sp_t5b', 'T5b DELETE price version rejected',
      () => tx`delete from ai_price_versions where id=${p1.id}`,
      'append-only'
    );
    await expectError(
      tx, 'sp_t5c', 'T5c re-closing closed version rejected',
      () => tx`update ai_price_versions set effective_to = now() where id=${p1.id}`,
      'immutable'
    );
    await expectError(
      tx, 'sp_t5d', 'T5d source_url tampering while closing rejected',
      () => tx`update ai_price_versions set effective_to = now(), source_url='https://evil.invalid' where id=${p2.id}`,
      'only effective_to'
    );
    const [cond] = await tx`insert into ai_price_conditions (price_id,condition_key,condition_value,value_type) values (${p2.id},'region','"us-east"','string') returning id`;
    await expectError(
      tx, 'sp_t5e', 'T5e condition UPDATE rejected',
      () => tx`update ai_price_conditions set condition_value='"eu"' where id=${cond.id}`,
      'immutable'
    );
    await expectError(
      tx, 'sp_t5f', 'T5f condition DELETE rejected',
      () => tx`delete from ai_price_conditions where id=${cond.id}`,
      'immutable'
    );
    await expectError(
      tx, 'sp_t5g', 'T5g raw snapshot content UPDATE rejected',
      () => tx`update ai_price_snapshots set raw_content='tampered' where id=${snap.id}`,
      'immutable'
    );
    const [snapUpd] = await tx`update ai_price_snapshots set parse_status='failed', parse_error='test error' where id=${snap.id} returning parse_status`;
    assert(snapUpd.parse_status === 'failed', 'T5h snapshot parse metadata UPDATE allowed', `parse_status=${snapUpd.parse_status}`);

    // T6: published implies verified
    await expectError(
      tx, 'sp_t6', 'T6 publishing unverified price rejected',
      () => tx`insert into ai_price_versions (model_id,supplier_id,source_id,rate_type,amount,billing_unit,effective_from,verified_at,verification_status,source_url,publication_status,version_number)
        values (${m2.id},${s1.id},${src.id},'output_tokens','1.5','tokens',now(),now(),'unverified','https://example.invalid/a/pricing','published',1)`,
      'ai_price_versions_published_verified_check'
    );

    // T7: source traceability
    await expectError(
      tx, 'sp_t7a', 'T7a NULL source_url rejected',
      () => tx`insert into ai_price_versions (model_id,supplier_id,source_id,rate_type,amount,billing_unit,effective_from,verified_at,verification_status,publication_status,version_number)
        values (${m2.id},${s1.id},${src.id},'output_tokens','1.5','tokens',now(),now(),'verified','draft',1)`,
      'source_url'
    );
    await expectError(
      tx, 'sp_t7b', 'T7b invalid source FK rejected',
      () => tx`insert into ai_price_versions (model_id,supplier_id,source_id,rate_type,amount,billing_unit,effective_from,verified_at,verification_status,source_url,publication_status,version_number)
        values (${m2.id},${s1.id},999999999,'output_tokens','1.5','tokens',now(),now(),'verified','https://example.invalid/a/pricing','draft',1)`,
      'foreign key'
    );

    // T8: current price uniqueness by conditions_digest
    await expectError(
      tx, 'sp_t8a', 'T8a duplicate current (model,rate,digest) rejected',
      () => tx`insert into ai_price_versions (model_id,supplier_id,source_id,rate_type,amount,billing_unit,effective_from,verified_at,verification_status,source_url,publication_status,version_number)
        values (${m1.id},${s1.id},${src.id},'input_tokens','0.1','tokens',now(),now(),'verified','https://example.invalid/a/pricing','published',99)`,
      'ai_price_current_unique'
    );
    const [p3] = await tx`insert into ai_price_versions (model_id,supplier_id,source_id,rate_type,amount,billing_unit,conditions_digest,effective_from,verified_at,verification_status,source_url,publication_status,version_number)
      values (${m1.id},${s1.id},${src.id},'input_tokens','0.2000000000','tokens','__t_region_eu_digest',now(),now(),'verified','https://example.invalid/a/pricing','published',1) returning id`;
    assert(!!p3.id, 'T8b different conditions_digest allowed as separate current price', `id=${p3.id}`);

    // T9: candidate deduplication
    const candPayload = { rate_type: 'input_tokens', amount: '0.0000250000' };
    await tx`insert into ai_change_candidates (supplier_id,model_id,source_id,snapshot_id,collection_run_id,proposed_price,candidate_hash,change_type)
      values (${s1.id},${m1.id},${src.id},${snap.id},${run.id},${JSON.stringify(candPayload)},'__t_cand_hash','price_changed')`;
    await expectError(
      tx, 'sp_t9', 'T9 duplicate (run, candidate_hash) rejected',
      () => tx`insert into ai_change_candidates (supplier_id,model_id,source_id,snapshot_id,collection_run_id,proposed_price,candidate_hash,change_type)
        values (${s1.id},${m1.id},${src.id},${snap.id},${run.id},${JSON.stringify(candPayload)},'__t_cand_hash','price_changed')`,
      'ai_change_candidates_run_hash_unique'
    );

    throw new Error(ROLLBACK_SENTINEL);
  });
} catch (e) {
  if (e.message !== ROLLBACK_SENTINEL) {
    bad('UNEXPECTED ERROR', e.stack || String(e));
  } else {
    ok('TX rollback', 'all fixture rows rolled back; database data unchanged');
  }
} finally {
  await sql.end();
}
console.log(`\nSUMMARY: ${pass} passed, ${failCount} failed`);
process.exit(failCount > 0 ? 1 : 0);
