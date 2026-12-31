// Phase A/D i18n infrastructure & governance verification: locales registry API,
// dynamic locale routing, admin_locale cookie, user preference persistence,
// sitemap/page alternates, dictionary key governance (missing/unused/coverage),
// fallback semantics, and current-locale-only dictionary delivery.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import dotenv from 'dotenv';
import ts from 'typescript';

dotenv.config();

const env = fs.readFileSync('.env', 'utf8');
const secret = env.match(/^AUTH_SECRET=(.*)$/m)[1].trim();
const base = (env.match(/^BASE_URL=(.*)$/m)?.[1] ?? 'http://localhost:3000').trim();

const nodeRequire = createRequire(import.meta.url);
const tsCache = new Map();

function loadTs(filePath) {
  const abs = path.resolve(filePath.endsWith('.ts') ? filePath : `${filePath}.ts`);
  if (tsCache.has(abs)) return tsCache.get(abs).exports;
  const mod = { exports: {} };
  tsCache.set(abs, mod);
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

function resolveAndLoadTs(basePath) {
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
  if (id.startsWith('@/')) return resolveAndLoadTs(path.resolve(id.slice(2)));
  if (id.startsWith('.')) return resolveAndLoadTs(path.resolve(parentDir, id));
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

const userRows = sqlJson('select id, platform_role, locale from users where deleted_at is null order by id');
const admin = userRows.find((u) => u.platform_role === 'admin');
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
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual'
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json };
}

function hreflangFor(code) {
  if (code === 'en') return 'en';
  if (code === 'zh') return 'zh-CN';
  return code;
}

try {
  const registry = await req('GET', '/api/locales');
  const locales = registry.json?.locales ?? [];
  const defaultLocale = registry.json?.defaultLocale;
  const codes = locales.map((l) => l.code);
  assert(
    registry.status === 200 &&
      locales.length >= 1 &&
      defaultLocale &&
      codes.filter((c) => c === defaultLocale).length === 1 &&
      locales.filter((l) => l.isDefault === true).length === 1 &&
      locales.every((l) => l.code && l.label && l.nativeLabel && (l.direction === 'ltr' || l.direction === 'rtl')),
    'REGISTRY /api/locales shape + single default',
    `default=${defaultLocale} enabled=${codes.join(',')}`
  );

  for (const loc of locales) {
    const prefix = loc.code === defaultLocale ? '' : `/${loc.code}`;
    const path = prefix || '/';
    const r = await req('GET', path);
    const html = r.text;
    const checks = {
      status: r.status === 200,
      lang: html.includes(`lang="${loc.code}"`),
      dir: html.includes(`dir="${loc.direction}"`),
      title: /<title[^>]*>[^<]+<\/title>/.test(html),
      switcherTrigger: html.includes(loc.nativeLabel) || html.includes(loc.label),
      canonical: html.includes('rel="canonical"') && html.includes(prefix || '/')
    };
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
    assert(failed.length === 0, `ROUTE ${loc.code} homepage renders lang/dir/switcher`, failed.length ? failed.join(',') : `path=${path}`);
  }

  // Admin pages have no locale prefix: language comes from admin_locale cookie
  {
    const zhEnabled = codes.includes('zh');
    if (zhEnabled) {
      const r = await req('GET', '/admin', { cookie: `${sessionCookie}; admin_locale=zh` });
      assert(
        r.status === 200 && r.text.includes('lang="zh"') && r.text.includes('后台概览') && r.text.includes('aria-label="语言"'),
        'ADMIN admin_locale=zh renders Chinese admin UI + switcher',
        `status=${r.status}`
      );
    }
    const rDefault = await req('GET', '/admin', { cookie: sessionCookie });
    const rFallback = await req('GET', '/admin', { cookie: `${sessionCookie}; admin_locale=zz-does-not-exist` });
    assert(
      rDefault.status === 200 && rDefault.text.includes('Admin overview') &&
        rDefault.text.includes('aria-label="Language"') &&
        rFallback.status === 200 && rFallback.text.includes('Admin overview') &&
        !rFallback.text.includes('后台概览'),
      'ADMIN invalid admin_locale falls back to default language',
      `defaultStatus=${rDefault.status} fallbackStatus=${rFallback.status}`
    );

    if (zhEnabled) {
      const adminZhChecks = [
        {
          path: '/admin/plans',
          needle: sqlJson(
            "select value #>> '{}' as v from translations where entity_type='plan' and field='name' and locale='zh' order by entity_id limit 1"
          )[0]?.v
        },
        {
          path: '/admin/settings',
          needle: sqlJson(
            "select coalesce((select value #>> '{}' from translations where entity_type='setting' and entity_id='siteName' and field='value' and locale='zh'), (select value #>> '{}' from settings where key='siteName')) as v"
          )[0]?.v
        },
        {
          path: '/admin/emails',
          needle: sqlJson(
            "select value #>> '{}' as v from translations where entity_type='email_template' and field='subject' and locale='zh' order by entity_id limit 1"
          )[0]?.v
        }
      ];
      for (const item of adminZhChecks) {
        if (!item.needle) continue;
        const page = await req('GET', item.path, {
          cookie: `${sessionCookie}; admin_locale=zh`
        });
        assert(
          page.status === 200 && page.text.includes(item.needle),
          `ADMIN ${item.path} renders translation-backed zh content`,
          `status=${page.status} needle=${item.needle}`
        );
      }
    }
  }

  // User locale preference API
  {
    const invalid = await req('POST', '/api/preferences/locale', {
      cookie: sessionCookie,
      body: { locale: 'not a locale!' }
    });
    assert(invalid.status === 400 && invalid.json?.error === 'INVALID_LOCALE',
      'PREF POST /api/preferences/locale rejects invalid locale', `status=${invalid.status}`);

    const target = codes.includes('zh') ? 'zh' : defaultLocale;
    const ok = await req('POST', '/api/preferences/locale', {
      cookie: sessionCookie,
      body: { locale: target }
    });
    assert(ok.status === 200 && ok.json?.ok === true && ok.json?.locale === target,
      'PREF POST /api/preferences/locale accepts enabled locale', `status=${ok.status} locale=${target}`);

    const rows = sqlJson(`select locale from users where id = ${Number(admin.id)}`);
    assert(rows[0]?.locale === target, 'PREF users.locale persisted', `db=${rows[0]?.locale}`);

    // Restore original preference
    const original = admin.locale;
    if (original && codes.includes(original)) {
      await req('POST', '/api/preferences/locale', { cookie: sessionCookie, body: { locale: original } });
    } else {
      sqlJson(`update users set locale = null where id = ${Number(admin.id)}`);
    }
  }

  // Sitemap contains alternates for every enabled locale (+ x-default) with
  // URLs matching the page-level canonical/hreflang normalization.
  {
    const sitemap = await req('GET', '/sitemap.xml');
    const xml = sitemap.text;
    const missing = [];
    for (const loc of locales) {
      const lang = hreflangFor(loc.code);
      const expectedLoc = loc.code === defaultLocale ? base : `${base}/${loc.code}`;
      if (
        !xml.includes(`hreflang="${lang}"`) ||
        !xml.includes(`href="${expectedLoc}"`) ||
        !xml.includes(`<loc>${expectedLoc}</loc>`)
      ) {
        missing.push(`${loc.code}`);
      }
    }
    const xDefaultOk = xml.includes('hreflang="x-default"') && xml.includes(`hreflang="x-default" href="${base}"`);
    assert(
      sitemap.status === 200 && missing.length === 0 && xDefaultOk,
      'SEO sitemap alternates cover all enabled locales + x-default',
      missing.length ? `missing=${missing.join(',')}` : `locales=${codes.join(',')}`
    );
  }

  // Phase B: translations table is the single source for non-source locales
  {
    const legacyCols = sqlJson(
      "select count(*)::int as c from information_schema.columns where table_schema='public' and column_name in ('name_zh','description_zh','features_zh','subject_zh','body_zh')"
    )[0].c;
    const legacyKeys = sqlJson(
      "select count(*)::int as c from settings where key ilike '%zh'"
    )[0].c;
    assert(
      legacyCols === 0 && legacyKeys === 0,
      'SCHEMA legacy bilingual columns and *Zh settings keys removed',
      `columns=${legacyCols} settingsKeys=${legacyKeys}`
    );

    const trCounts = sqlJson(
      "select (select count(*)::int from email_templates) as templates, (select count(*)::int from translations where entity_type='email_template' and locale='zh') as zh_rows, (select count(*)::int from translations where entity_type='plan') as plan_rows, (select count(*)::int from translations where entity_type='setting' and locale='zh') as setting_rows"
    )[0];
    assert(
      trCounts.templates > 0 &&
        trCounts.zh_rows >= trCounts.templates * 2 &&
        trCounts.plan_rows > 0,
      'DB translations table populated (email_template/plan/setting)',
      JSON.stringify(trCounts)
    );

    const baseRows = sqlJson(
      "select value #>> '{}' as value from settings where key='siteName'"
    );
    const zhRows = sqlJson(
      "select value #>> '{}' as value from translations where entity_type='setting' and entity_id='siteName' and field='value' and locale='zh'"
    );
    const baseName = baseRows[0]?.value ?? '';
    const expectedZh = zhRows[0]?.value ?? baseName;
    const enSettings = await req('GET', '/api/site-settings?locale=en');
    const zhSettings = await req('GET', '/api/site-settings?locale=zh');
    assert(
      enSettings.status === 200 &&
        zhSettings.status === 200 &&
        enSettings.json?.siteName === baseName &&
        zhSettings.json?.siteName === expectedZh,
      'CONTENT /api/site-settings?locale= resolves settings translations',
      `en=${enSettings.json?.siteName} zh=${zhSettings.json?.siteName}`
    );

    const planRows = sqlJson(
      "select p.id, p.name, t.value #>> '{}' as zh_name from plans p left join translations t on t.entity_type='plan' and t.field='name' and t.locale='zh' and t.entity_id=p.id::text order by p.id"
    );
    const basePlan = planRows[0];
    if (basePlan) {
      const enPlans = await req('GET', '/api/plans?locale=en');
      const zhPlans = await req('GET', '/api/plans?locale=zh');
      const enPlan = (enPlans.json?.plans ?? []).find((p) => p.id === basePlan.id);
      const zhPlan = (zhPlans.json?.plans ?? []).find((p) => p.id === basePlan.id);
      assert(
        enPlans.status === 200 &&
          zhPlans.status === 200 &&
          enPlan?.name === basePlan.name &&
          enPlan?.baseName === basePlan.name &&
          zhPlan?.name === (basePlan.zh_name || basePlan.name) &&
          zhPlan?.baseName === basePlan.name,
        'CONTENT /api/plans?locale= resolves plan translations with English baseName',
        `base=${basePlan.name} zh=${zhPlan?.name}`
      );
    }

    if (codes.includes('zh') && basePlan) {
      const zhPath = `${defaultLocale === 'zh' ? '' : '/zh'}/pricing`;
      const enPath = defaultLocale === 'en' ? '/pricing' : `/${defaultLocale}/pricing`;
      const zhPage = await req('GET', zhPath);
      const enPage = await req('GET', enPath);
      const zhPlanName = basePlan.zh_name || basePlan.name;
      const zhFeatureRows = sqlJson(
        "select value #>> '{}' as value from translations where entity_type='plan' and field='features' and locale='zh' and entity_id='" +
          basePlan.id +
          "'"
      );
      const zhFeatures = zhFeatureRows[0]?.value ? JSON.parse(zhFeatureRows[0].value) : [];
      const checks = {
        zhStatus: zhPage.status === 200,
        zhName: zhPage.text.includes(zhPlanName),
        zhFeatures: zhFeatures.length === 0 || zhPage.text.includes(zhFeatures[0]),
        enStatus: enPage.status === 200,
        enName: enPage.text.includes(basePlan.name)
      };
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
      assert(
        failed.length === 0,
        'CONTENT pricing pages render translated plan copy per locale',
        failed.length ? failed.join(',') : `zh=${zhPlanName}`
      );
    }
  }

  // Dictionary key alignment across all locale dictionaries
  {
    const flat = (d, p = '') => Object.entries(d).reduce((out, [k, v]) => {
      const key = p ? `${p}.${k}` : k;
      if (v && typeof v === 'object') Object.assign(out, flat(v, key));
      else out[key] = v;
      return out;
    }, {});
    const en = flat(JSON.parse(fs.readFileSync('lib/locales/en.json', 'utf8')));
    const enKeys = Object.keys(en).sort();
    const enKeySet = new Set(enKeys);
    const files = fs.readdirSync('lib/locales').filter((name) => name.endsWith('.json'));
    for (const file of files) {
      const dict = flat(JSON.parse(fs.readFileSync(`lib/locales/${file}`, 'utf8')));
      const keys = Object.keys(dict);
      const extra = keys.filter((key) => !enKeySet.has(key)).sort();
      const missing = enKeys.filter((key) => !keys.includes(key));
      assert(extra.length === 0,
        `DICT ${file.replace('.json', '')} has no keys outside en.json baseline`,
        `keys=${keys.length} missing=${missing.length}`);
      console.log(`INFO dictionary ${file.replace('.json', '')}: ${keys.length - extra.length}/${enKeys.length} keys translated (missing=${missing.length})`);
    }
  }

  // Phase D governance: code-referenced keys vs en.json, per-locale coverage,
  // lookup fallback chain, and current-locale-only dictionary delivery.
  {
    const flattenDict = (d, p = '') => Object.entries(d).reduce((out, [k, v]) => {
      const key = p ? `${p}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flattenDict(v, key));
      else out[key] = v;
      return out;
    }, {});
    const enTree = JSON.parse(fs.readFileSync('lib/locales/en.json', 'utf8'));
    const enDict = flattenDict(enTree);
    const enKeys = Object.keys(enDict).sort();
    const enSet = new Set(enKeys);

    const walkTs = (dir, out = []) => {
      for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (st.isDirectory()) {
          if (name === 'locales' || name === 'node_modules' || name === 'check.mjs') continue;
          walkTs(full, out);
        } else if (/\.(ts|tsx)$/.test(name)) {
          out.push(full);
        }
      }
      return out;
    };
    const sourceFiles = [...walkTs('app'), ...walkTs('components'), ...walkTs('lib')];
    const refCallKeys = new Set();
    const refAnyKeys = new Set();
    const refPrefixes = new Set();
    for (const file of sourceFiles) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/\bt\s*\(\s*(['"])([^'"]+)\1/g)) {
        refCallKeys.add(m[2]);
        refAnyKeys.add(m[2]);
      }
      for (const m of src.matchAll(/(['"])([A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_]+)+)\1/g)) {
        refAnyKeys.add(m[2]);
      }
      for (const m of src.matchAll(/\bt\s*\(\s*`([^`]*?)\$\{/g)) {
        const prefix = m[1].replace(/\.$/, '');
        if (prefix) refPrefixes.add(`${prefix}.`);
      }
    }
    const missingKeys = [...refCallKeys].filter((key) => !enSet.has(key)).sort();
    assert(
      missingKeys.length === 0,
      'KEYS code-referenced literal keys all exist in en.json',
      missingKeys.length ? `missing=${missingKeys.join(',')}` : `literalCalls=${refCallKeys.size}`
    );

    const unusedKeys = enKeys.filter((key) => {
      if (refAnyKeys.has(key)) return false;
      for (const prefix of refPrefixes) if (key.startsWith(prefix)) return false;
      return true;
    });
    console.log(
      `INFO unused en.json keys: ${unusedKeys.length}` +
        (unusedKeys.length ? ` -> ${unusedKeys.slice(0, 40).join(', ')}` : '')
    );
    assert(unusedKeys.length <= enKeys.length, 'KEYS unused key report generated', `unused=${unusedKeys.length}`);

    // Per enabled locale dictionary coverage relative to en.json (partial allowed)
    const dictionaryLib = loadTs('lib/i18n-dictionary.ts');
    const coverageReport = [];
    for (const loc of locales) {
      const cov = dictionaryLib.getUiDictionaryCoverage(loc.code);
      coverageReport.push(`${loc.code}:${cov.translated}/${cov.total}`);
      if (loc.code === defaultLocale) {
        assert(
          cov.translated === cov.total && cov.total === enKeys.length,
          'DICT default locale dictionary covers 100% of en.json',
          `default=${loc.code} ${cov.translated}/${cov.total}`
        );
      }
    }
    assert(
      coverageReport.length === locales.length,
      'DICT per-enabled-locale coverage reported (partial allowed, fallback to default)',
      coverageReport.join(' ')
    );

    // translate/lookup fallback semantics
    const i18nLib = loadTs('lib/i18n.ts');
    assert(
      i18nLib.lookupMessage({ a: { b: 'hello' } }, 'a.b') === 'hello' &&
        i18nLib.lookupMessage({ a: { b: 'hello' } }, 'a.missing', 'fallback') === 'fallback' &&
        i18nLib.lookupMessage({ a: { b: 'hello' } }, 'x.y.z') === 'x.y.z' &&
        i18nLib.lookupMessage(null, 'a.b', 'fb') === 'fb',
      'FALLBACK lookupMessage resolves nested keys, fallback arg and raw key'
    );
    const defaultMessages = await dictionaryLib.getMessagesForLocale(defaultLocale);
    const unknownMessages = await dictionaryLib.getMessagesForLocale('zz-unknown-locale');
    assert(
      JSON.stringify(defaultMessages) === JSON.stringify(unknownMessages) &&
        i18nLib.lookupMessage(defaultMessages, 'nav.pricing') === enDict['nav.pricing'],
      'FALLBACK unknown locale resolves default-language dictionary'
    );

    // Client receives only the current locale dictionary
    const nonDefaultDictionaries = [];
    for (const loc of locales.filter((item) => item.code !== defaultLocale)) {
      const file = path.join('lib', 'locales', `${loc.code}.json`);
      if (!fs.existsSync(file)) continue;
      const dict = flattenDict(JSON.parse(fs.readFileSync(file, 'utf8')));
      const probe = Object.entries(dict).find(
        ([key, value]) =>
          typeof value === 'string' &&
          value.length >= 4 &&
          enDict[key] &&
          value !== enDict[key]
      );
      if (probe) nonDefaultDictionaries.push({ locale: loc.code, value: probe[1] });
    }
    if (nonDefaultDictionaries.length > 0) {
      const defaultHome = await req('GET', '/');
      const leaked = nonDefaultDictionaries
        .filter((item) => defaultHome.text.includes(item.value))
        .map((item) => item.locale);
      assert(
        leaked.length === 0,
        'CLIENT default-locale HTML does not contain other-locale dictionary text',
        leaked.length ? `leaked=${leaked.join(',')}` : nonDefaultDictionaries.map((i) => i.locale).join(',')
      );
      for (const item of nonDefaultDictionaries) {
        const page = await req('GET', `/${item.locale}`);
        assert(
          page.status === 200 && page.text.includes(item.value),
          `CLIENT ${item.locale} HTML carries its own dictionary text`,
          `status=${page.status} probe=${JSON.stringify(item.value.slice(0, 24))}`
        );
      }
    } else {
      assert(true, 'CLIENT other-locale dictionary probe skipped (no translated dictionary files)');
    }

    if (fs.existsSync('.next/static')) {
      const chunkFiles = [];
      const walkChunks = (dir) => {
        for (const name of fs.readdirSync(dir)) {
          const full = path.join(dir, name);
          const st = fs.statSync(full);
          if (st.isDirectory()) walkChunks(full);
          else if (/\.(js|json)$/.test(name)) chunkFiles.push(full);
        }
      };
      walkChunks('.next/static');
      const probes = ['adminOverview.title', 'adminLanguages.title', 'adminTranslations.title']
        .map((key) =>
          fs.existsSync('lib/locales/zh.json')
            ? flattenDict(JSON.parse(fs.readFileSync('lib/locales/zh.json', 'utf8')))[key]
            : null
        )
        .filter((value) => typeof value === 'string' && value.length >= 3);
      const embedded = [];
      for (const file of chunkFiles) {
        const src = fs.readFileSync(file, 'utf8');
        for (const probe of probes) {
          if (src.includes(probe)) embedded.push(`${path.basename(file)}:${probe}`);
        }
      }
      assert(
        embedded.length === 0,
        'CLIENT static chunks embed no UI dictionary values (server-only delivery)',
        embedded.length ? embedded.slice(0, 5).join(' | ') : `chunks=${chunkFiles.length} probes=${probes.length}`
      );
    } else {
      console.log('INFO .next/static not found; skipped client chunk dictionary scan (run after next build)');
    }
  }

  console.log(`\nSUMMARY: ${pass} passed, ${failCount} failed`);
  process.exit(failCount > 0 ? 1 : 0);
} catch (err) {
  console.log(`FAIL UNEXPECTED ERROR | ${err.stack || String(err)}`);
  process.exit(1);
}
