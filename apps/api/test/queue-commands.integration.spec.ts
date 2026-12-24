import "reflect-metadata";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { ConflictException } from "@nestjs/common";
import { Pool } from "pg";
import { AuditService } from "../src/audit/audit.service";
import { AuthenticatedStaff } from "../src/identity/auth.service";
import { QueueService } from "../src/queue/queue.service";

const databaseUrl = process.env.TEST_DATABASE_URL;

test(
  "queue commands preserve pause and close rules, ticket privacy, and branch scope",
  { skip: !databaseUrl && "Set TEST_DATABASE_URL to a dedicated M3 database." },
  async () => {
    const db = new Pool({ connectionString: databaseUrl });
    process.env.QUEUE_TICKET_TOKEN_SECRET ??=
      "m3-test-only-secret-32-bytes-minimum-value";
    const audit = new AuditService(db);
    const queue = new QueueService(db, audit);
    try {
      const dbName = await db.query<{ name: string }>(
        "SELECT current_database() AS name",
      );
      assert.match(dbName.rows[0]!.name, /^smartqueue_m3_test(?:_|$)/);
      const setup = await setupBranch(db);
      const foreign = await setupBranch(db);
      const owner = staffFor(setup, "OWNER");
      const unauthorized = staffFor(foreign, "OWNER");

      await assert.rejects(
        queue.openSession(unauthorized, setup.businessId, setup.branchId),
      );
      const opened = await queue.openSession(
        owner,
        setup.businessId,
        setup.branchId,
      );
      const initialKey = randomUUID().replaceAll("-", "");
      const inService = await queue.joinQueue({
        branchId: setup.branchId,
        customerName: "Customer One",
        phone: "0911000001",
        serviceId: setup.serviceId,
        preferredBarberId: setup.barberId,
        idempotencyKey: initialKey,
      });
      const retry = await queue.joinQueue({
        branchId: setup.branchId,
        customerName: "Customer One",
        phone: "0911000001",
        serviceId: setup.serviceId,
        preferredBarberId: setup.barberId,
        idempotencyKey: initialKey,
      });
      const waiting = await queue.joinQueue({
        branchId: setup.branchId,
        customerName: "Customer Two",
        phone: "0911000002",
        serviceId: setup.serviceId,
        idempotencyKey: randomUUID().replaceAll("-", ""),
      });

      assert.equal(inService.ticketNumber, 1);
      assert.equal(waiting.ticketNumber, 2);
      assert.ok(inService.assignedBarberId);
      assert.ok(waiting.assignedBarberId);
      const privateView = await queue.getCustomerTicket(waiting.accessToken);
      assert.equal(privateView.ticketNumber, waiting.ticketNumber);
      assert.equal(privateView.status, "WAITING");
      assert.equal(privateView.position, 1);
      assert.deepEqual(Object.keys(privateView).sort(), [
        "estimatedWaitRangeMinutes",
        "peopleAhead",
        "position",
        "status",
        "ticketNumber",
      ]);
      await assert.rejects(
        queue.getCustomerTicket(
          `${waiting.accessToken[0] === "A" ? "B" : "A"}${waiting.accessToken.slice(1)}`,
        ),
      );
      assert.equal(typeof inService.accessToken, "string");
      assert.notEqual(inService.accessToken, inService.ticketId);
      assert.equal(retry.ticketId, inService.ticketId);
      assert.equal(retry.accessToken, inService.accessToken);
      assert.notEqual(inService.accessToken, initialKey);
      const capability = await db.query<{
        ticket_access_token_hash: Buffer;
        ticket_access_token_ciphertext: Buffer | null;
      }>(
        `SELECT ticket_access_token_hash,ticket_access_token_ciphertext
         FROM queue_tickets WHERE id=$1`,
        [inService.ticketId],
      );
      assert.ok(capability.rows[0]!.ticket_access_token_ciphertext);
      assert.deepEqual(
        capability.rows[0]!.ticket_access_token_hash,
        createHash("sha256").update(inService.accessToken).digest(),
      );
      const lane = await db.query<{ lane_type: string }>(
        `SELECT lane.lane_type FROM queue_tickets ticket
         JOIN queue_lanes lane ON lane.id=ticket.lane_id WHERE ticket.id=$1`,
        [inService.ticketId],
      );
      assert.equal(lane.rows[0]!.lane_type, "DEDICATED");
      await assert.rejects(
        queue.joinQueue({
          branchId: setup.branchId,
          customerName: "Duplicate Customer",
          phone: "+251911000001",
          serviceId: setup.serviceId,
          idempotencyKey: randomUUID().replaceAll("-", ""),
        }),
        (error: unknown) => error instanceof ConflictException,
      );

      await queue.callTicket(
        owner,
        setup.businessId,
        setup.branchId,
        inService.ticketId,
      );
      await queue.startService(
        owner,
        setup.businessId,
        setup.branchId,
        inService.ticketId,
        setup.barberId,
      );
      await queue.pauseSession(owner, setup.businessId, setup.branchId);
      await assert.rejects(
        queue.callTicket(
          owner,
          setup.businessId,
          setup.branchId,
          waiting.ticketId,
        ),
        (error: unknown) => error instanceof ConflictException,
      );
      await assert.rejects(
        queue.joinQueue({
          branchId: setup.branchId,
          customerName: "Paused Customer",
          phone: "0911000003",
          serviceId: setup.serviceId,
          idempotencyKey: randomUUID().replaceAll("-", ""),
        }),
        (error: unknown) => error instanceof ConflictException,
      );
      const finishedWhilePaused = await queue.completeService(
        owner,
        setup.businessId,
        setup.branchId,
        inService.ticketId,
      );
      assert.equal(finishedWhilePaused.status, "COMPLETED");
      await queue.resumeSession(owner, setup.businessId, setup.branchId);

      const third = await queue.joinQueue({
        branchId: setup.branchId,
        customerName: "Customer Three",
        phone: "0911000004",
        serviceId: setup.serviceId,
        idempotencyKey: randomUUID().replaceAll("-", ""),
      });
      await queue.reorderTicket(
        owner,
        setup.businessId,
        setup.branchId,
        third.ticketId,
        1,
        "Customer requested an earlier position",
      );
      const reordered = await db.query<{ id: string }>(
        `SELECT id FROM queue_tickets
         WHERE business_id=$1 AND branch_id=$2 AND session_id=$3 AND lane_id=(
           SELECT lane_id FROM queue_tickets WHERE id=$4
         ) AND status='WAITING' ORDER BY queue_order`,
        [setup.businessId, setup.branchId, opened.sessionId, third.ticketId],
      );
      assert.equal(reordered.rows[0]!.id, third.ticketId);
      const customerCancel = await queue.joinQueue({
        branchId: setup.branchId,
        customerName: "Customer Cancel",
        phone: "0911000006",
        serviceId: setup.serviceId,
        idempotencyKey: randomUUID().replaceAll("-", ""),
      });
      assert.deepEqual(
        await queue.cancelCustomerTicket(customerCancel.accessToken),
        { status: "CANCELLED" },
      );
      assert.equal(
        (await queue.getCustomerTicket(customerCancel.accessToken)).status,
        "CANCELLED",
      );
      const liveAtClose = await queue.joinQueue({
        branchId: setup.branchId,
        customerName: "Customer In Service at Close",
        phone: "0911000005",
        serviceId: setup.serviceId,
        idempotencyKey: randomUUID().replaceAll("-", ""),
      });
      await queue.callTicket(
        owner,
        setup.businessId,
        setup.branchId,
        waiting.ticketId,
      );
      await queue.startService(
        owner,
        setup.businessId,
        setup.branchId,
        waiting.ticketId,
        waiting.assignedBarberId!,
      );
      await queue.callTicket(
        owner,
        setup.businessId,
        setup.branchId,
        third.ticketId,
      );
      const close = await queue.closeSession(
        owner,
        setup.businessId,
        setup.branchId,
        "Scheduled end of day",
      );
      assert.equal(close.sessionId, opened.sessionId);
      assert.equal(close.status, "CLOSED");
      assert.equal(close.cancelled, 2);
      const completedAfterClose = await queue.completeService(
        owner,
        setup.businessId,
        setup.branchId,
        waiting.ticketId,
      );
      assert.equal(completedAfterClose.sessionStatus, "CLOSED");

      const states = await db.query<{
        id: string;
        status: string;
        session_status: string;
      }>(
        `SELECT ticket.id, ticket.status, session.status AS session_status
         FROM queue_tickets ticket JOIN queue_sessions session
           ON session.business_id=ticket.business_id AND session.branch_id=ticket.branch_id AND session.id=ticket.session_id
         WHERE ticket.business_id=$1 AND ticket.branch_id=$2 AND ticket.session_id=$3`,
        [setup.businessId, setup.branchId, opened.sessionId],
      );
      const byId = new Map(states.rows.map((row) => [row.id, row]));
      assert.equal(byId.get(inService.ticketId)?.status, "COMPLETED");
      assert.equal(byId.get(waiting.ticketId)?.status, "COMPLETED");
      assert.equal(byId.get(third.ticketId)?.status, "CANCELLED");
      assert.equal(byId.get(liveAtClose.ticketId)?.status, "CANCELLED");
      assert.equal(
        (await queue.getCustomerTicket(liveAtClose.accessToken)).status,
        "CANCELLED",
      );
      assert.ok(states.rows.every((row) => row.session_status === "CLOSED"));
      const reorderAudit = await db.query<{ reason: string | null }>(
        `SELECT reason FROM audit_logs
         WHERE action='QUEUE_TICKET_REORDERED' AND resource_id=$1`,
        [third.ticketId],
      );
      assert.equal(
        reorderAudit.rows[0]?.reason,
        "Customer requested an earlier position",
      );

      await assert.rejects(
        queue.resumeSession(owner, setup.businessId, setup.branchId),
        (error: unknown) => error instanceof ConflictException,
      );
    } finally {
      await db.end();
    }
  },
);

async function setupBranch(db: Pool) {
  const business = await db.query<{ id: string }>(
    "INSERT INTO businesses (name) VALUES ($1) RETURNING id",
    [`M3 queue test ${randomUUID()}`],
  );
  const businessId = business.rows[0]!.id;
  const branch = await db.query<{ id: string }>(
    "INSERT INTO branches (business_id,name) VALUES ($1,'Queue test branch') RETURNING id",
    [businessId],
  );
  const branchId = branch.rows[0]!.id;
  const ownerUser = await db.query<{ id: string }>(
    `INSERT INTO staff_users (email,display_name,password_hash)
     VALUES ($1,'Test owner','not-used') RETURNING id`,
    [`m3-owner-${randomUUID()}@example.test`],
  );
  await db.query(
    "INSERT INTO staff_memberships (user_id,business_id,branch_id,role) VALUES ($1,$2,NULL,'OWNER')",
    [ownerUser.rows[0]!.id, businessId],
  );
  const barberUser = await db.query<{ id: string }>(
    `INSERT INTO staff_users (email,display_name,password_hash)
     VALUES ($1,'Test barber','not-used') RETURNING id`,
    [`m3-barber-${randomUUID()}@example.test`],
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
  const secondBarberUser = await db.query<{ id: string }>(
    `INSERT INTO staff_users (email,display_name,password_hash)
     VALUES ($1,'Second test barber','not-used') RETURNING id`,
    [`m3-barber-${randomUUID()}@example.test`],
  );
  const secondMembership = await db.query<{ id: string }>(
    `INSERT INTO staff_memberships (user_id,business_id,branch_id,role)
     VALUES ($1,$2,$3,'BARBER') RETURNING id`,
    [secondBarberUser.rows[0]!.id, businessId, branchId],
  );
  const secondBarber = await db.query<{ id: string }>(
    `INSERT INTO branch_barbers (business_id,branch_id,membership_id,available_since)
     VALUES ($1,$2,$3,now()+interval '1 minute') RETURNING id`,
    [businessId, branchId, secondMembership.rows[0]!.id],
  );
  await db.query(
    `INSERT INTO barber_service_eligibility (business_id,branch_id,barber_id,service_id)
     VALUES ($1,$2,$3,$4)`,
    [businessId, branchId, secondBarber.rows[0]!.id, service.rows[0]!.id],
  );
  return {
    businessId,
    branchId,
    serviceId: service.rows[0]!.id,
    barberId: barber.rows[0]!.id,
    secondBarberId: secondBarber.rows[0]!.id,
    ownerUserId: ownerUser.rows[0]!.id,
  };
}

function staffFor(
  setup: Awaited<ReturnType<typeof setupBranch>>,
  role: "OWNER" | "MANAGER" | "RECEPTIONIST" | "BARBER",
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
        role,
        status: "ACTIVE",
      },
    ],
  };
}
