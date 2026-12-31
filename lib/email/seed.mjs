import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import dotenv from 'dotenv';
import postgres from 'postgres';
import ts from 'typescript';

dotenv.config();

if (!process.env.POSTGRES_URL) {
  throw new Error('POSTGRES_URL environment variable is not set');
}

// Load the single source of truth for default templates without needing tsx.
const source = fs.readFileSync(path.resolve('lib/email/templates.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022
  }
});
const exportsObj = {};
new Function('exports', 'require', 'module', outputText)(
  exportsObj,
  createRequire(import.meta.url),
  { exports: exportsObj }
);
const defaults = exportsObj.EMAIL_TEMPLATE_DEFAULTS;
if (!Array.isArray(defaults) || defaults.length === 0) {
  throw new Error('No default email templates found');
}

const sql = postgres(process.env.POSTGRES_URL, { max: 1 });
try {
  for (const item of defaults) {
    await sql`
      INSERT INTO email_templates
        (code, name, description, subject_en, body_en, subject_zh, body_zh, enabled)
      VALUES
        (${item.code}, ${item.name}, ${item.description}, ${item.subjectEn}, ${item.bodyEn}, ${item.subjectZh}, ${item.bodyZh}, true)
      ON CONFLICT (code) DO NOTHING
    `;
  }
  const rows = await sql`SELECT code, enabled FROM email_templates ORDER BY id`;
  console.log(`Seeded ${defaults.length} default templates; DB now has ${rows.length}:`);
  for (const row of rows) console.log(`  - ${row.code} (enabled=${row.enabled})`);
} finally {
  await sql.end();
}
