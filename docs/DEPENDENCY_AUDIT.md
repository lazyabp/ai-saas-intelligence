# Phase 0 — Dependency Audit

Baseline: `package.json`, `pnpm-lock.yaml` (`lockfileVersion: '9.0'`), `pnpm-workspace.yaml`, and installed `node_modules/*/package.json`. Checked without running install or modifying any manifest/lockfile.

## 1. Consistency verdict

| Check | Result |
|---|---|
| `package.json` dependencies | 28 |
| `pnpm-lock.yaml` importer `.` dependencies | 28 |
| Packages only in `package.json` | none |
| Packages only in `pnpm-lock.yaml` | none |
| `specifier` mismatches | none |
| Installed version vs lockfile resolved version | 28/28 match |
| `devDependencies` section | absent (TypeScript, drizzle-kit, and `@types/*` are all in `dependencies`) |
| `pnpm-workspace.yaml` | `allowBuilds: '@tailwindcss/oxide', 'esbuild', 'sharp'` (pnpm 12 build approval list) |

No drift detected. No dependency was added, removed, upgraded, or downgraded during Phase 0.

## 2. Full dependency table

| Package | Declared | Lockfile resolved | Installed | Role / compatibility note |
|---|---|---|---|---|
| `@tailwindcss/postcss` | `4.1.7` | `4.1.7` | `4.1.7` | Tailwind 4 PostCSS plugin; `postcss.config.mjs` uses `@tailwindcss/postcss` |
| `@types/node` | `^22.15.18` | `22.15.18` | `22.15.18` | Matches Node v22.22.1 runtime |
| `@types/react` | `19.1.4` | `19.1.4` | `19.1.4` | Exact pin matching React 19.1.0 |
| `@types/react-dom` | `19.1.5` | `19.1.5(@types/react@19.1.4)` | `19.1.5` | Exact pin |
| `autoprefixer` | `^10.4.21` | `10.4.21(postcss@8.5.3)` | `10.4.21` | Present though Tailwind 4 handles vendor prefixing |
| `bcryptjs` | `^3.0.2` | `3.0.2` | `3.0.2` | Pure-JS bcrypt, `SALT_ROUNDS = 10` (`lib/auth/session.ts:7`) |
| `class-variance-authority` | `^0.7.1` | `0.7.1` | `0.7.1` | shadcn/ui button variants |
| `clsx` | `^2.1.1` | `2.1.1` | `2.1.1` | `cn()` helper |
| `dotenv` | `^16.5.0` | `16.5.0` | `16.5.0` | Loads `.env` in `lib/db/drizzle.ts` |
| `drizzle-kit` | `^0.31.1` | `0.31.1` | `0.31.1` | `db:generate` / `db:migrate` / `db:studio`; journal version 7 |
| `drizzle-orm` | `^0.43.1` | `0.43.1(postgres@3.4.5)` | `0.43.1` | `postgres-js` driver, `relations()`, Drizzle query API |
| `jose` | `^6.0.11` | `6.0.11` | `6.0.11` | HS256 JWT sign/verify in both middleware (nodejs runtime) and server code |
| `lucide-react` | `^0.511.0` | `0.511.0(react@19.1.0)` | `0.511.0` | All UI icons; no emoji icons used |
| `next` | `15.6.0-canary.59` | `15.6.0-canary.59(react-dom@19.1.0(react@19.1.0))(react@19.1.0)` | `15.6.0-canary.59` | **Canary**; PPR + clientSegmentCache enabled; deprecates `middleware.ts` convention |
| `postcss` | `^8.5.3` | `8.5.3` | `8.5.3` | Tailwind 4 pipeline |
| `postgres` | `^3.4.5` | `3.4.5` | `3.4.5` | postgres.js client; pool tuned in `lib/db/drizzle.ts` |
| `radix-ui` | `^1.4.2` | `1.4.2(...)` | `1.4.2` | Unified Radix package imported as `radix-ui` by shadcn primitives (Avatar, DropdownMenu, Label, RadioGroup, Slot) |
| `react` | `19.1.0` | `19.1.0` | `19.1.0` | Exact pin; `useActionState` (React 19) |
| `react-dom` | `19.1.0` | `19.1.0(react@19.1.0)` | `19.1.0` | `useFormStatus` in pricing submit button |
| `server-only` | `^0.0.1` | `0.0.1` | `0.0.1` | Used by `lib/settings.ts`, `lib/i18n-server.ts` |
| `stripe` | `^18.1.0` | `18.1.0(@types/node@22.15.18)` | `18.1.0` | Pinned `apiVersion: '2025-04-30.basil'` in `lib/payments/stripe.ts:24` |
| `swr` | `^2.3.3` | `2.3.3(react@19.1.0)` | `2.3.3` | Client fallback hydration + `mutate` on sign-out |
| `tailwind-merge` | `^3.3.0` | `3.3.0` | `3.3.0` | `cn()` helper |
| `tailwindcss` | `4.1.7` | `4.1.7` | `4.1.7` | `@import "tailwindcss"`, `@theme inline`, `@custom-variant dark` |
| `tw-animate-css` | `^1.3.0` | `1.3.0` | `1.3.0` | shadcn animations |
| `typescript` | `^5.8.3` | `5.8.3` | `5.8.3` | Included in `dependencies`, not `devDependencies` |
| `undici` | `^6.29.2` | `6.29.2` | `6.29.2` | `ProxyAgent`/`setGlobalDispatcher` for `OAUTH_PROXY` in `lib/auth/oauth.ts` |
| `zod` | `^3.24.4` | `3.24.4` | `3.24.4` | FormData schema validation; `z.ZodType<any, any>` generics are Zod 3-specific |

## 3. Compatibility and risk assessment

1. **Next.js canary risk (High)**: `next@15.6.0-canary.59` is a pre-release pinned version with `experimental.ppr` and `experimental.clientSegmentCache`. Build output warns `The "middleware" file convention is deprecated. Please use "proxy" instead.` No dependency upgrade is permitted without approval (`AGENTS.md` rule 1 and `PROJECT_SPEC.md` rule 6).
2. **Transitive warning (Low, non-blocking)**: build emits `[baseline-browser-mapping] The data in this module is over two months old. To ensure accurate Baseline data, please update: npm i baseline-browser-mapping@latest -D`. This is an advisory from the browserslist/caniuse baseline data chain; build passes. Do not install without approval.
3. **No test tooling (High for Phase 1-7)**: no `vitest`, `jest`, `tsx`-based test runner, `@testing-library/*`, `playwright`, or `eslint` present. `PROJECT_SPEC.md` §10 requires unit, integration, API, permission, historical-price, collector-fixture, and E2E tests. Adding a test runner, decimal arithmetic library, and/or ESLint requires explicit user approval with names/versions first.
4. **Decimal arithmetic for pricing (Gap)**: no `decimal.js` / `big.js` / `bigint` helper exists. SaaS billing uses `integer amountCents` and JS `number` arithmetic for MRR (`lib/db/queries.ts:334-347`) and `cents / 100` formatting in UI. `PROJECT_SPEC.md` §3/§4C forbids JS floating-point for AI API monetary calculations; PostgreSQL `NUMERIC` + a decimal library or tested integer/decimal implementation will be needed.
5. **No rate limiting / HTTP security headers / CSRF library**: only OAuth state cookie provides CSRF protection; Server Actions rely on Next.js origin checks. No `helmet`-equivalent, no rate limiter, no HTML sanitizer (`dangerouslySetInnerHTML` used only with static strings).
6. **No email provider**: invitation email is a TODO (`app/(login)/actions.ts:493`).
7. **No i18n library**: custom JSON dictionary + context implementation (`lib/i18n.ts`, `components/locale-provider.tsx`); fully synchronous and dependency-free, 401 keys in both locales.
8. **Runtime alignment**: Node v22.22.1 matches `@types/node` 22.x; `jose` 6 requires Node 20+ (satisfied); `undici` 6 requires Node 18.17+ (satisfied); `stripe` 18 requires Node 12+ (satisfied); `postgres` 3.4.5 works with Drizzle 0.43.1 (peer resolved in lockfile).

## 4. Proposals requiring approval (not installed)

These are **proposals only** for later phases; none may be installed until the user approves package names and versions:

- Test runner for §10: `vitest` (version to be confirmed compatible with Node 22 / TS 5.8) + `@testing-library/react` + `jsdom` if component tests are required.
- Decimal arithmetic for Module C/F: `decimal.js` (or equivalent) if a library is preferred over a tested integer-based implementation.
- Linting: `eslint` + `eslint-config-next@15.6.0-canary.59` (only if the user wants lint restored; currently `pnpm run lint` fails with `ERR_PNPM_NO_SCRIPT`).
- Note: `baseline-browser-mapping@latest -D` suggested by build output is **not** required for correctness and is intentionally not proposed as an install.
