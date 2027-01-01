import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import dotenv from 'dotenv';
import ts from 'typescript';

dotenv.config();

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

function resolveAndLoad(base) {
  if (fs.existsSync(base) && fs.statSync(base).isFile()) {
    return base.endsWith('.json')
      ? JSON.parse(fs.readFileSync(base, 'utf8'))
      : loadTs(base);
  }
  if (fs.existsSync(`${base}.ts`)) return loadTs(`${base}.ts`);
  if (fs.existsSync(`${base}.json`)) {
    return JSON.parse(fs.readFileSync(`${base}.json`, 'utf8'));
  }
  throw new Error(`Cannot resolve module: ${base}`);
}

function customRequire(id, parentDir = process.cwd()) {
  if (id === 'server-only') return {};
  if (id.startsWith('@/')) return resolveAndLoad(path.resolve(id.slice(2)));
  if (id.startsWith('.')) return resolveAndLoad(path.resolve(parentDir, id));
  return nodeRequire(id);
}

const templates = loadTs('lib/email/templates.ts');
const service = loadTs('lib/email/service.ts');
const resend = loadTs('lib/email/resend.ts');

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

console.log('E1 Resend configuration');
check('isResendConfigured()', resend.isResendConfigured());
check('from email uses configured domain', resend.getResendFrom() === 'noreply@updates.emojiai.cn', resend.getResendFrom());

console.log('E2 Template rendering');
check('escapeHtml escapes script angle brackets', templates.escapeHtml('<script>').includes('&lt;script&gt;'));
check('renderTemplateText replaces variables', templates.renderTemplateText('Hi {{userName}}', { userName: 'Ada' }) === 'Hi Ada');
check('renderTemplateText escapes variable values', templates.renderTemplateText('{{x}}', { x: '<b>' }) === '&lt;b&gt;');
check('wrapEmailHtml contains language tag', templates.wrapEmailHtml('<p>ok</p>', 'API Intelligence', 'zh').includes('lang="zh"'));

console.log('E3 Default templates in database');
await service.seedEmailTemplates();
const rows = await service.listEmailTemplatesWithTranslations();
check('10 default templates seeded', rows.length === 10, `got ${rows.length}`);
check('all templates have EN/ZH subject and body (translations table)', rows.every((r) => r.subjectEn && r.bodyEn && r.subjectZh && r.bodyZh));
check('all codes match defaults', rows.every((r) => templates.EMAIL_TEMPLATE_BY_CODE.has(r.code)));

console.log('E4 Disabled template skips send');
const welcome = rows.find((r) => r.code === 'welcome');
const welcomeTranslations = { zh: { subject: welcome.subjectZh, body: welcome.bodyZh } };
await service.updateEmailTemplate(welcome.id, { ...welcome, translations: welcomeTranslations, enabled: false });
const skipped = await service.sendTemplateEmail({ code: 'welcome', to: 'test@test.com', locale: 'en', allowDuplicate: true });
check('disabled template status is skipped', skipped.status === 'skipped', JSON.stringify(skipped));
await service.updateEmailTemplate(welcome.id, { ...welcome, translations: welcomeTranslations, enabled: true });

console.log('E5 Real Resend delivery (zh welcome to test@test.com)');
const sent = await service.sendTemplateEmail({
  code: 'welcome',
  to: 'test@test.com',
  locale: 'zh',
  allowDuplicate: true,
  variables: { userName: 'QA' }
});
check('Resend returned provider id', sent.ok && sent.status === 'sent' && Boolean(sent.providerId), JSON.stringify(sent));

console.log('E6 Duplicate suppression');
const dup = await service.sendTemplateEmail({ code: 'welcome', to: 'test@test.com', locale: 'zh' });
check('identical send within 60s is skipped', dup.status === 'skipped' && dup.error === 'Duplicate suppressed', JSON.stringify(dup));

console.log('E7 notifyUser / notifyTeamOwners safety');
const missing = await service.notifyUser(99999999, 'welcome');
check('notifyUser skips missing user', missing.status === 'skipped', JSON.stringify(missing));
await service.notifyTeamOwners(99999999, 'welcome');
check('notifyTeamOwners does not throw for missing team', true);

console.log('E8 Email logs');
const logPage = await service.listEmailLogs(1, 20);
check('logs contain sent record', logPage.rows.some((r) => r.status === 'sent' && r.templateCode === 'welcome'));
check('logs contain skipped record', logPage.rows.some((r) => r.status === 'skipped'));

console.log('E9 Business event wiring');
const loginActions = fs.readFileSync('app/(login)/actions.ts', 'utf8');
const oauth = fs.readFileSync('lib/auth/oauth.ts', 'utf8');
const stripe = fs.readFileSync('lib/payments/stripe.ts', 'utf8');
for (const code of ['welcome', 'team_invitation', 'password_changed', 'account_updated', 'account_deleted', 'team_member_removed']) {
  check(`login actions notify ${code}`, loginActions.includes(`'${code}'`));
}
check('OAuth registration notifies welcome', oauth.includes("'welcome'"));
for (const code of ['subscription_activated', 'subscription_canceled', 'subscription_past_due']) {
  check(`Stripe notifies ${code}`, stripe.includes(`'${code}'`));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
