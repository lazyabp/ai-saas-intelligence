// UI workbench integration verification: public pages across every enabled
// locale, DB-driven data, scoped CSS, i18n alignment, member/admin isolation,
// and /api/user privacy.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const env = fs.readFileSync('.env', 'utf8');
const secret = env.match(/^AUTH_SECRET=(.*)$/m)[1].trim();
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
async function req(method, path, { useCookie = false } = {}) {
  const headers = useCookie ? { cookie } : {};
  const res = await fetch(`${base}${path}`, { method, headers, redirect: 'manual' });
  return { status: res.status, text: await res.text() };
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

function hreflangFor(code) {
  if (code === 'en') return 'en';
  if (code === 'zh') return 'zh-CN';
  return code;
}

function localizedPathFor(path, locale, defaultLocale) {
  if (locale === defaultLocale) return path;
  return path === '/' ? `/${locale}` : `/${locale}${path}`;
}

function absoluteUrlFor(path, locale, defaultLocale) {
  const localized = localizedPathFor(path, locale, defaultLocale);
  return localized === '/' ? base : `${base}${localized}`;
}

function parseLinkTag(tag) {
  const attrs = {};
  for (const m of tag.matchAll(/([a-zA-Z-]+)="([^"]*)"/g)) {
    attrs[m[1].toLowerCase()] = m[2];
  }
  return attrs;
}

function headLinks(html) {
  const canonical = [];
  const alternates = {};
  for (const m of html.matchAll(/<link\b[^>]*>/g)) {
    const attrs = parseLinkTag(m[0]);
    if (attrs.rel === 'canonical' && attrs.href) canonical.push(attrs.href);
    if (attrs.rel === 'alternate' && attrs.hreflang && attrs.href) {
      alternates[attrs.hreflang] = attrs.href;
    }
  }
  return { canonical, alternates };
}

const pages = [
  { path: '/', label: 'Homepage', db: ['[SEED TEST] Provider'] },
  { path: '/providers', label: 'Providers', db: ['[SEED TEST] Provider 01'] },
  { path: '/providers/seed-provider-01', label: 'Provider Detail', db: ['[SEED TEST] Provider 01', 'seed-model-01'] },
  { path: '/models', label: 'Models', db: ['[SEED TEST] Model 01'] },
  { path: '/models/seed-model-01', label: 'Model Detail', db: ['[SEED TEST] Model 01', 'seed-01.invalid'] },
  { path: '/compare', label: 'Compare', db: [], noSidebar: true },
  { path: '/calculator', label: 'Calculator', db: [] },
  { path: '/changes', label: 'Changes', db: ['seed-model-01', 'seed-01.invalid'] },
  { path: '/methodology', label: 'Methodology', db: [] },
  { path: '/about', label: 'About', db: [] },
  { path: '/pricing', label: 'Pricing', db: ['plan-card'] }
];

try {
  const localeRes = await fetch(`${base}/api/locales`);
  const localeJson = await localeRes.json();
  const enabledLocales = Array.isArray(localeJson.locales) ? localeJson.locales : [];
  const defaultLocale = localeJson.defaultLocale ?? 'en';
  assert(localeRes.status === 200 && enabledLocales.length >= 1 && enabledLocales.some((l) => l.code === defaultLocale),
    'LOCALE registry /api/locales returns enabled locales + default',
    `default=${defaultLocale} enabled=${enabledLocales.map((l) => l.code).join(',')}`);

  for (const localeInfo of enabledLocales) {
    const locale = localeInfo.code;
    const prefix = locale === defaultLocale ? '' : `/${locale}`;
    for (const page of pages) {
      const path = `${prefix}${page.path === '/' ? '' : page.path}` || '/';
      const canonicalPath = localizedPathFor(page.path, locale, defaultLocale);
      const canonical = canonicalPath === '/' ? base : `${base}${canonicalPath}`;
      const r = await req('GET', path);
      const html = r.text;
      const links = headLinks(html);
      const expectedAlternates = {};
      for (const item of enabledLocales) {
        expectedAlternates[hreflangFor(item.code)] = absoluteUrlFor(page.path, item.code, defaultLocale);
      }
      const defaultUrl = absoluteUrlFor(page.path, defaultLocale, defaultLocale);
      expectedAlternates['x-default'] = defaultUrl;
      const alternatesMatch = Object.entries(expectedAlternates).every(
        ([lang, href]) => links.alternates[lang] === href
      );
      const checks = {
        status: r.status === 200,
        title: /<title[^>]*>[^<]+<\/title>/.test(html),
        canonical: links.canonical.length === 1 && links.canonical[0] === canonical,
        alternates: alternatesMatch,
        lang: html.includes(`lang="${locale}"`),
        switcher: html.includes(localeInfo.nativeLabel || localeInfo.label),
        shell: html.includes('class="ui-workbench') || html.includes('ui-workbench dark'),
        topbar: html.includes('topbar') && html.includes('main-area'),
        sidebar: page.noSidebar ? !html.includes('class="sidebar"') : html.includes('sidebar'),
        footer: html.includes('app-footer'),
        noGradient: !html.includes('bg-gradient-'),
        noTemplate: !html.includes('Build Your SaaS') && !html.includes('Faster Than Ever'),
        db: page.db.every((needle) => html.includes(needle))
      };
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
      const detail = failed.length
        ? `${failed.join(',')} canonical=${links.canonical[0] ?? ''} alternates=${JSON.stringify(links.alternates)}`
        : `status=200 canonical=${canonical} hreflang=${Object.keys(expectedAlternates).join(',')}`;
      assert(failed.length === 0, `PAGE ${locale} ${page.label} (${path})`, detail);
    }
  }

  // Data visibility on DB-driven pages
  for (const path of ['/', '/providers/seed-provider-01', '/models/seed-model-01', '/changes']) {
    const r = await req('GET', path);
    const checks = {
      source: r.text.includes('seed-01.invalid/pricing') || r.text.includes('seed-'),
      verified: /Verified|已核实|verifiedAt|20\d\d-\d\d-\d\d/.test(r.text),
      conditions: /region=us-east|conditions|条件/.test(r.text),
      table: r.text.includes('table-wrap') || r.text.includes('change-list')
    };
    assert(Object.values(checks).every(Boolean), `DATA ${path} source + verified + conditions + responsive table`, JSON.stringify(checks));
  }

  // Calculator keeps interactive workload UI; compare page shows the tray-style matrix view only
  {
    const r = await req('GET', '/calculator');
    assert(r.status === 200 && ['calc-layout', 'pricing-fields'].every((m) => r.text.includes(m)),
      'FORM /calculator workbench workload form', `status=${r.status}`);
  }
  {
    const r = await req('GET', '/compare');
    const checks = {
      view: r.text.includes('compare-view') &&
        r.text.includes('compare-view-head') &&
        r.text.includes('compare-view-body') &&
        r.text.includes('empty-state') &&
        r.text.includes('Browse all models'),
      noLegacyForm: !r.text.includes('pricing-model-grid') &&
        !r.text.includes('pricing-workload') &&
        !r.text.includes('pricing-fields') &&
        !r.text.includes('name="monthlyRequests"') &&
        !r.text.includes('data-table'),
      noSidebar: r.text.includes('workspace no-sidebar') && !r.text.includes('class="sidebar"'),
      topbar: r.text.includes('topbar') && r.text.includes('main-area')
    };
    assert(r.status === 200 && Object.values(checks).every(Boolean),
      'COMPARE /compare renders tray-style matrix view without legacy form blocks or sidebar', JSON.stringify(checks));
  }
  {
    const r = await req('GET', '/models');
    assert(r.status === 200 && r.text.includes('compare-row-btn'),
      'COMPARE /models rows expose add-to-compare buttons', `status=${r.status}`);
  }
  {
    const r = await req('GET', '/');
    assert(r.status === 200 && r.text.includes('href="/compare"'),
      'COMPARE navbar links to /compare', `status=${r.status}`);
  }

  // Member center and admin center remain on the legacy layout; pricing uses the workbench
  for (const path of ['/dashboard', '/dashboard/general', '/dashboard/security', '/admin']) {
    const r = await req('GET', path, { useCookie: true });
    assert(r.status === 200 && !r.text.includes('class="ui-workbench'), `ISOLATION ${path} keeps legacy layout`, `status=${r.status}`);
  }
  {
    const r = await req('GET', '/pricing', { useCookie: true });
    assert(r.status === 200 && r.text.includes('class="ui-workbench') && r.text.includes('plan-card') && r.text.includes('btn-primary'),
      'PAGE /pricing subscription plans use workbench layout', `status=${r.status}`);
    assert(r.text.includes('plan-current-banner') && r.text.includes('plan-badge is-current') && r.text.includes('plan-current-btn'),
      'PAGE /pricing highlights current plan for subscribed user', `status=${r.status}`);
  }
  // Pricing page per non-default locale renders translated plan copy from translations table
  for (const localeInfo of enabledLocales.filter((l) => l.code !== defaultLocale)) {
    const planName = sqlJson(
      `select value #>> '{}' as v from translations where entity_type='plan' and field='name' and locale='${localeInfo.code}' order by entity_id limit 1`
    )[0]?.v;
    if (!planName) continue;
    const pricingPath = localizedPathFor('/pricing', localeInfo.code, defaultLocale);
    const r2 = await req('GET', pricingPath, { useCookie: true });
    assert(
      r2.status === 200 && r2.text.includes(planName),
      `PAGE ${pricingPath} translates plan copy (${localeInfo.code})`,
      `status=${r2.status} plan=${planName}`
    );
  }

  // S1 regression: no password hash in /api/user
  let r = await req('GET', '/api/user', { useCookie: true });
  const userJson = JSON.parse(r.text);
  assert(r.status === 200 && !r.text.includes('passwordHash') && !r.text.includes('oauthId') &&
    ('id' in userJson) && !('passwordHash' in userJson), 'PRIVACY /api/user returns PublicUser only');

  // Scoped CSS: no global selectors
  const css = fs.readFileSync('app/ui-workbench.css', 'utf8');
  assert(!/^\s*(:root|body|html|@theme|@apply|\*)/m.test(css) && !css.includes('@import') && !css.includes('shadcn/'),
    'CSS scoped under .ui-workbench with no global rules');
  assert(css.includes('.ui-workbench.dark'), 'CSS defines dark mode overrides');

  // Locale alignment: every dictionary file must not introduce keys outside
  // the baseline en.json (partial translations are allowed and reported)
  const flat = (d, p = '') => Object.entries(d).reduce((out, [k, v]) => {
    const key = p ? `${p}.${k}` : k;
    if (v && typeof v === 'object') Object.assign(out, flat(v, key));
    else out[key] = v;
    return out;
  }, {});
  const dictFiles = fs.readdirSync('lib/locales').filter((name) => name.endsWith('.json'));
  const en = flat(JSON.parse(fs.readFileSync('lib/locales/en.json', 'utf8')));
  const enKeys = Object.keys(en).sort();
  const enKeySet = new Set(enKeys);
  for (const file of dictFiles) {
    const dict = flat(JSON.parse(fs.readFileSync(`lib/locales/${file}`, 'utf8')));
    const keys = Object.keys(dict);
    const extra = keys.filter((key) => !enKeySet.has(key)).sort();
    const missing = enKeys.filter((key) => !keys.includes(key));
    assert(extra.length === 0,
      `I18N ${file.replace('.json', '')} keys stay within en.json baseline`,
      extra.length ? `extra=${extra.slice(0, 10).join(',')}` : `keys=${keys.length} missing=${missing.length}`);
  }

  console.log(`\nSUMMARY: ${pass} passed, ${failCount} failed`);
  process.exit(failCount > 0 ? 1 : 0);
} catch (err) {
  console.log(`FAIL UNEXPECTED ERROR | ${err.stack || String(err)}`);
  process.exit(1);
}
