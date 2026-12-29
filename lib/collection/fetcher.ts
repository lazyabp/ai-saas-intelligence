import fs from 'node:fs/promises';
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

const MIN_REQUEST_INTERVAL_MS = 1500;
const MAX_REDIRECTS = 3;
const MAX_BYTES = 2 * 1024 * 1024;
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

export async function fetchOfficialSource(options: {
  url: string;
  supplierSlug: CollectionSupplierSlug;
  fixtureDir?: string;
  fetchImpl?: typeof fetch;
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
      if (!location) throw new CollectionFetchError('REDIRECT_WITHOUT_LOCATION', 'Redirect missing Location');
      const next = new URL(location, current).toString();
      current = assertAllowedOfficialUrl(next, supplierSlug);
      continue;
    }
    if (!res.ok) {
      throw new CollectionFetchError('HTTP_ERROR', `Official source returned HTTP ${res.status}`, {
        status: res.status,
        url: current.toString()
      });
    }
    const rawContent = await res.text();
    if (Buffer.byteLength(rawContent, 'utf8') > MAX_BYTES) {
      throw new CollectionFetchError('RESPONSE_TOO_LARGE', 'Official page exceeds 2MB limit');
    }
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
