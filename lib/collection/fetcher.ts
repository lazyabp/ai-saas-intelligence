import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { officialUrlSchema } from '@/lib/intelligence/validation';
import { contentHashOf } from './validation';
import type { CollectionSupplierSlug, FetchResult } from './types';

export const OFFICIAL_HOSTS: Record<CollectionSupplierSlug, string[]> = {
  openai: ['openai.com', 'platform.openai.com', 'api.openai.com'],
  anthropic: ['anthropic.com', 'docs.anthropic.com', 'platform.claude.com'],
  'google-gemini': ['ai.google.dev', 'cloud.google.com', 'gemini.google.com'],
  deepseek: ['deepseek.com', 'api-docs.deepseek.com'],
  mistral: ['mistral.ai', 'docs.mistral.ai']
};

export class CollectionFetchError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'CollectionFetchError';
  }
}

export type DnsLookupResult = { address: string; family: number };
export type DnsLookupImpl = (hostname: string) => Promise<DnsLookupResult[]>;

export const MIN_REQUEST_INTERVAL_MS = 1500;
export const MAX_REDIRECTS = 3;
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const lastRequestByHost = new Map<string, number>();

function isAllowedHost(hostname: string, allowed: string[]): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return allowed.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export function assertAllowedOfficialUrl(
  url: string,
  supplierSlug: CollectionSupplierSlug
): URL {
  const parsedUrl = officialUrlSchema.safeParse(url);
  if (!parsedUrl.success) {
    throw new CollectionFetchError('INVALID_URL', parsedUrl.error.errors[0]?.message ?? 'Invalid URL');
  }
  const parsed = new URL(url);
  const allowed = OFFICIAL_HOSTS[supplierSlug];
  if (!isAllowedHost(parsed.hostname, allowed)) {
    throw new CollectionFetchError(
      'DOMAIN_NOT_ALLOWED',
      `Host ${parsed.hostname} is not in the official allowlist for ${supplierSlug}`,
      { host: parsed.hostname, allowed }
    );
  }
  return parsed;
}

// Rejects loopback, private, link-local, CGNAT, documentation, multicast and
// other non-public IP ranges (including IPv4-mapped IPv6 addresses).
export function isBlockedIpAddress(raw: string): boolean {
  const address = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const family = net.isIP(address);
  if (family === 4) {
    const parts = address.split('.').map((part) => Number(part));
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return true;
    const [a, b, c] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a >= 224) return true;
    return false;
  }
  if (family === 6) {
    if (address === '::' || address === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address);
    if (mapped) return isBlockedIpAddress(mapped[1]);
    if (address.startsWith('fc') || address.startsWith('fd')) return true;
    if (/^fe[89ab][0-9a-f]:/.test(address)) return true;
    if (address.startsWith('ff')) return true;
    return false;
  }
  return true;
}

export async function assertPublicHostname(
  url: URL,
  lookupImpl?: DnsLookupImpl
): Promise<void> {
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(hostname)) {
    if (isBlockedIpAddress(hostname)) {
      throw new CollectionFetchError(
        'PRIVATE_ADDRESS_BLOCKED',
        `Host ${hostname} is a non-public IP address`,
        { host: hostname }
      );
    }
    return;
  }
  let addresses: DnsLookupResult[];
  try {
    addresses = lookupImpl
      ? await lookupImpl(hostname)
      : await dns.lookup(hostname, { all: true, verbatim: true });
  } catch (err) {
    throw new CollectionFetchError('DNS_LOOKUP_FAILED', `Unable to resolve host ${hostname}`, {
      cause: err instanceof Error ? err.message : String(err)
    });
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new CollectionFetchError('DNS_LOOKUP_FAILED', `Host ${hostname} resolved to no addresses`);
  }
  for (const entry of addresses) {
    if (isBlockedIpAddress(entry.address)) {
      throw new CollectionFetchError(
        'PRIVATE_ADDRESS_BLOCKED',
        `Host ${hostname} resolves to blocked address ${entry.address}`,
        { host: hostname, address: entry.address }
      );
    }
  }
}

function parseRobotsDisallow(robots: string): string[] {
  let inWildcardBlock = false;
  const disallow: string[] = [];
  for (const rawLine of robots.split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const [directive, ...rest] = line.split(':');
    const key = directive.trim().toLowerCase();
    const value = rest.join(':').trim();
    if (key === 'user-agent') {
      inWildcardBlock = value === '*';
    } else if (key === 'disallow' && inWildcardBlock && value) {
      disallow.push(value);
    }
  }
  return disallow;
}

async function checkRobots(url: URL, fetchImpl: typeof fetch): Promise<void> {
  const robotsUrl = `${url.origin}/robots.txt`;
  try {
    const res = await fetchImpl(robotsUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(5000),
      headers: { 'user-agent': 'AI-Pricing-Intelligence-Collector/1.0' }
    });
    if (res.status === 404) return;
    if (!res.ok) return;
    const text = await res.text();
    const disallow = parseRobotsDisallow(text);
    if (disallow.some((prefix) => url.pathname.startsWith(prefix))) {
      throw new CollectionFetchError(
        'ROBOTS_DISALLOWED',
        `robots.txt disallows ${url.pathname}`
      );
    }
  } catch (err) {
    if (err instanceof CollectionFetchError) throw err;
    // Network failure while fetching robots.txt: fail closed for safety.
    throw new CollectionFetchError('ROBOTS_FETCH_FAILED', `Unable to verify robots.txt for ${url.origin}`, {
      cause: err instanceof Error ? err.message : String(err)
    });
  }
}

async function respectRateLimit(host: string): Promise<void> {
  const last = lastRequestByHost.get(host) ?? 0;
  const wait = MIN_REQUEST_INTERVAL_MS - (Date.now() - last);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequestByHost.set(host, Date.now());
}

async function discardBody(res: Response): Promise<void> {
  try {
    if (res.body && typeof res.body.cancel === 'function') {
      await res.body.cancel();
    }
  } catch {
    // Ignore body cancellation failures (already consumed/closed).
  }
}

// Reads a response body with a hard byte cap. Declared Content-Length is
// checked before buffering, and streaming bodies are aborted as soon as the
// cumulative bytes exceed the limit so oversized pages are never fully
// buffered in memory.
async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader.trim());
    if (Number.isFinite(declared) && declared > maxBytes) {
      await discardBody(res);
      throw new CollectionFetchError(
        'RESPONSE_TOO_LARGE',
        `Official page declares ${declared} bytes, exceeding 2MB limit`,
        { declaredBytes: declared, limitBytes: maxBytes }
      );
    }
  }
  const body = res.body;
  if (!body || typeof body.getReader !== 'function') {
    const text = await res.text();
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > maxBytes) {
      throw new CollectionFetchError('RESPONSE_TOO_LARGE', 'Official page exceeds 2MB limit', {
        bytes,
        limitBytes: maxBytes
      });
    }
    return text;
  }
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel('RESPONSE_TOO_LARGE');
        } catch {
          // Ignore cancellation failures.
        }
        throw new CollectionFetchError(
          'RESPONSE_TOO_LARGE',
          'Official page exceeds 2MB limit (stream aborted)',
          { bytesRead: total, limitBytes: maxBytes }
        );
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } finally {
    try {
      if (typeof reader.releaseLock === 'function') reader.releaseLock();
    } catch {
      // Ignore release failures.
    }
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

export async function fetchOfficialSource(options: {
  url: string;
  supplierSlug: CollectionSupplierSlug;
  fixtureDir?: string;
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupImpl;
}): Promise<FetchResult> {
  const { url, supplierSlug } = options;
  const initial = assertAllowedOfficialUrl(url, supplierSlug);
  const fixtureDir = options.fixtureDir ?? process.env.COLLECTION_FIXTURE_DIR;
  const contentHash = (raw: string) => contentHashOf(raw);

  // Explicit local fixture mode: no external network access during tests.
  if (fixtureDir) {
    const fixturePath = path.join(fixtureDir, `${supplierSlug}.html`);
    let rawContent: string;
    try {
      rawContent = await fs.readFile(fixturePath, 'utf8');
    } catch (err) {
      throw new CollectionFetchError('FIXTURE_MISSING', `Fixture not found: ${fixturePath}`, {
        cause: err instanceof Error ? err.message : String(err)
      });
    }
    return {
      requestedUrl: url,
      finalUrl: url,
      rawContent,
      contentType: 'text/html; charset=utf-8',
      httpStatus: 200,
      contentHash: contentHash(rawContent),
      fetchedAt: new Date(),
      fromFixture: true
    };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  let current = initial;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    // Real network fetches verify DNS answers are public; injected fetchImpl
    // tests can opt in explicitly via lookupImpl.
    if (!options.fetchImpl || options.lookupImpl) {
      await assertPublicHostname(current, options.lookupImpl);
    }
    await checkRobots(current, fetchImpl);
    await respectRateLimit(current.hostname);
    let res: Response;
    try {
      res = await fetchImpl(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(15000),
        headers: { 'user-agent': 'AI-Pricing-Intelligence-Collector/1.0' }
      });
    } catch (err) {
      throw new CollectionFetchError('FETCH_FAILED', `Failed to fetch ${current.toString()}`, {
        cause: err instanceof Error ? `${err.name}: ${err.message}` : String(err)
      });
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('location');
      await discardBody(res);
      if (!location) throw new CollectionFetchError('REDIRECT_WITHOUT_LOCATION', 'Redirect missing Location');
      const next = new URL(location, current).toString();
      current = assertAllowedOfficialUrl(next, supplierSlug);
      continue;
    }
    if (!res.ok) {
      await discardBody(res);
      throw new CollectionFetchError('HTTP_ERROR', `Official source returned HTTP ${res.status}`, {
        status: res.status,
        url: current.toString()
      });
    }
    const rawContent = await readBoundedResponseText(res, MAX_RESPONSE_BYTES);
    return {
      requestedUrl: url,
      finalUrl: current.toString(),
      rawContent,
      contentType: res.headers.get('content-type'),
      httpStatus: res.status,
      contentHash: contentHash(rawContent),
      fetchedAt: new Date(),
      fromFixture: false
    };
  }
  throw new CollectionFetchError('TOO_MANY_REDIRECTS', 'Exceeded redirect limit');
}
