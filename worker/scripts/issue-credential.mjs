// Provision/revoke/list worker service credentials.
// This CLI is run on the web/control-plane host: it needs POSTGRES_URL (from the
// website root .env) but writes the issued token to the worker's own config file
// (`worker/.env`) when --write-env is used, never to the website .env.
// Usage:
//   node worker/scripts/issue-credential.mjs --name local-worker --write-env
//   node worker/scripts/issue-credential.mjs --list
//   node worker/scripts/issue-credential.mjs --revoke-id 3
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import postgres from 'postgres';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const ALL_SCOPES = [
  'worker:register',
  'worker:heartbeat',
  'worker:jobs',
  'worker:results',
  'worker:failures',
  'worker:health'
];

function parseArgs(argv) {
  const args = { name: 'local-worker', scopes: '', writeEnv: false, list: false, revokeId: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--name') args.name = argv[++i] ?? args.name;
    else if (arg === '--scopes') args.scopes = argv[++i] ?? '';
    else if (arg === '--write-env') args.writeEnv = true;
    else if (arg === '--list') args.list = true;
    else if (arg === '--revoke-id') args.revokeId = Number(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function writeWorkerEnvKey(key, value) {
  const envPath = path.resolve(process.cwd(), 'worker', '.env');
  fs.mkdirSync(path.dirname(envPath), { recursive: true });
  let content = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const line = `${key}=${value}`;
  const pattern = new RegExp(`^${key}=.*$`, 'm');
  if (pattern.test(content)) {
    content = content.replace(pattern, line);
  } else {
    if (content.length > 0 && !content.endsWith('\n')) content += '\n';
    content += `${line}\n`;
  }
  fs.writeFileSync(envPath, content, 'utf8');
}

const args = parseArgs(process.argv.slice(2));
if (!process.env.POSTGRES_URL) {
  console.error('POSTGRES_URL is not set (check .env)');
  process.exit(1);
}

const sql = postgres(process.env.POSTGRES_URL, { max: 1 });
try {
  if (args.list) {
    const rows = await sql`
      select id, name, key_prefix, scopes, created_at, last_used_at, rotated_at, revoked_at, expires_at
      from worker_credentials order by id`;
    console.log(JSON.stringify(rows, null, 2));
  } else if (Number.isInteger(args.revokeId) && args.revokeId > 0) {
    const [row] = await sql`
      update worker_credentials
      set revoked_at = coalesce(revoked_at, now())
      where id = ${args.revokeId}
      returning id, name, key_prefix, revoked_at`;
    if (!row) {
      console.error(`Credential #${args.revokeId} not found`);
      process.exitCode = 1;
    } else {
      console.log(`credential revoked id=${row.id} name=${row.name} prefix=${row.key_prefix}`);
    }
  } else {
    if (!args.name || args.name.length > 120) {
      throw new Error('--name must be 1..120 characters');
    }
    const scopes = args.scopes
      ? args.scopes.split(',').map((s) => s.trim()).filter(Boolean)
      : ALL_SCOPES;
    for (const scope of scopes) {
      if (!ALL_SCOPES.includes(scope)) throw new Error(`Unknown scope: ${scope}`);
    }
    const token = `wk_${crypto.randomBytes(24).toString('hex')}`;
    const keyPrefix = token.slice(0, 10);
    const keyHash = crypto.createHash('sha256').update(token, 'utf8').digest('hex');
    const [row] = await sql`
      insert into worker_credentials (name, key_prefix, key_hash, scopes)
      values (${args.name}, ${keyPrefix}, ${keyHash}, ${JSON.stringify(scopes)}::jsonb)
      on conflict (key_hash) do update set
        name = excluded.name,
        scopes = excluded.scopes,
        revoked_at = null,
        rotated_at = null,
        expires_at = null
      returning id, name, key_prefix, scopes`;
    if (args.writeEnv) {
      writeWorkerEnvKey('WORKER_API_KEY', token);
      console.log(
        `credential id=${row.id} name=${row.name} prefix=${row.key_prefix} scopes=${scopes.join(',')} env_written=worker/.env:WORKER_API_KEY`
      );
    } else {
      console.log(`credential id=${row.id} name=${row.name} prefix=${row.key_prefix}`);
      console.log('raw token (store securely; shown once):');
      console.log(token);
    }
  }
} finally {
  await sql.end();
}
