import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ConflictException } from "@nestjs/common";
import { Pool } from "pg";
import { AuditService } from "../src/audit/audit.service";
import { AuthenticatedStaff } from "../src/identity/auth.service";
import { QueueService } from "../src/queue/queue.service";

const databaseUrl = process.env.TEST_DATABASE_URL;
process.env.QUEUE_TICKET_TOKEN_SECRET ??=
  "m3-test-only-secret-32-bytes-minimum-value";

test(
  "dedicated tickets take priority and shared tickets go to the earliest eligible barber",
  { skip: !databaseUrl && "Set TEST_DATABASE_URL to a dedicated M3 database." },
  async () => {
    const db = new Pool({ connectionString: databaseUrl });
    const queue = new QueueService(db, new AuditService(db));
    try {
      await assertM3TestDatabase(db);
      const setup = await setupBranch(db);
      const owner = staffFor(setup);
      await queue.openSession(owner, setup.businessId, setup.branchId);
      const shared = await join(queue, setup, "Shared first", "0912000001");
      assert.equal(shared.assignedBarberId, setup.barberId);

      const dedicated = await join(
        queue,
        setup,
        "Dedicated priority",
        "0912000002",
        setup.barberId,
      );
      assert.equal(dedicated.assignedBarberId, setup.barberId);
      const assignments = await db.query<{
        id: string;
        assigned_barber_id: string | null;
        lane_type: string;
      }>(
        `SELECT ticket.id, ticket.assigned_barber_id, lane.lane_type
         FROM queue_tickets ticket JOIN queue_lanes lane ON lane.id=ticket.lane_id
         WHERE ticket.business_id=$1 AND ticket.branch_id=$2
         ORDER BY ticket.ticket_number`,
        [setup.businessId, setup.branchId],
      );
      assert.equal(assignments.rows[1]!.lane_type, "DEDICATED");
      assert.equal(assignments.rows[1]!.assigned_barber_id, setup.barberId);
      assert.equal(
        assignments.rows[0]!.assigned_barber_id,
        setup.secondBarberId,
      );
      const releaseAudit = await db.query<{ action: string }>(
        `SELECT action FROM audit_logs
         WHERE action='QUEUE_SHARED_ASSIGNMENT_RELEASED_FOR_DEDICATED_PRIORITY'
           AND resource_id=$1`,
        [shared.ticketId],
      );
      assert.equal(
        releaseAudit.rows[0]!.action,
        "QUEUE_SHARED_ASSIGNMENT_RELEASED_FOR_DEDICATED_PRIORITY",
      );
    } finally {
      await db.end();
    }
  },
);

test(
  "concurrent shared registrations get unique numbers and assignments without cross-branch writes",
  { skip: !databaseUrl && "Set TEST_DATABASE_URL to a dedicated M3 database." },
  async () => {
    const db = new Pool({ connectionString: databaseUrl });
    const queue = new QueueService(db, new AuditService(db));
    try {
      await assertM3TestDatabase(db);
      const setup = await setupBranch(db);
      const owner = staffFor(setup);
      await queue.openSession(owner, setup.businessId, setup.branchId);
      const customers = await Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          join(
            queue,
            setup,
            `Concurrent ${index}`,
            `0912${String(index).padStart(6, "0")}`,
          ),
        ),
      );
      const numbers = customers
        .map((ticket) => ticket.ticketNumber)
        .sort((a, b) => a - b);
      assert.deepEqual(numbers, [1, 2, 3, 4, 5, 6]);
      assert.equal(new Set(customers.map((ticket) => ticket.ticketId)).size, 6);
      const firstTwoBarbers = [...customers]
        .sort((left, right) => left.ticketNumber - right.ticketNumber)
        .slice(0, 2)
        .map((ticket) => ticket.assignedBarberId);
      assert.deepEqual(
        new Set(firstTwoBarbers),
        new Set([setup.barberId, setup.secondBarberId]),
      );
      assert.equal(
        customers.filter((ticket) => ticket.assignedBarberId === null).length,
        4,
      );

      const otherBranch = await setupBranch(db);
      const isolatedOwner = staffFor(otherBranch);
      await assert.rejects(
        queue.pauseSession(isolatedOwner, setup.businessId, setup.branchId),
      );
      const row = await db.query<{ branch_id: string }>(
        "SELECT branch_id FROM queue_tickets WHERE id=$1",
        [customers[0]!.ticketId],
      );
      assert.equal(row.rows[0]!.branch_id, setup.branchId);
    } finally {
      await db.end();
    }
  },
);

test(
  "dedicated wait estimates do not combine different barbers' queues",
  { skip: !databaseUrl && "Set TEST_DATABASE_URL to a dedicated M3 database." },
  async () => {
    const db = new Pool({ connectionString: databaseUrl });
    const queue = new QueueService(db, new AuditService(db));
    try {
      await assertM3TestDatabase(db);
      const setup = await setupBranch(db);
      const owner = staffFor(setup);
      await queue.openSession(owner, setup.businessId, setup.branchId);
      const currentForFirst = await join(
        queue,
        setup,
        "First barber current service",
        "0912000021",
        setup.barberId,
      );
      await queue.callTicket(
        owner,
        setup.businessId,
        setup.branchId,
        currentForFirst.ticketId,
      );
      await queue.startService(
        owner,
        setup.businessId,
        setup.branchId,
        currentForFirst.ticketId,
        setup.barberId,
      );

      const longerService = await db.query<{ id: string }>(
        `INSERT INTO branch_services (business_id,branch_id,name,duration_minutes)
         VALUES ($1,$2,'Long service',120) RETURNING id`,
        [setup.businessId, setup.branchId],
      );
      await db.query(
        `INSERT INTO barber_service_eligibility (business_id,branch_id,barber_id,service_id)
         VALUES ($1,$2,$3,$4)`,
        [
          setup.businessId,
          setup.branchId,
          setup.secondBarberId,
          longerService.rows[0]!.id,
        ],
      );
      await queue.joinQueue({
        branchId: setup.branchId,
        customerName: "Second barber's long queue",
        phone: "0912000022",
        serviceId: longerService.rows[0]!.id,
        preferredBarberId: setup.secondBarberId,
        idempotencyKey: randomUUID().replaceAll("-", ""),
      });
      const secondForFirst = await join(
        queue,
        setup,
        "First barber dedicated queue",
        "0912000023",
        setup.barberId,
      );
      const estimate = await queue.getCustomerTicket(
        secondForFirst.accessToken,
      );
      assert.ok(estimate.estimatedWaitRangeMinutes);
      assert.ok(estimate.estimatedWaitRangeMinutes.minimum > 0);
      assert.ok(estimate.estimatedWaitRangeMinutes.maximum <= 30);
    } finally {
      await db.end();
    }
  },
);

test(
  "grace timers pause and resume; only staff confirmation requeues or cancels a missed ticket",
  { skip: !databaseUrl && "Set TEST_DATABASE_URL to a dedicated M3 database." },
  async () => {
    const db = new Pool({ connectionString: databaseUrl });
    const queue = new QueueService(db, new AuditService(db));
    try {
      await assertM3TestDatabase(db);
      const setup = await setupBranch(db);
      const owner = staffFor(setup);
      await queue.openSession(owner, setup.businessId, setup.branchId);
      await queue.updateGracePeriod(owner, setup.businessId, setup.branchId, 5);
      const first = await join(
        queue,
        setup,
        "Miss one",
        "0912000101",
        setup.barberId,
      );
      await queue.callTicket(
        owner,
        setup.businessId,
        setup.branchId,
        first.ticketId,
      );
      await assert.rejects(
        queue.startBarberBreak(
          owner,
          setup.businessId,
          setup.branchId,
          setup.barberId,
        ),
        (error: unknown) => error instanceof ConflictException,
      );
      await queue.setBarberAvailable(
        owner,
        setup.businessId,
        setup.branchId,
        setup.barberId,
        false,
      );
      const unavailable = await db.query<{
        missed_grace_started_at: Date | null;
        missed_grace_seconds_remaining: string;
      }>(
        `SELECT missed_grace_started_at,missed_grace_seconds_remaining
         FROM queue_tickets WHERE id=$1`,
        [first.ticketId],
      );
      assert.equal(unavailable.rows[0]!.missed_grace_started_at, null);
      assert.ok(
        Number(unavailable.rows[0]!.missed_grace_seconds_remaining) >= 299,
      );
      await queue.setBarberAvailable(
        owner,
        setup.businessId,
        setup.branchId,
        setup.barberId,
        true,
      );
      await db.query(
        `UPDATE queue_tickets SET missed_grace_started_at=now()-interval '30 seconds'
         WHERE id=$1`,
        [first.ticketId],
      );
      await queue.pauseSession(owner, setup.businessId, setup.branchId);
      const frozen = await db.query<{
        missed_grace_started_at: Date | null;
        missed_grace_seconds_remaining: string;
      }>(
        `SELECT missed_grace_started_at,missed_grace_seconds_remaining
         FROM queue_tickets WHERE id=$1`,
        [first.ticketId],
      );
      assert.equal(frozen.rows[0]!.missed_grace_started_at, null);
      assert.ok(Number(frozen.rows[0]!.missed_grace_seconds_remaining) >= 239);
      await assert.rejects(
        queue.confirmMissedTurn(
          owner,
          setup.businessId,
          setup.branchId,
          first.ticketId,
        ),
        (error: unknown) => error instanceof ConflictException,
      );
      await queue.resumeSession(owner, setup.businessId, setup.branchId);
      const resumed = await db.query<{ missed_grace_started_at: Date | null }>(
        "SELECT missed_grace_started_at FROM queue_tickets WHERE id=$1",
        [first.ticketId],
      );
      assert.ok(resumed.rows[0]!.missed_grace_started_at);

      await db.query(
        `UPDATE queue_tickets SET missed_grace_started_at=now()-interval '6 minutes'
         WHERE id=$1`,
        [first.ticketId],
      );
      const firstMiss = await queue.confirmMissedTurn(
        owner,
        setup.businessId,
        setup.branchId,
        first.ticketId,
      );
      assert.equal(firstMiss.status, "WAITING");
      assert.equal(firstMiss.missCount, 1);
      const requeued = await db.query<{ status: string; miss_count: number }>(
        "SELECT status,miss_count FROM queue_tickets WHERE id=$1",
        [first.ticketId],
      );
      assert.equal(requeued.rows[0]!.status, "WAITING");
      assert.equal(requeued.rows[0]!.miss_count, 1);

      await queue.callTicket(
        owner,
        setup.businessId,
        setup.branchId,
        first.ticketId,
      );
      await assert.rejects(
        queue.startBarberBreak(
          owner,
          setup.businessId,
          setup.branchId,
          setup.barberId,
        ),
        (error: unknown) => error instanceof ConflictException,
      );
      await db.query(
        `UPDATE queue_tickets SET missed_grace_started_at=now()-interval '6 minutes'
         WHERE id=$1`,
        [first.ticketId],
      );
      const secondMiss = await queue.confirmMissedTurn(
        owner,
        setup.businessId,
        setup.branchId,
        first.ticketId,
      );
      assert.equal(secondMiss.status, "CANCELLED");
      assert.equal(secondMiss.missCount, 2);

      const active = await join(
        queue,
        setup,
        "Service before break",
        "0912000104",
        setup.barberId,
      );
      await queue.callTicket(
        owner,
        setup.businessId,
        setup.branchId,
        active.ticketId,
      );
      await queue.startService(
        owner,
        setup.businessId,
        setup.branchId,
        active.ticketId,
        setup.barberId,
      );
      await assert.rejects(
        queue.startBarberBreak(
          owner,
          setup.businessId,
          setup.branchId,
          setup.barberId,
        ),
        (error: unknown) => error instanceof ConflictException,
      );
      await queue.completeService(
        owner,
        setup.businessId,
        setup.branchId,
        active.ticketId,
      );
      await queue.startBarberBreak(
        owner,
        setup.businessId,
        setup.branchId,
        setup.barberId,
      );
      const dedicatedOne = await join(
        queue,
        setup,
        "Dedicated during break one",
        "0912000102",
        setup.barberId,
      );
      const dedicatedTwo = await join(
        queue,
        setup,
        "Dedicated during break two",
        "0912000103",
        setup.barberId,
      );
      assert.equal(dedicatedOne.assignedBarberId, null);
      assert.equal(dedicatedTwo.assignedBarberId, null);
      await queue.endBarberBreak(
        owner,
        setup.businessId,
        setup.branchId,
        setup.barberId,
      );
      const breakOrder = await db.query<{
        id: string;
        queue_order: string;
        assigned_barber_id: string | null;
      }>(
        `SELECT id,queue_order,assigned_barber_id FROM queue_tickets
         WHERE id IN ($1,$2) ORDER BY queue_order`,
        [dedicatedOne.ticketId, dedicatedTwo.ticketId],
      );
      assert.equal(breakOrder.rows[0]!.id, dedicatedOne.ticketId);
      assert.equal(breakOrder.rows[0]!.assigned_barber_id, setup.barberId);
      assert.equal(
        Number(breakOrder.rows[1]!.queue_order),
        Number(breakOrder.rows[0]!.queue_order) + 1,
      );
    } finally {
      await db.end();
    }
  },
);

async function join(
  queue: QueueService,
  setup: Awaited<ReturnType<typeof setupBranch>>,
  customerName: string,
  phone: string,
  preferredBarberId?: string,
) {
  return queue.joinQueue({
    branchId: setup.branchId,
    customerName,
    phone,
    serviceId: setup.serviceId,
    ...(preferredBarberId ? { preferredBarberId } : {}),
    idempotencyKey: randomUUID().replaceAll("-", ""),
  });
}

async function assertM3TestDatabase(db: Pool) {
  const target = await db.query<{ name: string }>(
    "SELECT current_database() AS name",
  );
  assert.match(target.rows[0]!.name, /^smartqueue_m3_test(?:_|$)/);
  assert.notEqual(target.rows[0]!.name, "smartqueue");
  assert.notEqual(target.rows[0]!.name, "smartqueue_m2_test");
}

async function setupBranch(db: Pool) {
  const business = await db.query<{ id: string }>(
    "INSERT INTO businesses (name) VALUES ($1) RETURNING id",
    [`M3 dispatch test ${randomUUID()}`],
  );
  const businessId = business.rows[0]!.id;
  const branch = await db.query<{ id: string }>(
    "INSERT INTO branches (business_id,name) VALUES ($1,'Dispatch test branch') RETURNING id",
    [businessId],
  );
  const branchId = branch.rows[0]!.id;
  const ownerUser = await db.query<{ id: string }>(
    `INSERT INTO staff_users (email,display_name,password_hash)
     VALUES ($1,'Dispatch owner','unused') RETURNING id`,
    [`m3-dispatch-owner-${randomUUID()}@example.test`],
  );
  await db.query(
    "INSERT INTO staff_memberships (user_id,business_id,branch_id,role) VALUES ($1,$2,NULL,'OWNER')",
    [ownerUser.rows[0]!.id, businessId],
  );
  const service = await db.query<{ id: string }>(
    `INSERT INTO branch_services (business_id,branch_id,name,duration_minutes)
     VALUES ($1,$2,'Dispatch haircut',30) RETURNING id`,
    [businessId, branchId],
  );
  const barbers: string[] = [];
  for (const [index, name] of ["First barber", "Second barber"].entries()) {
    const user = await db.query<{ id: string }>(
      `INSERT INTO staff_users (email,display_name,password_hash)
       VALUES ($1,$2,'unused') RETURNING id`,
      [`m3-dispatch-barber-${randomUUID()}@example.test`, name],
    );
    const membership = await db.query<{ id: string }>(
      `INSERT INTO staff_memberships (user_id,business_id,branch_id,role)
       VALUES ($1,$2,$3,'BARBER') RETURNING id`,
      [user.rows[0]!.id, businessId, branchId],
    );
    const barber = await db.query<{ id: string }>(
      `INSERT INTO branch_barbers (business_id,branch_id,membership_id,available_since)
       VALUES ($1,$2,$3,now()+($4::int*interval '1 minute')) RETURNING id`,
      [businessId, branchId, membership.rows[0]!.id, index],
    );
    barbers.push(barber.rows[0]!.id);
    await db.query(
      `INSERT INTO barber_service_eligibility (business_id,branch_id,barber_id,service_id)
       VALUES ($1,$2,$3,$4)`,
      [businessId, branchId, barber.rows[0]!.id, service.rows[0]!.id],
    );
  }
  return {
    businessId,
    branchId,
    serviceId: service.rows[0]!.id,
    barberId: barbers[0]!,
    secondBarberId: barbers[1]!,
    ownerUserId: ownerUser.rows[0]!.id,
  };
}

function staffFor(
  setup: Awaited<ReturnType<typeof setupBranch>>,
): AuthenticatedStaff {
  return {
    userId: setup.ownerUserId,
    email: "dispatch-owner@example.test",
    displayName: "Dispatch Owner",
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
