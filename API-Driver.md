# Project: AI API Pricing & Cost Intelligence
# Architecture Refactoring: API + Distributed Worker System

You are acting as a senior backend architect, distributed systems engineer, and full-stack TypeScript engineer.

Your task is to refactor the existing AI API Pricing & Cost Intelligence project into a decoupled architecture based on:

- Web Application
- Backend API / Control Plane
- Message Queue
- Independent Worker Processes
- Shared PostgreSQL Database
- Object Storage (only if required)

The main objective is to completely separate time-consuming data collection, parsing, price monitoring, and data validation workloads from the user-facing web application.

This is a production-oriented architecture, not a prototype.

---

# 1. EXISTING PROJECT CONTEXT

The project is built on an existing open-source SaaS starter repository.

Expected technology stack includes:

- Next.js App Router
- React
- TypeScript
- PostgreSQL
- Drizzle ORM
- Zod
- Tailwind CSS
- Existing authentication and team management
- Existing subscription and Stripe infrastructure

Do not assume the repository still matches this description.

You MUST inspect the actual source code before making architectural decisions.

Read and follow:

- AGENTS.md
- README.md
- package.json
- Existing database schema
- Existing migrations
- Authentication implementation
- API routes
- Existing SaaS subscription system
- Existing environment configuration

Preserve existing functionality unless an explicitly approved migration requires changing it.

Do not replace the existing SaaS foundation.

Do not upgrade or downgrade framework versions without approval.

Do not install dependencies without first checking whether they already exist and documenting why additional dependencies are necessary.

---

# 2. TARGET ARCHITECTURE

Separate the system into four logical layers.

## Layer A: Web Application

Responsibilities:

- User interface
- User authentication
- Subscription management
- Provider and model browsing
- Pricing comparison
- Cost calculator
- User watchlists
- Notification preferences
- Admin dashboard
- Collection task management interface
- Monitoring status interface

The Web Application MUST NOT:

- Perform long-running crawling operations.
- Execute provider pricing page parsers.
- Perform recurring monitoring loops.
- Directly execute background collection jobs.
- Wait for a complete collection task before responding to a user request.

All background work must be submitted asynchronously.

The web application should submit a request, receive a task ID, and display task status independently.

## Layer B: Backend API / Control Plane

Responsibilities:

- Accept collection and monitoring requests.
- Validate and authorize requests.
- Create background jobs.
- Publish jobs to the queue.
- Manage job status.
- Validate worker results.
- Persist approved results.
- Manage worker registration and health information.
- Provide administrative task controls.
- Provide monitoring statistics.

The API should be stateless wherever practical.

Use the existing Next.js backend infrastructure if appropriate.

Do not introduce a separate backend service unless the audit demonstrates a concrete technical reason.

If a separate API service is recommended, document the reason and migration cost before implementation.

## Layer C: Message Queue

Evaluate and implement an appropriate queue system.

Preferred initial candidate:

Redis + BullMQ.

However, inspect existing dependencies and infrastructure before selecting it.

The queue must support:

- Asynchronous job submission.
- Multiple concurrent workers.
- Retry policies.
- Exponential backoff.
- Job priority.
- Delayed jobs.
- Job timeout.
- Failed job tracking.
- Dead-letter handling or an equivalent failed-job recovery mechanism.
- Idempotent job execution.
- Graceful worker shutdown.

Do not use PostgreSQL as an improvised high-frequency polling queue unless there is a documented justification.

Queue messages should contain identifiers and execution parameters, not large HTML documents or unrestricted raw page content.

## Layer D: Independent Worker Processes

Workers must run independently of the Next.js web application.

They must be executable as standalone Node.js processes.

Each worker should:

1. Connect to the queue.
2. Register its worker identity and capabilities.
3. Receive assigned jobs.
4. Execute the requested task.
5. Collect and parse source information.
6. Validate parsed results.
7. Submit structured results.
8. Update execution status.
9. Handle failures safely.
10. Continue processing available jobs.

Workers must not contain user-facing business logic or subscription authorization logic.

Workers must not directly expose public HTTP endpoints.

Worker concurrency must be configurable.

Multiple workers should be able to run on separate machines or containers.

Adding more workers must not require changes to the Web Application.

---

# 3. JOB TYPES

Implement a typed job system.

Initial supported job types:

1. provider_page_collection
2. provider_price_collection
3. model_metadata_collection
4. price_change_detection
5. source_snapshot_creation
6. candidate_validation
7. manual_collection
8. scheduled_collection
9. monitoring_check
10. failed_job_recovery

Each job must have:

- job_id
- job_type
- provider_id
- model_id (optional)
- source_page_id (optional)
- priority
- payload
- created_at
- scheduled_at
- attempt_count
- status
- timeout
- idempotency_key

Use Zod or the existing validation library to validate job payloads.

Define explicit TypeScript types for all job payloads and results.

Do not use unrestricted `any` for job contracts.

---

# 4. PROVIDER ADAPTER ARCHITECTURE

Each AI provider must have an independent adapter.

Suggested interface:

ProviderAdapter:

- providerSlug
- collectPricing()
- collectModels()
- collectSourcePage()
- parsePricing()
- parseModelMetadata()
- normalizeResult()
- validateResult()

Each provider adapter must be isolated from the queue implementation and the web application.

Initial provider adapters:

- OpenAI
- Anthropic
- Google Gemini
- DeepSeek
- Mistral

Do not assume that all providers use the same pricing structure.

Support different billing units, including:

- Input tokens
- Output tokens
- Cached input tokens
- Cache writes
- Image generation
- Audio input
- Audio output
- Video
- Characters
- Requests
- GPU seconds

Never force non-token billing into token-based pricing.

Preserve pricing conditions, including:

- Region
- Context length
- Service tier
- Batch mode
- Cache state
- Cache write duration
- Resolution
- Other provider-specific conditions

Do not invent missing pricing data.

Do not convert missing values to zero.

Provider adapters must not silently overwrite existing verified prices.

---

# 5. JOB EXECUTION AND CONCURRENCY

Implement reliable multi-worker execution.

Requirements:

- Configurable concurrency per worker process.
- Configurable global concurrency limits.
- Provider-specific concurrency limits.
- Provider-specific request rate limits.
- Job timeout.
- Retry with exponential backoff and jitter.
- Graceful shutdown.
- Worker heartbeat.
- Job lease or queue lock management.
- Recovery of stalled jobs.
- Duplicate execution protection.
- Idempotent result persistence.

A worker crash must not permanently lose a job.

A worker that becomes unavailable must not retain a job indefinitely.

A task that is delivered more than once must not create duplicate price history entries.

Use idempotency keys and database uniqueness constraints where appropriate.

Do not assume that queue delivery is exactly once.

Design for at-least-once delivery with idempotent processing.

Avoid unbounded parallel requests to provider websites.

Respect robots.txt where applicable, website terms, rate limits, and reasonable access frequency.

Never bypass CAPTCHA, authentication, paywalls, or access restrictions.

Implement request timeouts, response-size limits, safe redirects, and bounded retries.

Protect against SSRF:

- Allow only approved provider domains.
- Validate URLs server-side.
- Reject private IP ranges and localhost.
- Revalidate redirect destinations.
- Do not let user-controlled URLs reach unrestricted network requests.

---

# 6. RESULT INGESTION AND DATA VALIDATION

Workers should return structured results to the Control Plane.

A worker result must include:

- job_id
- worker_id
- provider_slug
- source_url
- collected_at
- HTTP status
- content hash
- parser version
- structured extracted data
- validation status
- error information if applicable

The Control Plane must validate all incoming results.

Do not blindly trust worker-submitted data.

Validate:

- Provider identity.
- Model identity.
- Billing unit.
- Currency.
- Numeric precision.
- Price conditions.
- Source URL.
- Collection timestamp.
- Parser version.
- Data schema.

Use PostgreSQL NUMERIC for monetary values.

Do not use JavaScript floating-point arithmetic for authoritative price calculations.

A successful collection does not mean a price change is verified.

---

# 7. PRICE CHANGE WORKFLOW

Implement the following state machine:

fetched
-> parsed
-> validation_pending
-> review_pending
-> approved
-> published
-> historical

Alternative terminal state:

rejected

The workflow must distinguish:

- Web page changed.
- Pricing-related content changed.
- Parsed price changed.
- Verified price changed.
- Published price change.

A page content hash difference alone must never trigger a verified price-change notification.

When a price change is detected:

1. Save the original source snapshot.
2. Save the newly parsed result.
3. Compare it with the latest applicable verified price.
4. Compare currency, billing unit, and pricing conditions.
5. Generate a change candidate.
6. Send it through validation and review.
7. Publish only after approval.
8. Create a new price history version.
9. Trigger notifications for subscribed users.

Never overwrite historical price records.

Use effective_from and effective_to to preserve historical pricing versions.

---

# 8. MONITORING AND USER WATCHLISTS

Monitoring must be centralized.

Do not create a separate crawler for each user.

The system should collect each provider/model source according to a shared schedule.

User watchlists should determine notification subscriptions, not duplicate collection jobs.

Implement:

- Shared provider monitoring schedules.
- Model-level watchlists.
- Price change subscriptions.
- Notification preferences.
- Notification deduplication.
- Email notification queue.
- In-app notification records.
- Notification delivery status.

Only verified and published price changes should trigger normal user notifications.

Detected but unverified changes must be clearly labeled.

Avoid sending duplicate notifications for the same published price change.

---

# 9. DATABASE DESIGN

Audit the existing schema before adding tables.

Preserve existing tables and relationships.

Evaluate whether the existing business tables are sufficient.

Potential tables include:

- ai_suppliers
- ai_models
- ai_price_rates
- ai_price_conditions
- ai_price_history
- ai_source_pages
- ai_page_snapshots
- ai_change_candidates
- ai_review_logs
- ai_collection_runs
- ai_watchlists
- ai_watchlist_items
- ai_alert_rules
- ai_notifications
- ai_notification_deliveries
- worker_instances
- worker_heartbeats
- collection_job_logs

Do not blindly create duplicate tables.

Define:

- Primary keys.
- Foreign keys.
- Unique constraints.
- Appropriate indexes.
- Job status indexes.
- Provider/model lookup indexes.
- Historical pricing indexes.
- Idempotency constraints.

Use database migrations.

Never modify production schema manually without a migration.

---

# 10. API DESIGN

Design versioned internal API endpoints.

Suggested endpoint groups:

## Collection jobs

POST /api/v1/admin/collection-jobs

GET /api/v1/admin/collection-jobs

GET /api/v1/admin/collection-jobs/:id

POST /api/v1/admin/collection-jobs/:id/retry

POST /api/v1/admin/collection-jobs/:id/cancel

## Worker communication

POST /api/v1/internal/workers/register

POST /api/v1/internal/workers/heartbeat

POST /api/v1/internal/workers/results

POST /api/v1/internal/workers/failures

## Monitoring

GET /api/v1/admin/monitoring/overview

GET /api/v1/admin/monitoring/providers

GET /api/v1/admin/monitoring/workers

GET /api/v1/admin/monitoring/failed-jobs

## User watchlists

POST /api/v1/watchlists

POST /api/v1/watchlists/:id/items

DELETE /api/v1/watchlists/:id/items/:itemId

GET /api/v1/watchlists/:id

These are proposed endpoint names, not mandatory if the existing project has a better routing convention.

Use authentication and role-based authorization.

Internal worker endpoints must require strong service authentication.

Use separate worker credentials.

Support credential rotation and revocation.

Never expose worker secrets to browser code.

Never allow unauthenticated workers to submit results.

Validate request schemas and impose request-size limits.

---

# 11. WORKER DEPLOYMENT

Workers must be independently deployable.

Create a dedicated worker package or application directory based on the actual repository structure.

Possible structure:

apps/
  web/
  worker/

or:

src/
  app/
  worker/
  lib/

Do not force a monorepo migration unless the existing project requires it.

Provide:

- Worker entry point.
- Worker configuration.
- Environment variable validation.
- Logging.
- Health reporting.
- Graceful shutdown.
- Dockerfile.
- Example Docker Compose configuration.
- Deployment documentation.

Worker settings must be configurable:

WORKER_ID
WORKER_CONCURRENCY
WORKER_PROVIDER_LIMIT
WORKER_POLL_INTERVAL
WORKER_SHUTDOWN_TIMEOUT
REDIS_URL
DATABASE_URL
INTERNAL_API_URL
WORKER_API_KEY

These names are suggestions; reuse existing conventions where appropriate.

Never commit real secrets.

Provide `.env.example` with placeholder values only.

Support running multiple worker instances:

worker-1
worker-2
worker-3

Each instance must use an independent identity.

The system must not require a fixed number of workers.

---

# 12. OBSERVABILITY AND ADMIN DASHBOARD

Add monitoring for:

- Active workers.
- Offline workers.
- Worker heartbeat age.
- Active jobs.
- Pending jobs.
- Completed jobs.
- Failed jobs.
- Stalled jobs.
- Average execution time.
- Retry count.
- Provider collection success rate.
- Parser failure rate.
- Price validation failure rate.
- Notification delivery success rate.

Admin interface should include:

- Worker overview.
- Job queue overview.
- Job detail.
- Failed job list.
- Retry operation.
- Cancel operation.
- Provider collection history.
- Price change review queue.

Do not expose sensitive worker credentials or internal network details in the UI.

---

# 13. PERFORMANCE AND RELIABILITY

The architecture must ensure that:

- Long-running collection jobs do not block user requests.
- Worker concurrency can be scaled independently.
- Web application performance is independent of collection workload.
- Queue outages do not crash the website.
- Worker outages do not prevent users from viewing existing data.
- Database connection pools are bounded.
- API requests have appropriate timeouts.
- Large collection results are processed safely.
- Retry storms are prevented.
- Duplicate jobs are controlled.

Implement graceful degradation.

If the queue is unavailable, the user-facing website should continue serving existing database data.

New background tasks should fail with a clear error or be safely deferred.

Do not silently report a task as successful when it has not been queued.

---

# 14. TESTING REQUIREMENTS

Implement tests for:

1. Job creation.
2. Job validation.
3. Job submission.
4. Multiple concurrent workers.
5. Worker heartbeat.
6. Worker crash recovery.
7. Job timeout.
8. Retry behavior.
9. Duplicate job delivery.
10. Idempotent result ingestion.
11. Provider rate limiting.
12. Parser failure.
13. Invalid price data.
14. Price history versioning.
15. Price change review.
16. Notification deduplication.
17. Worker authentication.
18. Unauthorized result submission.
19. Queue outage.
20. Database connection failure.

Include integration tests for running multiple worker instances.

Do not claim a feature is complete unless it has been tested.

Report tests that could not be executed and explain why.

---

# 15. IMPLEMENTATION PHASES

Do not implement everything in one uncontrolled operation.

Follow the phases below.

## Phase 0: Architecture Audit

Read the existing project.

Produce:

- docs/WORKER_ARCHITECTURE_AUDIT.md
- docs/WORKER_ARCHITECTURE_PROPOSAL.md
- docs/DATABASE_IMPACT_ANALYSIS.md
- docs/SECURITY_IMPACT_ANALYSIS.md
- docs/MIGRATION_PLAN.md

Do not modify application code.

Do not install dependencies.

Do not modify database schema.

Wait for approval.

## Phase 1: Queue and Worker Foundation

Implement:

- Queue infrastructure.
- Typed job contracts.
- Worker entry point.
- Worker registration.
- Heartbeats.
- Logging.
- Graceful shutdown.
- Basic health monitoring.

Create a simple test job.

Verify that multiple worker instances can process jobs concurrently.

Do not implement all provider parsers yet.

Provide a test report.

Wait for approval.

## Phase 2: Control Plane API

Implement:

- Job creation.
- Job status.
- Retry and cancellation.
- Internal worker authentication.
- Result submission.
- Result validation.

Test API and worker communication.

Wait for approval.

## Phase 3: Provider Collection Adapters

Migrate existing collection logic into independent provider adapters.

Start with:

- OpenAI
- Anthropic
- Google Gemini
- DeepSeek
- Mistral

Do not duplicate existing parser logic.

Do not invent prices.

Test each provider adapter separately.

Wait for approval.

## Phase 4: Price Monitoring and Validation

Implement:

- Scheduled collection.
- Source snapshots.
- Content hashing.
- Price change detection.
- Change candidate creation.
- Review workflow.
- Historical price versioning.

Ensure page changes do not automatically become verified price changes.

Wait for approval.

## Phase 5: Watchlists and Notifications

Implement:

- Model watchlists.
- Monitoring limits.
- Alert preferences.
- In-app notifications.
- Email notifications.
- Deduplication.

Integrate with existing subscription entitlements.

Wait for approval.

## Phase 6: Admin Dashboard

Implement:

- Worker management.
- Queue management.
- Job management.
- Collection logs.
- Failure management.
- Monitoring metrics.
- Review queue.

Wait for approval.

## Phase 7: Production Deployment

Provide:

- Docker configuration.
- Worker scaling instructions.
- Environment configuration.
- Database migration instructions.
- Redis deployment instructions.
- Backup and recovery procedures.
- Monitoring and alerting instructions.
- Production readiness checklist.

Do not deploy or modify production infrastructure without explicit approval.

---

# 16. NON-NEGOTIABLE RULES

1. Preserve existing authentication and SaaS subscription functionality.
2. Do not expose internal worker APIs publicly without authentication.
3. Do not put long-running collection operations inside Next.js request handlers.
4. Do not let each user trigger duplicate provider crawling.
5. Do not trust worker results without validation.
6. Do not publish unverified pricing data.
7. Do not overwrite price history.
8. Do not use JavaScript floating-point arithmetic for authoritative monetary calculations.
9. Do not allow unrestricted worker concurrency.
10. Do not allow arbitrary URLs to be crawled.
11. Do not hardcode secrets.
12. Do not silently drop failed jobs.
13. Do not claim untested functionality is complete.
14. Do not upgrade dependencies without approval.
15. Do not skip implementation phases.

If any requirement conflicts with the existing architecture, stop and document the conflict instead of making an irreversible change.

---

# 17. FINAL ACCEPTANCE CRITERIA

The architecture is acceptable only when:

- The Web Application can operate independently of Worker processes.
- Multiple workers can run concurrently.
- Workers can be added or removed without changing application code.
- Jobs survive temporary worker failures.
- Duplicate job delivery does not create duplicate business records.
- Provider rate limits are respected.
- Worker results are validated before persistence.
- Price history is immutable.
- Price change review is enforced.
- User watchlists do not create duplicate collection workloads.
- Queue failures do not prevent users from browsing existing data.
- Admins can inspect worker health and failed jobs.
- All implemented functionality has corresponding test evidence.

At the end of each phase, provide:

1. Files created.
2. Files modified.
3. Architectural decisions.
4. Database changes.
5. Dependencies added or changed.
6. Tests executed.
7. Test results.
8. Known limitations.
9. Remaining risks.
10. Exact next steps.

STOP after each phase and wait for explicit approval before proceeding.

Start with Phase 0 only.