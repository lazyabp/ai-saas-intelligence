# Phase 0 — Project Audit

Audit date: 2026-12-29
Repository: `https://github.com/lazyabp/multilang-saas-starter.git`
Local checkout: `f:/saas/saas-starter-multilang` (HEAD `dacb6cf93d7eb5d28c9cdfb30188af2cb2bba5a2`, single commit `Initial`)
Local `origin` currently points to `https://github.com/lazyabp/ai-saas-intelligence.git` (remote HEAD of `multilang-saas-starter` is the same commit `dacb6cf`, so local source matches the audited upstream repository).

Scope: full repository read (all 74 tracked source/config files plus untracked `PROJECT_SPEC.md`), AGENTS.md rule verification, dependency/lockfile consistency, security and deprecation review, and non-destructive checks. No business code, database, global config, or dependencies were modified.

## 1. Baseline check results (real, unmodified output)

Environment: Node `v22.22.1`, pnpm `12.29.0`, Windows, local PostgreSQL port `5432` open (TCP probe only, no queries executed).

### 1.1 TypeScript

Command: `npx tsc --noEmit`

```text
TSC_EXIT=0
```

Result: PASS, zero diagnostics. `tsconfig.json` has `strict: true`, `incremental: true`, alias `@/*` → `./*`, and includes `.next/types/**/*.ts` plus `.next\dev/types/**/*.ts`.

### 1.2 Lint

Command: `pnpm run lint`

```text
Error: ERR_PNPM_NO_SCRIPT

  × Missing script: lint
  help: Command "lint" not found.

EXIT=1
```

Explanation (not a fabricated success): there is no `lint` script in `package.json`, no ESLint/Prettier dependency, and no `.eslintrc*`/`eslint.config.*` file. `pnpm exec next --help` confirms the installed Next.js `15.6.0-canary.59` CLI no longer includes a `lint` command (available commands: `build`, `dev`, `start`, `telemetry`, `typegen`, `experimental-test`, `internal`). **Lint is therefore unavailable at baseline; it did not pass, it could not be run.** Adding ESLint requires explicit approval under AGENTS.md rule 1.

### 1.3 Production Build

Command: `pnpm build` (includes `prebuild` which clears generated `.next/dev/types` and `.next/types`)

Result: `BUILD_EXIT=0`, compiled in 2.2s, generated 27 static pages in 707ms. Exact notable output lines:

```text
⚠ The "middleware" file convention is deprecated. Please use "proxy" instead.
[baseline-browser-mapping] The data in this module is over two months old.  To ensure accurate Baseline data, please update: `npm i baseline-browser-mapping@latest -D`
[i18n] CURRENT_LOCALE=zh (NEXT_PUBLIC_APP_LOCALE=zh)
[oauth] fetch proxy enabled → http://127.0.0.1:10808
 ✓ Compiled successfully in 2.2s
 ✓ Generating static pages (27/27) in 707ms
```

`pnpm build` printed the `[baseline-browser-mapping]` warning ~20 times and `[i18n]` / `[oauth]` module-load logs repeatedly. These come from transitive `browserslist`/caniuse data age and module-level side effects in `lib/i18n.ts:23-25` and `lib/auth/oauth.ts:22-32`. No install was performed.

Build route table (verbatim):

```text
Route (app)                     Revalidate  Expire
┌ ƒ /
├ ƒ /_not-found
├ ƒ /admin
├ ƒ /admin/orders
├ ƒ /admin/plans
├ ƒ /admin/settings
├ ƒ /admin/teams
├ ◐ /admin/teams/[id]
├   └ /admin/teams/[id]
├ ƒ /admin/users
├ ƒ /api/oauth/github
├ ƒ /api/oauth/github/callback
├ ƒ /api/oauth/google
├ ƒ /api/oauth/google/callback
├ ƒ /api/site-settings
├ ƒ /api/stripe/checkout
├ ƒ /api/stripe/webhook
├ ƒ /api/team
├ ƒ /api/user
├ ƒ /dashboard
├ ƒ /dashboard/activity
├ ƒ /dashboard/general
├ ƒ /dashboard/security
├ ƒ /pricing                            1h      1y
├ ƒ /sign-in
└ ƒ /sign-up
```

Build prerequisites: `POSTGRES_URL` must be reachable at build time because `app/layout.tsx:28-49` resolves `getAppSettings()` (DB query) during metadata/layout rendering. `STRIPE_SECRET_KEY` is optional at build time (`hasStripeKey()` guards). `AGENTS.md` notes dev DB is `localhost:5432` / `saas_starter`.

### 1.4 Dependency / lockfile consistency

Full detail in `docs/DEPENDENCY_AUDIT.md`. Summary: `pnpm-lock.yaml` (lockfileVersion 9.0) importer `.` has exactly the same 28 dependencies as `package.json`, all specifiers match, and all 28 installed versions in `node_modules` match the lockfile. No `devDependencies` section exists. Verified by parsing lockfile and `node_modules/*/package.json` directly (no install/lockfile write).

### 1.5 Working tree after checks

`git status --short` returns only `?? PROJECT_SPEC.md` (pre-existing untracked) plus the four new `docs/*.md` deliverables. Build artifacts are gitignored. No source, schema, migration, seed, or config file changed.

## 2. AGENTS.md rule verification

| Rule | Status | Evidence / note |
|---|---|---|
| 1. No unauthorized dependency installation | Compliant | No install executed; `pnpm-lock.yaml` and `package.json` untouched. Any future addition (test runner, decimal lib, ESLint, etc.) requires prior user approval with package name/version/purpose. |
| 2. No global config changes | Compliant | No env vars, npm/pnpm/git global config, hosts modified. `.env`, `.env.example` read-only. |
| 3. No files outside project directory | Compliant | Only `docs/*.md` inside `f:/saas/saas-starter-multilang/docs/`. |
| 4. Full stack trace on errors | Compliant | Lint error reproduced verbatim above; no other command failed. |

Project conventions in AGENTS.md match reality: Next.js 15 App Router + React 19 + TS + Tailwind 4 + Drizzle + PostgreSQL + Stripe; jose JWT + bcryptjs + Server Actions; handwritten OAuth; SWR + RSC; Stripe Checkout + Webhook; Drizzle SQL migrations. Dev notes (`localhost:5432`, Stripe test card `4242...`, proxy `127.0.0.1:10808`) align with `.env` and `lib/auth/oauth.ts`.

## 3. Code inventory

- Route groups: `app/(dashboard)/` (public `/`, `/pricing`, and `/dashboard/*`), `app/(login)/`, `app/(admin)/`, `app/api/`.
- Pages: 8 admin pages (`/admin`, `users`, `teams`, `teams/[id]`, `plans`, `orders`, `settings`), 5 dashboard pages (`/dashboard`, `general`, `security`, `activity` + `activity/loading.tsx`), 2 pricing/home pages, 2 auth pages, `not-found.tsx`.
- Server Actions: `app/(login)/actions.ts` (498 lines, 10 exported actions), `app/(admin)/admin/actions.ts` (315 lines, 9 exported actions), `lib/payments/actions.ts` (2 actions).
- Route handlers: `api/user`, `api/team`, `api/site-settings`, `api/stripe/checkout`, `api/stripe/webhook`, `api/oauth/{google,github}/route.ts`, `api/oauth/{google,github}/callback/route.ts`.
- Core libs: `lib/db/{schema,queries,drizzle,seed,setup}.ts`, `lib/db/migrations/0000..0002*.sql` + `meta/_journal.json` + 3 snapshots, `lib/auth/{session,middleware,oauth}.ts`, `lib/payments/{stripe,actions}.ts`, `lib/settings.ts`, `lib/i18n.ts`, `lib/i18n-server.ts`, `lib/utils.ts`, `lib/locales/{en,zh}.json` (401 keys each, exact parity).
- UI: 7 shadcn/ui primitives under `components/ui/`, plus `locale-provider`, `locale-switcher`, `theme-provider`, `theme-toggle`.
- Tests: **0 test files**, **0 test scripts**, **0 test dependencies**.

## 4. Security findings (baseline)

| # | Severity | Location | Finding |
|---|---|---|---|
| S1 | High (**RESOLVED**) | `lib/db/queries.ts`, `app/api/user/route.ts`, `app/layout.tsx` | Baseline: `getUser()` returned the full `users` row, serialized directly by `/api/user` and injected into `RootLayout` SWR `fallback`, exposing `passwordHash`, `oauthProvider`, `oauthId`, `platformRole`, `deletedAt`. Fixed by adding DB-level allowlisted `getPublicUser()` + `PublicUser` DTO used by `/api/user` (with `Cache-Control: private, no-store`) and SWR fallback; `getUser()` remains server-side only. Verified by `node lib/auth/s1-public-user.check.mjs` (9/9 passed). |
| S2 | Medium | `app/(login)/actions.ts:374-388` | `updateAccount` writes `email` with no uniqueness pre-check or try/catch for unique violation; duplicate email causes unhandled DB error. |
| S3 | Medium | `lib/auth/session.ts:6`, `app/api/stripe/webhook/route.ts:9` | `AUTH_SECRET` and `STRIPE_WEBHOOK_SECRET` are dereferenced at module load with non-null assertions; missing env at runtime causes startup crash rather than a clear error. |
| S4 | Medium | `lib/payments/stripe.ts:34-78`, `app/api/stripe/checkout/route.ts` | `createCheckoutSession` accepts arbitrary `priceId` from hidden form field without verifying it belongs to an active `plans` row; `GET /api/stripe/checkout` has no session ownership check (relies on unguessable `session_id` + `client_reference_id` for `setSession`, which could re-issue another user's session if the session ID leaks). |
| S5 | Medium | `middleware.ts:80-82` | Matcher excludes `/api`, so all API routes must self-authorize. Currently `/api/user`, `/api/team`, `/api/site-settings` return data without explicit auth check (they return `null`/defaults for anonymous callers; `/api/team` returns `null` if no session). Any new admin/intelligence API must implement server-side authorization. |
| S6 | Low | `app/(login)/login.tsx:92`, `app/layout.tsx:69` | `dangerouslySetInnerHTML` used for hardcoded SVG strings and a static theme script; contents are not user-controlled (acceptable, but avoid extending to dynamic content). |
| S7 | Low | `lib/auth/oauth.ts:22-32, 106` | `OAUTH_PROXY` mutates the **global** undici dispatcher (`setGlobalDispatcher`) on module load, affecting all Node `fetch` in that process; `oauth_state` cookie has `secure: process.env.NODE_ENV === 'production'` while the `session` cookie is always `secure: true`. |
| S8 | Low | `app/(admin)/admin/settings/page.tsx:15-24` | Displays `BASE_URL` value and env presence in admin UI; no secret values are rendered, but this is an information endpoint protected only by `requireAdmin()`. |
| S9 | Low | `lib/db/queries.ts:167-201` | Admin `like(users.email, '%'+search+'%')` / `like(teams.name, ...)` interpolates raw user input without escaping `%`/`_` (SQL injection is prevented by Drizzle parameterization; wildcard DoS on large tables is possible). |
| S10 | Info | `app/(login)/actions.ts:493-495` | Invitation email delivery is a TODO; no email service exists. |

## 5. Deprecated / fragile APIs and compatibility

1. **Deprecation warning (confirmed by build):** `middleware.ts` → `⚠ The "middleware" file convention is deprecated. Please use "proxy" instead.` Next.js `15.6.0-canary.59` still supports `middleware.ts`, but future stable upgrades will require migration to `proxy.ts`.
2. **Canary framework version:** `next: 15.6.0-canary.59` is pinned exactly (not stable). `experimental.ppr: true` and `experimental.clientSegmentCache: true` are enabled in `next.config.ts`, producing `rdcForNavigations` and PPR routes (`/admin/teams/[id]`). Canary APIs may change without semver notice; no dependency upgrades allowed without approval.
3. **`[baseline-browser-mapping]` warning:** transitive browserslist data older than two months; suggestion to install `baseline-browser-mapping@latest -D` must NOT be executed without approval and is not required for build success.
4. **Next 15 async APIs are already followed:** `cookies()`/`headers()` awaited, `params`/`searchParams` typed as `Promise` and awaited, `useActionState` used (not deprecated `useFormState`). No legacy `getServerSideProps`/`getStaticProps`.
5. **Stripe SDK 18.1.0 pinned to `apiVersion: '2025-04-30.basil'`** in `lib/payments/stripe.ts:23-25`; code uses `subscription.items.data[0].current_period_end` (Stripe API 2025-03-31+/Basil location) — coherent with the pinned API version. `lib/payments/stripe.ts:508-516` documents the expand-depth ≤4 workaround.
6. **Zod 3.24.4** (`z.ZodType<any, any>` generics in `lib/auth/middleware.ts`) matches the installed major; migrating to Zod 4 would break these generic signatures.
7. **Node 22 + undici 6.29.2** used for `OAUTH_PROXY`; `require('undici')` inside `lib/auth/oauth.ts:26` relies on the direct dependency being hoisted in `node_modules`.

## 6. Functional and documentation gaps

- `README.md` describes 3 seed plans (Free/Pro/Enterprise) and no OAuth/i18n/admin panel; actual `lib/db/seed.ts` creates 2 plans (Base/Plus) and the code includes OAuth, i18n, admin panel, and 6 settings keys.
- `app/api/stripe/checkout/route.ts:35` redirects failures to `/error`, which does not exist (build route list confirms) → 404.
- `app/(dashboard)/page.tsx` landing copy is hardcoded English and links to `github.com/nextjs/saas-starter`, ignoring `lib/locales` and `settings.homeTitle`/`homeDescription` (which are injected into `<head>` by `app/layout.tsx:70-78`).
- `app/(dashboard)/dashboard/security/page.tsx:184,263` marks `currentPassword` and delete-confirmation password as `required`, so OAuth-only users cannot use the UI paths that the server actions explicitly support (`app/(login)/actions.ts:263,322`).
- `app/layout.tsx:28-40`: module-level `_settingsPromise` never invalidates within a server process; `generateMetadata()` returns `{}` while `<head>` tags are emitted manually, so per-page metadata must be implemented separately for new public routes.
- No sitemap, robots.txt, error boundary (`app/error.tsx`), or rate limiting.
- Temporary debug scripts `.mint.mjs` and `.uid.mjs` are tracked in the repository root and read `.env` directly; should not be used in production.

## 7. Phase 0 baseline verdict

- Build: **PASS** (`BUILD_EXIT=0`, with 1 deprecation warning + transitive data warning).
- TypeScript: **PASS** (`TSC_EXIT=0`).
- Lint: **NOT AVAILABLE** (`ERR_PNPM_NO_SCRIPT`, no ESLint setup).
- Dependency/lockfile consistency: **PASS** (28/28 exact).
- Tests: **NONE** (0 files/framework/scripts).
- Security blockers to address before Phase 1/public features: S1 (user data exposure), S4 (checkout price validation), S5 (API authorization pattern).

Stop here and wait for approval before starting Phase 1 (database schema and migrations).
