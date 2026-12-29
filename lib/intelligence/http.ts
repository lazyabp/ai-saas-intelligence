import 'server-only';
import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { getUser } from '@/lib/db/queries';
import { IntelligenceError } from './service';
import { firstZodError } from './validation';

export async function isAdminApi(): Promise<boolean> {
  const user = await getUser();
  return user?.platformRole === 'admin';
}

export async function requireAdminApi() {
  const user = await getUser();
  if (!user) {
    throw new IntelligenceError(401, 'UNAUTHENTICATED', 'Authentication required.');
  }
  if (user.platformRole !== 'admin') {
    throw new IntelligenceError(403, 'FORBIDDEN', 'Administrator access required.');
  }
  return user;
}

export function jsonOk<T>(data: T, status = 200) {
  return NextResponse.json({ data }, { status });
}

export function jsonError(err: unknown) {
  if (err instanceof IntelligenceError) {
    return NextResponse.json(
      { error: { code: err.code, message: err.message } },
      { status: err.status }
    );
  }
  if (err instanceof ZodError) {
    return NextResponse.json(
      { error: { code: 'VALIDATION_ERROR', message: firstZodError(err), details: err.errors } },
      { status: 400 }
    );
  }
  console.error('[intelligence api] Unhandled error:', err);
  return NextResponse.json(
    { error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } },
    { status: 500 }
  );
}

export async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new IntelligenceError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new IntelligenceError(400, 'INVALID_JSON', 'Request body must be a JSON object.');
  }
  return body as Record<string, unknown>;
}

export function parseQuery(url: string): Record<string, string> {
  return Object.fromEntries(new URL(url).searchParams.entries());
}

export function searchParamsToRecord(
  params: Record<string, string | string[] | undefined>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === 'string') out[key] = first;
  }
  return out;
}

export function parseId(value: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new IntelligenceError(400, 'INVALID_ID', 'Invalid resource ID.');
  }
  return id;
}
