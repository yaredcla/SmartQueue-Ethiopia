# SmartQueue Ethiopia — Implementation Plan

This plan implements the agreed MVP baseline in a testable sequence. The SRS MVP includes business registration/login, business and branch management, barbers/services, QR registration, walk-ins, queue operations, estimates/live tracking, browser notifications, optional manual payment recording, basic reports, and subscription-plan/platform administration. Work is staged so core queue operation is usable early, while all MVP capabilities are delivered before pilot exit. Phase acceptance does not approve unresolved policy by implication; record decisions in `OPEN_QUESTIONS.md` before dependent behavior is built.

## Readiness and first development milestone

**Readiness:** Milestones 1–3 foundations and Milestone 4 public pages, registration, ticket tracking, live updates and feedback are implemented. Staff operating screens, payments, financial reporting, and subscriptions remain unimplemented. Pilot readiness still depends on commercial decisions, hosting and recovery targets, legal and privacy requirements, pilot success thresholds, support contact details, and staff email configuration. Security verification remains outstanding.

**Milestone 1 — Identity and Permissions Foundation: implemented and verified.** Deliverables include the pnpm workspace; Next.js and NestJS shells; PostgreSQL migration runner; staff login/session lookup/logout; password hashing; memberships; four role policies; authorization guard/decorator; and session audit events.

**Milestone 2 — Business and Branch Management: implemented and verified.** The API creates Owner accounts and pending businesses transactionally; supports business profile update and branch list/create/update; represents platform approval separately from business staff; starts each branch's 14-day trial only at approval; provisions initial platform admin through a create-only command; and sends branch-scoped single-use invitations through a configurable HTTPS email API. Staff activate one branch membership; password reset tokens are hashed, single-use and short-lived, password reset revokes sessions, and sessions can be rotated. The web app includes Owner registration, login, business/branch management, platform approval, staff invitations, invitation activation, recovery, and password reset pages. Audit events are protected from UPDATE/DELETE/TRUNCATE by PostgreSQL triggers. Queue, customer, payment, subscription, and public profile/queue behavior remain outside this milestone.

**Verification record (2026-12-04):** `pnpm typecheck` passed; `pnpm lint` passed; `pnpm format:check` passed; `pnpm build` completed; `pnpm db:migrate` applied migration 002; database-backed `pnpm --filter @smartqueue/api test` passed all 11 tests (including M1 auth and M2 onboarding/security tests) with `DATABASE_URL` and `TEST_DATABASE_URL` set to local PostgreSQL. The build emitted a non-failing Next.js warning that its plugin detector did not recognize the flat ESLint configuration; direct ESLint passes. No `pnpm audit` command was run in this milestone. Database integration tests retain test-generated data and audit events; use a dedicated isolated test DB.

## Phase 0 — Product and operational decisions

**Objectives:** resolve decisions that shape schemas, queue correctness, privacy, or pilot operation; validate the highest-risk workflows with a clickable prototype as recommended by the UX specification.

**Deliverables:** resolve any usage limits beyond agreed queue capacity (staff accounts remain unlimited); keep exact subscription pricing deferred until after pilot; confirm pilot success thresholds; close hosting/recovery and applicable legal/privacy decisions; configure the central support contact; prototype findings and initial operational targets. Approved role permissions, queue display, and public-profile fields are settled.

**Dependencies:** product owner, representative Addis Ababa barbershop staff/customers, review of all three source documents.

**Acceptance criteria:** remaining product blockers for the pilot are assigned and tracked; customer/staff journeys cover remote join, dedicated/shared barber assignment, role restrictions, missed turn one/two, reordering, cancellation, public aggregate queue view, trial/grace/post-grace behavior, central support contact, and unavailable notifications; source documents remain unchanged.

## Phase 1 — Foundation and tenant-safe identity

**Objectives:** establish the approved workspace, local environment, deployment skeleton, migration approach, authentication, tenant model, and authorization framework.

**Deliverables:** pnpm workspace; Next.js and NestJS application shells; Docker Compose PostgreSQL; environment/secrets guidance; SQL migrations; staff sessions and rotation; Owner account/business registration; pending platform approval; business and branch profile management; branch memberships and scoped roles; invitations and password recovery; append-only audit protections; ESLint/format/typecheck/test/build scripts. CI checks and API contract conventions remain future setup.

**Dependencies:** approved identity and role scope, plus the agreed TypeScript modular-monolith stack; these are established for the foundation slice.

**Acceptance criteria:** Owner registration creates a pending business and Owner membership in a transaction; branches have no trial until approval and receive 14 days on approval or approved-business creation; Owner access is business-wide, other staff are branch-scoped; invitations and recovery are single-use/expiring with hashed tokens; reset revokes active sessions; session rotation invalidates the prior session; audit mutations fail at the database layer; cross-business and wrong-branch requests are denied. Platform authority remains separate from business staff roles.

## Phase 2 — Branch, services, barber, and operating configuration

**Objectives:** allow an authorized business to configure a branch and its queue catalog.

**Deliverables:** public branch profile/public slug and approved profile fields (written address with external Google Maps link, up to five photos, no promotional fields); branch-specific service catalog and prices/durations; internal barber profiles and availability (no public barber profiles or shop discovery directory); service eligibility; queue settings including barber choice, remote joining, and wait buffer; branch QR/public-link generation.

**Dependencies:** Phase 1; email delivery provider configuration is needed for live staff invitations/recovery. Hosting and recovery targets remain open before production.

**Acceptance criteria:** only authorized branch-scoped roles can manage branch data; public profile returns only the allowlisted fields, address/map link, and at most five photos; public endpoints do not expose barber profiles or discovery; invalid/ineligible barber-service selections are rejected server-side; branch timezone defaults to Africa/Addis_Ababa and timestamps persist in UTC.

## Phase 3 — Transactional queue engine

**Objectives:** implement queue correctness before polishing customer and staff screens.

**Deliverables:** one-open-session-per-branch queue sessions with history; pause/close and cancellation rules; ticket model; walk-in/public ticket creation services with duplicate-active-registration prevention; branch-scoped display numbers; dedicated queue priority, shared-queue fallback, and first-available eligible-barber assignment; allowed state transitions; call/start/complete/cancel; first and second missed-turn behavior; authorized reorder with reason and audit log; idempotency; transaction/outbox events; lane-aware approximate wait: eligible durations ahead plus current service remainder and branch buffer for dedicated lanes; eligible barber capacity for shared tickets; range display when uncertain and refresh on queue/barber changes.

**Dependencies:** confirmed queue-session, pause/close, cancellation, dispatch, and role policies; agreed queue capacity. The approved lifecycle exceptions allow existing `IN_SERVICE` tickets to finish while a branch is paused and against the original session after it is closed.

**Acceptance criteria:** automated integration tests cover transitions, first miss to end of eligible lane, second miss cancellation, concurrent joins/calls/reorders, duplicate-phone prevention and retries, audit records, and tenant/branch boundaries; positions and estimates derive from current eligible queue; failed transactions do not leave partial queue state.

### Milestone 3 staged sequence

Stages are gated: execute and verify each stage before beginning the next. Use a newly created, dedicated disposable PostgreSQL database for all M3 integration tests; never connect to `smartqueue` or `smartqueue_m2_test`, and never delete or mutate audit history.

1. **Queue data foundation:** branch-specific services, barber profiles and service eligibility, queue session/lane/ticket tables, tenant-safe foreign keys, status constraints, partial unique indexes, and audit/event/outbox foundations as required by the approved schema. Verify migrations against the dedicated M3 database and test constraints and tenant scoping.
2. **Transactional session and ticket commands:** open/close/pause/resume sessions; join, cancel, call, start, complete, reorder, and manual close operations; idempotency and transaction/audit behavior. On closing, cancel remaining `WAITING` and `CALLED` tickets, preserve completed history, close the session, and allow an already `IN_SERVICE` ticket to complete against that original closed session. Manual early close requires authorized override and a reason. During branch pause, existing `IN_SERVICE` tickets may complete; all other queue-driven transitions remain paused until resume.
3. **Assignment, availability, and missed turns:** dedicated-first dispatch, automatic first-available eligible barber assignment for shared tickets, breaks, missed-turn grace timers, one-miss requeue and second-miss cancellation. Preserve order through pauses/breaks, prohibit breaks while a barber holds `CALLED` or `IN_SERVICE`, pause applicable grace timers while unavailable, and require authorized staff confirmation for a miss.
4. **Customer capability, private status, and estimates:** enforce 24-hour post-terminal ticket link expiry; customer ticket lookup/cancellation by opaque capability only; private projection and lane-aware wait ranges; duplicate-phone and cross-ticket privacy tests.
5. **Scheduled lifecycle:** use branch operating hours to open one session on each operating day and close it at scheduled time; cancel remaining `WAITING`/`CALLED`, preserve completed history, and allow `IN_SERVICE` completion on the original closed session.
6. **Realtime delivery and final verification:** publish committed branch/ticket updates through the outbox and scoped WebSocket gateway; test reconnect and privacy-safe payloads; then run typecheck, lint, format, all tests, migration checks, and build.

**Progress (2026-12-04): Stages 1–3 complete and verified.** Migrations `003_queue_foundation.sql` through `006_ticket_capability_recovery.sql` were applied to the isolated `smartqueue_m3_test_20261204_a` database. The API now supports transactional session and ticket commands, audited reorder, idempotent registration, automatic dedicated-first/shared-queue dispatch, barber availability and breaks, and staff-confirmed first/second missed turns. The configurable grace period defaults to five minutes; timers freeze during branch pause or barber unavailability, and expiry alone never marks a customer missed. Ticket capabilities are server-generated random values, stored as SHA-256 hashes with AES-256-GCM encrypted retry recovery. Queue writes use database transactions, scoped locks, audit records, and an outbox. Closing cancels `WAITING`/`CALLED`, while `IN_SERVICE` may finish against the closed session; branch pause permits `IN_SERVICE` completion only. The original 16-test API gate passed, along with typecheck, lint, and format checks. Existing `smartqueue` and `smartqueue_m2_test` databases were preserved, and no audit records were deleted or changed.

**Progress (2026-12-04): Stage 4 customer ticket access complete.** Migration `007_ticket_capability_expiry.sql` adds 24-hour terminal capability expiry and a configurable nonnegative branch wait buffer (technical default 0 minutes). Customers can look up and cancel only by submitting their opaque capability; responses contain ticket number/status/position/ahead count and an estimate range only, never customer name, phone, or other ticket data. Cancellation is limited to `WAITING`/`CALLED` tickets in an open session. Stage tests passed on the dedicated M3 database; estimates account for barber-specific lanes and eligible barber workload/capacity.

**Progress (2026-12-04): Stage 5 scheduled lifecycle complete.** The API scheduler opens a session during a configured branch operating window and closes the active session at its scheduled close. It cancels remaining `WAITING`/`CALLED`, retains `IN_SERVICE` for completion against the original closed session, and opens the next operating-day session. Its integration test passed on `smartqueue_m3_test_20261204_a`.

**Progress (2026-12-04): Stage 6 and final Milestone 3 verification complete.** Migration `008_queue_outbox_claims.sql` adds short-lived claims for concurrent-safe outbox delivery. The API publishes generic branch-change signals and capability-authenticated private ticket projections through a Nest WebSocket gateway; the outbox publisher uses at-least-once delivery and supports recovery from expired claims. Outbox privacy, real Nest adapter ticket subscriptions, and dedicated-lane wait-estimate isolation tests passed. Final checks passed: all 20 API tests, workspace typecheck, lint, format check, API build, Next.js production build, and idempotent database migration check. The Next.js build reports a non-failing ESLint plugin detector warning for the existing flat ESLint configuration. Tests and migrations targeted only `smartqueue_m3_test_20261204_a`; existing `smartqueue` and `smartqueue_m2_test` databases and audit history were not modified.

**Queue correction follow-up:** Scheduled closing now includes paused sessions. Migration `009_branch_queue_capacity.sql` sets the branch waiting-ticket capacity to 20 by default. The queue settings endpoint can change it. Shared estimates now model unassigned backlog and dedicated priority. New functional tests cover paused closing, concurrent capacity, shared estimates, concurrent commands, and expired outbox claims. The security review and ticket-link expiry boundary checks remain outstanding.

**Milestone 4, Stage 1:** Public branch profile, active service and aggregate queue read APIs are implemented with migration `010_public_branch_experience.sql`. The migration adds public profile fields and completed-ticket feedback storage. Profile editing remains future work.

**Milestone 4, Stage 2:** `/b/[slug]` renders the public branch profile, service menu, queue overview and photos. The Join queue link leads to the registration flow. Migration `011_service_public_description.sql` adds optional service descriptions, and the public service response includes configured duration.

**Milestone 4, Stage 3:** `/b/[slug]/join` provides service selection, optional eligible barber selection, name and phone entry, review and confirmation. The queue API enforces registration rules and returns a ticket number and private link. Functional registration tests use a fresh disposable database. No new migration is required. Independent security verification remains outstanding.

**Milestone 4, Stage 4:** `/ticket/[reference]` displays the private ticket projection and supports confirmed cancellation while waiting or called. It reconnects to the existing ticket WebSocket and refreshes on reconnection and periodically. Legacy branch ticket links remain usable. Expired or invalid links show an unavailable-link message. No migration is required. Independent security verification remains outstanding.

**Milestone 4 integration:** Public queue and private ticket views refresh on live invalidations and reconnect. Wait estimates use the previous 30 days of completed branch/service durations when at least three observations exist. Completed tickets accept one rating and optional comment, with branch-scoped owner/manager review. Existing migrations cover feedback storage.

**Release readiness:** The last functional run passed typecheck, lint, formatting, production builds, 17 frontend tests and 16 selected API tests. Migrations 001–011 applied to fresh disposable databases. The complete API suite has not been verified in one run, and browser-based accessibility verification remains outstanding. Independent security verification of ticket privacy, live subscriptions and feedback access is required before release. Configure the published support contact and staff email delivery, and resolve deployment and operational decisions in `OPEN_QUESTIONS.md`. No new migration is required for Milestone 4 integration.

## Phase 4 — Customer public journey and private ticket tracking

**Objectives:** deliver remote self-service joining and private ticket visibility.

**Deliverables:** responsive branch page and central SmartQueue support contact; registration flow for name/phone/service/optional eligible barber with Ethiopian phone normalization and duplicate prevention; public queue display with total waiting count and each barber's name, waiting count, availability, and Low/Medium/High workload label at the approved thresholds; privacy notice; written address with Google Maps link; QR/link parity; ticket confirmation/private link expiring 24 hours after completion/cancellation; own-ticket status; realtime and in-page fallback; browser notification attempt; WCAG 2.1 AA validation.

**Dependencies:** Phases 2–3; approved privacy notice. Apply the confirmed 12-month post-last-visit PII retention/anonymization rule, subject to legal or operational requirements.

**Acceptance criteria:** customer can join remotely without GPS/account/app; public queue output matches approved counts, per-barber names/counts/availability/labels and exposes no customer PII/ticket details; ticket number alone cannot access status; ticket link expiry is enforced; WebSocket is scoped to the ticket; support contact is visible; WCAG 2.1 AA and responsive/error/offline/stale states are verified.

## Phase 5 — Staff operations, reporting, and SaaS administration

**Objectives:** complete the SRS MVP so a shop can operate its queue and the platform can administer its SaaS model.

**Deliverables:** role-scoped live queue/barber views; walk-ins and queue actions; payments as approved; SRS reports with CSV/Excel; subscription administration with 14-day branch trial, seven-day grace, unlimited initial staff, deferred pricing, approved post-grace access, and queue capacity; admin views; operational monitoring/backups. Barber sees own performance; Manager/Owner access financial reports; Receptionist/Barber do not.

**Dependencies:** Phases 1–4; exact subscription price and any limits beyond queue capacity, plus initial hosting/backup decisions.

**Acceptance criteria:** an authorized shop can run a full queue lifecycle; barbers see only authorized operational data; all staff actions enforce scope; reorder and missed-turn actions are auditable; cash payments are recorded and digital payments remain unconfirmed until authorized staff independently verifies them; reports are tenant-scoped and reconcile to recorded events; subscription status/limits are applied according to approved rules; recovery process is exercised.

## Phase 6 — Pilot-first launch and post-pilot decision

**Objectives:** validate actual operations with pilot shops and prepare controlled launch.

**Deliverables:** controlled pilot with five Addis Ababa barbershops over four weeks; measure registration success, queue completion, cancellations, wait times, staff adoption, and feedback; review results against agreed exit thresholds and decide go/no-go for broader commercial launch. Exact pricing remains deferred until after pilot review.

**Dependencies:** Phase 5; legal/operational review, hosting/provider selection, approved availability and recovery objectives. Keep subscription pricing deferred until pilot review.

**Acceptance criteria:** five shops participate for four weeks; all six agreed measures are collected and reviewed; exit thresholds and go/no-go decision are documented; critical privacy/isolation/queue issues are resolved; recovery and rollback are demonstrated; no unapproved scope is introduced.

## Deferred beyond initial MVP unless separately approved

Native mobile apps; Amharic/Aafaan Oromo; SMS/WhatsApp/customer email; automated Telebirr/CBE Birr/bank verification; loyalty; AI demand prediction; advanced franchise analytics/marketing; appointment booking; customer history/preferences; digital signage; advanced performance analytics. Optional completed-ticket feedback, basic queue, barber/service, and recorded-revenue reporting plus subscription/platform administration remain in the MVP baseline. Pricing is intentionally deferred.
