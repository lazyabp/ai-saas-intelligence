# Next.js SaaS Starter

This is a starter template for building a SaaS application using **Next.js** with support for authentication, Stripe integration for payments, and a dashboard for logged-in users.

**Demo: [https://next-saas-start.vercel.app/](https://next-saas-start.vercel.app/)**

## Features

### Core SaaS

- Marketing landing page (`/`) with animated Terminal element
- Pricing page (`/pricing`) which connects to Stripe Checkout
- Dashboard pages with CRUD operations on users/teams
- Basic RBAC with Owner and Member roles
- Subscription management with Stripe Customer Portal
- Email/password authentication with JWTs stored to cookies
- Global middleware to protect logged-in routes
- Local middleware to protect Server Actions or validate Zod schemas
- Activity logging system for any user events

### Administration Panel (`/admin`)

- **Overview dashboard** — real-time stats: user count, team count, active subscriptions, MRR (Monthly Recurring Revenue), today's new signups, Stripe subscription breakdown, newest users
- **User management** — search by email/name, deactivate accounts (soft delete), toggle platform admin role, paginated list
- **Team management** — search by name, view subscription plan and Stripe customer IDs, full team detail page (members + invitations), delete team
- **Plan management** — create/edit/toggle/delete pricing plans, automatic Stripe Product+Price creation when price ID is left blank, features list per plan, sort order
- **Orders & subscriptions** — read from Stripe: subscriptions list with status, invoices list with amounts, sync button to mirror Stripe → Postgres
- **System settings** — site name, announcement banner, new-signup toggle, live environment-variable health check panel
- **Responsive layout** — sidebar on desktop, horizontal scrollable tab bar on mobile
- **Route protection** — admin-only routes gated by `users.platformRole === 'admin'` via `requireAdmin()` middleware

## Tech Stack

- **Framework**: [Next.js](https://nextjs.org/) 15 (App Router, Server Actions)
- **React**: 19
- **Database**: [Postgres](https://www.postgresql.org/)
- **ORM**: [Drizzle](https://orm.drizzle.team/)
- **Payments**: [Stripe](https://stripe.com/)
- **Auth**: JWT (HS256) via [jose](https://github.com/panva/jose) + bcryptjs password hashing
- **Validation**: [Zod](https://zod.dev/)
- **Styling**: [Tailwind CSS](https://tailwindcss.com/) 4 + [Lucide React](https://lucide.dev/) icons
- **UI**: shadcn/ui primitives (Card, Button, Input, Label, Dropdown Menu, Radio Group)
- **Data fetching**: [SWR](https://swr.vercel.app/) for client-side fallback hydration

## Getting Started

```bash
git clone https://github.com/nextjs/saas-starter
cd saas-starter
pnpm install
```

## Running Locally

[Install](https://docs.stripe.com/stripe-cli) and log in to your Stripe account:

```bash
stripe login
```

Use the included setup script to create your `.env` file:

```bash
pnpm db:setup
```

Run the database migrations and seed the database with a default user and team:

```bash
pnpm db:migrate
pnpm db:seed
```

This will create the following user and team:

- User: `test@test.com`
- Password: `admin123`

You can also create new users through the `/sign-up` route.

Finally, run the Next.js development server:

```bash
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser to see the app in action.

You can listen for Stripe webhooks locally through their CLI to handle subscription change events:

```bash
stripe listen --forward-to localhost:3000/api/stripe/webhook
```

## Enabling the Administration Panel

The admin panel lives at `/admin` and is only accessible to users whose `platformRole` is set to `'admin'`.

### Quick way (SQL)

```sql
UPDATE users SET platform_role = 'admin' WHERE email = 'you@example.com';
```

### Via admin actions (once inside)

On the **Users** page, the "Make admin / Revoke admin" button flips `platformRole` between `'user'` and `'admin'`. The action refuses to modify the currently logged-in account, so promote a different user first, or use the SQL path above.

### Platform role vs team role

| Field | Purpose | Values |
|---|---|---|
| `users.platformRole` | System-wide access (admin panel) | `'user'` / `'admin'` |
| `users.role` (team-level) | Permissions *inside* a team | `'owner'` / `'member'` |

## Administration Panel — Route Guide

| Route | Description |
|---|---|
| `/admin` | Overview: stats cards (users / teams / MRR / plans), subscription breakdown, newest users, Stripe subscriptions preview |
| `/admin/users` | Full user list — search, deactivate, toggle admin role, pagination |
| `/admin/teams` | Team list — search by name, subscription status badge, navigate to detail |
| `/admin/teams/[id]` | **Team detail** — membership table with owner badge, invitation history, Stripe IDs |
| `/admin/plans` | Plan CRUD — new-plan form + edit-per-plan, enable/disable, delete |
| `/admin/orders` | Stripe subscriptions + invoices readouts + Sync button |
| `/admin/settings` | Site name / announcement / signup toggle + env var health check |
| `/admin/translations` | Translation center — per-locale matrix, coverage, dialog editing, CSV/JSON import (preview + apply) and export |
| `/admin/languages` | Language registry — add / enable / disable / set default / fallback / direction / sort order (no code changes or DDL needed) |

## Administration Panel — Key Behaviors

### MRR calculation

Overview computes Monthly Recurring Revenue from the local `plans` × active `teams` cross-join:

- `month` → cents × active count
- `year` → cents × active count / 12
- `week` → cents × active count × 52 / 12
- `day` → cents × active count × 365 / 12

Only teams with `subscription_status IN ('active', 'trialing')` contribute.

### Stripe sync

Orders page shows data pulled live from Stripe. The "Sync from Stripe" button writes each subscription's `stripeSubscriptionId`, `stripeProductId`, `planName`, and `subscriptionStatus` back into the local `teams` table via `syncSubscriptionsFromStripe()`. This does **not** touch the Stripe-side objects.

Safe to run at any time — it only updates teams that already have a `stripeCustomerId` match.

### Stripe API failures

`listSubscriptionsForAdmin()` and `listInvoicesForAdmin()` are wrapped in try/catch — if Stripe returns an auth error, rate-limit, or transient failure, the admin page renders with empty lists and an inline hint rather than crashing.

### Team deletion

`deleteTeam` removes the `team_members` rows pointing at the team first, then removes the `teams` row itself. It does **not** touch Stripe subscriptions — cancel those from the Stripe Dashboard before deleting the team, or the Stripe-side objects will orphan.

### User deactivation

Admin "Deactivate" runs the same soft-delete logic as self-service account deletion:

```sql
UPDATE users SET
  deleted_at = NOW(),
  email = CONCAT(email, '-', id, '-deleted')   -- preserve uniqueness
WHERE id = ?;
```

The row stays visible in `/admin/users` with a `deleted` badge and reduced opacity.

### Plan creation with Stripe

When a new plan is saved without a `stripePriceId`, `savePlan` calls Stripe to create a Product and Price object, then stores both IDs in `plans.stripeProductId` and `plans.stripePriceId`. Existing prices are **immutable** in Stripe — editing price via the admin form will create a *new* Stripe Price object if the amount or interval changes.

### Server Actions pattern

Every mutation endpoint in `app/(admin)/admin/actions.ts` is wrapped with `validatedActionWithAdmin(zodSchema, handler)`, which:

1. Parses `FormData` through the Zod schema
2. Resolves the current user and asserts `platformRole === 'admin'`
3. Calls the handler with the parsed data + admin user object
4. Returns `{ error }` or `{ success }` to the client `useActionState` form

The same factory (`validatedActionWithUser`, `validatedAction`) is shared with the login actions in `app/(login)/actions.ts`.

### Build-time safety

`app/(admin)/admin/layout.tsx` exports `export const dynamic = 'force-dynamic'`, which tells Next.js to render admin routes on every request and never statically prerender them. This keeps Stripe and Postgres out of the production build step.

## Multilingual (i18n)

The app supports runtime-managed locales: the `locales` table is the language registry, `translations` stores per-entity content translations (settings / plans / email templates), and UI strings come from `lib/locales/<code>.json` with automatic fallback to English.

- URLs: default locale has no prefix (`/models`), other enabled locales use `/<code>/models` (`/zh/models`, `/ja/models`); `/admin` and `/api` are never prefixed.
- SEO: every public page emits a localized `canonical` plus `hreflang` alternates for all enabled locales and `x-default`; `/sitemap.xml` mirrors the same alternates. See `lib/i18n-seo.ts`.
- Admin editing: language switcher in `/admin` (cookie `admin_locale`), per-language tabs in settings/plan/email forms, translation center `/admin/translations` with coverage, dialog editing, CSV/JSON import (preview then transactional apply) and export, language management in `/admin/languages`.
- Client bundle: only the current locale's merged messages are sent from the server to `LocaleProvider`; dictionaries stay server-only.
- Adding a language needs no code change or migration: register it in `/admin/languages` (optional `lib/locales/<code>.json` dictionary file), then import content translations via the translation center. See the operations guide: [docs/I18N_OPERATIONS.md](docs/I18N_OPERATIONS.md) (新语言操作手册、翻译 CSV/JSON 规范、缓存与校验脚本).
- Verification scripts: `node lib/intelligence/i18n.check.mjs`, `node lib/intelligence/translation.check.mjs`, `node lib/intelligence/i18n-drill.check.mjs`, `node lib/intelligence/ui-workbench.check.mjs`.

## Testing Payments

To test Stripe payments, use the following test card details:

- Card Number: `4242 4242 4242 4242`
- Expiration: Any future date
- CVC: Any 3-digit number

## Going to Production

When you're ready to deploy your SaaS application to production, follow these steps:

### Set up a production Stripe webhook

1. Go to the Stripe Dashboard and create a new webhook for your production environment.
2. Set the endpoint URL to your production API route (e.g., `https://yourdomain.com/api/stripe/webhook`).
3. Select the events you want to listen for (e.g., `checkout.session.completed`, ` customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`).

### Deploy to Vercel

1. Push your code to a GitHub repository.
2. Connect your repository to [Vercel](https://vercel.com/) and deploy it.
3. Follow the Vercel deployment process, which will guide you through setting up your project.

### Add environment variables

In your Vercel project settings (or during deployment), add all the necessary environment variables. Make sure to update the values for the production environment, including:

1. `BASE_URL`: Set this to your production domain.
2. `STRIPE_SECRET_KEY`: Use your Stripe secret key for the production environment.
3. `STRIPE_WEBHOOK_SECRET`: Use the webhook secret from the production webhook you created in step 1.
4. `POSTGRES_URL`: Set this to your production database URL.
5. `AUTH_SECRET`: Set this to a random string. `openssl rand -base64 32` will generate one.

### Docker / Worker deployment

Container and distributed-worker deployment artifacts live at the repository root:

- `Dockerfile` — Next.js web + control plane image
- `worker/Dockerfile` — standalone BullMQ worker image (build context: repository root)
- `docker-compose.example.yml` — web + worker replicas + Redis (+ optional local PostgreSQL) reference topology
- `.dockerignore` — never sends `.env`, `worker/.env`, secrets or local artifacts into images

Web and worker configuration are separated:

- Root `.env` (template `.env.example`) — website/control-plane settings only
- `worker/.env` (template `worker/.env.example`) — worker-only settings (`REDIS_URL`, `INTERNAL_API_URL`, `WORKER_API_KEY`, `WORKER_*` tuning); the worker process reads only this file (or injected env vars), never the website `.env`

Runbooks and checklists:

- [docs/DEPLOYMENT_RUNBOOK.md](docs/DEPLOYMENT_RUNBOOK.md) — environment reference, migrations, Redis, worker issuance/scaling, cron jobs, reverse proxy, monitoring/alerting
- [docs/BACKUP_RECOVERY.md](docs/BACKUP_RECOVERY.md) — PostgreSQL + Redis backup, restore and recovery runbooks
- [docs/PRODUCTION_READINESS_CHECKLIST.md](docs/PRODUCTION_READINESS_CHECKLIST.md) — pre-launch checklist with evidence

## Database Schema

```
users ──┬── teamMembers ── teams ──┬── activityLogs
        │                           └── invitations
        └── invitations

plans          -- pricing plans, mirrors Stripe Product + Price
settings       -- key/value: siteName, announcement, signupEnabled
```

### Seed data

`pnpm db:seed` creates:
- 1 default user (`test@test.com` / `admin123`)
- 1 default team owned by that user
- 3 sample plans (Free / Pro / Enterprise)
- 1 admin-role bootstrap if no admin exists

## Project Structure

```
app/
├── (login)/actions.ts, sign-in/, sign-up/     -- JWT auth server actions
├── (dashboard)/                                 -- logged-in user routes
│   ├── layout.tsx                               -- sidebar nav
│   ├── pricing/                                 -- Stripe Checkout entry
│   ├── general/, security/, activity/           -- account pages
│   └── page.tsx                                 -- dashboard home
├── (admin)/                                     -- admin panel (force-dynamic)
│   ├── admin/actions.ts                        -- admin-only server actions
│   ├── admin/layout.tsx                        -- sidebar + mobile top bar
│   ├── admin/page.tsx                          -- overview dashboard
│   ├── admin/users/, teams/, plans/, orders/,
│   │        settings/                           -- list pages
│   └── admin/teams/[id]/page.tsx               -- team detail
└── api/stripe/{checkout,webhook}/route.ts       -- Stripe callbacks

lib/
├── auth/  session.ts, middleware.ts            -- JWT, hash, validatedAction factories
├── db/    schema.ts, queries.ts, drizzle.ts, migrations/, seed.ts
├── payments/stripe.ts                          -- Stripe client + MRR/sync helpers
├── settings.ts                                 -- app settings (siteName, announcement, signupEnabled)
└── utils.ts                                    -- cn() helper

middleware.ts                                    -- Next.js edge middleware (route guard + session refresh)
```

## Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | Start dev server with Turbopack |
| `pnpm build` | Production build |
| `pnpm start` | Run production build |
| `pnpm db:setup` | Create `.env` from `.env.example` |
| `pnpm db:generate` | Generate Drizzle migration files from schema changes |
| `pnpm db:migrate` | Apply pending migrations |
| `pnpm db:seed` | Seed with default user/team/plans |
| `pnpm db:studio` | Launch Drizzle Studio GUI at localhost:4983 |
| `pnpm worker:build` | Compile the worker to `worker/dist` |
| `pnpm worker:start` | Run the compiled worker (reads `worker/.env` or injected env) |
| `pnpm worker:credential -- --name local-worker --write-env` | Issue a worker credential and write `WORKER_API_KEY` to `worker/.env` |

## Other Templates

While this template is intentionally minimal and to be used as a learning resource, there are other paid versions in the community which are more full-featured:

- https://achromatic.dev
- https://shipfa.st
- https://makerkit.dev
- https://zerotoshipped.com
- https://turbostarter.dev
