import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ConflictException, Module, ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Pool } from "pg";
import { AuditService } from "../src/audit/audit.service";
import { FeedbackService } from "../src/feedback/feedback.service";
import { FeedbackController } from "../src/feedback/feedback.controller";
import { AuditModule } from "../src/audit/audit.module";
import { DatabaseModule } from "../src/database/database.module";
import { QueueService } from "../src/queue/queue.service";
import { PublicBranchService } from "../src/public-branch/public-branch.service";

const url = process.env.TEST_DATABASE_URL;
@Module({
  imports: [DatabaseModule, AuditModule],
  controllers: [FeedbackController],
  providers: [QueueService, FeedbackService],
})
class FeedbackTestModule {}

test(
  "historical estimates and completed-ticket feedback",
  {
    skip: !url && "Use a fresh disposable M4 database.",
  },
  async () => {
    const db = new Pool({ connectionString: url });
    let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
    try {
      const name = await db.query<{ name: string }>(
        "SELECT current_database() AS name",
      );
      assert.match(name.rows[0]!.name, /^smartqueue_m4_test_[a-z0-9]+$/);
      process.env.DATABASE_URL = url!;
      process.env.QUEUE_TICKET_TOKEN_SECRET ??=
        "test-only-queue-secret-32-bytes-minimum";
      const user = (
        await db.query<{ id: string }>(
          "INSERT INTO staff_users (email,display_name,password_hash) VALUES ($1,'Test admin','unused') RETURNING id",
          [`${randomUUID()}@example.test`],
        )
      ).rows[0]!.id;
      await db.query("INSERT INTO platform_admin_users (user_id) VALUES ($1)", [
        user,
      ]);
      const business = (
        await db.query<{ id: string }>(
          "INSERT INTO businesses (name,approval_status,approved_at,approved_by_platform_admin_id) VALUES ('Test shop','APPROVED',now(),$1) RETURNING id",
          [user],
        )
      ).rows[0]!.id;
      const branch = (
        await db.query<{ id: string; public_slug: string }>(
          "INSERT INTO branches (business_id,name) VALUES ($1,'Test branch') RETURNING id,public_slug",
          [business],
        )
      ).rows[0]!;
      const service = (
        await db.query<{ id: string }>(
          "INSERT INTO branch_services (business_id,branch_id,name,duration_minutes) VALUES ($1,$2,'Cut',30) RETURNING id",
          [business, branch.id],
        )
      ).rows[0]!.id;
      const member = (
        await db.query<{ id: string }>(
          "INSERT INTO staff_memberships (user_id,business_id,branch_id,role) VALUES ($1,$2,$3,'BARBER') RETURNING id",
          [user, business, branch.id],
        )
      ).rows[0]!.id;
      const barber = (
        await db.query<{ id: string }>(
          "INSERT INTO branch_barbers (business_id,branch_id,membership_id) VALUES ($1,$2,$3) RETURNING id",
          [business, branch.id, member],
        )
      ).rows[0]!.id;
      await db.query(
        "INSERT INTO barber_service_eligibility (business_id,branch_id,barber_id,service_id) VALUES ($1,$2,$3,$4)",
        [business, branch.id, barber, service],
      );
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
      await db.query(
        "INSERT INTO queue_lanes (business_id,branch_id,session_id,lane_type,barber_id) VALUES ($1,$2,$3,'DEDICATED',$4)",
        [business, branch.id, session, barber],
      );
      const audit = new AuditService(db);
      const queue = new QueueService(db, audit);
      const feedback = new FeedbackService(db, queue, audit);
      let phone = 912345670;
      const join = () =>
        queue.joinQueue({
          branchId: branch.id,
          customerName: "Simulated customer",
          phone: `+251${phone++}`,
          serviceId: service,
          preferredBarberId: barber,
          idempotencyKey: randomUUID().replaceAll("-", ""),
        });
      const ahead = await join();
      const target = await join();
      assert.equal(
        (await queue.getCustomerTicket(target.accessToken))
          .estimatedWaitRangeMinutes?.minimum,
        30,
      );
      await assert.rejects(
        () => feedback.submit({ accessToken: ahead.accessToken, rating: 5 }),
        ConflictException,
      );
      let completedToken = "";
      for (let i = 0; i < 3; i++) {
        const ticket = await join();
        await db.query(
          `UPDATE queue_tickets SET status='COMPLETED',
        service_started_at=now()-interval '20 minutes',service_completed_at=now(),
        ticket_access_expires_at=now()+interval '24 hours' WHERE id=$1`,
          [ticket.ticketId],
        );
        completedToken = ticket.accessToken;
      }
      assert.equal(
        (await queue.getCustomerTicket(target.accessToken))
          .estimatedWaitRangeMinutes?.minimum,
        20,
      );
      const shared = await queue.joinQueue({
        branchId: branch.id,
        customerName: "Simulated shared customer",
        phone: `+251${phone++}`,
        serviceId: service,
        idempotencyKey: randomUUID().replaceAll("-", ""),
      });
      assert.equal(
        (await queue.getCustomerTicket(shared.accessToken))
          .estimatedWaitRangeMinutes?.minimum,
        40,
      );
      app = await NestFactory.create(FeedbackTestModule, { logger: false });
      app.setGlobalPrefix("api/v1");
      app.useGlobalPipes(
        new ValidationPipe({
          whitelist: true,
          forbidNonWhitelisted: true,
          transform: true,
        }),
      );
      await app.listen(0, "127.0.0.1");
      const base = await app.getUrl();
      const submit = (rating: number) =>
        fetch(`${base}/api/v1/public/ticket-feedback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            accessToken: completedToken,
            rating,
            comment: "Simulated feedback",
          }),
        });
      const submissions = await Promise.all([submit(5), submit(4)]);
      assert.deepEqual(
        submissions.map((response) => response.status).sort(),
        [201, 409],
      );
      assert.equal(
        (await queue.getCustomerTicket(completedToken)).feedbackSubmitted,
        true,
      );
      const profile = await new PublicBranchService(db).profile(
        branch.public_slug,
      );
      assert.equal(profile.reviewCount, 1);
      assert.ok(profile.averageRating === 4 || profile.averageRating === 5);
      const list = await feedback.list(
        {
          userId: user,
          email: "test@example.test",
          displayName: "Test owner",
          memberships: [
            {
              businessId: business,
              branchId: null,
              branchIds: [branch.id],
              role: "OWNER",
              status: "ACTIVE",
            },
          ],
        },
        business,
        branch.id,
        0,
      );
      assert.equal(list.items.length, 1);
    } finally {
      if (app) await app.close();
      await db.end();
    }
  },
);
