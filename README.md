# SmartQueue Ethiopia

SmartQueue Ethiopia is a SaaS queue management platform for barbershops, starting in Addis Ababa. It replaces physical waiting lines with a branch-specific QR code and public web link that customers can open from any location. The planned experience lets customers join and track one queue visit without installing an app or creating a permanent account. Shop teams will manage the queue through a responsive web dashboard.

## Users and product capabilities

- **Customers:** choose a service, provide name and phone number, optionally choose a preferred barber, and view their own ticket number, status, position, people ahead, and approximate wait.
- **Owner:** full business-wide access.
- **Manager:** operational, financial, staff, and settings access for assigned branches.
- **Receptionist:** customer registration/editing, full queue management, and payment recording in assigned branches; no financial reports or staff administration.
- **Barber:** own queue, service start/completion, breaks, and personal performance in assigned branches; no business financial reports or staff administration.
- **Platform administrators:** manage SaaS plans, subscriptions, business lifecycle, and audited platform operations.

The confirmed MVP baseline covers business registration/login, branch management, barber and service configuration, branch QR/public links, remote customer joining, walk-ins, live queue operations, approximate wait estimates, best-effort browser notifications, optional cash and manually verified digital payment records, basic business reporting, and subscription plans/administration. Each new branch receives a 14-day trial; subscription grace is 7 days. After grace, new registrations are blocked while staff may finish existing tickets and owners retain billing and historical access. Exact prices and usage limits beyond the agreed queue capacity remain open. Staff email is used only for secure invitations and password recovery; customer email, SMS, WhatsApp, native mobile apps, and automatic payment verification are not in scope. Branch queue sessions permit one open session at a time. Pause stops registration and queue progression but lets already in-service tickets complete; close cancels remaining waiting/called tickets, preserves completed history, and lets an in-service ticket finish against the original closed session. A new session starts for the next operating day. Manual early close requires an authorized override and reason. Customers may cancel before service starts. Ethiopian phone input is normalized server-side; duplicate active registrations are prevented per normalized phone and branch.

Customers can access only their own ticket number, status, position, people ahead, and approximate wait. Never expose another customer's identity or ticket details. Remote joining is allowed from anywhere. First confirmed missed turn moves a ticket to the end of its eligible queue; a second confirmed missed turn cancels it. The grace period is branch-configurable and an authorized staff member confirms a miss. Staff may reorder tickets and each change must be audit logged. In-page status remains authoritative when best-effort browser notifications are unavailable.

The customer flow is responsive and English-only: select service, optionally select an eligible barber, enter name and phone, review and join, then use a private ticket link. Before joining, customers can see total waiting customers and each barber's name, waiting count, availability, and workload label (Low 0–2, Medium 3–5, High 6+). Public queue data contains no customer personal or ticket information.

Public branch pages use only the approved profile fields: shop name/logo, branch name, written address with an external Google Maps link (no embedded map), contact details, opening hours, approved description, active services/prices, and up to five branch photos. Do not add promotional fields. Public barber profiles and discovery listings are excluded; barber names appear only in the queue workload display.

Queue dispatch prioritizes each barber's dedicated queue. When that queue is empty, the barber receives the next eligible customer from the shared queue. Shared-queue customers are assigned to the first available barber eligible for the selected service. Staff roles are Owner, Manager, Receptionist, and Barber, with branch-based access restrictions.

Customer personal data is retained for 12 months after the last visit, then anonymized unless legal or operational requirements apply. A customer's ticket link expires 24 hours after completion or cancellation.

Branch services and prices are configured independently per branch. Prevent duplicate active registrations without disclosing another ticket. Initial staff accounts are unlimited; subscription pricing is deferred. The launch sequence is pilot-first, with broader launch decisions made after pilot review against agreed measures.

Reports export to CSV and Excel. The responsive experience supports modern mobile and desktop browsers and targets WCAG 2.1 AA. Exact browser-version coverage is tested by engineering. The initial release includes one central SmartQueue customer-support contact.

Pilot five Addis Ababa barbershops over four weeks. Measure registration success, queue completion, cancellations, wait times, staff adoption, and feedback before broader rollout.

## Implemented foundation and proposed technology

- Next.js, React, and TypeScript for responsive customer and business web experiences.
- NestJS and TypeScript for a modular-monolith API and queue domain.
- PostgreSQL as the authoritative store, with transactional queue changes and an outbox for reliable event publication.
- WebSockets for live updates; REST/JSON for versioned application APIs.
- Docker Compose for local PostgreSQL; pnpm 12.26.0 workspaces for the TypeScript monorepo.
- The API process currently runs small PostgreSQL-backed session scheduling and outbox workers; a separate worker process can use the same modules if operational scale requires it. Redis is deferred until evidence justifies it.

Milestones 1 and 2 provide account/onboarding screens, the API and database foundation, staff identity, business and branch management, invitations, recovery, permissions and audit logging. Milestone 3 adds transactional queue operations, dispatch, breaks, missed turns, ticket lookup and cancellation, wait ranges, scheduled sessions and WebSocket delivery. Milestone 4 adds public branch read APIs, responsive branch pages at `/b/[slug]`, customer registration at `/b/[slug]/join`, private tracking at `/ticket/[reference]`, live refresh and completed-ticket feedback with branch-scoped review. Previously issued branch ticket links remain supported. Staff queue screens, payments, subscriptions and financial reports remain unimplemented. Independent security verification remains a release requirement.

Identity/onboarding pages are `/register`, `/login`, `/business`, `/platform`, `/staff/activate`, `/password-recovery`, and `/staff/reset-password`. Invitation and recovery capabilities are placed in URL fragments so they are not sent in HTTP request URLs. The API exposes `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, `GET /api/v1/auth/me`, `POST /api/v1/auth/logout`, `POST /api/v1/auth/rotate-session`, invitation activation, and password recovery. Business-scoped endpoints provide branch listing/creation/update and staff invitations. Platform administrators can list pending businesses and approve them. New businesses remain pending platform approval; branches receive a 14-day trial only after approval. `pnpm --filter @smartqueue/api platform-admin:create` creates the initial platform administrator from environment configuration. Email delivery requires a configured HTTPS email API (`EMAIL_API_URL`, `EMAIL_API_KEY`, `EMAIL_FROM`) and is not configured by default.

The queue API exposes session open/pause/resume/manual close; ticket join/call/start/complete/cancel/reorder; barber break and availability; missed-turn settings and confirmation; and customer ticket lookup/cancellation by opaque capability. WebSockets are served at `/api/v1/queue/live`: branch subscriptions receive generic change signals, and ticket subscriptions receive only their private ticket projection. Public branch, registration and ticket pages are available at `/b/[slug]`, `/b/[slug]/join` and `/ticket/[reference]`. Completed tickets support feedback and branch-scoped staff review.

## Repository organization

```text
apps/
  web/                 Next.js account, onboarding, and branch-management journeys
  api/                 NestJS API, identity, business/branch, notifications, audit and migrations
apps/api/src/
  identity/            Login, sessions, role policy and capability guard
  business/            Owner onboarding, business/branch management, invitations and approval
  notifications/       Staff transactional email delivery adapter
  audit/                Audit event writer
  queue/                Queue sessions, tickets, dispatch, scheduling, and WebSocket delivery
  database/             PostgreSQL pool, migration runner and SQL migrations
apps/api/test/          Role, identity/business and PostgreSQL-backed queue integration tests
eslint.config.mjs       Shared ESLint and Next.js rules
docker-compose.yml      Local PostgreSQL service
```

Future shared packages and worker processes are not scaffolded. Keep domain ownership in the API; do not let shared frontend packages become a second source of business rules.

## Local development

Configure `NEXT_PUBLIC_SUPPORT_CONTACT_URL` and `NEXT_PUBLIC_SUPPORT_CONTACT_LABEL` before building the web application to publish the approved central SmartQueue support contact. The URL may use HTTPS, mailto or tel. The contact details remain a launch configuration decision.

- Node.js 24 or compatible supported release, pnpm 12.26.0, and Docker with Docker Compose.
- Docker Compose PostgreSQL 17; Redis is not required.
- Copy `.env.example` to `.env` for local configuration. Keep real credentials in the ignored `.env`; never commit secrets.

From the repository root, start the local database, install dependencies, and apply migrations:

```powershell
Copy-Item .env.example .env
pnpm install
docker compose up -d postgres
pnpm db:migrate
pnpm dev
```

`pnpm dev` starts the API on port 4000 and the web app on port 3000. Set `NEXT_PUBLIC_API_BASE_URL` if the API is not at `http://localhost:4000/api/v1`. Staff invitations and password recovery require `EMAIL_API_URL`, `EMAIL_API_KEY`, and `EMAIL_FROM`; choose a provider whose HTTPS API matches the configured request contract before using those features. Useful checks are `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm build`, and `pnpm audit`. Database integration tests require `DATABASE_URL` and `TEST_DATABASE_URL` pointing to a migrated, isolated test database. Audit records are append-only, so tests intentionally retain their generated records; do not point tests at production data.

## Release status and deployment

Milestone 4 is functionally implemented. The latest verification passed workspace typecheck, lint, formatting, production builds, 17 frontend tests and 16 selected API tests. The complete API suite and a full browser accessibility walkthrough have not been verified together. Independent security verification remains outstanding. Staff queue screens, catalog management UI, payments, subscriptions and financial reporting remain outside the implemented scope.

Before deployment, configure the database, API and web origins, runtime environment and existing application settings from `.env.example` through the hosting environment. Set `NEXT_PUBLIC_API_BASE_URL` before building the web app. Set `API_INTERNAL_BASE_URL` if the server-side API address differs. Publish the approved support destination with `NEXT_PUBLIC_SUPPORT_CONTACT_URL` and `NEXT_PUBLIC_SUPPORT_CONTACT_LABEL` before building. Configure the email provider for staff onboarding and recovery. The repository includes local PostgreSQL Compose configuration; production hosting, backups, recovery targets and operational ownership still require decisions.

The API and migration runner use `DATABASE_URL`. Runtime settings include `NODE_ENV`, `PORT`, `WEB_ORIGIN`, `SESSION_TTL_HOURS` and `QUEUE_TICKET_TOKEN_SECRET`. Email delivery uses `EMAIL_API_URL`, `EMAIL_API_KEY` and `EMAIL_FROM`. The example values are for local development. Production values have not been supplied or verified.

The following PowerShell commands assume the release checkout and production environment are already provisioned. Run migrations against the intended production database only after the deployment owner has approved the release and backup readiness. Keep the source tree and development dependencies available for the migration command.

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm db:migrate
```

Start the API and web app as separate supervised processes with the configured environment. The examples use ports 4000 and 3000 respectively.

```powershell
$env:NODE_ENV = "production"
$env:PORT = "4000"
node apps/api/dist/main.js
```

```powershell
$env:NODE_ENV = "production"
pnpm --filter @smartqueue/web exec next start --port 3000
```

Check the API `/health` endpoint and the web application after startup. The commands describe deployment; they have not been run against production.

## Neon and Render configuration

The intended database is Neon organization `org-wild-waterfall-47862385`, project `rapid-lake-27963874`, branch `production`. The application continues to use the existing PostgreSQL `pg` pool. The Render Blueprint in `render.yaml` describes two Node services and does not create a database or run migrations. Automatic deploys are disabled.

Supply the existing project's pooled connection string privately as the API service's `DATABASE_URL`. The API pool currently permits up to 10 connections per process. Keep database values out of web service variables and source control. Use the project's direct connection for any separately approved migration run because the migration runner uses a session-level advisory lock. See [Neon connection pooling](https://neon.com/docs/connect/connection-pooling).

Set the API's `WEB_ORIGIN` to the web origin. Set the web service's `NEXT_PUBLIC_API_BASE_URL` to the public API base ending in `/api/v1` before building. `API_INTERNAL_BASE_URL` may use a different server-side address. Configure the support and email settings listed in `.env.example` for the corresponding services. Render supplies `PORT`. See the [Render Blueprint reference](https://render.com/docs/blueprint-spec).

No Neon connection or production migration has been run. Before any migration, establish the current migration history and review pending SQL against the existing database. Migration 002 replaces a membership constraint and 007 backfills ticket expiry values. Do not run pending migrations on the production branch without reviewing their effects and obtaining approval.

## Product and engineering references

- `AGENTS.md` — project-wide engineering, privacy, security, testing, and documentation rules.
- `ARCHITECTURE.md` — recommended architecture, boundaries, data flow, deployment, and decisions.
- `IMPLEMENTATION_PLAN.md` — phased delivery and acceptance criteria.
- `OPEN_QUESTIONS.md` — unresolved decisions and recommended defaults, explicitly not approvals.
- The three `SmartQueue_Ethiopia_*_v1.0.docx` files — source product specifications; preserve them unchanged.
