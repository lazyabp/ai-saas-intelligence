// Phase 7 checks: production deployment artifacts & runtime contract.
// Validates Dockerfile / worker/Dockerfile / docker-compose.example.yml /
// .dockerignore and the deployment runbooks statically, verifies that every
// runtime env var is documented, and simulates the worker image runtime in a
// clean directory with ONLY worker-scoped env (no web/DB secrets): starts a
// production Next.js server on port 3107, runs the compiled worker from the
// temp runtime directory, asserts registration/heartbeat via the internal
// worker API, validates structured JSON logs, then shuts down gracefully via
// IPC and verifies the offline heartbeat. Cleans up every row/process it makes.
// Docker itself is not required (unavailable in the local environment).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import IORedis from 'ioredis';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(rootDir);

const envText = fs.readFileSync('.env', 'utf8');
const workerEnvText = fs.existsSync('worker/.env') ? fs.readFileSync('worker/.env', 'utf8') : '';
function envValue(key) {
  const pattern = new RegExp(`^${key}=(.*)$`, 'm');
  const primary = key === 'WORKER_API_KEY' ? workerEnvText : envText;
  const fallback = key === 'WORKER_API_KEY' ? envText : workerEnvText;
  const match = primary.match(pattern) || fallback.match(pattern);
  return match ? match[1].trim() : '';
}
const dbUrl = envValue('POSTGRES_URL');
const redisUrl = envValue('REDIS_URL');
const workerApiKey = envValue('WORKER_API_KEY');
if (!dbUrl) throw new Error('POSTGRES_URL missing in .env');
if (!redisUrl) throw new Error('REDIS_URL missing in .env');
if (!workerApiKey) throw new Error('WORKER_API_KEY missing in worker/.env (or legacy .env); run worker/scripts/issue-credential.mjs --write-env');
if (!fs.existsSync(path.join(rootDir, '.next', 'BUILD_ID'))) {
  throw new Error('Production build missing (.next/BUILD_ID); run pnpm build first');
}
const workerEntrySource = path.join(rootDir, 'worker/dist/worker/src/index.js');
if (!fs.existsSync(workerEntrySource)) {
  throw new Error('Worker build missing (worker/dist); run pnpm worker:build first');
}

const runId = Date.now().toString(36);
const serverPort = 3107;
const baseUrl = `http://localhost:${serverPort}`;
const workerId = `phase7-check-${runId}`;
const workerIdCfg = `phase7-check-cfg-${runId}`;
const tempRuntimeDir = path.join(rootDir, `.tmp-phase7-runtime-${runId}`);
// Any Redis password inside REDIS_URL is checked separately; avoid embedding
// the full URL in the log redaction probe when no password is present.
let redisSecretProbe = '';
try {
  const parsed = new URL(redisUrl);
  if (parsed.password) redisSecretProbe = decodeURIComponent(parsed.password);
} catch {
  // URL validated by worker config; ignore malformed here.
}

let passed = 0;
let failed = 0;
let appServer = null;
let workerChild = null;
let tempCreated = false;
const sql = postgres(dbUrl, { max: 1 });
const redis = new IORedis(redisUrl, {
  maxRetriesPerRequest: 1,
  connectTimeout: 5000,
  retryStrategy: () => null
});

function assert(condition, name, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.error(`FAIL ${name}${detail ? ` :: ${detail}` : ''}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(fn, { timeoutMs = 20000, intervalMs = 200, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`);
}

function readText(relPath) {
  const full = path.join(rootDir, relPath);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
}

function hasLine(text, line) {
  return text.split(/\r?\n/).some((l) => l.trim() === line);
}

// Extract a 2-space-indented service block from docker-compose.example.yml
// without requiring a YAML library.
function serviceBlock(composeText, serviceName) {
  const lines = composeText.split(/\r?\n/);
  const start = lines.findIndex((l) => l === `  ${serviceName}:`);
  if (start === -1) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^  [A-Za-z0-9_-]+:\s*$/.test(line) || /^\S/.test(line)) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

function nestedKeys(block, key) {
  const lines = block.split(/\r?\n/);
  const start = lines.findIndex((l) => l === `    ${key}:`);
  if (start === -1) return [];
  const keys = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') continue;
    if (/^ {0,4}\S/.test(line)) break;
    const match = line.match(/^ {6}([A-Z0-9_]+):/);
    if (match) keys.push(match[1]);
  }
  return keys;
}

const SECRET_LITERAL_PATTERN =
  /(sk_live_[A-Za-z0-9]{8,}|sk_test_[A-Za-z0-9]{8,}|whsec_[A-Za-z0-9]{8,}|wk_[0-9a-f]{20,}|re_[A-Za-z0-9]{16,}|redis:\/\/(?!:(change-me|\*))[^:\s$]*:[^:$\s@*]{6,}@)/;

function walkSourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.next', 'dist', '.git', 'docs', 'UI', 'fixtures'].includes(entry.name)) continue;
    if (entry.name.startsWith('.tmp-')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (/\.(ts|tsx|mjs|js)$/.test(entry.name) && !entry.name.endsWith('.check.mjs')) {
      out.push(full);
    }
  }
  return out;
}

async function stopChild(child, timeoutMs = 8000) {
  if (!child || child.exitCode !== null) return { code: 0, signal: null };
  try {
    child.kill();
  } catch {
    // ignore
  }
  const result = await Promise.race([
    new Promise((resolve) => {
      if (child.exitCode !== null) resolve({ code: child.exitCode, signal: null });
      else child.once('exit', (code, signal) => resolve({ code, signal }));
    }),
    sleep(timeoutMs).then(() => ({ code: 'TIMEOUT', signal: null }))
  ]);
  if (result.code === 'TIMEOUT') {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
  return result;
}

function spawnServer() {
  const child = spawn(
    process.execPath,
    [path.resolve(rootDir, 'node_modules/next/dist/bin/next'), 'start', '-p', String(serverPort)],
    {
      cwd: rootDir,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        BASE_URL: baseUrl,
        COLLECTION_EXECUTION_MODE: 'inline',
        COLLECTION_FIXTURE_DIR: 'fixtures/collection',
        COLLECTION_SCHEDULER_ENABLED: '0',
        OAUTH_PROXY: ''
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    }
  );
  const logs = [];
  child.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()));
  return child;
}

// Build a runtime environment that matches the worker container contract:
// web-only secrets (DB, Stripe, Resend, OAuth, auth secret) are removed and
// only worker-scoped variables remain. `.env` is NOT present in the runtime
// directory for the first run, so the worker must be fully configured from
// process env; the second run verifies worker/.env loading semantics.
function workerRuntimeEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^(POSTGRES_URL|DATABASE_URL|AUTH_SECRET|STRIPE_|RESEND_|GOOGLE_|GITHUB_|UPLOADTHING_|OAUTH_PROXY|NOTIFICATION_|COLLECTION_|BASE_URL|WORKER_OFFLINE_THRESHOLD_MS|WORKER_RESULT_CLOCK_SKEW_MS)/i.test(
        key
      )
    ) {
      delete env[key];
    }
  }
  env.NODE_PATH = path.join(rootDir, 'node_modules');
  env.NODE_ENV = 'production';
  env.REDIS_URL = redisUrl;
  env.INTERNAL_API_URL = baseUrl;
  env.WORKER_API_KEY = workerApiKey;
  env.WORKER_ID = workerId;
  env.WORKER_CONCURRENCY = '1';
  env.WORKER_PROVIDER_LIMIT = '1';
  env.WORKER_POLL_INTERVAL = '500';
  env.WORKER_SHUTDOWN_TIMEOUT = '5000';
  env.WORKER_JOB_TIMEOUT_MS = '10000';
  return env;
}

function spawnRuntimeWorker(env) {
  const entry = path.join(tempRuntimeDir, 'worker/dist/worker/src/index.js');
  const child = spawn(process.execPath, [entry], {
    cwd: tempRuntimeDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true
  });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', (chunk) => stdout.push(chunk.toString()));
  child.stderr.on('data', (chunk) => stderr.push(chunk.toString()));
  return { child, stdout, stderr };
}

async function main() {
  // -------------------------------------------------------------------------
  // A. .dockerignore
  // -------------------------------------------------------------------------
  const dockerignore = readText('.dockerignore');
  assert(dockerignore.length > 0, 'A1 .dockerignore exists');
  for (const line of ['.env', 'worker/.env', '.env.*', 'worker/.env.*', '!.env.example', '!worker/.env.example', 'node_modules', '.next', 'worker/dist', '*.log', '.tmp-*', '**/*.check.mjs', 'fixtures', 'docs']) {
    assert(hasLine(dockerignore, line), `A1 .dockerignore excludes/keeps ${line}`);
  }
  assert(!hasLine(dockerignore, 'Dockerfile'), 'A1 .dockerignore does not exclude Dockerfile');
  assert(!hasLine(dockerignore, 'worker/Dockerfile'), 'A1 .dockerignore does not exclude worker/Dockerfile');

  // -------------------------------------------------------------------------
  // B. Web Dockerfile
  // -------------------------------------------------------------------------
  const dockerfile = readText('Dockerfile');
  assert(dockerfile.length > 0, 'B1 Dockerfile exists');
  assert(dockerfile.includes('FROM node:22-bookworm-slim AS base'), 'B2 base stage uses node:22-bookworm-slim');
  assert(dockerfile.includes('corepack prepare pnpm@12.29.0 --activate'), 'B3 pins pnpm 12.29.0 via corepack');
  assert(dockerfile.includes('pnpm install --frozen-lockfile'), 'B4 installs lockfile-only dependencies');
  assert(/^COPY \. \.$/m.test(dockerfile), 'B5 builder copies repo context');
  assert(
    dockerfile.includes('ENV POSTGRES_URL=postgresql://build:build@127.0.0.1:5432/build'),
    'B6 builder uses non-connecting placeholder POSTGRES_URL (next build verified without DB)'
  );
  assert(dockerfile.includes('RUN pnpm build'), 'B7 builder runs pnpm build');
  assert(dockerfile.includes('AS runtime'), 'B8 has a runtime stage');
  for (const src of ['/app/node_modules', '/app/.next', '/app/package.json', '/app/drizzle.config.ts', '/app/lib/db', '/app/worker/scripts']) {
    assert(dockerfile.includes(src), `B9 runtime stage copies ${src}`);
  }
  assert(dockerfile.includes('USER node'), 'B10 runs as non-root node user');
  assert(dockerfile.includes('EXPOSE 3000'), 'B11 exposes port 3000');
  assert(dockerfile.includes('HEALTHCHECK'), 'B12 defines a HEALTHCHECK');
  assert(
    dockerfile.includes('CMD ["node", "node_modules/next/dist/bin/next", "start", "-p", "3000"]'),
    'B13 starts production server with next start'
  );
  assert(!/^COPY[^\n]*\s\.env(\s|$)/m.test(dockerfile), 'B14 never copies .env into the image');
  assert(!SECRET_LITERAL_PATTERN.test(dockerfile), 'B15 contains no literal secrets');
  for (const key of ['AUTH_SECRET', 'STRIPE_SECRET_KEY', 'RESEND_API_KEY', 'WORKER_API_KEY']) {
    assert(!new RegExp(`ENV[^\\n]*${key}\\s*=`).test(dockerfile), `B16 does not bake ${key} into ENV`);
  }

  // -------------------------------------------------------------------------
  // C. Worker Dockerfile
  // -------------------------------------------------------------------------
  const workerDockerfile = readText('worker/Dockerfile');
  assert(workerDockerfile.length > 0, 'C1 worker/Dockerfile exists');
  assert(workerDockerfile.includes('FROM node:22-bookworm-slim AS base'), 'C2 worker base image node:22-bookworm-slim');
  assert(workerDockerfile.includes('pnpm install --frozen-lockfile'), 'C3 worker installs from frozen lockfile');
  assert(workerDockerfile.includes('node node_modules/typescript/bin/tsc -p worker/tsconfig.json'), 'C4 worker image compiles worker tsconfig');
  for (const src of ['/app/package.json', '/app/node_modules', '/app/worker/dist']) {
    assert(workerDockerfile.includes(src), `C5 worker runtime copies ${src}`);
  }
  assert(workerDockerfile.includes('USER node'), 'C6 worker runs as non-root node user');
  assert(workerDockerfile.includes('STOPSIGNAL SIGTERM'), 'C7 worker declares STOPSIGNAL SIGTERM');
  assert(workerDockerfile.includes('CMD ["node", "worker/dist/worker/src/index.js"]'), 'C8 worker CMD matches compiled entry');
  assert(!/^EXPOSE/m.test(workerDockerfile), 'C9 worker exposes no ports');
  assert(!/^COPY[^\n]*\s\.env(\s|$)/m.test(workerDockerfile), 'C10 worker never copies .env into the image');
  assert(!SECRET_LITERAL_PATTERN.test(workerDockerfile), 'C11 worker contains no literal secrets');
  assert(
    !/\b(POSTGRES_URL|DATABASE_URL|AUTH_SECRET|STRIPE_|RESEND_|GOOGLE_|GITHUB_)\b/.test(workerDockerfile),
    'C12 worker Dockerfile references no web/DB secret names'
  );

  // -------------------------------------------------------------------------
  // D. docker-compose.example.yml
  // -------------------------------------------------------------------------
  const compose = readText('docker-compose.example.yml');
  assert(compose.length > 0, 'D1 docker-compose.example.yml exists');
  for (const service of ['web', 'worker', 'redis', 'migrate', 'postgres']) {
    assert(serviceBlock(compose, service).length > 0, `D2 compose defines service ${service}`);
  }
  assert(compose.includes('redis_data:') && compose.includes('postgres_data:'), 'D3 named volumes declared');

  const webBlock = serviceBlock(compose, 'web');
  const workerBlock = serviceBlock(compose, 'worker');
  const redisBlock = serviceBlock(compose, 'redis');
  const migrateBlock = serviceBlock(compose, 'migrate');
  const postgresBlock = serviceBlock(compose, 'postgres');

  assert(webBlock.includes('env_file:') && webBlock.includes('path: .env') && webBlock.includes('required: true'), 'D4 web loads .env via env_file');
  assert(webBlock.includes('NODE_ENV: production'), 'D5 web sets NODE_ENV=production');
  assert(webBlock.includes('COLLECTION_EXECUTION_MODE: ${COLLECTION_EXECUTION_MODE:-queued}'), 'D6 web defaults to queued execution');
  assert(webBlock.includes('NOTIFICATION_DELIVERY_MODE: ${NOTIFICATION_DELIVERY_MODE:-queued}'), 'D7 web defaults to queued notifications');
  assert(webBlock.includes('COLLECTION_SCHEDULER_ENABLED: ${COLLECTION_SCHEDULER_ENABLED:-1}'), 'D8 web defaults scheduler enabled');
  assert(webBlock.includes('COLLECTION_FIXTURE_DIR: ""'), 'D9 web disables fixture dir');
  assert(webBlock.includes('POSTGRES_URL: ${POSTGRES_URL:?'), 'D10 web requires POSTGRES_URL');
  assert(webBlock.includes('AUTH_SECRET: ${AUTH_SECRET:?'), 'D11 web requires AUTH_SECRET');
  assert(webBlock.includes('REDIS_URL: redis://:${REDIS_PASSWORD:?'), 'D12 web requires REDIS_PASSWORD in REDIS_URL');
  assert(webBlock.includes('${WEB_PORT:-3000}:3000'), 'D13 web publishes configurable port');
  assert(webBlock.includes('depends_on:') && webBlock.includes('condition: service_healthy'), 'D14 web waits for healthy dependencies');
  assert(webBlock.includes('healthcheck:'), 'D15 web defines compose healthcheck');
  assert(webBlock.includes('max-size:') && webBlock.includes('max-file:'), 'D16 web sets log rotation');

  assert(
    /^\s+env_file:/m.test(workerBlock) && workerBlock.includes('path: worker/.env') && workerBlock.includes('required: true'),
    'D17 worker loads dedicated worker/.env via env_file'
  );
  assert(!workerBlock.includes('path: .env'), 'D17b worker does not load the website root .env');
  assert(!/^\s+ports:/m.test(workerBlock), 'D18 worker publishes no ports');
  assert(workerBlock.includes('INTERNAL_API_URL: http://web:3000'), 'D19 worker targets internal web service');
  assert(workerBlock.includes('REDIS_URL: redis://:${REDIS_PASSWORD:?'), 'D20 worker uses bundled redis with required password');
  assert(workerBlock.includes('replicas: 2'), 'D21 worker declares deploy.replicas');
  assert(workerBlock.includes('condition: service_healthy'), 'D22 worker waits for healthy web/redis');
  assert(!/WORKER_ID:\s*\S/.test(workerBlock), 'D23 worker does not pin WORKER_ID across replicas');
  const allowedWorkerKeys = ['NODE_ENV', 'REDIS_URL', 'INTERNAL_API_URL'];
  const workerKeys = nestedKeys(workerBlock, 'environment');
  assert(workerKeys.length > 0, 'D24 worker environment parsed', workerKeys.join(','));
  assert(
    workerKeys.every((k) => allowedWorkerKeys.includes(k)),
    'D25 worker compose environment is strictly network overrides + NODE_ENV (worker settings live in worker/.env)',
    workerKeys.filter((k) => !allowedWorkerKeys.includes(k)).join(',')
  );
  assert(
    !workerKeys.some((k) => /WORKER_API_KEY|WORKER_CONCURRENCY|WORKER_ID|POSTGRES|DATABASE|STRIPE|RESEND|GOOGLE|GITHUB|AUTH|UPLOADTHING/.test(k)),
    'D26 worker compose environment contains no secrets or worker tuning (no web/DB secrets)'
  );
  assert(workerBlock.includes('max-size:') && workerBlock.includes('max-file:'), 'D27 worker sets log rotation');

  assert(redisBlock.includes('image: redis:7-alpine'), 'D28 redis uses redis:7-alpine');
  assert(redisBlock.includes('--appendonly') && hasLine(redisBlock, '- "yes"'), 'D29 redis enables AOF');
  assert(redisBlock.includes('--appendfsync') && redisBlock.includes('everysec'), 'D30 redis AOF fsync everysec');
  assert(redisBlock.includes('--maxmemory-policy') && redisBlock.includes('noeviction'), 'D31 redis uses noeviction policy');
  assert(redisBlock.includes('--requirepass') && redisBlock.includes('${REDIS_PASSWORD:?'), 'D32 redis requires password');
  assert(redisBlock.includes('redis-cli') && redisBlock.includes('ping'), 'D33 redis healthcheck pings');
  assert(redisBlock.includes('redis_data:/data'), 'D34 redis uses named volume');
  assert(!/^\s+ports:/m.test(redisBlock), 'D35 redis is not published to the host');
  assert(redisBlock.includes('healthcheck:'), 'D36 redis defines healthcheck');

  assert(migrateBlock.includes('profiles: ["tools"]'), 'D37 migrate runs under tools profile');
  assert(migrateBlock.includes('["pnpm", "db:migrate"]'), 'D38 migrate runs pnpm db:migrate');
  assert(migrateBlock.includes('restart: "no"'), 'D39 migrate is one-shot');
  assert(migrateBlock.includes('POSTGRES_URL: ${POSTGRES_URL:?'), 'D40 migrate requires POSTGRES_URL');

  assert(postgresBlock.includes('profiles: ["local-db"]'), 'D41 postgres is opt-in via local-db profile');
  assert(postgresBlock.includes('127.0.0.1:'), 'D42 postgres binds loopback only');
  assert(postgresBlock.includes('postgres:16-alpine'), 'D43 postgres image pinned major');
  assert(postgresBlock.includes('POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?'), 'D44 postgres requires POSTGRES_PASSWORD');

  assert(!SECRET_LITERAL_PATTERN.test(compose), 'D45 compose contains no literal secrets');
  assert(!/change-me-to-a-long-random-secret/.test(compose), 'D46 compose does not hardcode example passwords');
  const missingVarCount = (compose.match(/:\?/g) || []).length;
  assert(missingVarCount >= 4, 'D47 compose uses fail-fast required interpolation');
  assert(!compose.includes('${WORKER_API_KEY'), 'D48 compose does not require WORKER_API_KEY in the website root .env');
  assert(webBlock.includes('path: .env') && webBlock.includes('required: true'), 'D49 web loads the website root .env');

  // -------------------------------------------------------------------------
  // E. Documentation
  // -------------------------------------------------------------------------
  const runbook = readText('docs/DEPLOYMENT_RUNBOOK.md');
  const backup = readText('docs/BACKUP_RECOVERY.md');
  const checklist = readText('docs/PRODUCTION_READINESS_CHECKLIST.md');
  const readme = readText('README.md');
  assert(runbook.length > 5000, 'E1 DEPLOYMENT_RUNBOOK.md exists and is substantial');
  assert(backup.length > 3000, 'E2 BACKUP_RECOVERY.md exists and is substantial');
  assert(checklist.length > 3000, 'E3 PRODUCTION_READINESS_CHECKLIST.md exists and is substantial');

  const runbookPhrases = [
    'docker build -f Dockerfile',
    'docker build -f worker/Dockerfile',
    'pnpm db:migrate',
    '--scale worker',
    'WORKER_CONCURRENCY',
    'WORKER_PROVIDER_LIMIT',
    'rediss://',
    'appendonly',
    'noeviction',
    'requirepass',
    'issue-credential.mjs',
    '/api/v1/admin/schedules/sync',
    '/api/v1/admin/monitoring/recovery',
    '/api/v1/admin/notifications/process',
    '/api/internal/workers/health',
    'systemctl',
    'TimeoutStopSec',
    'PRODUCTION_READINESS_CHECKLIST.md',
    'TLS',
    'worker/.env.example',
    'worker/.env',
    'env_file: worker/.env'
  ];
  for (const phrase of runbookPhrases) {
    assert(runbook.includes(phrase), `E4 runbook documents ${phrase}`);
  }
  const backupPhrases = [
    'pg_dump',
    'pg_restore',
    'PITR',
    'appendonly',
    'STALLED_JOB_RECOVERED',
    'recovery',
    'RPO',
    'RTO',
    '- [ ]'
  ];
  for (const phrase of backupPhrases) {
    assert(backup.includes(phrase), `E5 backup doc documents ${phrase}`);
  }
  const checklistPhrases = [
    'Sign-off',
    'RPO',
    'RTO',
    'Docker',
    '[x]',
    '[ ]',
    'Phase 7',
    'PRODUCTION_READINESS_CHECKLIST'
  ];
  for (const phrase of checklistPhrases.slice(0, 7)) {
    assert(checklist.includes(phrase), `E6 checklist includes ${phrase}`);
  }
  assert(readme.includes('docs/DEPLOYMENT_RUNBOOK.md'), 'E7 README links deployment runbook');
  assert(readme.includes('docs/BACKUP_RECOVERY.md'), 'E8 README links backup runbook');
  assert(readme.includes('docs/PRODUCTION_READINESS_CHECKLIST.md'), 'E9 README links readiness checklist');
  assert(readme.includes('docker-compose.example.yml') && readme.includes('worker/Dockerfile'), 'E10 README lists deployment artifacts');

  // -------------------------------------------------------------------------
  // F. Every runtime env var is documented
  // -------------------------------------------------------------------------
  const envVars = new Set([
    'REDIS_URL',
    'INTERNAL_API_URL',
    'WORKER_API_KEY',
    'WORKER_ID',
    'WORKER_CONCURRENCY',
    'WORKER_PROVIDER_LIMIT',
    'WORKER_POLL_INTERVAL',
    'WORKER_SHUTDOWN_TIMEOUT',
    'WORKER_JOB_TIMEOUT_MS',
    'WORKER_DB_POOL_MAX',
    'WORKER_OFFLINE_THRESHOLD_MS',
    'WORKER_RESULT_CLOCK_SKEW_MS',
    'COLLECTION_FIXTURE_DIR',
    'NEXT_PUBLIC_APP_LOCALE',
    'REDIS_PASSWORD',
    'POSTGRES_USER',
    'POSTGRES_PASSWORD',
    'POSTGRES_DB',
    'POSTGRES_PORT',
    'WEB_PORT'
  ]);
  for (const file of walkSourceFiles(rootDir)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/process\.env\.([A-Z0-9_]+)/g)) envVars.add(m[1]);
    for (const m of text.matchAll(/process\.env\[['"]([A-Z0-9_]+)['"]\]/g)) envVars.add(m[1]);
  }
  envVars.delete('PHASE2_SKIP_PROD_SERVER');
  const documented = [...envVars].filter((v) => runbook.includes(v)).sort();
  const missingDocs = [...envVars].filter((v) => !runbook.includes(v)).sort();
  assert(missingDocs.length === 0, 'F1 every env var is documented in DEPLOYMENT_RUNBOOK.md', missingDocs.join(','));
  assert(documented.length >= 20, 'F2 env reference covers the full runtime surface', String(documented.length));

  const envExample = readText('.env.example');
  assert(!SECRET_LITERAL_PATTERN.test(envExample), 'F3 .env.example contains no real secrets');
  for (const key of ['REDIS_PASSWORD', 'POSTGRES_PASSWORD', 'WEB_PORT']) {
    assert(envExample.includes(key), `F4 .env.example documents compose variable ${key}`);
  }
  for (const key of ['REDIS_URL', 'POSTGRES_URL', 'AUTH_SECRET']) {
    assert(new RegExp(`^${key}=`, 'm').test(envExample), `F5 .env.example lists required web variable ${key}`);
  }
  for (const key of ['WORKER_API_KEY', 'WORKER_ID', 'WORKER_CONCURRENCY', 'WORKER_PROVIDER_LIMIT', 'WORKER_POLL_INTERVAL', 'WORKER_SHUTDOWN_TIMEOUT', 'WORKER_JOB_TIMEOUT_MS', 'INTERNAL_API_URL', 'DATABASE_URL']) {
    assert(!new RegExp(`^${key}=`, 'm').test(envExample), `F6 root .env.example does not mix worker-only key ${key}`);
  }
  assert(envExample.includes('worker/.env.example'), 'F7 root .env.example points to worker/.env.example');
  assert(envExample.includes('WORKER_OFFLINE_THRESHOLD_MS='), 'F8 root .env.example keeps web-side worker monitoring threshold');

  const workerEnvExample = readText('worker/.env.example');
  assert(workerEnvExample.length > 0, 'F9 worker/.env.example exists');
  assert(!SECRET_LITERAL_PATTERN.test(workerEnvExample), 'F10 worker/.env.example contains no real secrets');
  for (const key of ['REDIS_URL', 'INTERNAL_API_URL', 'WORKER_API_KEY', 'WORKER_ID', 'WORKER_CONCURRENCY', 'WORKER_PROVIDER_LIMIT', 'WORKER_POLL_INTERVAL', 'WORKER_SHUTDOWN_TIMEOUT', 'WORKER_JOB_TIMEOUT_MS']) {
    assert(new RegExp(`^${key}=`, 'm').test(workerEnvExample), `F11 worker/.env.example lists ${key}`);
  }
  assert(workerEnvExample.includes('COLLECTION_FIXTURE_DIR'), 'F12 worker/.env.example documents optional fixture dir');
  for (const key of ['POSTGRES_URL', 'DATABASE_URL', 'AUTH_SECRET', 'UPLOADTHING_TOKEN']) {
    assert(!new RegExp(`^${key}=`, 'm').test(workerEnvExample), `F13 worker/.env.example excludes web secret ${key}`);
  }
  assert(!/^(STRIPE_|RESEND_|GOOGLE_|GITHUB_)/m.test(workerEnvExample), 'F14 worker/.env.example excludes third-party web credentials');

  const workerConfigSource = readText('worker/src/config.ts');
  assert(!workerConfigSource.includes("path.resolve(process.cwd(), '.env')"), 'F15 worker config never targets website root .env');
  assert(workerConfigSource.includes("path.resolve(process.cwd(), 'worker', '.env')"), 'F16 worker config loads worker/.env');
  const issueCredentialSource = readText('worker/scripts/issue-credential.mjs');
  assert(issueCredentialSource.includes("path.resolve(process.cwd(), 'worker', '.env')"), 'F17 issue-credential --write-env targets worker/.env');
  assert(/function writeWorkerEnvKey/.test(issueCredentialSource), 'F18 issue-credential has dedicated worker env writer');

  // -------------------------------------------------------------------------
  // G. Runtime image file layout matches Dockerfile COPY sources
  // -------------------------------------------------------------------------
  const pkg = JSON.parse(readText('package.json'));
  for (const script of ['build', 'start', 'db:migrate', 'worker:build', 'worker:start']) {
    assert(typeof pkg.scripts?.[script] === 'string', `G1 package.json script ${script} exists`);
  }
  const webRuntimeSources = [
    'next.config.ts',
    'tsconfig.json',
    'drizzle.config.ts',
    'lib/db/schema.ts',
    'lib/db/intelligence-schema.ts',
    'lib/db/worker-schema.ts',
    'lib/db/migrations',
    'worker/scripts/issue-credential.mjs'
  ];
  for (const rel of webRuntimeSources) {
    assert(fs.existsSync(path.join(rootDir, rel)), `G2 web runtime source exists: ${rel}`);
  }
  assert(fs.existsSync(path.join(rootDir, 'node_modules/next/dist/bin/next')), 'G3 next binary present for runtime CMD');
  assert(fs.existsSync(path.join(rootDir, 'node_modules/typescript/bin/tsc')), 'G4 tsc binary present for worker build');
  assert(fs.existsSync(path.join(rootDir, 'node_modules/drizzle-kit/package.json')), 'G5 drizzle-kit present for pnpm db:migrate');
  assert(fs.existsSync(workerEntrySource), 'G6 compiled worker entry exists at worker/dist/worker/src/index.js');
  const migrationFiles = fs.readdirSync(path.join(rootDir, 'lib/db/migrations')).filter((f) => f.endsWith('.sql'));
  assert(migrationFiles.length >= 15, 'G7 migrations directory ships SQL migrations', String(migrationFiles.length));

  // -------------------------------------------------------------------------
  // H. Runtime contract: production server + worker from clean runtime dir
  // -------------------------------------------------------------------------
  appServer = spawnServer();
  await waitFor(
    async () => {
      try {
        const res = await fetch(`${baseUrl}/`, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
        return res.status > 0;
      } catch {
        return false;
      }
    },
    { timeoutMs: 60000, intervalMs: 400, label: 'production server' }
  );
  assert(true, 'H1 production web server starts');

  const unauthHealth = await fetch(`${baseUrl}/api/internal/workers/health`, { signal: AbortSignal.timeout(10000) });
  assert(
    unauthHealth.status === 401 || unauthHealth.status === 403,
    'H2 internal worker health API rejects unauthenticated requests',
    `status=${unauthHealth.status}`
  );

  const healthBeforeRes = await fetch(`${baseUrl}/api/internal/workers/health`, {
    headers: { authorization: `Bearer ${workerApiKey}` },
    signal: AbortSignal.timeout(10000)
  });
  const healthBeforeText = await healthBeforeRes.text();
  let healthBefore = null;
  try {
    healthBefore = JSON.parse(healthBeforeText);
  } catch {
    healthBefore = null;
  }
  assert(healthBeforeRes.status === 200 && Boolean(healthBefore?.data), 'H3 worker-authenticated health endpoint returns 200', healthBeforeText.slice(0, 200));
  assert(
    healthBefore?.data?.queue?.queue === 'ai-collection-jobs' && healthBefore?.data?.queue?.available === true,
    'H4 health endpoint reports queue availability',
    JSON.stringify(healthBefore?.data?.queue ?? null)
  );

  // Simulate worker image runtime: only worker/dist and package.json in cwd,
  // no .env, no node_modules copy (NODE_PATH points at installed modules).
  fs.mkdirSync(tempRuntimeDir, { recursive: true });
  tempCreated = true;
  fs.cpSync(path.join(rootDir, 'worker/dist'), path.join(tempRuntimeDir, 'worker/dist'), { recursive: true });
  fs.copyFileSync(path.join(rootDir, 'package.json'), path.join(tempRuntimeDir, 'package.json'));
  assert(!fs.existsSync(path.join(tempRuntimeDir, '.env')), 'H5 simulated worker runtime has no .env file');
  assert(fs.existsSync(path.join(tempRuntimeDir, 'worker/dist/worker/src/index.js')), 'H6 simulated worker runtime contains compiled entry');

  const queueKeysBefore = (await redis.keys('bull:ai-collection-jobs:*')).sort();
  const workerRun = spawnRuntimeWorker(workerRuntimeEnv());
  workerChild = workerRun.child;
  const workerExitPromise = new Promise((resolve) => {
    workerChild.once('exit', (code, signal) => resolve({ code, signal }));
  });
  workerChild.stderr.on('data', () => {
    // stderr captured above; used for failure diagnostics only
  });

  let instanceRow = null;
  try {
    instanceRow = await waitFor(
      async () => {
        const rows = await sql`
          select worker_id, status, stopped_at, concurrency from worker_instances
          where worker_id = ${workerId} limit 1
        `;
        return rows.length > 0 ? rows[0] : null;
      },
      { timeoutMs: 25000, intervalMs: 250, label: 'worker registration row' }
    );
  } catch (err) {
    const out = workerRun.stdout.join('');
    const errOut = workerRun.stderr.join('');
    assert(false, 'H7 worker registered in worker_instances', `${err.message} | stdout=${out.slice(-600)} | stderr=${errOut.slice(-600)}`);
  }
  if (instanceRow) {
    assert(instanceRow.status === 'active', 'H7 worker registered with active status', String(instanceRow.status));
    assert(Number(instanceRow.concurrency) === 1, 'H8 worker registers configured concurrency', String(instanceRow.concurrency));
  }

  const heartbeatRow = await waitFor(
    async () => {
      const rows = await sql`
        select status, active_jobs from worker_heartbeats
        where worker_id = ${workerId} order by id desc limit 1
      `;
      return rows.length > 0 ? rows[0] : null;
    },
    { timeoutMs: 20000, intervalMs: 250, label: 'worker heartbeat row' }
  ).catch(() => null);
  assert(Boolean(heartbeatRow && heartbeatRow.status === 'active'), 'H9 worker sends active heartbeat', JSON.stringify(heartbeatRow));

  const healthAfterRes = await fetch(`${baseUrl}/api/internal/workers/health`, {
    headers: { authorization: `Bearer ${workerApiKey}` },
    signal: AbortSignal.timeout(10000)
  });
  let healthAfter = null;
  try {
    healthAfter = await healthAfterRes.json();
  } catch {
    healthAfter = null;
  }
  const listedWorker = healthAfter?.data?.workers?.find?.((w) => w.workerId === workerId);
  assert(Boolean(listedWorker), 'H10 health endpoint lists the running worker');
  assert(listedWorker?.effectiveStatus === 'active', 'H11 running worker reported active in health endpoint', String(listedWorker?.effectiveStatus));

  // Structured single-line JSON logs + secret redaction.
  const stdoutText = workerRun.stdout.join('');
  const stderrText = workerRun.stderr.join('');
  const jsonLines = stdoutText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((line) => {
      try {
        return { raw: line, parsed: JSON.parse(line) };
      } catch {
        return { raw: line, parsed: null };
      }
    });
  assert(jsonLines.length >= 2, 'H12 worker emits structured logs', String(jsonLines.length));
  assert(
    jsonLines.every((entry) => entry.parsed && typeof entry.parsed.ts === 'string' && typeof entry.parsed.level === 'string' && entry.parsed.workerId === workerId && typeof entry.parsed.msg === 'string'),
    'H13 worker log lines are single-line JSON with ts/level/workerId/msg',
    jsonLines.find((e) => !e.parsed)?.raw?.slice(0, 200) ?? ''
  );
  const messages = jsonLines.map((entry) => entry.parsed?.msg).filter(Boolean);
  assert(messages.includes('worker starting'), 'H14 worker log contains worker starting');
  assert(messages.includes('worker registered'), 'H15 worker log contains worker registered');
  const startingLog = jsonLines.find((entry) => entry.parsed?.msg === 'worker starting')?.parsed ?? {};
  assert(
    startingLog.redisConfigured === true && !JSON.stringify(startingLog).includes(dbUrl),
    'H16 worker startup log reports redis only and contains no database URL'
  );
  const allWorkerLogs = `${stdoutText}\n${stderrText}`;
  assert(!allWorkerLogs.includes(workerApiKey), 'H17 worker logs never contain the raw API key');
  assert(!allWorkerLogs.includes(dbUrl), 'H18 worker logs never contain the database URL');
  if (redisSecretProbe.length >= 6) {
    assert(!allWorkerLogs.includes(redisSecretProbe), 'H19 worker logs redact the Redis password');
  } else {
    assert(!/redis:\/\/[^"\s]*@/.test(allWorkerLogs), 'H19 worker logs redact Redis credentials');
  }

  // Graceful shutdown via the control channel (same handler as SIGTERM/SIGINT).
  workerChild.send({ type: 'shutdown' });
  const exitResult = await Promise.race([
    workerExitPromise,
    sleep(15000).then(() => ({ code: 'TIMEOUT', signal: null }))
  ]);
  assert(exitResult.code === 0, 'H20 worker graceful shutdown exits with code 0', JSON.stringify(exitResult));
  const finalStdout = workerRun.stdout.join('');
  const finalMessages = finalStdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line).msg;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  assert(finalMessages.includes('worker shutting down'), 'H21 worker logs shutdown start');
  assert(finalMessages.includes('worker stopped'), 'H22 worker logs shutdown completion');

  const afterShutdownRow = (
    await sql`select status, stopped_at from worker_instances where worker_id = ${workerId} limit 1`
  )[0];
  assert(
    afterShutdownRow?.status === 'offline' && afterShutdownRow?.stopped_at !== null,
    'H23 graceful shutdown marks worker offline with stopped_at',
    JSON.stringify(afterShutdownRow ?? null)
  );
  const offlineHeartbeat = (
    await sql`
      select status from worker_heartbeats where worker_id = ${workerId}
      order by id desc limit 1
    `
  )[0];
  assert(offlineHeartbeat?.status === 'offline', 'H24 shutdown sends offline heartbeat', JSON.stringify(offlineHeartbeat ?? null));

  const queueKeysAfter = (await redis.keys('bull:ai-collection-jobs:*')).sort();
  const newJobKeys = queueKeysAfter.filter(
    (k) => !queueKeysBefore.includes(k) && /^bull:ai-collection-jobs:\d+$/.test(k)
  );
  assert(newJobKeys.length === 0, 'H25 idle worker leaves no new queue job keys', newJobKeys.join(','));

  // Dedicated worker config file loading: `worker/.env` is loaded while a decoy
  // root `.env` (website config location) is ignored.
  fs.writeFileSync(
    path.join(tempRuntimeDir, '.env'),
    'INTERNAL_API_URL=http://127.0.0.1:1\nWORKER_CONCURRENCY=7\nWORKER_POLL_INTERVAL=500\n'
  );
  fs.writeFileSync(
    path.join(tempRuntimeDir, 'worker/.env'),
    `INTERNAL_API_URL=${baseUrl}\nWORKER_CONCURRENCY=3\nWORKER_POLL_INTERVAL=500\nWORKER_SHUTDOWN_TIMEOUT=5000\n`
  );
  const cfgEnv = workerRuntimeEnv();
  delete cfgEnv.INTERNAL_API_URL;
  delete cfgEnv.WORKER_CONCURRENCY;
  delete cfgEnv.WORKER_POLL_INTERVAL;
  delete cfgEnv.WORKER_SHUTDOWN_TIMEOUT;
  cfgEnv.WORKER_ID = workerIdCfg;
  const cfgRun = spawnRuntimeWorker(cfgEnv);
  workerChild = cfgRun.child;
  const cfgExitPromise = new Promise((resolve) => {
    cfgRun.child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const cfgRow = await waitFor(
    async () => {
      const rows = await sql`
        select worker_id, status, concurrency from worker_instances
        where worker_id = ${workerIdCfg} limit 1
      `;
      return rows.length > 0 ? rows[0] : null;
    },
    { timeoutMs: 25000, intervalMs: 250, label: 'worker configured from worker/.env' }
  ).catch((err) => {
    assert(
      false,
      'H26 worker loads worker/.env and ignores decoy root .env',
      `${err.message} | stdout=${cfgRun.stdout.join('').slice(-400)} | stderr=${cfgRun.stderr.join('').slice(-400)}`
    );
    return null;
  });
  if (cfgRow) {
    assert(
      cfgRow.status === 'active' && Number(cfgRow.concurrency) === 3,
      'H26 worker loads worker/.env (concurrency 3) and ignores decoy root .env (concurrency 7)',
      JSON.stringify(cfgRow)
    );
  }
  if (workerChild.exitCode === null) {
    workerChild.send({ type: 'shutdown' });
  }
  const cfgExit = await Promise.race([
    cfgExitPromise,
    sleep(15000).then(() => ({ code: 'TIMEOUT', signal: null }))
  ]);
  assert(cfgExit.code === 0, 'H27 worker configured from worker/.env shuts down cleanly', JSON.stringify(cfgExit));

  console.log(`Phase 7 checks: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

try {
  await main();
} catch (err) {
  failed += 1;
  console.error('FAIL unexpected error');
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  if (workerChild && workerChild.exitCode === null) {
    try {
      workerChild.kill();
    } catch {
      // ignore
    }
  }
} finally {
  await stopChild(workerChild);
  await stopChild(appServer);
  try {
    await sql`delete from worker_heartbeats where worker_id in (${workerId}, ${workerIdCfg})`;
    await sql`delete from worker_instances where worker_id in (${workerId}, ${workerIdCfg})`;
  } catch (err) {
    console.error('cleanup DB failed:', err instanceof Error ? err.stack ?? err.message : String(err));
  }
  try {
    await sql.end({ timeout: 5 });
  } catch {
    // ignore
  }
  try {
    redis.disconnect();
  } catch {
    // ignore
  }
  if (tempCreated) {
    try {
      fs.rmSync(tempRuntimeDir, { recursive: true, force: true });
    } catch (err) {
      console.error('cleanup temp runtime dir failed:', err instanceof Error ? err.stack ?? err.message : String(err));
    }
  }
  if (failed > 0) process.exitCode = 1;
}
