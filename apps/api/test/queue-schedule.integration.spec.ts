import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { AuditService } from "../src/audit/audit.service";
import { AuthenticatedStaff } from "../src/identity/auth.service";
import { QueueService } from "../src/queue/queue.service";

const databaseUrl = process.env.TEST_DATABASE_URL;
process.env.QUEUE_TICKET_TOKEN_SECRET ??=
  "m3-test-only-secret-32-bytes-minimum-value";

test(
  "scheduled lifecycle closes remaining tickets and opens the next operating day",
  { skip: !databaseUrl && "Set TEST_DATABASE_URL to a dedicated M3 database." },
  async () => {
    const db = new Pool({ connectionString: databaseUrl });
    const queue = new QueueService(db, new AuditService(db));
    try {
      const database = await db.query<{ name: string }>(
        "SELECT current_database() AS name",
      );
      assert.match(database.rows[0]!.name, /^smartqueue_m3_test(?:_|$)/);
      const setup = await setupBranch(db);
      const now = new Date();
      const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      const todayName = weekday(now);
      const tomorrowName = weekday(tomorrow);
      const hours: Record<string, { open: string; close: string }> = {
        [todayName]: { open: "00:00", close: "23:59" },
        [tomorrowName]: { open: "00:00", close: "23:59" },
      };
      await db.query(
        "UPDATE branches SET opening_hours=$3 WHERE business_id=$1 AND id=$2",
        [setup.businessId, setup.branchId, hours],
      );
      const owner = staffFor(setup);
      const opened = await queue.openSession(
        owner,
        setup.businessId,
        setup.branchId,
      );
      const current = await queue.joinQueue({
        branchId: setup.branchId,
        customerName: "Serving customer",
        phone: "0913000001",
        serviceId: setup.serviceId,
        idempotencyKey: randomUUID().replaceAll("-", ""),
      });
      const waiting = await queue.joinQueue({
        branchId: setup.branchId,
        customerName: "Waiting customer",
        phone: "0913000002",
        serviceId: setup.serviceId,
        idempotencyKey: randomUUID().replaceAll("-", ""),
      });
      await queue.callTicket(
        owner,
        setup.businessId,
        setup.branchId,
        current.ticketId,
      );
      await queue.startService(
        owner,
        setup.businessId,
        setup.branchId,
        current.ticketId,
        setup.barberId,
      );
      await db.query(
        "UPDATE queue_sessions SET scheduled_close_at=$2 WHERE id=$1",
        [opened.sessionId, new Date(now.getTime() - 1000)],
      );
      assert.deepEqual(await queue.runScheduledLifecycle(now), {
        opened: 0,
        closed: 1,
      });
      const closeStates = await db.query<{
        status: string;
        session_status: string;
      }>(
        `SELECT ticket.status,session.status AS session_status FROM queue_tickets ticket
         JOIN queue_sessions session ON session.id=ticket.session_id
         WHERE ticket.id=ANY($1::uuid[]) ORDER BY ticket.ticket_number`,
        [[current.ticketId, waiting.ticketId]],
      );
      assert.deepEqual(
        closeStates.rows.map((row) => row.status),
        ["IN_SERVICE", "CANCELLED"],
      );
      assert.ok(
        closeStates.rows.every((row) => row.session_status === "CLOSED"),
      );
      assert.equal(
        (
          await queue.completeService(
            owner,
            setup.businessId,
            setup.branchId,
            current.ticketId,
          )
        ).status,
        "COMPLETED",
      );

      assert.deepEqual(await queue.runScheduledLifecycle(tomorrow), {
        opened: 1,
        closed: 0,
      });
      const next = await db.query<{ operating_date: string; status: string }>(
        `SELECT operating_date::text,status FROM queue_sessions
         WHERE business_id=$1 AND branch_id=$2 AND id<>$3`,
        [setup.businessId, setup.branchId, opened.sessionId],
      );
      assert.equal(next.rows.length, 1);
      assert.equal(next.rows[0]!.status, "OPEN");
    } finally {
      await db.end();
    }
  },
);

function weekday(date: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Addis_Ababa",
    weekday: "long",
  })
    .format(date)
    .toLowerCase();
}

async function setupBranch(db: Pool) {
  const business = await db.query<{ id: string }>(
    "INSERT INTO businesses (name) VALUES ($1) RETURNING id",
    [`M3 schedule test ${randomUUID()}`],
  );
  const businessId = business.rows[0]!.id;
  const branch = await db.query<{ id: string }>(
    "INSERT INTO branches (business_id,name) VALUES ($1,'Schedule test branch') RETURNING id",
    [businessId],
  );
  const branchId = branch.rows[0]!.id;
  const ownerUser = await db.query<{ id: string }>(
    `INSERT INTO staff_users (email,display_name,password_hash)
     VALUES ($1,'Test owner','not-used') RETURNING id`,
    [`m3-schedule-owner-${randomUUID()}@example.test`],
  );
  await db.query(
    "INSERT INTO staff_memberships (user_id,business_id,branch_id,role) VALUES ($1,$2,NULL,'OWNER')",
    [ownerUser.rows[0]!.id, businessId],
  );
  const barberUser = await db.query<{ id: string }>(
    `INSERT INTO staff_users (email,display_name,password_hash)
     VALUES ($1,'Schedule barber','not-used') RETURNING id`,
    [`m3-schedule-barber-${randomUUID()}@example.test`],
  );
  const membership = await db.query<{ id: string }>(
    `INSERT INTO staff_memberships (user_id,business_id,branch_id,role)
     VALUES ($1,$2,$3,'BARBER') RETURNING id`,
    [barberUser.rows[0]!.id, businessId, branchId],
  );
  const barber = await db.query<{ id: string }>(
    `INSERT INTO branch_barbers (business_id,branch_id,membership_id)
     VALUES ($1,$2,$3) RETURNING id`,
    [businessId, branchId, membership.rows[0]!.id],
  );
  const service = await db.query<{ id: string }>(
    `INSERT INTO branch_services (business_id,branch_id,name,duration_minutes)
     VALUES ($1,$2,'Test haircut',30) RETURNING id`,
    [businessId, branchId],
  );
  await db.query(
    `INSERT INTO barber_service_eligibility (business_id,branch_id,barber_id,service_id)
     VALUES ($1,$2,$3,$4)`,
    [businessId, branchId, barber.rows[0]!.id, service.rows[0]!.id],
  );
  return {
    businessId,
    branchId,
    ownerUserId: ownerUser.rows[0]!.id,
    serviceId: service.rows[0]!.id,
    barberId: barber.rows[0]!.id,
  };
}

function staffFor(
  setup: Awaited<ReturnType<typeof setupBranch>>,
): AuthenticatedStaff {
  return {
    userId: setup.ownerUserId,
    email: "owner@example.test",
    displayName: "Test Owner",
    memberships: [
      {
        businessId: setup.businessId,
        branchId: null,
        branchIds: [setup.branchId],
        role: "OWNER",
        status: "ACTIVE",
      },
    ],
  };
}
