// Phase D full-flow drill: add a new locale (ja) with zero code changes and
// verify routing, UI dictionary dynamic loading (lib/locales/ja.json),
// content translations, SEO alternates/sitemap, admin language tabs, then
// disable + cleanup (frontend/sitemap/switcher hide the locale again).
//
// The locale registry is cached in-process for 60s, so this script polls
// /api/locales across cache TTLs (about 1-2 minutes total).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const env = fs.readFileSync('.env', 'utf8');
const secret = env.match(/^AUTH_SECRET=(.*)$/m)[1].trim();
const base = (env.match(/^BASE_URL=(.*)$/m)?.[1] ?? 'http://localhost:3000').trim();
const DICTIONARY_FILE = 'lib/locales/ja.json';
const DICT_CONTENT = {
  workbench: { providers: 'プロバイダー' },
  adminI18n: { source: '原文' }
};
const JA_PLAN_NAME = 'ベースプラン・ドリル';
const JA_SITE_NAME = 'AI API 価格ドリル';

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

function sqlString(value) {
  return `'${value.replace(/'/g, "''")}'`;
}

const userRows = sqlJson('select id, platform_role from users where deleted_at is null order by id');
const admin = userRows.find((row) => row.platform_role === 'admin');
if (!admin) throw new Error('Need an existing admin user');

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const header = b64url({ alg: 'HS256', typ: 'JWT' });
const payload = b64url({
  user: { id: admin.id },
  expires: new Date(Date.now() + 86400000).toISOString(),
  iat: Math.floor(Date.now() / 1000),
  exp: Math.floor(Date.now() / 1000) + 86400
});
const sig = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
const sessionCookie = `session=${header}.${payload}.${sig}`;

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
    // non-JSON
  }
  return { status: res.status, text, json, headers: res.headers };
}

function flattenDict(d, p = '') {
  return Object.entries(d).reduce((out, [k, v]) => {
    const key = p ? `${p}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flattenDict(v, key));
    } else {
      out[key] = v;
    }
    return out;
  }, {});
}

const enDict = flattenDict(JSON.parse(fs.readFileSync('lib/locales/en.json', 'utf8')));
const fallbackProbe = enDict['workbench.calculator'];
const dictionaryProbe = DICT_CONTENT.workbench.providers;

function headLinks(html) {
  const canonical = [];
  const alternates = {};
  for (const m of html.matchAll(/<link\b[^>]*>/g)) {
    const attrs = {};
    for (const a of m[0].matchAll(/([a-zA-Z-]+)="([^"]*)"/g)) attrs[a[1].toLowerCase()] = a[2];
    if (attrs.rel === 'canonical' && attrs.href) canonical.push(attrs.href);
    if (attrs.rel === 'alternate' && attrs.hreflang && attrs.href) alternates[attrs.hreflang] = attrs.href;
  }
  return { canonical, alternates };
}

async function localeCodes() {
  const r = await req('GET', '/api/locales');
  return {
    status: r.status,
    defaultLocale: r.json?.defaultLocale,
    codes: (r.json?.locales ?? []).map((item) => item.code),
    locales: r.json?.locales ?? []
  };
}

async function waitForLocale(code, present, timeoutMs = 75000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await localeCodes();
      if (last.codes.includes(code) === present) return last;
    } catch {
      // retry until timeout
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return last;
}

async function waitForEnabled(code, timeoutMs = 75000) {
  const started = Date.now();
  let state = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const [api, jaHome, sitemap] = await Promise.all([
        localeCodes(),
        req('GET', `/${code}`),
        req('GET', '/sitemap.xml')
      ]);
      state = {
        codes: api.codes,
        defaultLocale: api.defaultLocale,
        jaStatus: jaHome.status,
        lang: jaHome.text.includes(`lang="${code}"`),
        sitemapHasHreflang: sitemap.text.includes(`hreflang="${code}"`)
      };
      if (
        state.codes.includes(code) &&
        state.jaStatus === 200 &&
        state.lang &&
        state.sitemapHasHreflang
      ) {
        return state;
      }
    } catch {
      // retry until timeout
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return state;
}

async function waitForDisabled(code, timeoutMs = 90000) {
  const started = Date.now();
  let state = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const [api, jaPage, homePage, sitemap, plans] = await Promise.all([
        localeCodes(),
        req('GET', `/${code}`),
        req('GET', '/'),
        req('GET', '/sitemap.xml'),
        req('GET', '/admin/plans', { cookie: sessionCookie })
      ]);
      state = {
        codes: api.codes,
        defaultLocale: api.defaultLocale,
        jaStatus: jaPage.status,
        homeHasJa: homePage.text.includes('日本語'),
        sitemapHasHreflangJa: sitemap.text.includes(`hreflang="${code}"`),
        sitemapHasJaUrl: sitemap.text.includes(`${base}/${code}`),
        plansHasJaTab: plans.text.includes(`name="tr.${code}.name"`),
        plansStatus: plans.status
      };
      if (
        !state.codes.includes(code) &&
        state.defaultLocale === 'en' &&
        state.jaStatus === 404 &&
        state.homeHasJa === false &&
        state.sitemapHasHreflangJa === false &&
        state.sitemapHasJaUrl === false &&
        state.plansHasJaTab === false
      ) {
        return state;
      }
    } catch {
      // retry until timeout
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return state;
}

function cleanup() {
  try {
    sqlJson("delete from translations where locale = 'ja'");
    sqlJson("delete from locales where code = 'ja'");
  } catch (err) {
    console.error('drill cleanup sql failed:', err);
  }
  try {
    if (fs.existsSync(DICTIONARY_FILE)) fs.unlinkSync(DICTIONARY_FILE);
  } catch (err) {
    console.error('drill cleanup dictionary file failed:', err);
  }
}

const existingJa = sqlJson("select code from locales where code = 'ja'");
if (existingJa.length > 0) {
  console.log('FAIL drill aborted | locales already contains ja; remove it before running the drill');
  process.exit(1);
}

const ping = await req('GET', '/api/locales').catch(() => null);
if (!ping || ping.status !== 200) {
  console.log(`FAIL drill aborted | server not reachable at ${base}`);
  process.exit(1);
}

const plan = sqlJson('select id, name from plans order by id limit 1')[0];
const settingRow = sqlJson("select value #>> '{}' as v from settings where key = 'siteName'")[0];
if (!plan) throw new Error('Need an existing plan row');

try {
  // 1. Temporary dictionary file (zero code change) + locale row + content translations
  fs.writeFileSync(DICTIONARY_FILE, JSON.stringify(DICT_CONTENT, null, 2));
  sqlJson(
    `insert into locales (code, label, native_label, direction, enabled, is_default, fallback_code, sort_order)
     values ('ja', 'Japanese', '日本語', 'ltr', true, false, null, 9)`
  );
  sqlJson(
    `insert into translations (entity_type, entity_id, field, locale, value)
     values ('plan', ${sqlString(String(plan.id))}, 'name', 'ja', ${sqlString(JSON.stringify(JA_PLAN_NAME))}::jsonb)`
  );
  sqlJson(
    `insert into translations (entity_type, entity_id, field, locale, value)
     values ('setting', 'siteName', 'value', 'ja', ${sqlString(JSON.stringify(JA_SITE_NAME))}::jsonb)`
  );

  // 2. Wait for the running server to pick up the new locale after cache TTLs
  const live = await waitForEnabled('ja');
  check(
    'NEWLOCALE server exposes ja after cache TTL',
    live?.codes.includes('ja') === true &&
      live?.defaultLocale === 'en' &&
      live?.jaStatus === 200 &&
      live?.lang === true &&
      live?.sitemapHasHreflang === true,
    JSON.stringify(live)
  );

  // 3. Frontend rendering with dynamic dictionary + content translations
  const jaHome = await req('GET', '/ja');
  const html = jaHome.text;
  check(
    'FRONTEND /ja renders lang=ja with switcher label',
    jaHome.status === 200 && html.includes('lang="ja"') && html.includes('日本語'),
    `status=${jaHome.status}`
  );
  check(
    'FRONTEND /ja dictionary file loaded without code change (partial + fallback)',
    html.includes(dictionaryProbe) && html.includes(fallbackProbe) && !html.includes('workbench.calculator'),
    `probe=${dictionaryProbe} fallback=${fallbackProbe}`
  );
  check(
    'FRONTEND /ja content translations applied with English fallback',
    html.includes(JA_SITE_NAME),
    `siteName=${JA_SITE_NAME}`
  );

  const jaPricing = await req('GET', '/ja/pricing');
  check(
    'FRONTEND /ja/pricing renders translated plan name',
    jaPricing.status === 200 && jaPricing.text.includes(JA_PLAN_NAME),
    `status=${jaPricing.status} plan=${JA_PLAN_NAME}`
  );

  const jaModels = await req('GET', '/ja/models');
  const links = headLinks(jaModels.text);
  check(
    'SEO /ja/models canonical + hreflang include ja and x-default',
    jaModels.status === 200 &&
      links.canonical[0] === `${base}/ja/models` &&
      links.alternates.ja === `${base}/ja/models` &&
      links.alternates.en === `${base}/models` &&
      links.alternates['x-default'] === `${base}/models`,
    `canonical=${links.canonical[0] ?? ''} alternates=${JSON.stringify(links.alternates)}`
  );

  const sitemap = await req('GET', '/sitemap.xml');
  check(
    'SEO sitemap includes hreflang=ja and /ja URLs',
    sitemap.status === 200 &&
      sitemap.text.includes('hreflang="ja"') &&
      sitemap.text.includes(`href="${base}/ja"`),
    `status=${sitemap.status}`
  );

  // 4. Admin surfaces react to the enabled locale
  const adminPlans = await req('GET', '/admin/plans', {
    cookie: `${sessionCookie}; admin_locale=ja`
  });
  const adminSettings = await req('GET', '/admin/settings', {
    cookie: `${sessionCookie}; admin_locale=ja`
  });
  const adminTranslations = await req('GET', '/admin/translations', {
    cookie: `${sessionCookie}; admin_locale=ja`
  });
  const adminLanguages = await req('GET', '/admin/languages', {
    cookie: `${sessionCookie}; admin_locale=ja`
  });
  check(
    'ADMIN forms expose tr.ja tabs for enabled locale',
    adminPlans.status === 200 &&
      adminPlans.text.includes('name="tr.ja.name"') &&
      adminSettings.status === 200 &&
      adminSettings.text.includes('name="tr.ja.siteName"'),
    `plans=${adminPlans.status} settings=${adminSettings.status}`
  );
  check(
    'ADMIN translations matrix + languages page show ja',
    adminTranslations.status === 200 &&
      adminTranslations.text.includes('日本語') &&
      adminLanguages.status === 200 &&
      adminLanguages.text.includes('日本語'),
    `translations=${adminTranslations.status} languages=${adminLanguages.status}`
  );

  // 5. Disable ja -> hidden from frontend, switcher, sitemap and admin tabs
  sqlJson("update locales set enabled = false where code = 'ja'");
  const disabled = await waitForDisabled('ja');
  check(
    'DISABLE /ja returns 404, switcher, sitemap and admin tabs drop ja',
    disabled?.codes.includes('ja') === false &&
      disabled?.jaStatus === 404 &&
      disabled?.homeHasJa === false &&
      disabled?.sitemapHasHreflangJa === false &&
      disabled?.sitemapHasJaUrl === false &&
      disabled?.plansHasJaTab === false,
    JSON.stringify(disabled)
  );

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
} finally {
  cleanup();
  const restored = await waitForLocale('ja', false, 75000);
  const remaining = sqlJson("select count(*)::int as c from translations where locale = 'ja'")[0].c;
  console.log(
    `CLEANUP ja removed | dictionary=${!fs.existsSync(DICTIONARY_FILE)} translations=${remaining} enabled=${restored?.codes?.join(',') ?? 'n/a'}`
  );
}

process.exit(failed > 0 ? 1 : 0);
