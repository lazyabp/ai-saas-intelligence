// Phase C verification: admin multilingual editing infrastructure.
// Covers pure helpers (coverage/CSV), locale registry mutations (create/enable/
// disable/cleanup with in-process cache invalidation), translation write/read
// helpers, form payload parsing, and HTTP admin pages + CSV/JSON export.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import dotenv from 'dotenv';
import ts from 'typescript';

dotenv.config();

const env = fs.readFileSync('.env', 'utf8');
const secret = env.match(/^AUTH_SECRET=(.*)$/m)[1].trim();
const base = (env.match(/^BASE_URL=(.*)$/m)?.[1] ?? 'http://localhost:3000').trim();

const nodeRequire = createRequire(import.meta.url);
const cache = new Map();

function loadTs(filePath) {
  const abs = path.resolve(filePath.endsWith('.ts') ? filePath : `${filePath}.ts`);
  if (cache.has(abs)) return cache.get(abs).exports;
  const mod = { exports: {} };
  cache.set(abs, mod);
  const source = fs.readFileSync(abs, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    }
  });
  const code = outputText.replace(/require\(["']server-only["']\)/g, '({})');
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', code);
  fn(mod.exports, (id) => customRequire(id, path.dirname(abs)), mod, abs, path.dirname(abs));
  return mod.exports;
}

function resolveAndLoad(basePath) {
  if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) {
    return basePath.endsWith('.json')
      ? JSON.parse(fs.readFileSync(basePath, 'utf8'))
      : loadTs(basePath);
  }
  if (fs.existsSync(`${basePath}.ts`)) return loadTs(`${basePath}.ts`);
  if (fs.existsSync(`${basePath}.json`)) {
    return JSON.parse(fs.readFileSync(`${basePath}.json`, 'utf8'));
  }
  throw new Error(`Cannot resolve module: ${basePath}`);
}

function customRequire(id, parentDir = process.cwd()) {
  if (id === 'server-only') return {};
  if (id.startsWith('@/')) return resolveAndLoad(path.resolve(id.slice(2)));
  if (id.startsWith('.')) return resolveAndLoad(path.resolve(parentDir, id));
  return nodeRequire(id);
}

function sqlJson(query) {
  return JSON.parse(
    execFileSync(
      'node',
      [
        '-e',
        `const fs=require('fs'),postgres=require('postgres');const u=fs.readFileSync('.env','utf8').match(/^POSTGRES_URL=(.*)$/m)[1].trim();const sql=postgres(u,{max:1});sql\`${query}\`.then(r=>{console.log(JSON.stringify(r));return sql.end()});`
      ],
      { encoding: 'utf8' }
    )
  );
}

const coverage = loadTs('lib/i18n-coverage.ts');
const csv = loadTs('lib/i18n-csv.ts');
const registry = loadTs('lib/i18n-registry.ts');
const localeAdmin = loadTs('lib/i18n-locale-admin.ts');
const translationsLib = loadTs('lib/i18n-translations.ts');
const planLib = loadTs('lib/i18n-plan.ts');
const settingsLib = loadTs('lib/settings.ts');
const dictionaryLib = loadTs('lib/i18n-dictionary.ts');
const adminLib = loadTs('lib/i18n-admin.ts');

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS ${name}${detail ? ` | ${detail}` : ''}`);
  } else {
    failed += 1;
    console.log(`FAIL ${name}${detail ? ` | ${detail}` : ''}`);
  }
}

async function req(method, urlPath, { cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual'
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON response
  }
  return { status: res.status, text, json, headers: res.headers };
}

const userRows = sqlJson('select id, platform_role from users where deleted_at is null order by id');
const admin = userRows.find((row) => row.platform_role === 'admin');
if (!admin) throw new Error('Need an existing admin user');

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

async function cleanupJa() {
  try {
    sqlJson("delete from locales where code = 'ja'");
  } catch (err) {
    console.error('cleanup ja failed:', err);
  }
}

const header = b64url({ alg: 'HS256', typ: 'JWT' });
const payload = b64url({
  user: { id: admin.id },
  expires: new Date(Date.now() + 86400000).toISOString(),
  iat: Math.floor(Date.now() / 1000),
  exp: Math.floor(Date.now() / 1000) + 86400
});
const sig = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
const sessionCookie = `session=${header}.${payload}.${sig}`;

try {
  // 1. Pure helpers
  {
    check(
      'COVERAGE status missing/partial/complete',
      coverage.computeTranslationStatus({ a: 'x', b: 'y' }, {}) === 'missing' &&
        coverage.computeTranslationStatus({ a: 'x', b: 'y' }, { a: 'A' }) === 'partial' &&
        coverage.computeTranslationStatus({ a: 'x', b: 'y' }, { a: 'A', b: 'B' }) === 'complete'
    );
    check(
      'COVERAGE list value counts as filled only with non-empty items',
      coverage.computeTranslationStatus(
        { features: ['one'] },
        { features: [] }
      ) === 'missing' &&
        coverage.computeTranslationStatus(
          { features: ['one'] },
          { features: ['一'] }
        ) === 'complete'
    );

    const records = [
      {
        entity_type: 'setting',
        entity_id: 'siteName',
        field: 'value',
        locale: 'zh',
        value: '中文名'
      },
      {
        entity_type: 'plan',
        entity_id: '1',
        field: 'features',
        locale: 'zh',
        value: ['功能一', '功能二']
      },
      {
        entity_type: 'email_template',
        entity_id: '2',
        field: 'body',
        locale: 'zh',
        value: '<p>Hello, "world"</p>\nline2'
      }
    ];
    const csvText = csv.toTranslationCsv(records);
    const roundtrip = csv.parseTranslationImport(csvText);
    const normalized = roundtrip.rows.map((row) => ({
      ...row,
      value:
        row.entity_type === 'plan' && row.field === 'features'
          ? JSON.parse(row.value)
          : row.value
    }));
    check(
      'CSV export/import roundtrip preserves values incl. commas/quotes/newlines',
      roundtrip.errors.length === 0 &&
        JSON.stringify(normalized) === JSON.stringify(records),
      `rows=${roundtrip.rows.length}`
    );
    const jsonParsed = csv.parseTranslationImport(JSON.stringify(records));
    check(
      'JSON import parses array payload',
      jsonParsed.errors.length === 0 && jsonParsed.rows.length === 3
    );
    const badHeader = csv.parseTranslationImport('a,b,c\n1,2,3');
    check('CSV import rejects missing header columns', badHeader.errors.length > 0 && badHeader.rows.length === 0);
  }

  // 2. Form payload parsing
  {
    const form = new FormData();
    form.set('name', 'Base');
    form.set('tr.zh.name', '基础版');
    form.set('tr.zh.description', '中文描述');
    form.set('tr.zh.features', '功能一\n\n功能二');
    form.set('tr.fr.name', 'ignored');
    const parsed = adminLib.parseTranslationFormData(
      form,
      adminLib.PLAN_TRANSLATION_FIELDS,
      ['zh', 'ja']
    );
    check(
      'FORM parseTranslationFormData reads tr.<locale>.<field> for enabled locales only',
      parsed.error === undefined &&
        parsed.locales.length === 1 &&
        parsed.locales[0] === 'zh' &&
        parsed.values.zh.name === '基础版' &&
        JSON.stringify(parsed.values.zh.features) === JSON.stringify(['功能一', '功能二']) &&
        !parsed.values.fr,
      JSON.stringify(parsed.values)
    );
    const tooLong = new FormData();
    tooLong.set('tr.zh.name', 'x'.repeat(51));
    const parsedLong = adminLib.parseTranslationFormData(
      tooLong,
      adminLib.PLAN_TRANSLATION_FIELDS,
      ['zh']
    );
    check('FORM parseTranslationFormData enforces max length', Boolean(parsedLong.error));
  }

  // 3. Locale registry mutations (in-process, zero DDL)
  {
    await cleanupJa();
    const before = await registry.getEnabledLocales();
    check(
      'REGISTRY before test ja absent',
      before.every((item) => item.code !== 'ja'),
      `locales=${before.map((item) => item.code).join(',')}`
    );

    const invalid = await localeAdmin.createLocale({
      code: 'Admin',
      label: 'Bad',
      nativeLabel: 'Bad',
      direction: 'ltr',
      enabled: true,
      isDefault: false,
      fallbackCode: null,
      sortOrder: 9
    });
    check('LOCALE create rejects reserved/invalid code', Boolean(invalid.error));

    const created = await localeAdmin.createLocale({
      code: 'ja',
      label: 'Japanese',
      nativeLabel: '日本語',
      direction: 'ltr',
      enabled: true,
      isDefault: false,
      fallbackCode: null,
      sortOrder: 9
    });
    const enabledAfter = await registry.getEnabledLocales();
    check(
      'LOCALE create ja invalidates cache and appears in enabled locales',
      !created.error && enabledAfter.some((item) => item.code === 'ja'),
      `error=${created.error ?? ''}`
    );
    const chain = await registry.getFallbackChain('ja');
    check(
      'LOCALE fallback chain for ja resolves ja -> en',
      chain[0] === 'ja' && chain.includes('en'),
      JSON.stringify(chain)
    );

    const uiJa = dictionaryLib.getUiDictionaryCoverage('ja');
    const uiZh = dictionaryLib.getUiDictionaryCoverage('zh');
    check(
      'DICT coverage computes ja=0% (file missing) and zh=100%',
      uiJa.translated === 0 && uiJa.total > 700 && uiZh.translated === uiZh.total,
      `ja=${uiJa.translated}/${uiJa.total} zh=${uiZh.translated}/${uiZh.total}`
    );

    // Translation write / read with fallback
    const planRows = sqlJson('select id, name, description, features from plans order by id limit 1');
    const plan = planRows[0];
    if (plan) {
      await translationsLib.writeTranslationValue({
        entityType: 'plan',
        entityId: plan.id,
        field: 'name',
        locale: 'ja',
        value: 'ベースプラン'
      });
      await translationsLib.writeTranslationValue({
        entityType: 'setting',
        entityId: 'siteName',
        field: 'value',
        locale: 'ja',
        value: 'AI API 価格'
      });
      const jaPlans = await planLib.localizePlans(
        [
          {
            ...plan,
            features: Array.isArray(plan.features) ? plan.features : []
          }
        ],
        'ja'
      );
      check(
        'CONTENT plan translation ja resolved with English fallback for other fields',
        jaPlans[0].name === 'ベースプラン' &&
          jaPlans[0].description === plan.description
      );
      const localized = await settingsLib.getLocalizedSettings('ja');
      const baseSettings = await settingsLib.getAppSettings();
      check(
        'CONTENT setting translation ja resolved with English fallback',
        localized.siteName === 'AI API 価格' &&
          localized.homeTitle === baseSettings.homeTitle
      );
      const formSettings = await settingsLib.getSettingsTranslationsByLocale(['ja', 'zh']);
      check(
        'CONTENT batch settings translations by locale',
        formSettings.ja?.siteName === 'AI API 価格' &&
          typeof formSettings.zh?.siteName === 'string'
      );
      const planMap = await planLib.getPlanTranslationsByLocale(['ja']);
      const entry = planMap[`${plan.id}.ja`];
      check(
        'CONTENT getPlanTranslationsByLocale returns raw ja fields',
        entry && entry.name === 'ベースプラン' && Array.isArray(entry.features)
      );

      // Write via admin helper with translations; empty string deletes row
      await adminLib.writeEntityLocaleTranslations({
        entityType: 'plan',
        entityId: plan.id,
        locale: 'ja',
        values: { name: 'ベースプラン2', description: '', features: ['特長'] }
      });
      const planMap2 = await planLib.getPlanTranslationsByLocale(['ja']);
      const entry2 = planMap2[`${plan.id}.ja`];
      check(
        'ADMIN writeEntityLocaleTranslations upserts non-empty and deletes blank fields',
        entry2.name === 'ベースプラン2' &&
          entry2.description === '' &&
          JSON.stringify(entry2.features) === JSON.stringify(['特長'])
      );
    }

    // Disable ja -> hidden from enabled locales and fallback chain skips it
    const updated = await localeAdmin.updateLocale('ja', {
      label: 'Japanese',
      nativeLabel: '日本語',
      direction: 'ltr',
      enabled: false,
      isDefault: false,
      fallbackCode: null,
      sortOrder: 9
    });
    const afterDisable = await registry.getEnabledLocales();
    const disabledChain = await registry.getFallbackChain('ja');
    check(
      'LOCALE disable ja hides it from enabled locales + fallback chain',
      !updated.error &&
        afterDisable.every((item) => item.code !== 'ja') &&
        !disabledChain.includes('ja'),
      JSON.stringify(disabledChain)
    );

    const defaultClear = await localeAdmin.updateLocale('en', {
      label: 'English',
      nativeLabel: 'English',
      direction: 'ltr',
      enabled: true,
      isDefault: false,
      fallbackCode: null,
      sortOrder: 0
    });
    check('LOCALE cannot clear the default language directly', Boolean(defaultClear.error));

    await cleanupJa();
    registry.invalidateLocaleCache();
    const restored = await registry.getEnabledLocales();
    check(
      'LOCALE cleanup removes ja and restores locales table',
      restored.every((item) => item.code !== 'ja') &&
        sqlJson("select count(*)::int as c from locales where code = 'ja'")[0].c === 0
    );
  }

  // 4. HTTP admin pages
  {
    const translationsPage = await req('GET', '/admin/translations', { cookie: sessionCookie });
    const html = translationsPage.text;
    check(
      'ADMIN /admin/translations renders matrix, coverage and import/export',
      translationsPage.status === 200 &&
        html.includes('Translations') &&
        html.includes('Coverage') &&
        html.includes('Export CSV') &&
        html.includes('Export JSON') &&
        html.includes('Site name') &&
        html.includes('Welcome / 注册欢迎'),
      `status=${translationsPage.status}`
    );

    const languagesPage = await req('GET', '/admin/languages', { cookie: sessionCookie });
    check(
      'ADMIN /admin/languages lists en/zh with add-language trigger',
      languagesPage.status === 200 &&
        languagesPage.text.includes('Add language') &&
        languagesPage.text.includes('English') &&
        languagesPage.text.includes('中文') &&
        languagesPage.text.includes('Default'),
      `status=${languagesPage.status}`
    );

    const languagesZh = await req('GET', '/admin/languages', {
      cookie: `${sessionCookie}; admin_locale=zh`
    });
    check(
      'ADMIN /admin/languages supports zh admin_locale',
      languagesZh.status === 200 &&
        languagesZh.text.includes('语言管理') &&
        languagesZh.text.includes('新增语言'),
      `status=${languagesZh.status}`
    );

    const plansPage = await req('GET', '/admin/plans', { cookie: sessionCookie });
    const settingsPage = await req('GET', '/admin/settings', { cookie: sessionCookie });
    const emailsPage = await req('GET', '/admin/emails', { cookie: sessionCookie });
    const zhSubject = sqlJson(
      "select t.value #>> '{}' as v from translations t join email_templates e on e.id = t.entity_id::int where t.entity_type='email_template' and t.field='subject' and t.locale='zh' and e.code='welcome'"
    )[0]?.v;
    check(
      'ADMIN forms render dynamic locale tabs for enabled languages',
      plansPage.status === 200 &&
        plansPage.text.includes('name="tr.zh.name"') &&
        plansPage.text.includes('name="tr.zh.features"') &&
        settingsPage.status === 200 &&
        settingsPage.text.includes('name="tr.zh.siteName"') &&
        emailsPage.status === 200 &&
        (!zhSubject || emailsPage.text.includes(zhSubject)),
      `plans=${plansPage.status} settings=${settingsPage.status} emails=${emailsPage.status}`
    );

    // Export CSV / JSON
    const csvExport = await req('GET', '/admin/translations/export?format=csv', {
      cookie: sessionCookie
    });
    const csvRows = csvExport.text.replace(/^\uFEFF/, '').split('\r\n');
    const csvHeaderOk = csvRows[0] === 'entity_type,entity_id,field,locale,value';
    const dbZhCount = sqlJson(
      "select count(*)::int as c from translations where locale='zh'"
    )[0].c;
    const parsedExport = csv.parseTranslationImport(csvExport.text);
    const hasSettingRow = parsedExport.rows.some(
      (row) =>
        row.entity_type === 'setting' &&
        row.entity_id === 'siteName' &&
        row.field === 'value' &&
        row.locale === 'zh'
    );
    check(
      'API export CSV returns header + translation rows',
      csvExport.status === 200 &&
        csvHeaderOk &&
        parsedExport.errors.length === 0 &&
        parsedExport.rows.length === dbZhCount &&
        hasSettingRow,
      `status=${csvExport.status} rows=${parsedExport.rows.length} db=${dbZhCount}`
    );

    const jsonExport = await req('GET', '/admin/translations/export?format=json', {
      cookie: sessionCookie
    });
    check(
      'API export JSON matches CSV row count and shape',
      jsonExport.status === 200 &&
        Array.isArray(jsonExport.json) &&
        jsonExport.json.length === dbZhCount &&
        jsonExport.json.every(
          (row) => row.entity_type && row.entity_id && row.field && row.locale
        ),
      `rows=${Array.isArray(jsonExport.json) ? jsonExport.json.length : 'n/a'}`
    );

    const exportFiltered = await req(
      'GET',
      '/admin/translations/export?format=csv&entityType=setting&locale=zh',
      { cookie: sessionCookie }
    );
    const filteredParsed = csv.parseTranslationImport(exportFiltered.text);
    check(
      'API export supports entityType + locale filters',
      exportFiltered.status === 200 &&
        filteredParsed.rows.length > 0 &&
        filteredParsed.rows.every(
          (row) => row.entity_type === 'setting' && row.locale === 'zh'
        ),
      `rows=${filteredParsed.rows.length}`
    );

    const forbidden = await req('GET', '/admin/translations/export?format=csv');
    check(
      'API export requires session (middleware redirects to sign-in)',
      forbidden.status === 307 &&
        (forbidden.headers.get('location') ?? '').includes('/sign-in'),
      `status=${forbidden.status}`
    );

    const nonAdmin = userRows.find((row) => row.platform_role !== 'admin');
    if (nonAdmin) {
      const nonAdminPayload = b64url({
        user: { id: nonAdmin.id },
        expires: new Date(Date.now() + 86400000).toISOString(),
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 86400
      });
      const nonAdminSig = crypto
        .createHmac('sha256', secret)
        .update(`${header}.${nonAdminPayload}`)
        .digest('base64url');
      const nonAdminRes = await req('GET', '/admin/translations/export?format=csv', {
        cookie: `session=${header}.${nonAdminPayload}.${nonAdminSig}`
      });
      check(
        'API export rejects non-admin with 403',
        nonAdminRes.status === 403,
        `status=${nonAdminRes.status}`
      );
    }

    const navCheck = await req('GET', '/admin', { cookie: sessionCookie });
    check(
      'ADMIN nav links to translations + languages pages',
      navCheck.status === 200 &&
        navCheck.text.includes('/admin/translations') &&
        navCheck.text.includes('/admin/languages'),
      `status=${navCheck.status}`
    );
  }

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
} catch (err) {
  console.log(`FAIL UNEXPECTED ERROR | ${err.stack || String(err)}`);
  await cleanupJa();
  process.exit(1);
}
