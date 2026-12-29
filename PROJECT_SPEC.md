# PROJECT SPECIFICATION
# AI API Pricing & Cost Intelligence

## 1. Project Mission

Transform the existing repository:

https://github.com/lazyabp/ai-saas-intelligence

into a production-oriented AI API Pricing & Cost Intelligence platform.

Product positioning:

"Compare AI API pricing, estimate real usage costs, and track pricing changes across providers."

Target users:
- Global AI developers
- Independent developers
- Small SaaS teams
- AI application founders
- Technical decision-makers

Default language: English.
Secondary language: Chinese.

The product must be data-driven. Do not build a static mockup or a generic SaaS directory.

## 2. Non-negotiable Development Rules

1. Read the entire existing codebase before modifying it.
2. Read and obey AGENTS.md.
3. Preserve existing authentication, database infrastructure, RBAC and reusable SaaS components unless a documented technical reason requires changes.
4. Do not replace Drizzle with Prisma.
5. Do not replace PostgreSQL.
6. Do not upgrade or downgrade dependencies without approval.
7. Do not install dependencies without approval.
8. Do not modify global system configuration.
9. Do not create files outside the project directory.
10. Do not delete existing features without documenting the reason and obtaining approval.
11. Never invent provider names, model IDs, prices, pricing conditions or official URLs.
12. Never publish unverified prices.
13. Never overwrite historical price records.
14. Never use JavaScript floating-point arithmetic for monetary calculations.
15. Every price must be traceable to an official source.
16. Every administrative mutation must be authorized on the server.
17. Never expose secret keys to browser code.
18. Never claim that a feature is complete without running its tests.

## 3. Existing Technology Stack

Preserve the existing stack:

- Next.js App Router
- React
- TypeScript
- Tailwind CSS
- PostgreSQL
- Drizzle ORM
- Zod
- jose JWT authentication
- bcrypt password hashing
- SWR
- Existing UI components
- Existing i18n infrastructure

Inspect actual installed versions before making implementation decisions.

## 4. Product Modules

### Module A: Provider Intelligence

Manage AI API providers.

Fields:
- id
- slug
- name
- website
- pricing_url
- documentation_url
- provider_category
- supported_modalities
- verification_status
- last_verified_at
- created_at
- updated_at

### Module B: Model Intelligence

Manage provider-specific models.

Fields:
- id
- supplier_id
- model_id
- slug
- model_name
- modality
- input_modalities
- output_modalities
- model_status
- context_window
- source_url
- created_at
- updated_at

Model IDs must be unique within their provider.

A model offered by different providers must be represented by separate provider-model records.

### Module C: Pricing Intelligence

Support pricing types:

- input_tokens
- output_tokens
- cached_input_tokens
- cache_write_tokens
- image_output
- audio_input
- audio_output
- audio_minute
- characters
- gpu_second
- request
- other

Each pricing record must include:

- model_id
- rate_type
- amount
- currency
- billing_unit
- conditions
- effective_from
- effective_to
- verified_at
- source_url
- verification_status
- confidence
- created_at

Use PostgreSQL NUMERIC for monetary values.

Use an appropriate decimal arithmetic library or equivalent tested decimal implementation.

Do not force image, audio, video or GPU pricing into token pricing units.

### Module D: Pricing Conditions

Support conditions such as:

- region
- service_tier
- context_length_band
- cache_state
- cache_write_duration
- batch_mode
- quantization
- resolution
- peak_or_off_peak
- minimum_usage
- currency
- other provider-specific conditions

Conditions must be represented in a structured and extensible way.

Do not discard provider-specific pricing conditions.

### Module E: Price History

Price history is immutable.

When a price changes:
1. Preserve the old record.
2. Set its effective_to.
3. Create a new price version.
4. Store the source.
5. Store verification time.
6. Store the reviewer and change reason.

Do not overwrite historical prices.

### Module F: Cost Calculator

Support:

- monthly requests
- average input tokens
- average output tokens
- cache hit ratio
- cached token pricing
- batch pricing where applicable
- selected providers
- selected models

Calculate:
- estimated monthly cost
- estimated daily cost
- average cost per 1,000 requests
- provider cost comparison
- cost difference and percentage

Use decimal arithmetic.

Always display assumptions and source pricing.

Label all results as estimates.

Do not calculate when required pricing conditions are missing.

### Module G: Model Comparison

Allow comparison of multiple models.

Compare:
- input pricing
- output pricing
- cached input pricing
- supported modalities
- context window when verified
- provider
- pricing conditions
- last verified time
- estimated cost for a common workload

Do not compare incompatible billing units.

### Module H: Pricing Change Monitoring

Build a provider-specific collection system.

Each provider must have its own parser.

Workflow:

1. Fetch official pricing pages.
2. Save raw snapshots.
3. Calculate content hashes.
4. Detect page changes.
5. Parse structured pricing candidates.
6. Validate candidate records.
7. Create review tasks.
8. Require human approval.
9. Publish approved price changes.
10. Preserve history.

Page changes do not automatically mean price changes.

Parser errors must never overwrite current prices.

Automatic collection must not publish unverified pricing.

Respect website terms, robots.txt and reasonable request rates.

Use domain allowlists to prevent SSRF.

Do not bypass login systems, CAPTCHA or paywalls.

### Module I: Administration

Build admin pages for:

- providers
- models
- prices
- price conditions
- official sources
- snapshots
- collection runs
- change candidates
- review logs

Support search, filtering, pagination and status management.

Only authorized administrators can modify official pricing data.

### Module J: User Features

Later-stage features:

- watchlists
- saved comparisons
- price alerts
- user dashboard
- subscription plans
- Stripe billing

Do not prioritize billing before the public intelligence features are reliable.

## 5. Public Routes

Implement:

/
 /providers
 /providers/[slug]
 /models
 /models/[slug]
 /compare
 /calculator
 /changes
 /methodology
 /about

Authenticated routes:

/dashboard
/dashboard/watchlists
/dashboard/alerts
/dashboard/settings

Administrative routes:

/admin
/admin/suppliers
/admin/models
/admin/prices
/admin/sources
/admin/monitoring
/admin/reviews

Preserve existing authentication and localization conventions.

## 6. Database Requirements

Use Drizzle ORM and PostgreSQL.

Add independent intelligence tables without breaking existing SaaS tables.

Create indexes for:
- provider slug
- provider/model ID
- model slug
- price model ID
- pricing rate type
- verification status
- effective dates
- source page ID
- snapshot timestamps

Use foreign keys and appropriate uniqueness constraints.

Generate migrations using the repository's existing migration workflow.

Never rely only on schema push for production migrations.

## 7. API Requirements

Implement:

GET /api/intelligence/providers
GET /api/intelligence/models
GET /api/intelligence/models/[slug]
GET /api/intelligence/prices
POST /api/intelligence/compare
POST /api/intelligence/calculate
GET /api/intelligence/changes

Admin APIs must support:
- provider management
- model management
- pricing management
- collection execution
- review approval/rejection

Validate all input with Zod.

Use server-side authorization.

Use consistent API response formats.

Implement pagination, query limits and error handling.

## 8. SEO and Frontend

Public pages must support:

- Server-side rendering where appropriate
- Dynamic metadata
- Canonical URLs
- Sitemap
- Robots rules
- Structured data only when semantically valid
- Responsive layouts
- Accessible controls
- Loading states
- Empty states
- Error states

Never hardcode production prices in UI components.

All pricing data must come from the database.

## 9. Development Phases

Execute strictly in this order:

Phase 0: Full codebase audit.
Phase 1: Database schema and migrations.
Phase 2: Provider and model management.
Phase 3: Pricing database and calculator.
Phase 4: Public frontend.
Phase 5: Collection and monitoring.
Phase 6: User features and billing.
Phase 7: Production testing and deployment.

Do not skip phases.

Do not implement all modules in one large unreviewed change.

At the end of each phase:
- Summarize changed files.
- Explain architectural decisions.
- List dependencies added or proposed.
- Run relevant tests.
- Report test results.
- List remaining issues.
- Wait for approval before proceeding to the next phase.

## 10. Testing Requirements

Include:

- Unit tests for decimal calculations.
- Unit tests for pricing condition validation.
- Integration tests for database queries.
- API tests for public and admin routes.
- Permission and authorization tests.
- Historical pricing tests.
- Collector parser tests using saved fixtures.
- Snapshot change detection tests.
- Duplicate collection tests.
- End-to-end tests for calculator and comparison pages.
- Production build verification.

Required test scenarios:

A. Cached and uncached input tokens must be calculated separately.

B. Different regions must not be mixed.

C. Different service tiers must not be mixed.

D. A page content change without a pricing change must not create a published price change.

E. A parser failure must not overwrite an existing price.

F. Re-running the same collection job must not create duplicate published changes.

G. Rejected candidates must leave current prices unchanged.

H. Unauthorized users must not access administrative mutations.

I. Historical prices must remain queryable after updates.

J. Missing prices must never be treated as zero prices.

## 11. Completion Criteria

A phase is complete only when:

- Implementation is present.
- TypeScript checks pass.
- Relevant tests pass.
- Existing functionality remains intact.
- No undocumented dependency changes exist.
- No fake production data exists.
- Documentation is updated.

Do not report completion based on code generation alone.

## 12. First Task

Start with Phase 0 only.

Do not modify code.

Read AGENTS.md, README.md, package.json, database schema, authentication, middleware, existing routes, components and migrations.

Generate:

- docs/PROJECT_AUDIT.md
- docs/EXISTING_ARCHITECTURE.md
- docs/DEPENDENCY_AUDIT.md
- docs/REFACTOR_PLAN.md

Run existing non-destructive checks where possible.

Report the exact baseline status and wait for approval.

Do not proceed to Phase 1 until explicitly authorized.