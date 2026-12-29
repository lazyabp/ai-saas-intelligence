# Phase 0 — Existing Architecture

Baseline of `multilang-saas-starter` at commit `dacb6cf`. This document describes how the existing SaaS infrastructure works so that new modules can be added without breaking authentication, RBAC, i18n, database, or billing.

## 1. Layered overview

```text
Browser / SWR  ──►  app/ (RSC + Client Components + Server Actions)
                         │
                         ├── middleware.ts (locale detection + rewrite + route guard + JWT refresh)
                         │
                         ├── app/api/* (Route Handlers: OAuth, Stripe, SWR JSON endpoints)
                         │
                         └── lib/
                              ├── auth/      session (jose/bcryptjs), action factories, OAuth
                              ├── db/        drizzle client, schema, queries, migrations, seed/setup
                              ├── payments/  stripe client + checkout/webhook/portal/admin helpers
                              ├── i18n*      dictionaries, URL helpers, server locale resolution
                              └── settings.ts, utils.ts
```

- Rendering: Next.js 15 App Router with Server Components by default; client islands marked `'use client'`.
- Data fetching: Server Components call `lib/db/queries.ts` directly; client components read `/api/user`, `/api/team`, `/api/site-settings` via SWR whose fallback is hydrated in `app/layout.tsx:88-96`.
- Mutations: Server Actions (`'use server'`) with `useActionState` on the client, wrapped in validation/authorization factories from `lib/auth/middleware.ts`.
- `app/(admin)/admin/layout.tsx:3` exports `dynamic = 'force-dynamic'` to keep Stripe/Postgres out of the build step.

## 2. Request lifecycle

1. `middleware.ts:15` runs for every path except `api`, `_next/static`, `_next/image`, `favicon.ico` (`runtime: 'nodejs'`).
2. Detects locale: first segment in `LOCALES` (`en`, `zh`) and not default `en` → `locale`; computes `internalPathname` by stripping the prefix.
3. Injects `x-locale` and `x-pathname` headers; for non-default locale returns `NextResponse.rewrite` to the unprefixed internal path.
4. If path starts with `/dashboard` or `/admin` and no `session` cookie → redirect to `localizedPath('/sign-in', locale)`.
5. If `session` cookie exists and method is `GET`, verifies HS256 JWT with `jose`, re-signs with a fresh 1-day `expires`, sets the cookie; on verification failure deletes the cookie and redirects if protected.
6. Server code obtains locale via `getServerLocale()` (`lib/i18n-server.ts:15`): `/admin*` uses `CURRENT_LOCALE` (`NEXT_PUBLIC_APP_LOCALE`); all other paths use `x-locale`. Admin UI uses static `t()` from `lib/i18n.ts:77`; front-end/client uses `useI18n()` from `components/locale-provider.tsx`.

## 3. Route and navigation map

| Path | Group | Access | Purpose |
|---|---|---|---|
| `/`, `/pricing` | `(dashboard)` | Public | Static landing page (hardcoded English), DB-driven pricing with Stripe Checkout |
| `/sign-in`, `/sign-up` | `(login)` | Public | Email/password + conditional Google/GitHub OAuth buttons |
| `/dashboard` | `(dashboard)` | Logged in | Team subscription card, member list, invitation form |
| `/dashboard/general` | `(dashboard)` | Logged in | Update name/email |
| `/dashboard/security` | `(dashboard)` | Logged in | Change password, soft-delete account |
| `/dashboard/activity` | `(dashboard)` | Logged in | Last 10 `activity_logs` for current user |
| `/admin` | `(admin)` | `platformRole === 'admin'` | Stats (users, teams, MRR, plans), subscription breakdown, newest users, live Stripe subs |
| `/admin/users` | `(admin)` | Admin | Search, paginate (25), deactivate, toggle `platformRole` |
| `/admin/teams`, `/admin/teams/[id]` | `(admin)` | Admin | Team list/detail, members, invitations, delete (cancels Stripe subscription) |
| `/admin/plans` | `(admin)` | Admin | Plan create/edit/toggle/delete with automatic Stripe Product+Price sync |
| `/admin/orders` | `(admin)` | Admin | Live Stripe subscriptions + invoices (cursor pagination) + Sync button |
| `/admin/settings` | `(admin)` | Admin | `settings` key/value editor + env health panel |
| `/zh/<path>` | — | Same as target | Middleware-rewritten localized variant for all non-admin, non-API routes |

API handlers:

| Handler | Auth | Notes |
|---|---|---|
| `GET /api/user` | None (returns `null` when anonymous) | Full `users` row of current session (S1 audit finding) |
| `GET /api/team` | None (returns `null` when anonymous) | `getTeamForUser()` incl. `teamMembers.user` (id/name/email) |
| `GET /api/site-settings` | None | 6 public settings keys |
| `GET /api/oauth/{google,github}` | Public | Generates state cookie + redirects to provider |
| `GET /api/oauth/{google,github}/callback` | State cookie | Validates state, exchanges code, resolves/creates user, sets session, redirects |
| `GET /api/stripe/checkout` | Stripe `session_id` | Mirrors `checkout.session.completed` sync, then redirects `/dashboard` or `/error` |
| `POST /api/stripe/webhook` | Stripe signature | Handles `checkout.session.completed` and `customer.subscription.{created,updated,deleted}` |

## 4. Database design

ORM: Drizzle `0.43.1` with `drizzle-orm/postgres-js` and `postgres.js 3.4.5`. Client in `lib/db/drizzle.ts:17-22` uses `max: 3`, `idle_timeout: 10`, `max_lifetime: 300`, `connect_timeout: 10` to protect Postgres `max_connections` under Next.js multi-worker dev/build. Config `drizzle.config.ts` points at `./lib/db/schema.ts` → `./lib/db/migrations` with `POSTGRES_URL`.

Tables (`lib/db/schema.ts`):

| Table | Key columns | Notable constraints |
|---|---|---|
| `users` | `id`, `name`, `email`, `password_hash` (nullable), `oauth_provider`, `oauth_id`, `role` (`member` default), `platform_role` (`user` default), `created_at`, `updated_at`, `deleted_at` | `email` unique; `password_hash` nullable for OAuth users |
| `teams` | `id`, `name`, `stripe_customer_id`, `stripe_subscription_id`, `stripe_product_id`, `plan_id`, `plan_name`, `subscription_status` | `stripe_customer_id` and `stripe_subscription_id` unique; `plan_id` FK → `plans.id` |
| `team_members` | `id`, `user_id`, `team_id`, `role`, `joined_at` | FK → `users`, `teams` |
| `activity_logs` | `id`, `team_id`, `user_id`, `action`, `timestamp`, `ip_address` | FK → `teams`, `users`; `ActivityType` enum (10 values) |
| `invitations` | `id`, `team_id`, `email`, `role`, `invited_by`, `invited_at`, `status` (`pending` default) | FK → `teams`, `users` |
| `plans` | `id`, `name`, `description`, `stripe_product_id`, `stripe_price_id`, `amount_cents`, `currency`, `interval`, `trial_days`, `features` (jsonb), `sort_order`, `active`, timestamps | Stripe product/price IDs unique |
| `settings` | `key` (PK), `value` (jsonb), `updated_at` | 6 keys: `siteName`, `announcement`, `signupEnabled`, `homeTitle`, `homeKeywords`, `homeDescription`; defaults in `lib/settings.ts:4-12` |

Relations are declared with Drizzle `relations()` for `plans`, `teams`, `users`, `invitations`, `team_members`, `activity_logs`; inferred types `User`, `Team`, `TeamDataWithMembers`, etc. exported at `lib/db/schema.ts:157-174`.

Migrations (`lib/db/migrations/meta/_journal.json`, 3 entries):
- `0000_soft_the_anarchist.sql` — creates `activity_logs`, `invitations`, `team_members`, `teams`, `users` + FKs.
- `0001_uneven_mockingbird.sql` — creates `plans`, `settings`, adds `users.platform_role`.
- `0002_special_mathemanic.sql` — drops NOT NULL on `password_hash`, adds `teams.plan_id` + backfill by `stripe_product_id` then `plan_name`, adds `oauth_provider`/`oauth_id` with `IF NOT EXISTS`, adds FK `teams_plan_id_plans_id_fk` guarded by `pg_constraint` check.

`lib/db/seed.ts`: creates `test@test.com / admin123` with `platformRole: 'admin'`, `Test Team` membership, and Base (800 cents) / Plus (1200 cents) plans, optionally mirroring existing Stripe products/prices when `STRIPE_SECRET_KEY` is set. `lib/db/setup.ts` is interactive and writes `.env`.

## 5. Authentication, OAuth, and RBAC

- `lib/auth/session.ts`: bcryptjs `SALT_ROUNDS = 10`; `SessionData = { user: { id: number }, expires: string }`; HS256 JWT signed with `AUTH_SECRET`, 1-day expiry, `session` cookie `httpOnly: true`, `secure: true`, `sameSite: 'lax'`.
- `getUser()` (`lib/db/queries.ts:15`) verifies JWT, checks `expires` and `deletedAt IS NULL`, returns the full `users` row; `middleware.ts` refreshes the JWT on GET.
- OAuth (`lib/auth/oauth.ts`): `buildAuthUrl` (Google scopes `openid email profile`, GitHub `read:user user:email`), state stored in `oauth_state` cookie (10 min, `state:redirectTo`), `exchangeCode`, `fetchUserInfo` (GitHub private-email fallback via `/user/emails`), `resolveOAuthUser` (provider+oauthId → bind by email → full signup if `signupEnabled`), `completeOAuthAndRedirect` (sets session, writes `SIGN_IN` activity, redirects `checkout → /pricing`, else `redirectTo || /dashboard`).
- `lib/auth/middleware.ts` factories:
  - `validatedAction(schema, action)` — Zod `Object.fromEntries(formData)` validation only (used by `signIn`, `signUp`).
  - `validatedActionWithUser(schema, action)` — resolves `getUser()`, throws if missing (dashboard account/team actions).
  - `validatedActionWithAdmin(schema, action)` — checks `platformRole === 'admin'`, returns `{ error: 'Forbidden...' }` otherwise (all `/admin/actions.ts` except `syncOrders`, which checks inline).
  - `requireAdmin()` — server-component guard: redirects `/sign-in` if anonymous, `/dashboard` if not admin.
  - `withTeam(action)` — resolves `getUser()` + `getTeamForUser()` (billing actions).
- Team RBAC: `users.role` defaults `member`; new signups and OAuth signups create a team with `team_members.role = 'owner'`; `inviteTeamMember`/`removeTeamMember` verify `getUserWithTeam().teamRole === 'owner'`.

## 6. Internationalization

- `lib/i18n.ts`: `LOCALES = ['en', 'zh']`, `DEFAULT_LOCALE = 'en'`, headers `x-locale`/`x-pathname`, `CURRENT_LOCALE` from `NEXT_PUBLIC_APP_LOCALE` (default `en`).
- Helpers: `isLocale`, `getLocaleFromPathname`, `stripLocalePrefix`, `localizedPath` (idempotent; does not localize `/api`, `/admin`, external URLs, hashes), `translate(locale, key, fallback)`, `t(key, fallback)` (admin-only env locale).
- `lib/locales/en.json` & `zh.json`: 401 identical keys across 19 top-level namespaces (`app`, `nav`, `adminNav`, `auth`, `dashboard`, `activity`, `general`, `security`, `pricing`, `adminOverview`, `adminUsers`, `adminTeams`, `adminTeamDetail`, `adminPlans`, `adminOrders`, `adminSettings`, `team`, `shared`, `pagination`). Interpolation is plain `.replace('{token}', value)`.
- `components/locale-provider.tsx` syncs locale/pathname from `window.location.pathname` on `usePathname()` change and `popstate`, exposes `locale`, `setLocale`, `localizedHref`, `t`; `components/locale-switcher.tsx` renders the dropdown.
- Theme: `components/theme-provider.tsx` + `app/layout.tsx:12` init script; `system/light/dark` persisted in `localStorage`, with `/admin` forced light.

## 7. Stripe billing architecture

`lib/payments/stripe.ts` (795 lines) is the single integration point:

- `getStripe()` lazily instantiates `new Stripe(STRIPE_SECRET_KEY, { apiVersion: '2025-04-30.basil' })`; `hasStripeKey()` guards optional payment mode.
- Checkout (`createCheckoutSession`): `mode: 'subscription'`, trial from `plans.trialDays`, `metadata.teamId` + `subscription_data.metadata.teamId` + `client_reference_id = userId`; `success_url` → `/api/stripe/checkout?session_id=...`, `cancel_url` → localized `/pricing`.
- Event mapping: `findTeamForStripeEvent(customerId, teamIdFromMetadata, userIdFromSession)` resolves team by metadata → `stripeCustomerId` → membership; `resolvePlanId` resolves by `priceId` → `productId` → `name`; `applySubscriptionToTeam` treats `active`/`trialing` as active subscription, clears subscription fields for `canceled`/`unpaid`/`incomplete_expired`, and updates status only for `past_due`/`incomplete`.
- Shared sync: `syncCheckoutSessionToTeam()` is called by both `POST /api/stripe/webhook` (`checkout.session.completed`) and `GET /api/stripe/checkout`.
- Customer Portal (`createCustomerPortalSession`): reuses first configuration or creates one with deduplicated `(currency, interval)` prices to avoid Stripe's unique-interval constraint; `subscription_update`, `subscription_cancel` (at period end), `payment_method_update`.
- Admin helpers: `listSubscriptionsForAdmin` / `listInvoicesForAdmin` (cursor pagination, `limit + 1` for `hasMore`, try/catch returning empty page), `syncSubscriptionsFromStripe` (full pagination loop), `cancelStripeSubscription` (idempotent), `createPlanInStripe`, `syncPlanInStripe` (Price immutable → create new + deactivate old), `getStripePrices`, `getStripeProducts`.
- MRR (`lib/db/queries.ts:286-359`): local `plans.amountCents` × active/trialing `teams`, normalized to monthly (week ×52/12, year /12, day ×365/12).

## 8. Extension conventions for new modules

1. Put new domain tables in `lib/db/schema.ts` (or a separately imported schema module) and generate a numbered migration under `lib/db/migrations/` via `pnpm db:generate`; never rely on `db:push` for production.
2. Add public queries to `lib/db/queries.ts` or a dedicated `lib/intelligence/queries.ts`; add API handlers under `app/api/...` with Zod validation and explicit `getUser()`/`requireAdmin()` checks (middleware does not cover `/api`).
3. Add admin mutations as Server Actions wrapped in `validatedActionWithAdmin` in `app/(admin)/admin/actions.ts` or a domain-specific actions file; call `revalidatePath()` for affected pages.
4. Add all user-visible strings to **both** `lib/locales/en.json` and `lib/locales/zh.json`, using `getServerT()` in Server Components and `useI18n().t()` in Client Components. Admin-only UI can use static `t()` with `NEXT_PUBLIC_APP_LOCALE`.
5. For public links, use `localizedHref()` / `localizedPath()`; do not hardcode `/zh` prefixes.
6. Mark DB/Stripe-dependent admin layouts `export const dynamic = 'force-dynamic'`; provide `loading.tsx`, empty, and error states for new public pages.
