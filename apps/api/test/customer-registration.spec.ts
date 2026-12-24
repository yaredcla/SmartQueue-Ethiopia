import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Module, ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Pool } from "pg";
import { AuditModule } from "../src/audit/audit.module";
import { DatabaseModule } from "../src/database/database.module";
import { PublicBranchModule } from "../src/public-branch/public-branch.module";
import { PublicQueueController } from "../src/queue/queue.controller";
import {
  QueueService,
  normalizeEthiopianPhone,
} from "../src/queue/queue.service";

@Module({
  imports: [DatabaseModule, AuditModule, PublicBranchModule],
  controllers: [PublicQueueController],
  providers: [QueueService],
})
class RegistrationTestModule {}

test("Ethiopian phone normalization", () => {
  assert.equal(normalizeEthiopianPhone("0912345678"), "+251912345678");
  assert.equal(normalizeEthiopianPhone("+251912345678"), "+251912345678");
  for (const phone of ["123", "+12025550123", "091234567", "09123456789"])
    assert.throws(() => normalizeEthiopianPhone(phone));
});

const databaseUrl = process.env.TEST_DATABASE_URL;
test(
  "customer registration follows branch settings and queue limits",
  {
    skip:
      !databaseUrl &&
      "Set TEST_DATABASE_URL to a fresh disposable M4 database.",
  },
  async () => {
    const db = new Pool({ connectionString: databaseUrl });
    let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
    try {
      const target = await db.query<{ name: string }>(
        "SELECT current_database() AS name",
      );
      assert.match(target.rows[0]!.name, /^smartqueue_m4_test_[a-z0-9]+$/);
      process.env.DATABASE_URL = databaseUrl!;
      process.env.QUEUE_TICKET_TOKEN_SECRET ??=
        "test-only-queue-secret-32-bytes-minimum";
      const user = async (name: string) =>
        (
          await db.query<{ id: string }>(
            "INSERT INTO staff_users (email,display_name,password_hash) VALUES ($1,$2,'unused') RETURNING id",
            [`${randomUUID()}@example.test`, name],
          )
        ).rows[0]!.id;
      const admin = await user("Test admin");
      await db.query("INSERT INTO platform_admin_users (user_id) VALUES ($1)", [
        admin,
      ]);
      const business = (
        await db.query<{ id: string }>(
          `INSERT INTO businesses (name,approval_status,approved_at,approved_by_platform_admin_id)
       VALUES ('Registration test','APPROVED',now(),$1) RETURNING id`,
          [admin],
        )
      ).rows[0]!.id;
      const branch = (
        await db.query<{
          id: string;
          public_slug: string;
          queue_capacity: number;
        }>(
          "INSERT INTO branches (business_id,name) VALUES ($1,'Test branch') RETURNING id,public_slug,queue_capacity",
          [business],
        )
      ).rows[0]!;
      assert.equal(branch.queue_capacity, 20);
      const service = async (name: string, active: boolean) =>
        (
          await db.query<{ id: string }>(
            "INSERT INTO branch_services (business_id,branch_id,name,duration_minutes,is_active) VALUES ($1,$2,$3,30,$4) RETURNING id",
            [business, branch.id, name, active],
          )
        ).rows[0]!.id;
      const cut = await service("Cut", true);
      const other = await service("Other", true);
      const inactive = await service("Inactive", false);
      const barber = async (name: string, eligible: string) => {
        const membership = (
          await db.query<{ id: string }>(
            "INSERT INTO staff_memberships (user_id,business_id,branch_id,role) VALUES ($1,$2,$3,'BARBER') RETURNING id",
            [await user(name), business, branch.id],
          )
        ).rows[0]!.id;
        const id = (
          await db.query<{ id: string }>(
            "INSERT INTO branch_barbers (business_id,branch_id,membership_id) VALUES ($1,$2,$3) RETURNING id",
            [business, branch.id, membership],
          )
        ).rows[0]!.id;
        await db.query(
          "INSERT INTO barber_service_eligibility (business_id,branch_id,barber_id,service_id) VALUES ($1,$2,$3,$4)",
          [business, branch.id, id, eligible],
        );
        return id;
      };
      const eligible = await barber("Barber A", cut);
      const ineligible = await barber("Barber B", other);
      const session = (
        await db.query<{ id: string }>(
          "INSERT INTO queue_sessions (business_id,branch_id,operating_date) VALUES ($1,$2,CURRENT_DATE) RETURNING id",
          [business, branch.id],
        )
      ).rows[0]!.id;
      await db.query(
        "INSERT INTO queue_lanes (business_id,branch_id,session_id,lane_type) VALUES ($1,$2,$3,'SHARED')",
        [business, branch.id, session],
      );
      for (const id of [eligible, ineligible])
        await db.query(
          "INSERT INTO queue_lanes (business_id,branch_id,session_id,lane_type,barber_id) VALUES ($1,$2,$3,'DEDICATED',$4)",
          [business, branch.id, session, id],
        );
      app = await NestFactory.create(RegistrationTestModule, { logger: false });
      app.setGlobalPrefix("api/v1");
      app.useGlobalPipes(
        new ValidationPipe({
          whitelist: true,
          forbidNonWhitelisted: true,
          transform: true,
        }),
      );
      await app.listen(0, "127.0.0.1");
      const base = `${await app.getUrl()}/api/v1/public/branches`;
      const choices = async () =>
        (
          await fetch(`${base}/${branch.public_slug}/services/${cut}/barbers`)
        ).json() as Promise<unknown>;
      assert.deepEqual(await choices(), {
        enabled: true,
        barbers: [{ id: eligible, name: "Barber A" }],
      });
      const join = (phone: string, extra: Record<string, unknown> = {}) =>
        fetch(`${base}/${branch.id}/queue/tickets`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            customerName: "Test customer",
            phone,
            serviceId: cut,
            idempotencyKey: randomUUID().replaceAll("-", ""),
            ...extra,
          }),
        });
      assert.equal((await join("invalid")).status, 400);
      assert.equal(
        (await join("0912345678", { serviceId: inactive })).status,
        400,
      );
      assert.equal(
        (await join("0912345678", { preferredBarberId: ineligible })).status,
        400,
      );
      await db.query(
        "UPDATE branches SET allow_preferred_barber=false WHERE id=$1",
        [branch.id],
      );
      assert.deepEqual(await choices(), { enabled: false, barbers: [] });
      assert.equal(
        (await join("0912345678", { preferredBarberId: eligible })).status,
        400,
      );
      await db.query(
        "UPDATE branches SET allow_preferred_barber=true WHERE id=$1",
        [branch.id],
      );
      const key = randomUUID().replaceAll("-", "");
      const firstResponse = await join("0912345678", {
        preferredBarberId: eligible,
        idempotencyKey: key,
      });
      assert.equal(firstResponse.status, 201);
      const first = (await firstResponse.json()) as {
        ticketNumber: number;
        accessToken: string;
      };
      assert.equal(first.ticketNumber, 1);
      assert.ok(first.accessToken.length > 0);
      const duplicate = await join("+251912345678");
      assert.equal(duplicate.status, 409);
      assert.equal(
        ((await duplicate.json()) as { code: string }).code,
        "DUPLICATE_ACTIVE_REGISTRATION",
      );
      await db.query("UPDATE branches SET queue_capacity=2 WHERE id=$1", [
        branch.id,
      ]);
      const concurrent = await Promise.all([
        join("0912345679"),
        join("0912345680"),
        join("0912345681"),
      ]);
      assert.deepEqual(
        concurrent.map((response) => response.status).sort(),
        [201, 409, 409],
      );
      for (const response of concurrent.filter((item) => item.status === 409))
        assert.equal(
          ((await response.json()) as { code: string }).code,
          "QUEUE_FULL",
        );
      const retry = await join("+251912345678", {
        preferredBarberId: eligible,
        idempotencyKey: key,
      });
      assert.equal(
        ((await retry.json()) as { accessToken: string }).accessToken,
        first.accessToken,
      );
      const ticketAction = (action: "lookup" | "cancel", accessToken: string) =>
        fetch(`${base}/ticket/queue/tickets/${action}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accessToken }),
        });
      const second = (await concurrent
        .find((response) => response.status === 201)!
        .json()) as {
        ticketNumber: number;
        accessToken: string;
      };
      // Set up the in-service state for this disposable fixture.
      await db.query(
        "UPDATE queue_tickets SET status='IN_SERVICE',service_started_at=now() WHERE branch_id=$1 AND ticket_number=$2",
        [branch.id, second.ticketNumber],
      );
      const inService = await ticketAction("lookup", second.accessToken);
      assert.equal(
        ((await inService.json()) as { status: string }).status,
        "IN_SERVICE",
      );
      assert.equal(
        (await ticketAction("cancel", second.accessToken)).status,
        409,
      );
      const lookup = await ticketAction("lookup", first.accessToken);
      assert.equal(lookup.status, 201);
      const view = (await lookup.json()) as {
        ticketNumber: number;
        status: string;
      };
      assert.equal(view.ticketNumber, first.ticketNumber);
      assert.equal(view.status, "WAITING");
      const cancellation = await ticketAction("cancel", first.accessToken);
      assert.equal(cancellation.status, 201);
      const cancelledView = await ticketAction("lookup", first.accessToken);
      assert.equal(
        ((await cancelledView.json()) as { status: string }).status,
        "CANCELLED",
      );
      assert.equal(
        (await ticketAction("cancel", first.accessToken)).status,
        409,
      );
      // Advance only this disposable fixture to the expiry boundary.
      await db.query(
        "UPDATE queue_tickets SET ticket_access_expires_at=now() WHERE ticket_number=$1 AND branch_id=$2",
        [first.ticketNumber, branch.id],
      );
      assert.equal(
        (await ticketAction("lookup", first.accessToken)).status,
        404,
      );
      assert.equal(
        (await ticketAction("cancel", first.accessToken)).status,
        404,
      );
      await db.query("UPDATE queue_sessions SET status='PAUSED' WHERE id=$1", [
        session,
      ]);
      const paused = await join("0912345682");
      assert.equal(
        ((await paused.json()) as { code: string }).code,
        "QUEUE_PAUSED",
      );
      await db.query(
        "UPDATE queue_sessions SET status='CLOSED',closed_at=now() WHERE id=$1",
        [session],
      );
      const closed = await join("0912345683");
      assert.equal(
        ((await closed.json()) as { code: string }).code,
        "QUEUE_CLOSED",
      );
      await db.query("UPDATE branches SET is_active=false WHERE id=$1", [
        branch.id,
      ]);
      const unavailable = await join("0912345684");
      assert.equal(unavailable.status, 404);
      assert.equal(
        ((await unavailable.json()) as { code: string }).code,
        "BRANCH_UNAVAILABLE",
      );
    } finally {
      if (app) await app.close();
      await db.end();
    }
  },
);
