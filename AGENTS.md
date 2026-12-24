# SmartQueue Ethiopia — Project Instructions

## Product baseline

- Treat the three root specifications and approved product rules as the product baseline. The explicit rules in the project brief take precedence where a specification conflicts with them.
- Do not silently change scope, user journeys, roles, queue policy, privacy behavior, or commercial rules. Record proposed changes in `OPEN_QUESTIONS.md` and obtain product approval before implementing them.
- Initial release is a responsive web application, English only. Customers join by branch QR code or public link from anywhere; they do not install an app or create a permanent account.
- Customer registration collects name, phone number, service, and optional preferred barber. Customers may see only their own ticket number, status, position, people ahead, and approximate wait; public pre-join queue length and available barber workloads are aggregate only. Never return another customer's identity, phone, ticket token, or ticket-level data through a public API or channel.
- First confirmed missed turn moves the ticket to the end of its eligible queue; a second confirmed missed turn cancels it. Grace period is branch-configurable; authorized staff confirms a miss. Staff reorder actions are audit logged.
- Browser notifications are best effort; the open ticket page is authoritative. Payments are optional: staff record cash and digitally paid transactions only after independent manual verification; retain method, amount/currency, status, branch/ticket, actor, and timestamp. Do not imply provider verification.
- SaaS subscriptions; initial market Addis Ababa. Branch timezone defaults to `Africa/Addis_Ababa`; persist timestamps in UTC. Default currency is ETB, stored explicitly.
- MVP baseline includes business onboarding/login, basic branch management, barber/services, queue/customer flows, basic reports, optional payment recording, and subscription-plan/platform administration. Do not silently defer an SRS MVP item; refine only its scope in `OPEN_QUESTIONS.md`.
- Dedicated barber queues take priority over shared-queue customers. When a barber's dedicated queue is empty, that barber receives the next eligible shared-queue customer. Shared-queue customers are assigned to the first available barber eligible for the selected service.
- Owner has full business-wide access. Manager has operational, financial, staff, and settings access for assigned branches only. Receptionist can register/edit customers, fully manage the queue, and record payments in assigned branches; no financial reports or staff administration. Barber can manage own queue, start/complete service, manage breaks, and view personal performance in assigned branches; no business financial reports or staff administration. Enforce branch scope server-side. Platform administration is separate.
- No public barber profiles or public discovery directory. Public branch profile allowlist: shop name/logo, branch name, written address with external Google Maps link (no embedded map), contact details, operating hours, approved description, active services/prices, and up to five branch photos. Do not add promotional fields. Public queue display may show total waiting customers and each barber's name, waiting count, workload label, and availability; no customer personal or ticket information. Labels: Low (0–2), Medium (3–5), High (6+).
- Customer personal data is retained for 12 months after the last visit, then anonymized unless legal or operational requirements apply. Customer ticket links expire 24 hours after completion or cancellation.
- Each new branch receives a 14-day free trial. Subscription grace period is 7 days. After grace, block new queue registrations; staff may finish existing tickets and owners retain billing and historical access.
- Service catalogs are branch-specific; do not share service definitions or prices across branches unless a later product decision changes this rule. Prevent duplicate active tickets per normalized customer phone within a branch without revealing existing ticket/customer data.
- Initial staff accounts are unlimited under the agreed plan baseline; do not impose a staff-seat cap. Other subscription usage limits beyond the agreed queue capacity remain unresolved.
- Pilot five Addis Ababa barbershops over four weeks. Measure registration success, queue completion, cancellations, wait times, staff adoption, and feedback. Broader launch follows review against approved success thresholds.
- Include one central SmartQueue customer-support contact in the initial release; configure the published channel and contact details before launch.
- Target WCAG 2.1 AA. Support modern mobile and desktop browsers; exact browser-version coverage is an engineering verification detail.
- Reporting baseline includes daily registrations, served, waiting, cancellations, missed turns; barber/service operational measures; and recorded revenue by applicable dimensions. MVP reports export to CSV and Excel. Do not describe advanced forecasting as MVP.

- Each branch may have at most one open queue session; preserve historical sessions. A branch pause stops registrations and queue progression while preserving order and state, except an already `IN_SERVICE` ticket may complete. On scheduled or authorized early close, cancel remaining `WAITING` and `CALLED` tickets, preserve completed history, and close the session; an already `IN_SERVICE` ticket may complete against that original closed session. Manual early close requires an authorized override and a reason. A new session starts for the next operating day. Customers may cancel Waiting or Called tickets; after In Service, cancellation is staff-only and exceptional.
- Owner self-registration creates a business in `PENDING_APPROVAL`; do not start a branch's 14-day trial until platform approval. Do not add billing prices or subscription rules that are unresolved.
- Staff invitations are branch-scoped, email-delivered, single-use and expiring; staff cannot self-register into a business. Password-recovery tokens are single-use and expiring. Never log invitation/reset/session secrets. Password reset revokes all active sessions.
- Audit records are append-only at the database layer. Do not update, delete, truncate, or create cleanup logic that mutates audit rows; test fixtures use isolated databases and retain audit evidence.
- Accept valid Ethiopian phone formats and normalize server-side. Approximate wait uses eligible tickets ahead, current in-service remainder, and branch buffer for a barber-specific lane; do not combine dedicated barber queues. For shared tickets, account for eligible available-barber capacity. Display a range when uncertain and refresh after relevant changes.

## Architecture and code standards

- Use the approved architecture in `ARCHITECTURE.md`: a TypeScript/pnpm workspace, Next.js customer and staff web clients, NestJS modular-monolith API, PostgreSQL as source of truth, and WebSockets for live delivery. Keep domain boundaries explicit; do not add microservices, Redis, or other infrastructure without a documented need and approved decision.
- Keep queue rules and authorization on the server. Controllers should validate/translate requests; domain services own state transitions and business rules; persistence is transaction-aware.
- Use strict TypeScript, formatter/linter conventions established by the repository, small cohesive modules, explicit types, clear names, and no unnecessary abstractions. Avoid secrets, personal data, and internal errors in logs.
- Use schema migrations for database changes. Prefer foreign keys, unique/check constraints, UTC `timestamptz`, explicit currency, and deliberate archival/deletion behavior. Never depend on client-supplied tenant or role claims.
- Document API contracts, security-sensitive decisions, operational procedures, and changes to requirements. Keep documentation aligned with implementation; distinguish confirmed decisions from recommendations.

## Security and privacy requirements

- Every business-owned read and write must be constrained by an authenticated membership and authorized business/branch scope. Deny by default. A record ID alone is never authorization.
- In NestJS controllers, apply `AuthGuard` before `CapabilityGuard` and declare the required permission with `@RequireCapability`. Resolve the business/branch from trusted persisted records; route IDs alone never prove tenant ownership.
- Keep platform permissions separate from business and branch permissions. Apply least privilege to owners, managers, staff, and barbers.
- Customer ticket access uses a cryptographically random opaque capability, not a sequential ticket number or guessable identifier. Store token hashes where practical; support revocation. Scope real-time customer updates to that ticket only. Public queue summaries are aggregate-only.
- Protect staff sessions with secure server-side sessions and appropriate cookie, CSRF, rotation, expiry, and logout controls. Rate-limit login, public registration, and token lookup. Validate input and use parameterized database access.
- Minimize customer data. Restrict phone-number visibility by role and operational need. Apply the approved 12-month post-last-visit retention/anonymization rule, subject to legal or operational requirements. Define exception handling, privacy notice, backup protection, and incident response before production. Do not place PII or secrets in URLs, logs, analytics, or public WebSocket payloads.
- Audit sensitive actions, especially queue reorder, missed turns, ticket reassignment, payment verification, permission changes, and platform administration. Audit records must identify actor, scope, timestamp, reason/context, and before/after values where appropriate.
- Enforce HTTPS in deployed environments; keep secrets out of version control; use encrypted backups and test restoration before production.

## Testing and verification

- Add tests appropriate to each change. Queue state transitions, tenant/branch isolation, customer ticket privacy, concurrency, and payment confirmation require automated server-side tests before release.
- Test public API payloads and WebSocket subscriptions for cross-customer leakage, not only successful paths. Test concurrent calls/joins/reorders and retry/idempotency behavior.
- Run the applicable formatter, lint, type checks, tests, migrations/constraint checks, and build checks for implementation changes. For UI changes, verify responsive states and loading, stale/offline, error, and empty cases.
- Never claim work is complete without reporting what was verified and any checks that could not be run. Do not claim a check passed unless it actually ran and passed.
- For documentation-only tasks, do not add or run tests unless requested.

## Workspace commands

- `pnpm install` — install the locked workspace dependencies.
- `pnpm typecheck`, `pnpm lint`, and `pnpm format:check` — verify TypeScript, ESLint, and formatting across packages.
- `pnpm test` — run the API unit and integration tests. Database-backed tests require `DATABASE_URL` and `TEST_DATABASE_URL` pointing to a migrated, isolated database; audit rows are not deleted by tests.
- `pnpm build` — build the API and web workspaces.
- `pnpm db:migrate` — apply SQL migrations to the configured PostgreSQL database.
- `docker compose up -d postgres` — start the local PostgreSQL service.

## Scope control and collaboration

- Before implementation, review `ARCHITECTURE.md`, `IMPLEMENTATION_PLAN.md`, and `OPEN_QUESTIONS.md` along with the source specifications.
- Recommendations in planning documents are not approvals. Resolve blocking questions with the product owner; preserve non-blocking choices as documented assumptions until approved.
- Keep source specification documents unchanged. Update this guidance when an approved project-wide policy changes.
