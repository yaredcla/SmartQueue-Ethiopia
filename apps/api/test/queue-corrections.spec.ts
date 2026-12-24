import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { AuditService } from "../src/audit/audit.service";
import { AuthenticatedStaff } from "../src/identity/auth.service";
import { QueueOutboxPublisher } from "../src/queue/queue-outbox-publisher";
import { QueueGateway } from "../src/queue/queue.gateway";
import { QueueService } from "../src/queue/queue.service";
import {
  estimateSharedWait,
  EstimateTicket,
} from "../src/queue/queue-wait-estimate";

const databaseUrl = process.env.TEST_DATABASE_URL;
process.env.QUEUE_TICKET_TOKEN_SECRET ??=
  "test-only-queue-secret-32-bytes-minimum";

test("shared estimates include backlog, eligibility and dedicated priority", () => {
  const ticket = (
    id: string,
    laneType: EstimateTicket["laneType"],
    order: number,
    extra: Partial<EstimateTicket> = {},
  ): EstimateTicket => ({
    id,
    laneType,
    order,
    laneBarberId: laneType === "DEDICATED" ? "a" : null,
    assignedBarberId: null,
    serviceId: "cut",
    status: "WAITING",
    minutes: 30,
    ...extra,
  });
  const barbers = [
    { id: "a", serviceIds: ["cut"], availableSince: 0 },
    { id: "b", serviceIds: ["other"], availableSince: 0 },
  ];
  const tickets = [
    ticket("current", "DEDICATED", 1, {
      status: "IN_SERVICE",
      assignedBarberId: "a",
      minutes: 10,
    }),
    ticket("dedicated", "DEDICATED", 2),
    ticket("first", "SHARED", 1),
    ticket("target", "SHARED", 2),
  ];
  assert.equal(estimateSharedWait("target", barbers, tickets), 70);
  assert.equal(estimateSharedWait("target", barbers.slice(1), tickets), null);
  assert.equal(
    estimateSharedWait(
      "target",
      [...barbers, { id: "c", serviceIds: ["cut"], availableSince: 0 }],
      tickets,
    ),
    30,
  );
});

function integration(
  name: string,
  action: (db: Pool, queue: QueueService) => Promise<void>,
) {
  test(
    name,
    {
      skip:
        !databaseUrl &&
        "Set TEST_DATABASE_URL to a fresh disposable M3 database.",
    },
    async () => {
      const db = new Pool({ connectionString: databaseUrl });
      try {
        const target = await db.query<{ name: string }>(
          "SELECT current_database() AS name",
        );
        assert.match(
          target.rows[0]!.name,
          /^smartqueue_m3_test_fix_[a-z0-9]+$/,
        );
        await action(db, new QueueService(db, new AuditService(db)));
      } finally {
        await db.end();
      }
    },
  );
}

async function fixture(db: Pool, queue: QueueService) {
  const businessId = (
    await db.query<{ id: string }>(
      "INSERT INTO businesses (name) VALUES ($1) RETURNING id",
      [`Queue test ${randomUUID()}`],
    )
  ).rows[0]!.id;
  const branchId = (
    await db.query<{ id: string }>(
      "INSERT INTO branches (business_id,name) VALUES ($1,'Queue test') RETURNING id",
      [businessId],
    )
  ).rows[0]!.id;
  const ownerId = (
    await db.query<{ id: string }>(
      "INSERT INTO staff_users (email,display_name,password_hash) VALUES ($1,'Owner','unused') RETURNING id",
      [`queue-owner-${randomUUID()}@example.test`],
    )
  ).rows[0]!.id;
  await db.query(
    "INSERT INTO staff_memberships (user_id,business_id,branch_id,role) VALUES ($1,$2,NULL,'OWNER')",
    [ownerId, businessId],
  );
  const barberUser = (
    await db.query<{ id: string }>(
      "INSERT INTO staff_users (email,display_name,password_hash) VALUES ($1,'Barber','unused') RETURNING id",
      [`queue-barber-${randomUUID()}@example.test`],
    )
  ).rows[0]!.id;
  const membership = (
    await db.query<{ id: string }>(
      "INSERT INTO staff_memberships (user_id,business_id,branch_id,role) VALUES ($1,$2,$3,'BARBER') RETURNING id",
      [barberUser, businessId, branchId],
    )
  ).rows[0]!.id;
  const barberId = (
    await db.query<{ id: string }>(
      "INSERT INTO branch_barbers (business_id,branch_id,membership_id) VALUES ($1,$2,$3) RETURNING id",
      [businessId, branchId, membership],
    )
  ).rows[0]!.id;
  const serviceId = (
    await db.query<{ id: string }>(
      "INSERT INTO branch_services (business_id,branch_id,name,duration_minutes) VALUES ($1,$2,'Cut',30) RETURNING id",
      [businessId, branchId],
    )
  ).rows[0]!.id;
  await db.query(
    "INSERT INTO barber_service_eligibility (business_id,branch_id,barber_id,service_id) VALUES ($1,$2,$3,$4)",
    [businessId, branchId, barberId, serviceId],
  );
  const owner: AuthenticatedStaff = {
    userId: ownerId,
    email: "owner@example.test",
    displayName: "Owner",
    memberships: [
      {
        businessId,
        branchId: null,
        branchIds: [branchId],
        role: "OWNER",
        status: "ACTIVE",
      },
    ],
  };
  const session = await queue.openSession(owner, businessId, branchId);
  const join = (index: number, preferredBarberId?: string) =>
    queue.joinQueue({
      branchId,
      serviceId,
      customerName: `Customer ${index}`,
      phone: `0912${String(index).padStart(6, "0")}`,
      ...(preferredBarberId ? { preferredBarberId } : {}),
      idempotencyKey: randomUUID().replaceAll("-", ""),
    });
  return {
    businessId,
    branchId,
    barberId,
    owner,
    sessionId: session.sessionId,
    join,
  };
}

integration(
  "scheduled close overrides pause and service completes on original session",
  async (db, queue) => {
    const f = await fixture(db, queue);
    const serving = await f.join(1);
    await queue.callTicket(f.owner, f.businessId, f.branchId, serving.ticketId);
    await queue.startService(
      f.owner,
      f.businessId,
      f.branchId,
      serving.ticketId,
      f.barberId,
    );
    const waiting = await f.join(2);
    await queue.pauseSession(f.owner, f.businessId, f.branchId);
    await db.query(
      "UPDATE queue_sessions SET scheduled_close_at=now()-interval '1 minute' WHERE id=$1",
      [f.sessionId],
    );
    await queue.closeScheduledSessions();
    const rows = await db.query<{ id: string; status: string }>(
      "SELECT id,status FROM queue_tickets WHERE session_id=$1",
      [f.sessionId],
    );
    assert.equal(
      rows.rows.find((row) => row.id === waiting.ticketId)?.status,
      "CANCELLED",
    );
    assert.equal(
      rows.rows.find((row) => row.id === serving.ticketId)?.status,
      "IN_SERVICE",
    );
    const completed = await queue.completeService(
      f.owner,
      f.businessId,
      f.branchId,
      serving.ticketId,
    );
    assert.equal(completed.sessionStatus, "CLOSED");
  },
);

integration(
  "default capacity serializes concurrent joins and supports branch configuration",
  async (db, queue) => {
    const f = await fixture(db, queue);
    const results = await Promise.allSettled(
      Array.from({ length: 21 }, (_, i) => f.join(i + 1)),
    );
    assert.equal(
      results.filter((item) => item.status === "fulfilled").length,
      20,
    );
    const count = await db.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM queue_tickets WHERE session_id=$1 AND status='WAITING'",
      [f.sessionId],
    );
    assert.equal(count.rows[0]!.count, 20);
    await queue.updateCapacity(f.owner, f.businessId, f.branchId, 2);
    await assert.rejects(f.join(99));
  },
);

integration(
  "shared estimate includes unassigned customers and dedicated work",
  async (db, queue) => {
    const f = await fixture(db, queue);
    const current = await f.join(1);
    await queue.callTicket(f.owner, f.businessId, f.branchId, current.ticketId);
    await queue.startService(
      f.owner,
      f.businessId,
      f.branchId,
      current.ticketId,
      f.barberId,
    );
    await f.join(2, f.barberId);
    await f.join(3);
    const target = await f.join(4);
    const view = await queue.getCustomerTicket(target.accessToken);
    assert.ok(view.estimatedWaitRangeMinutes);
    assert.ok(view.estimatedWaitRangeMinutes.minimum >= 60);
  },
);

integration(
  "concurrent commands and closing leave legal terminal states",
  async (db, queue) => {
    const f = await fixture(db, queue);
    const first = await f.join(1);
    const second = await f.join(2);
    await Promise.allSettled([
      queue.callTicket(f.owner, f.businessId, f.branchId, first.ticketId),
      queue.reorderTicket(
        f.owner,
        f.businessId,
        f.branchId,
        second.ticketId,
        1,
        "Test reorder",
      ),
      queue.closeSession(f.owner, f.businessId, f.branchId, "Test close"),
    ]);
    const states = await db.query<{ status: string }>(
      "SELECT status FROM queue_tickets WHERE session_id=$1",
      [f.sessionId],
    );
    assert.ok(states.rows.every((row) => row.status === "CANCELLED"));
    const f2 = await fixture(db, queue);
    const serving = await f2.join(1);
    await queue.callTicket(
      f2.owner,
      f2.businessId,
      f2.branchId,
      serving.ticketId,
    );
    await queue.startService(
      f2.owner,
      f2.businessId,
      f2.branchId,
      serving.ticketId,
      f2.barberId,
    );
    const completions = await Promise.allSettled([
      queue.completeService(
        f2.owner,
        f2.businessId,
        f2.branchId,
        serving.ticketId,
      ),
      queue.completeService(
        f2.owner,
        f2.businessId,
        f2.branchId,
        serving.ticketId,
      ),
      queue.closeSession(f2.owner, f2.businessId, f2.branchId, "Test close"),
    ]);
    assert.equal(
      completions.filter((item) => item.status === "fulfilled").length,
      2,
    );
  },
);

integration(
  "outbox reclaims an interrupted worker's expired claim",
  async (db, queue) => {
    const f = await fixture(db, queue);
    const event = (
      await db.query<{ id: string }>(
        `INSERT INTO queue_outbox_events (business_id,branch_id,session_id,event_type,created_at,claimed_at,claim_owner)
     VALUES ($1,$2,$3,'RECOVERY_TEST',now()-interval '1 day',now()-interval '20 seconds',$4) RETURNING id`,
        [f.businessId, f.branchId, f.sessionId, randomUUID()],
      )
    ).rows[0]!.id;
    const delivered: string[] = [];
    const gateway = {
      publish: async (item: { id: string }) => {
        delivered.push(item.id);
      },
    } as unknown as QueueGateway;
    const publisher = new QueueOutboxPublisher(db, gateway);
    publisher.onModuleInit();
    await publisher.onModuleDestroy();
    assert.ok(delivered.includes(event));
    const state = await db.query<{ published: boolean }>(
      "SELECT published_at IS NOT NULL AS published FROM queue_outbox_events WHERE id=$1",
      [event],
    );
    assert.equal(state.rows[0]!.published, true);
  },
);
