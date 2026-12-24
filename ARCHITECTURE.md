# SmartQueue Ethiopia — Proposed Architecture

**Status:** Product rules are confirmed. The modular-monolith direction and Milestone 1–2 identity/business foundations are implemented; queue, customer, payment, subscription, and public-page modules plus production deployment remain planned. The three source documents remain unchanged.

## Confirmed product baseline

Confirmed by the project brief and source requirements, not architectural recommendations: responsive web only and English-only initial release; Addis Ababa launch with `Africa/Addis_Ababa` branch timezone, UTC persistence, and ETB default currency; remote customer joining through branch QR or equivalent public link; no customer app or permanent account; registration captures name, phone, service, and optional preferred barber; customer access is limited to their own ticket number, status, position, people ahead, and approximate wait; first staff-confirmed miss moves the ticket to the end of its eligible queue and the second cancels; branch-configurable grace and authorized staff confirmation; best-effort browser notifications with the page authoritative; optional payments with manual staff verification of digital payments; SaaS subscriptions; auditable staff reorder; and SRS MVP features including basic reports and subscription/platform administration.

The public profile allowlist is limited to SRS-approved fields: shop name/logo, branch name, written address with an external Google Maps link (never an embedded map), contact details, operating hours, approved description, active services/prices, and up to five branch photos. Do not add promotional fields. Public barber profiles and a discovery directory are excluded. The pre-join queue display shows total waiting customers and each barber's name, waiting count, availability, and workload label: Low (0–2), Medium (3–5), High (6+). It never exposes customer personal or ticket information. Preferred-barber selection is conditional on branch configuration; a selected barber must be active at that branch and eligible for the selected service.

Queue dispatch is confirmed: dedicated barber queues take priority over shared-queue customers; when a barber's dedicated queue is empty, that barber receives the next eligible shared-queue customer; shared customers are assigned to the first available barber eligible for the selected service. Services and prices are branch-specific. Prevent duplicate active registrations for the same normalized phone within a branch.

The approved role matrix is: Owner has full business-wide access. Manager has operational, financial, staff, and settings access for assigned branches. Receptionist can register/edit customers, fully manage the queue, and record payments in assigned branches, but cannot see financial reports or administer staff. Barber can manage their own queue, start/complete services, manage breaks, and see personal performance in assigned branches, but cannot see business financial reports or administer staff. Platform administration remains separately scoped.

Customer PII is retained for 12 months after the last visit, then anonymized unless legal or operational requirements apply. Opaque ticket links expire 24 hours after completion or cancellation. Each new branch has a 14-day free trial and subscription grace period is 7 days. After grace expires, block new queue registrations while allowing staff to complete existing tickets and owners to access billing and historical records. Subscription states and platform administration follow the SRS. Exact prices and usage limits beyond the agreed queue capacity remain open. Initial staff accounts are unlimited; do not add a staff-seat limit. Commercial subscription pricing is deferred. Include one central SmartQueue customer-support contact in the initial release.

Pilot five Addis Ababa barbershops over four weeks. Track registration success, queue completion, cancellations, wait times, staff adoption, and feedback. Broader launch follows review against approved thresholds. Target WCAG 2.1 AA.

## Recommendation and rationale

Use a TypeScript/pnpm monorepo with a **modular monolith**: Next.js/React customer and business web experiences; a NestJS API containing the business domains and WebSocket gateway; PostgreSQL as the source of truth; and small PostgreSQL-backed scheduler/outbox loops in the API process. The same backend modules can move to a separate worker process if operations later justify it. This retains clear domain seams without creating distributed business services prematurely.

The proposed Next.js, React, TypeScript, NestJS, PostgreSQL, WebSockets, Docker, and pnpm stack is practical for the specified web-only product. Use REST/JSON for commands and queries and WebSockets as an update delivery mechanism. Queue state and authorization remain server-side. Avoid Redis initially; add it only if measured multi-instance WebSocket fan-out, rate limiting, or background job needs justify operational cost. Do not add a separately deployed real-time microservice for MVP; the gateway can live with the API and be scaled with it.

### Implemented Milestone 1–2 foundation

- The workspace contains `apps/web` (Next.js 15 / React 19 shell) and `apps/api` (NestJS 11 modular API), with shared strict TypeScript configuration, ESLint 10, and pnpm 12.26.0.
- `POST /api/v1/auth/login`, `GET /api/v1/auth/me`, and `POST /api/v1/auth/logout` implement staff login and server-side sessions. Passwords use Node `scrypt` hashes; session and CSRF capabilities are cryptographically random, stored as SHA-256 hashes, and never returned as log data. The session cookie is HttpOnly, SameSite=Strict, Secure in production, and scoped to `/api/v1`. CSRF validation is required for writes; login is limited to five attempts per minute. Session expiry uses PostgreSQL time and defaults to 12 hours (configurable 1–24).
- PostgreSQL migrations define businesses, branches, staff users, business/branch memberships, sessions, role/status enums, and audit logs. Owners have business-wide memberships; assigned staff memberships carry a branch. On authentication, authorized branch IDs are loaded from the database, so an Owner cannot use a branch ID belonging to another business.
- `CapabilityGuard` plus `@RequireCapability` authorizes business-wide and branch-scoped routes. Owner business-wide authority and manager/staff assigned-branch scope are resolved from database-derived memberships; future protected routes must apply the guards and scope all queries and writes by tenant and branch.
- Role policy tests cover Owner, Manager, Receptionist, and Barber permissions, same-business branch scope, inactive memberships, cross-business denial, and Barber self-scope. PostgreSQL integration tests cover login, wrong passwords, CSRF checks, expiry, logout invalidation, branch scope, and session audit events.
- `POST /api/v1/auth/register` creates an individual Owner, business, and business-wide Owner membership in one transaction. New businesses are `PENDING_APPROVAL`; branch trials remain null until a platform administrator approves the business. Branches created after approval start a 14-day trial.
- Business routes list and update a tenant profile, create/list/update branches, and invite staff. Managers are limited to assigned branches; Owner routes are business-wide. Branch profiles include address/contact/opening hours and activation status; public presentation is not implemented.
- Platform approval uses a separate `platform_admin_users` table and guard, not a staff role. Platform admins can list pending businesses and approve them from the web app; approval is audited and starts trials for existing branches. The create-only bootstrap command provisions the first platform admin from environment variables and appends an audit event.
- Staff invitations use cryptographically random single-use tokens, store only SHA-256 hashes, expire after seven days, and grant one branch role (Manager, Receptionist, or Barber). Tokens are carried in URL fragments so they are not included in HTTP request URLs. Acceptance creates or activates membership; no staff self-registration route exists. Password recovery uses one-time hashed tokens (30-minute engineering default), a generic request response, and revokes all active sessions after reset. Session rotation atomically revokes the prior session and issues a new session/CSRF pair.
- Staff invitation and recovery emails are sent through an HTTPS email API adapter configured with `EMAIL_API_URL`, `EMAIL_API_KEY`, and `EMAIL_FROM`. No provider is selected/configured in the repository; delivery is a deployment prerequisite. Tokens and secrets are not included in audit/log payloads.
- `AuditService` records identity and business lifecycle events in caller transactions. Migration 002 adds PostgreSQL triggers that reject UPDATE, DELETE, and TRUNCATE on audit rows. Tests must not delete audit rows; use an isolated test database.
- The web app implements Owner registration, staff login, platform approval, business selection for multi-business staff, business and branch profile management, staff invitations, invitation activation, password recovery, and password reset screens. Token pages use a `no-referrer` policy. Queue operations and private ticket APIs are implemented in the API; queue/customer screens, payments, subscriptions, and public branch pages are not implemented. Docker Compose starts PostgreSQL only.

## Logical components

```text
Customer browser                     Staff / owner / platform browser
  public branch and ticket pages       authenticated dashboards
               \                          /
                 HTTPS — Next.js web application
                               |
                      versioned REST /api/v1
                      WebSocket live gateway
                               |
                 NestJS modular-monolith API
  Identity & access | Business & branches | Catalog & barbers
  Queue & estimates | Payments ledger     | Subscriptions
  Notifications     | Reporting            | Audit / platform admin
                               |
                   PostgreSQL (authoritative)
                   transactional outbox/events
                               |
                  worker process (same codebase)
```

### Modules and ownership

- **Identity and authorization:** staff login, server-side sessions, password lifecycle, memberships, scoped roles and permissions. Platform authority has a separate permission namespace.
- **Business and branch:** tenant profiles, branch identity, hours, public slug, queue controls, timezone, and settings.
- **Catalog and barber operations:** services, price/duration, service eligibility, barber availability, and assignment.
- **Queue:** queue sessions, tickets, display numbers, eligibility/order, state transitions, walk-ins, missed turns, estimates, idempotency, and queue events. This module owns all queue mutations.
- **Customer privacy/access:** visit-level contact records, opaque public ticket capability, customer-facing projections, retention/anonymization boundaries. No permanent customer login is required.
- **Payments:** optional payment records and manual confirmation workflow. It does not claim automated provider verification.
- **Subscriptions/entitlements:** plans, branch trials, subscription state, queue-capacity entitlement, billing/history access, and centralized checks. Each new branch receives a 14-day trial; grace is 7 days; after grace, block new registrations but allow existing tickets to finish and owners billing/history access. Exact price and additional usage limits remain open.
- **Notifications/realtime:** outbox processing, scoped WebSocket publication, browser-notification attempts, and in-page update delivery. Browser notification permission and delivery are not authoritative.
- **Reporting:** branch/business-scoped aggregates; public queue summaries contain only the approved totals and per-barber workload fields. MVP report export supports CSV and Excel.
- **Audit/platform administration:** sensitive identity/business and queue events are audited; database append-only triggers are implemented. Payment and subscription audit coverage will be added with those modules.

## Data and request flow

### Customer joins remotely

1. QR and shared link resolve to the same branch public page; no GPS or proximity check is made.
2. Public endpoints expose only the approved branch profile allowlist, written address with an external Google Maps link, up to five branch photos, and the defined queue display (total waiting; per-barber name, waiting count, availability, workload label). They do not expose customer identities or ticket-level data.
3. Customer submits name, phone, service, and optional barber preference. API validates active branch/session, barber/service eligibility, dedicated/shared dispatch rules, subscription state, rate limits, and idempotency.
4. In one PostgreSQL transaction, the queue module creates the visit-level customer record/ticket, assigns its branch/session-scoped display number and order, applies dedicated-queue priority and shared-queue barber assignment, stores queue/audit events as applicable, and writes an outbox event.
5. API returns a high-entropy opaque ticket capability. Customer uses it to fetch only their own ticket projection. Ticket number is display data, never an access credential.
6. Worker/gateway publishes the committed change to the authorized branch audience and that ticket's owner. The open ticket page remains the status authority; browser alerts are best effort.

### Staff queue operation

Staff requests are authenticated and authorize both resource ID and business/branch membership on every operation. Queue actions—call, start, complete, missed turn, cancel, assignment, and reorder—validate legal transitions, write transactionally, serialize conflicting order/call operations, and emit audit/event/outbox records. A reorder requires an authorized role and auditable reason/context. The API recalculates positions and approximate waits from current eligible tickets; position is not persisted as authoritative customer truth. For a barber-specific lane, sum eligible expected durations ahead, account for the in-service remainder, and add the branch buffer; never combine dedicated barber queues. For shared tickets, account for eligible available-barber capacity. Display an approximate range when uncertain and refresh after relevant queue/barber changes.

### Payments

Payment is optional and independent of joining. Staff record cash or a digital method and manually mark digital payments confirmed only after independent verification. Records contain amount and explicit currency (ETB default), method, branch/ticket reference, actor, status, and timestamp. Provider APIs are a later decision.

## Data model and consistency

Use at most one open queue session per branch and retain historical sessions. A branch-wide pause stops registration and all queue-driven transitions except completion of a ticket that was already `IN_SERVICE`; preserve all other ticket states and positions until resume. Closing cancels remaining `WAITING` and `CALLED` tickets, preserves completed history, and closes the session. A ticket already `IN_SERVICE` may complete against that original closed session. Scheduled closing follows this behavior; manual early close requires an authorized override and a required reason. Start a new session for the next operating day. Customers may cancel Waiting or Called tickets while normal queue operation is active; after In Service, cancellation is staff-only and exceptional. Accept valid Ethiopian phone formats and normalize server-side to canonical international form.

Core entities proposed by the architecture specification: businesses, branches, users, business/branch memberships, roles/permissions, barbers, branch-specific services and barber-service eligibility, operating hours/settings, visit-level customer records, queue sessions/tickets/events, payment records, plans/subscriptions/invoices, notification/outbox events, and audit logs.

Use UUID record identifiers; UTC `timestamptz`; explicit status constraints; foreign keys; transaction-aware migrations; explicit currency; and deliberate archival/deletion rules. Carry sufficient tenant/branch scope on operational records and enforce scope in every query. Consider PostgreSQL row-level security as defense in depth, not a replacement for service authorization. Enforce the confirmed queue-session policy with a partial unique index allowing at most one `OPEN` or `PAUSED` session per branch. Historical closed sessions may retain `IN_SERVICE` tickets that are completed later against that original session.

The current queue API implements transactional session open/pause/resume/manual close, ticket registration, call/start/complete/cancel, audited reorder, dedicated-first dispatch, shared-queue assignment, barber availability/breaks, staff-confirmed missed turns, scheduled opening/closing, customer capability lookup/cancellation, wait ranges, and WebSocket publication. It locks branch/session rows for session creation and queue commands, allocates ticket numbers transactionally, uses a unique active-phone index and branch/session idempotency keys, and writes audit and outbox records in the same transaction. Ticket capabilities are generated with 32 bytes of cryptographic randomness. The database stores a SHA-256 token hash and an AES-256-GCM encrypted retry-recovery value, authenticated with business/branch/ticket scope; `QUEUE_TICKET_TOKEN_SECRET` must contain at least 32 random bytes and be protected as a production secret. Terminal ticket capabilities expire 24 hours after completion or cancellation. Grace timers default to five minutes, freeze during branch pause and barber unavailability, and require staff confirmation after expiry.

Implemented queue routes live under `/api/v1/businesses/:businessId/branches/:branchId/queue`; public ticket join/lookup/cancel routes live under `/api/v1/public/branches/:branchId/queue/tickets`. Lookup and cancellation send the opaque capability in a validated request body, never as a URL parameter. The WebSocket endpoint is `/api/v1/queue/live`; branch subscriptions receive only generic change signals, while ticket subscriptions are authorized by the ticket capability and receive only that ticket's status projection. The default wait buffer is currently an engineering value of zero minutes; product approval remains open in `OPEN_QUESTIONS.md`.

Branch schedules use lower-case weekday keys under `opening_hours`; each day contains `open` and `close` values in `HH:mm` form and may set `closed: true`. The lightweight API scheduler checks on a 30-second interval, opens one session during the configured operating window, and closes it at the scheduled close. Missing or invalid day hours do not trigger automatic session opening. The WebSocket gateway accepts branch subscriptions that receive only a generic change signal and ticket subscriptions authenticated by the opaque ticket capability. Private ticket messages contain only the ticket projection. The outbox publisher claims committed events in short PostgreSQL transactions and publishes at least once; event IDs support client deduplication, and the claim lease allows recovery after a process crash. Queue operations use transactions and locking to prevent duplicate numbers, order collisions, and double calls.

Scheduled closing applies to both open and paused sessions. The scheduler checks for due closures every second and rejects new joins after the stored closing time. Each branch has a configurable waiting-ticket capacity, initially 20. Registration and capacity updates serialize with queue commands on the session lock. Lowering capacity does not remove existing tickets.

Shared wait estimates model eligible barber workloads, including unassigned shared tickets and dedicated priority. They use recorded service durations and current availability. The upper estimate adds a 15% duration allowance, rounded up to a minute. Future arrivals and breaks can change the estimate.

Public branch read APIs expose the approved profile, active services and queue summary. The branch total counts each `WAITING` ticket once. Barber counts include dedicated waiting tickets and assigned shared waiting tickets; unassigned shared tickets appear only in the branch total. Labels use Low 0–2, Medium 3–5 and High 6+.

The feedback flow accepts one 1–5 star rating and optional comment per completed ticket, with no editing or duplicates. Branch rating averages use non-null ratings and review counts include stored feedback records. Owners and assigned managers can review branch feedback. Historical wait estimation uses completed service durations from the previous 30 days by branch and service, with configured-duration fallback below three observations. Three observations is an engineering default.

## Security and privacy boundaries

- **Public branch boundary:** allowlisted public profile/catalog/queue aggregate only; no customer identifiers or ticket-level details.
- **Customer ticket boundary:** a high-entropy opaque capability grants access to exactly one ticket and its status, number, position, people ahead, and approximate wait. It expires 24 hours after completion or cancellation. Ticket number is never authorization.
- **Business boundary:** every query/write scopes by authorized business and branch membership; never trust tenant identifiers or roles from the browser.
- **Platform boundary:** isolated platform permissions; audit all privileged actions.
- **Session boundary:** implemented sessions use HttpOnly, Secure-in-production, SameSite=Strict cookies, CSRF protection, expiry, logout invalidation, rotation, and login rate limits. Password reset revokes all active sessions. Invitation and recovery tokens are random, hashed at rest, single-use, expiring, and excluded from logs/audit.
- **Data boundary:** minimize PII, restrict phone-number access by role, retain personal data for 12 months after last visit then anonymize unless legal or operational requirements apply, and keep secrets/PII out of logs and URLs. Encrypt transport/backups and define exception handling before launch.

## Integrations and external dependencies

- QR generation encodes the branch public URL; the public link is equivalent.
- Browser notifications use browser permission only as an optional enhancement. No delivery guarantee when a page/browser is closed.
- Responsive web interfaces target WCAG 2.1 AA and modern mobile and desktop browsers. Include a central SmartQueue support contact in the initial customer experience.
- Digital payments are manually verified; no automatic Telebirr, CBE Birr, or bank API in MVP.
- Email is used only for staff invitations and password recovery through a configurable HTTPS API adapter; select/configure the provider and credentials before deploying these flows. Customer email, SMS, WhatsApp, native app, object storage, and analytics integrations are not required for the current slice.
- OpenAPI/Swagger is recommended for the API contract.

## Deployment approach

- **Local:** Docker Compose for PostgreSQL; run the web and API with pnpm scripts. Redis is not required. Use synthetic/local data and untracked environment secrets.
- **Staging:** production-like container configuration, HTTPS, isolated database, synthetic customer/business data, migrations, and end-to-end validation.
- **Production:** HTTPS-only containerized Next.js and NestJS deployments; managed PostgreSQL with encrypted automated backups and tested restore; worker from same codebase; secret manager/environment injection; health checks, centralized privacy-safe logs, error/latency monitoring, and controlled migrations/releases. Start as a single-region deployment near target users once hosting choice is confirmed.
- Target 99.5% monthly availability appears in SRS, but availability design, hosting, recovery objectives, and support/on-call model require validation before commitment.

The current Compose file provisions local PostgreSQL only. Application builds and startup commands are documented in `README.md`. The migration command uses the source SQL files and the TypeScript migration runner, so the release environment must retain the source tree and migration dependencies. Configure public web settings before building the Next.js application. Hosting, recovery targets, support details and email delivery remain deployment prerequisites. Independent security verification remains a release gate.

## Unresolved architecture decisions

See `OPEN_QUESTIONS.md` for remaining product and operational decisions, including subscription prices and limits, hosting and recovery targets, legal requirements, pilot success thresholds, support contact details, staff email provider, and wait-buffer default. Engineering follow-up includes CI and deployment wiring. Catalog management UI, payment, subscription, and reporting remain unimplemented. Public profile and aggregate queue read APIs, responsive branch pages, customer registration and ticket tracking are available in Milestone 4.

## Milestone 4 registration

The `/b/[slug]/join` page reads the public branch and service data. When preferred-barber selection is enabled, the service-specific public endpoint returns eligible barber names and IDs. The review step submits to `POST /api/v1/public/branches/:branchId/queue/tickets` with an idempotency key. The queue service remains authoritative for phone normalization, eligibility, session state, capacity, duplicate detection, and assignment. A successful response supplies the display ticket number and private capability for a link. The tracking page at `/ticket/[reference]` uses the fragment capability with the existing lookup, cancellation and ticket subscription interfaces. Previously issued `/b/[slug]/ticket` links remain supported. Reconnection refreshes the ticket, with periodic lookup as a fallback. No new database migration is required.

Public branch and private ticket pages treat live messages as invalidations and fetch current projections. Duplicate event IDs and superseded responses are ignored. Feedback submission uses `POST /api/v1/public/ticket-feedback`; branch review uses `GET /api/v1/businesses/:businessId/branches/:branchId/feedback` with optional offset pagination. Feedback and its outbox event are committed together.
