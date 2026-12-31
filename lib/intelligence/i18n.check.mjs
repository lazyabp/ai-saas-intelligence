// Phase A i18n infrastructure verification: locales registry API, dynamic
// locale routing, admin_locale cookie, user preference persistence, sitemap
// alternates, and dictionary key alignment.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const env = fs.readFileSync('.env', 'utf8');
const secret = env.match(/^AUTH_SECRET=(.*)$/m)[1].trim();
const base = (env.match(/^BASE_URL=(.*)$/m)?.[1] ?? 'http://localhost:3000').trim();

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

  // Sitemap contains alternates for every enabled locale
  {
    const sitemap = await req('GET', '/sitemap.xml');
    const xml = sitemap.text;
    const missing = [];
    for (const loc of locales) {
      const prefix = loc.code === defaultLocale ? '' : `/${loc.code}`;
      const lang = hreflangFor(loc.code);
      if (!xml.includes(`hreflang="${lang}"`) || !xml.includes(`${base}${prefix}/`)) {
        missing.push(`${loc.code}`);
      }
    }
    assert(
      sitemap.status === 200 && missing.length === 0 && xml.includes('hreflang="x-default"'),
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
    const enKeys = JSON.stringify(Object.keys(en).sort());
    const files = fs.readdirSync('lib/locales').filter((name) => name.endsWith('.json'));
    for (const file of files) {
      const dict = flat(JSON.parse(fs.readFileSync(`lib/locales/${file}`, 'utf8')));
      assert(JSON.stringify(Object.keys(dict).sort()) === enKeys,
        `DICT ${file.replace('.json', '')} keys match en.json`, `keys=${Object.keys(dict).length}`);
    }
  }

  console.log(`\nSUMMARY: ${pass} passed, ${failCount} failed`);
  process.exit(failCount > 0 ? 1 : 0);
} catch (err) {
  console.log(`FAIL UNEXPECTED ERROR | ${err.stack || String(err)}`);
  process.exit(1);
}
