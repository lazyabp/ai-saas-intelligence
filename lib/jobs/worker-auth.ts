import 'server-only';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { workerCredentials } from '@/lib/db/worker-schema';
import { IntelligenceError } from '@/lib/intelligence/service';
import type { WorkerScope } from './contracts';

export type WorkerAuthContext = {
  credentialId: number;
  name: string;
  scopes: WorkerScope[];
};

export function hashWorkerToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function readBearerToken(request: Request): string | null {
  const header = request.headers.get('authorization') ?? '';
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

// Strong service auth for internal worker endpoints. Separate from user
// sessions and customer API keys; credentials can be rotated/revoked via the
// worker_credentials table.
export async function requireWorkerApi(
  request: Request,
  requiredScope: WorkerScope
): Promise<WorkerAuthContext> {
  const token = readBearerToken(request);
  if (!token) {
    throw new IntelligenceError(401, 'WORKER_UNAUTHENTICATED', 'Worker credential required.');
  }
  const keyHash = hashWorkerToken(token);
  const [credential] = await db
    .select()
    .from(workerCredentials)
    .where(eq(workerCredentials.keyHash, keyHash))
    .limit(1);
  if (!credential) {
    throw new IntelligenceError(401, 'WORKER_INVALID_CREDENTIAL', 'Worker credential is invalid.');
  }
  if (credential.revokedAt) {
    throw new IntelligenceError(401, 'WORKER_CREDENTIAL_REVOKED', 'Worker credential is revoked.');
  }
  if (credential.expiresAt && credential.expiresAt.getTime() <= Date.now()) {
    throw new IntelligenceError(401, 'WORKER_CREDENTIAL_EXPIRED', 'Worker credential is expired.');
  }
  const scopes = Array.isArray(credential.scopes) ? (credential.scopes as string[]) : [];
  if (!scopes.includes(requiredScope)) {
    throw new IntelligenceError(
      403,
      'WORKER_SCOPE_FORBIDDEN',
      `Worker credential is missing scope ${requiredScope}.`
    );
  }
  await db
    .update(workerCredentials)
    .set({ lastUsedAt: new Date() })
    .where(eq(workerCredentials.id, credential.id));
  return {
    credentialId: credential.id,
    name: credential.name,
    scopes: scopes.filter((s): s is WorkerScope => typeof s === 'string')
  };
}

export async function parseLimitedJsonBody(
  request: Request,
  maxBytes: number
): Promise<Record<string, unknown>> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new IntelligenceError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }
  const text = await request.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new IntelligenceError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new IntelligenceError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new IntelligenceError(400, 'INVALID_JSON', 'Request body must be a JSON object.');
  }
  return body as Record<string, unknown>;
}
