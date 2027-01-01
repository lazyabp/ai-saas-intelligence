# Phase 0 — Security Impact Analysis

Security review of the proposed API + distributed worker architecture for the AI API Pricing & Cost Intelligence platform, based on the read-only audit in `docs/WORKER_ARCHITECTURE_AUDIT.md`. No code, schema, dependencies, or configuration were changed. All controls below are proposed requirements for Phase 1 onward.

## 1. Existing security controls (baseline)

| Area | Current control | Evidence |
|---|---|---|
| User/auth sessions | `jose` JWT in httpOnly `session` cookie; middleware redirects unauthenticated users for `/dashboard`, `/admin`; admin gated by `platformRole === 'admin'` | `middleware.ts`, `lib/auth/middleware.ts:61-97` |
| Admin API auth | `requireAdminApi()` reads session via `getUser()` and checks `platformRole`; `/api` excluded from middleware so every route self-authorizes | `lib/intelligence/http.ts:13-22`, `middleware.ts:90-93` |
| Customer data API auth | `aipp`-style team API keys hashed with SHA-256 in `api_keys`, support `Authorization: Bearer` / `X-API-Key`, revoked check, plan entitlement, monthly usage quota; `/api/v1/[...path]` | `lib/billing/api-auth.ts`, `app/api/v1/[...path]/route.ts`, `lib/db/schema.ts:362-380` |
| Server Actions | `validatedActionWithAdmin` checks authenticated admin before executing collection/review actions | `lib/auth/middleware.ts:80-97`, `app/(admin)/admin/collection-actions.ts` |
| Collection SSRF controls | `officialUrlSchema` rejects credentials, non-http(s), localhost/private/link-local IPv4 & IPv6; `assertAllowedOfficialUrl` checks per-provider `OFFICIAL_HOSTS`; manual redirects (max 3) re-validated against allowlist; robots.txt fail-closed; 15s timeout; 2 MB cap; fixture path only from server env never from HTTP body | `lib/intelligence/validation.ts:32-85`, `lib/collection/fetcher.ts`, `collection-runs/route.ts:47-56` |
| Outbound fetch rate limit | 1.5 s per host, in-process `Map` (not cross-process) | `lib/collection/fetcher.ts:26-29,101-106` |
| Secrets | `.env` (not committed) with placeholders in `.env.example`; Resend, Stripe, AUTH_SECRET, OAuth, UploadThing server-only | `.env.example`, `lib/email/resend.ts`, etc. |
| Immutable data | DB triggers forbid price/snapshot deletion and restrict updates | `lib/db/migrations/0003_sleepy_thunderbolt_ross.sql:225-269` |
| Human review gate | Collected prices become pending candidates; only admin approval publishes; approval is transactional compare-and-swap | `lib/collection/review-state.ts:83-242` |
| Email | Template rendering/translation; Resend configured server-side; errors swallowed so core flows don't fail | `lib/email/service.ts` |

Identified baseline gaps relevant to the refactor:

- No worker authentication exists because no worker API exists.
- Cross-process rate limiting absent (in-process Map only).
- Response size checked only after fully buffering body (`fetcher.ts:173-176`).
- `price_alert_events` has no dedup constraint; alert dispatch/email inline and retry-unsafe.
- No internal endpoint network restriction; Next.js API routes are reachable wherever the web app is reachable.

## 2. New trust boundaries and threat model

New components and boundaries:

1. **Internet/admin browsers → Web/Control Plane APIs**: existing admin session auth; new admin job/monitoring APIs must require admin auth.
2. **Worker processes → Control Plane internal APIs** (`/api/internal/workers/*`): strong service authentication; these endpoints are exposed through the same Next.js deployment unless network-isolated, so application-layer auth is mandatory (never rely on network location alone).
3. **Workers → Provider websites**: outbound SSRF/robots/rate-limit controls; must not accept arbitrary URLs.
4. **Control Plane → Redis/BullMQ**: enqueue job identifiers only; Redis must be private/authenticated.
5. **Workers → Redis**: job consumption and shared rate limiting; worker credential must not expose admin/user capabilities.
6. **Control Plane/Workers → PostgreSQL**: shared DB; worker DB privileges should be minimized.
7. **Control Plane → Email (Resend)**: notification queue/dedup; avoid worker-side business logic and credentials.

Threats and mitigations:

| Threat | Impact | Mitigation |
|---|---|---|
| Unauthenticated/forged worker submits fake prices/results | Data poisoning, false notifications | Worker-only auth scope; strict server-side result validation; never accept publication/verification/approval fields from workers; candidates stay pending for admin review |
| Leaked worker credential | Unauthorized result submission / job manipulation | Separate credential from admin/API keys; hashed storage; rotation/revocation; least-privilege scopes; rate/size limits; audit `last_used_at` |
| SSRF via source URLs or redirects | Internal network access/data leakage | Existing allowlist + private-range block retained; re-resolve/validate destination on every hop; no user-provided URLs reach worker (source URLs only from DB, admin-managed); fixture path server-only |
| Queue poisoning/oversized payloads | Memory/DB DoS, secret leakage | Queue payloads contain identifiers only; Zod validation; body-size limits; reject HTML in job payloads; Redis private with auth/TLS |
| Duplicate/retry storm causes duplicate prices/notifications/spam | Data duplication, user spam, cost | Idempotency keys + existing DB unique indexes; alert event unique index; bounded retries with backoff+jitter; rate limits |
| Admin job APIs abused by non-admin/customer API key | Unauthorized collection/retry/cancel | Admin session auth only; do not reuse customer API key auth; tests for 401/403 |
| Worker secrets exposed to browser/admin UI | Credential leak | Worker endpoints only use headers/env; UI shows no secrets/internal network details; logs redact tokens/headers |
| Queue/Redis outage causing site outage | Availability | Lazy queue client with timeouts, catch errors, explicit failure responses; public pages read DB only |
| Excessive scraping / ToS violations | Legal/ethical/reputation | robots.txt fail-closed, shared per-host rate limits across workers, bounded concurrency per provider, no CAPTCHA/auth/paywall bypass, standard UA |
| Stored raw snapshot abuse | Storage/memory | 2 MB cap enforced before full buffering (improve in Phase 3), request size limits on result ingestion; no executable content served from snapshots |

## 3. Worker authentication and credential lifecycle (Phase 1/2)

Requirements from `API-Driver.md` §5, §10, §16:

- **Separate worker credentials**: never reuse user session cookies, admin cookies, or team API keys. Proposed credential `wk_<random>` (or similar) shown once at creation/provisioning; only hash stored in `worker_credentials.key_hash`; `key_prefix` stored for admin display; raw token placed only in worker env `WORKER_API_KEY`.
- **Header convention**: `Authorization: Bearer <WORKER_API_KEY>` (optionally `X-Worker-Id` matching body/registration; verify worker identity belongs to credential scope). Reject missing/empty tokens; constant-time hash comparison (compare SHA-256 hex via `crypto.timingSafeEqual`); reject revoked/rotated/expired credentials.
- **Scopes**: worker credential scopes limited to `worker:register`, `worker:heartbeat`, `worker:results`, `worker:failures`; no scope grants admin review/job management/user data access.
- **Rotation**: issue new credential, update worker env, mark old `rotated_at`/`revoked_at`; support overlap window if operationally needed (configurable); admin UI/API never returns full raw key after creation; log rotation events.
- **Revocation**: `revoked_at` immediately invalidates; tests verify revoked key rejected (401/403) and no results persisted.
- **Provisioning**: bootstrap via server env or admin-only/CLI step; no default hardcoded secret; startup refuses to run in production mode without configured worker credentials (fail closed for worker APIs).
- **Admin job/monitoring APIs**: continue using `requireAdminApi()` session auth; never accept worker tokens there. Internal worker APIs must never accept admin/customer keys only (or if admin needs to inspect, use dedicated admin routes instead).
- **Endpoint separation**: worker internal routes under `/api/internal/workers/*` (self-authenticated), admin routes separate; tests ensure admin cookie alone does not authorize worker result submission and worker token does not authorize admin job APIs.
- **Rate limiting/size limits**: per-credential request rate limit and max body size enforced in route handlers before parsing large payloads; 401/403 without leaking internal details.

## 4. Worker result trust boundary and validation

Workers are untrusted input sources from the control plane's perspective (`API-Driver.md` §6, §16 rules 5–6). The control plane must validate every incoming result before persistence:

| Field | Validation |
|---|---|
| `job_id`, `worker_id` | exists in `collection_jobs` / `worker_instances`; job is `active` and assigned to/claimable by worker; idempotency check by job/attempt |
| `provider_slug` | matches job's supplier slug and exists in allowlisted provider adapters |
| `source_url` / `final_url` | `officialUrlSchema` + `OFFICIAL_HOSTS[providerSlug]` allowlist; no credentials/private hosts; revalidate against `ai_price_sources.url` |
| `collected_at` | valid timestamp, not implausibly future/past (configurable skew, e.g. ±10 min) |
| `http_status` | bounded integer (e.g. 100–599), expected 2xx for successful snapshot |
| `content_hash` | SHA-256 hex (64 chars), recomputed server-side from submitted raw content and compared; mismatch rejected |
| `parser_version` | string matching an allowlisted parser name/version for the provider (from `PARSER`/adapter registry); prevents forged parser results |
| `structured_data` | Zod schema per job type: candidates validated with existing `parsedCandidateSchema` (decimal string regex, ISO currency, `RATE_TYPES`, billing unit token rule, conditions schema, sourceUrl official); model metadata validated without inventing missing fields |
| `validation_status`, `error` | enum + bounded structure; workers cannot set verified/published/approved states |
| Raw snapshot payload | UTF-8 text, byte length ≤ 2 MB (server-side measured), content-type allowlist/bounded; reject oversized/malformed; insert into immutable snapshot table with run+hash unique dedup |
| Unknown/extra fields | rejected or stripped; never mass-assigned into DB rows; explicit field mapping only |
| Publication fields | worker results must not include/affect `publication_status`, `verification_status`, `reviewer_user_id`, `effective_to`, candidate `status='approved'`; only admin approval path can publish |

Persistence rules:

- Server derives `supplier_id`/`source_id`/`model_id` from DB/job, not trusting client-provided IDs.
- Monetary values stored as PostgreSQL `numeric`; server validates decimal format/precision (no JS float rounding).
- Transactional ingestion: snapshot insert, candidate inserts, run update; handle `23505` as idempotent duplicate (return success/duplicate outcome, not 500).
- Unknown models stay unlinked with warning; never auto-create supplier/model records from worker output.
- Candidate dedup uses existing partial unique index `(source_id, candidate_hash) WHERE status='pending'`; page hash change alone never creates a verified price change or notification.
- Persistence failures return structured errors; failed submission recorded in job log/failure endpoint; no silent drop.

## 5. SSRF and outbound fetch controls in workers

Preserve and strengthen existing controls:

- Keep `OFFICIAL_HOSTS` allowlist and `officialUrlSchema` private-range blocking; workers must call the shared fetcher/validation module, not raw `fetch`.
- Ensure **every redirect target** and final URL pass allowlist validation (already true; keep regression tests).
- Recommended hardening (Phase 3): DNS resolution check before connect / reject private/reserved IPs after DNS resolution (defense against DNS rebinding) using existing `undici` dispatcher or custom lookup; avoid new dependencies unless approved; check `Content-Length` and stream-limit response body (do not buffer > 2 MB before rejection).
- Timeouts (connect/read), bounded redirects (3), bounded retries (job-level, not per-hop loops), robots.txt fail-closed retained.
- No arbitrary URL input: admin can only pick existing `ai_price_sources.url` (already validated on create/update via `officialUrlSchema`); job payloads never accept arbitrary URLs from users; worker verifies job source against DB before fetching.
- Cross-worker provider rate limiting: replace process-local `lastRequestByHost` with shared limiter (Redis token bucket/lock or BullMQ per-provider limiter) so per-host 1.5 s interval and provider concurrency limits hold across instances. Never bypass robots or use stealth techniques.
- Fixture mode (`COLLECTION_FIXTURE_DIR`) must be disabled by default in production; never accept fixture paths from HTTP input (existing rule preserved); tests use fixtures explicitly.
- Proxy environment caveat: local `OAUTH_PROXY`/worker proxy settings must not bypass allowlist checks (proxy target validation stays in code; document deployment egress rules).

## 6. Queue and Redis security

- Redis is a new dependency; must not be exposed publicly. Require authentication (`requirepass` or ACL) and TLS in production if traffic crosses hosts; document `REDIS_URL` with credentials only in env, never in client bundles.
- Use a dedicated key prefix/queue namespace for this app; validate `REDIS_URL` scheme/host on worker/control-plane startup.
- Queue payloads contain identifiers and small parameters only (no HTML, no raw page content, no secrets/PII); enforce max payload size at enqueue.
- Job creation/retry/cancel endpoints are admin-only and schema-validated; rate-limit admin job creation to prevent queue flooding (also dedup via idempotency keys/active-run constraints).
- Queue failure behavior: Redis outage must not affect public pages; enqueue failures return explicit error/503 and never report a task as queued; avoid unhandled promise rejections crashing Next process.

## 7. Admin API and UI security

- All new admin endpoints (`/api/v1/admin/collection-jobs*`, `/api/v1/admin/monitoring/*`) self-authenticate with `requireAdminApi()` (session cookie) and reuse `jsonError`/`IntelligenceError` patterns; no unauthenticated access.
- Route-collision caution: new routes must not shadow or weaken existing `app/api/v1/[...path]/route.ts` customer API key auth/rate limiting. Verify route precedence and add tests that `/api/v1/models` etc. still require a valid team API key and enforce quotas after adding static `/api/v1/admin/...` and `/api/internal/...` routes. If any conflict arises, use `/api/intelligence/admin/*` and `/api/internal/workers/*` prefixes.
- CSRF/same-origin: admin APIs protected by session cookie should validate origin/content-type for state-changing requests (at minimum JSON content type and existing cookie SameSite=Lax), or use Server Actions like existing admin UI.
- Admin UI must not expose worker credentials, raw tokens, connection strings, Redis details, or internal network topology; show worker id/status/heartbeat age/capabilities and job metadata only. Error messages stored/displayed must be bounded and sanitized (no stack traces/secrets).
- Activity/audit: job creation/retry/cancel and credential rotation/revocation recorded with actor/time (existing `activity_logs` or job logs), preserving admin accountability.

## 8. Secrets and configuration management

- New env variables (`.env.example` placeholders only, never commit real secrets):
  - `REDIS_URL` (may include password; server/worker only)
  - `WORKER_API_KEY` (raw worker token; worker env only; control plane stores/validates hash)
  - `INTERNAL_API_URL` (control-plane URL used by worker; local default `http://localhost:3000`)
  - `WORKER_ID`, `WORKER_CONCURRENCY`, `WORKER_PROVIDER_LIMIT`, `WORKER_POLL_INTERVAL`, `WORKER_SHUTDOWN_TIMEOUT`, `WORKER_DB_POOL_MAX`
  - `DATABASE_URL` (existing project uses `POSTGRES_URL`; either alias or document explicitly; avoid duplicating conflicting values)
  - `COLLECTION_FIXTURE_DIR` (test-only), `COLLECTION_EXECUTION_MODE` (`inline|queued` transition switch; validated)
- Never expose worker secrets to browser code or `NEXT_PUBLIC_*` variables. Keep `server-only` imports for server modules.
- Worker environment should carry only what it needs: Redis URL, worker API key, internal API URL, worker settings, and DB connection only if required. Do **not** give workers Stripe secrets, Resend keys, OAuth secrets, or admin credentials; email rendering/entitlement logic stays in control plane.
- Consider a least-privilege PostgreSQL role for workers if they only need limited tables (optional future hardening); at minimum bounded connection pool and no schema-migration privileges in production.
- Logging redaction: never log `Authorization` headers, `WORKER_API_KEY`, `REDIS_URL` credentials, `POSTGRES_URL` passwords, customer emails beyond necessary context, or full raw HTML.

## 9. Notifications, email, and abuse prevention

- Only verified + published price changes trigger normal user notifications (`dispatchPriceAlerts` already checks `published`+`verified`; keep). Collected pending candidates never email users.
- Centralize notification creation in control plane after publish; workers must not contain subscription entitlement or notification-composition logic (`API-Driver.md` §2 Layer D).
- Deduplicate: unique `(price_version_id, monitor_id)` event constraint + `ON CONFLICT DO NOTHING` + per-delivery record unique; retries/duplicate job delivery must not duplicate emails. Keep existing 60s email duplicate suppression as secondary guard.
- Email notifications go through a queue/delivery table with status; failures retried with bounded backoff; permanent failures recorded, never silently dropped.
- Respect plan entitlements (`priceAlerts` Plus/Pro; team sharing) and notification preferences (`emailEnabled`, active monitor); existing limits checked server-side.
- Unsubscribe/deactivation already via monitor `active`/`emailEnabled`; ensure deletion/deactivation immediately prevents new deliveries.
- Rate limit email notifications per user/team (e.g., cap per price publication) and prevent alert loops across multiple changes in one run (current dispatch is per price version; document batching/aggregation policy in Phase 5).

## 10. Data protection, compliance, and privacy

- Collected pages are public official pricing pages; snapshots contain no user PII. Provider robots.txt and reasonable frequency/ToS are respected; no CAPTCHA/paywall/auth bypass.
- Customer data remains in existing SaaS tables; worker APIs never accept user PII and worker results contain no emails/names.
- Snapshots raw content stored in DB with 2 MB cap; admin only access; no public serving of raw snapshots.
- Existing immutability and human review ensure auditability: review logs (who/when/why), candidate source snapshot linkage, append-only price versions.
- Retention of snapshots/job logs/heartbeats should be defined before production; deleting immutable `ai_price_snapshots` currently forbidden by trigger, so any retention change must be an explicit approved migration.

## 11. Security test matrix (mapped to API-Driver §14)

| Test | Phase | Expected result |
|---|---|---|
| 17 Worker authentication | 1/2 | Missing header → 401; malformed/unknown token → 401; valid token → accepted; response does not leak secrets |
| 18 Unauthorized result submission | 2 | No token/admin cookie/customer API key → 401/403; worker token cannot submit job management; admin cookie alone cannot submit worker result |
| Revoked/rotated worker credential | 2 | Old/revoked token rejected immediately; new token works |
| Path collision regression | 2 | Existing `/api/v1/models|prices|providers|changes|calculate|compare` still enforce team API key + quota; new admin/internal routes resolve correctly |
| Result payload validation | 2/3 | Invalid provider URL/private host/non-allowlisted domain rejected; forged parser version rejected; invalid decimal/currency/unit rejected; oversized body rejected (413/400); extra publication fields ignored/rejected |
| SSRF & redirect protections | 3 | `javascript:`/private IP/localhost blocked; redirect to non-allowlisted host rejected; robots disallow fails closed; timeout/oversized response aborted without full buffering |
| Provider rate limits | 3 | Multiple workers respect shared per-host interval/provider concurrency; no unbounded parallel requests |
| Duplicate delivery/idempotency | 2/4 | Re-POST same result creates single snapshot/candidate; retried publish creates single in-app event and one delivery per recipient |
| Notification dedup | 5 | Duplicate publish/retry doesn't duplicate alert events/emails; pending/unverified changes send nothing |
| Queue outage | 2 | Site pages still load from DB; job create returns clear error, never success |
| Admin authorization | 2 | Non-admin user gets 403 on job/monitoring APIs; admin succeeds |
| Secret leakage | 1/2/6 | API responses/UI/logs contain no worker token, Redis URL credentials, or DB password; admin UI hides internal topology |

## 12. Security approval gates

Before Phase 1 implementation, confirm:

1. Approval to install `bullmq`/`ioredis` (and `tsx` if chosen) and provision Redis with auth (local dev and production).
2. Approval of worker credential model (`worker_credentials` table + `WORKER_API_KEY` provisioning) and scopes.
3. Approval of internal endpoint prefix `/api/internal/workers/*` and, if used, `/api/v1/admin/*` coexistence with the existing customer catch-all `/api/v1/[...path]`.
4. Approval of additive migration `0013` tables and (Phase 5) notification delivery/unique index.
5. Confirmation that workers will not receive Resend/Stripe/admin secrets and that email composition/entitlement checks stay in control plane.
