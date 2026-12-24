import "reflect-metadata";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Pool } from "pg";
import { DatabaseModule } from "../src/database/database.module";
import { PublicBranchModule } from "../src/public-branch/public-branch.module";
import { workloadLabel } from "../src/public-branch/public-branch.service";

@Module({ imports: [DatabaseModule, PublicBranchModule] })
class PublicBranchTestModule {}

test("workload labels use the approved boundaries", () => {
  assert.deepEqual([0, 2, 3, 5, 6, 20].map(workloadLabel), [
    "Low",
    "Low",
    "Medium",
    "Medium",
    "High",
    "High",
  ]);
});

const databaseUrl = process.env.TEST_DATABASE_URL;
test(
  "public branch APIs return profile, active services, feedback and queue aggregates",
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
      const user = async (name: string) =>
        (
          await db.query<{ id: string }>(
            "INSERT INTO staff_users (email,display_name,password_hash) VALUES ($1,$2,'unused') RETURNING id",
            [`${randomUUID()}@example.test`, name],
          )
        ).rows[0]!.id;
      const admin = await user("Test administrator");
      await db.query("INSERT INTO platform_admin_users (user_id) VALUES ($1)", [
        admin,
      ]);
      const business = (
        await db.query<{ id: string }>(
          `INSERT INTO businesses (name,logo_url,approval_status,approved_at,approved_by_platform_admin_id)
       VALUES ('Test shop','https://example.test/logo.png','APPROVED',now(),$1) RETURNING id`,
          [admin],
        )
      ).rows[0]!.id;
      const branch = (
        await db.query<{ id: string; public_slug: string }>(
          `INSERT INTO branches (business_id,name,address,contact_phone,opening_hours,public_description,public_photos)
       VALUES ($1,'Bole','Bole Road','+251911000000',$2,'Test description',ARRAY['https://example.test/photo.jpg'])
       RETURNING id,public_slug`,
          [business, { monday: { open: "09:00", close: "18:00" } }],
        )
      ).rows[0]!;
      const barbers: string[] = [];
      for (const name of ["Barber A", "Barber B"]) {
        const userId = await user(name);
        const membership = (
          await db.query<{ id: string }>(
            "INSERT INTO staff_memberships (user_id,business_id,branch_id,role) VALUES ($1,$2,$3,'BARBER') RETURNING id",
            [userId, business, branch.id],
          )
        ).rows[0]!.id;
        barbers.push(
          (
            await db.query<{ id: string }>(
              "INSERT INTO branch_barbers (business_id,branch_id,membership_id) VALUES ($1,$2,$3) RETURNING id",
              [business, branch.id, membership],
            )
          ).rows[0]!.id,
        );
      }
      const service = (
        await db.query<{ id: string }>(
          "INSERT INTO branch_services (business_id,branch_id,name,duration_minutes,price_etb,description) VALUES ($1,$2,'Cut',30,250,'Classic cut') RETURNING id",
          [business, branch.id],
        )
      ).rows[0]!.id;
      await db.query(
        "INSERT INTO branch_services (business_id,branch_id,name,duration_minutes,is_active) VALUES ($1,$2,'Old',30,false)",
        [business, branch.id],
      );
      const session = (
        await db.query<{ id: string }>(
          "INSERT INTO queue_sessions (business_id,branch_id,operating_date) VALUES ($1,$2,CURRENT_DATE) RETURNING id",
          [business, branch.id],
        )
      ).rows[0]!.id;
      const lane = async (type: string, barber: string | null) =>
        (
          await db.query<{ id: string }>(
            "INSERT INTO queue_lanes (business_id,branch_id,session_id,lane_type,barber_id) VALUES ($1,$2,$3,$4,$5) RETURNING id",
            [business, branch.id, session, type, barber],
          )
        ).rows[0]!.id;
      const shared = await lane("SHARED", null);
      const dedicated = await lane("DEDICATED", barbers[0]!);
      let number = 0;
      let sharedOrder = 0;
      let dedicatedOrder = 0;
      const insertTicket = async (
        laneId: string,
        barber: string | null,
        completed = false,
      ) => {
        number++;
        const order = laneId === shared ? ++sharedOrder : ++dedicatedOrder;
        return (
          await db.query<{ id: string }>(
            `INSERT INTO queue_tickets (business_id,branch_id,session_id,lane_id,ticket_number,queue_order,
          status,customer_name,phone_e164,service_id,service_name_snapshot,service_duration_minutes_snapshot,
          assigned_barber_id,join_source,ticket_access_token_hash,service_started_at,service_completed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'Test customer',$8,$9,'Cut',30,$10,'CUSTOMER',$11,
           CASE WHEN $12::boolean THEN now()-interval '40 minutes' END,
           CASE WHEN $12::boolean THEN now()-interval '10 minutes' END) RETURNING id`,
            [
              business,
              branch.id,
              session,
              laneId,
              number,
              order,
              completed ? "COMPLETED" : "WAITING",
              `+251912${String(number).padStart(6, "0")}`,
              service,
              barber,
              randomBytes(32),
              completed,
            ],
          )
        ).rows[0]!.id;
      };
      for (let i = 0; i < 2; i++) await insertTicket(dedicated, null);
      for (let i = 0; i < 4; i++) await insertTicket(shared, barbers[0]!);
      await insertTicket(shared, barbers[1]!);
      for (let i = 0; i < 2; i++) await insertTicket(shared, null);
      for (const rating of [5, 3]) {
        const ticket = await insertTicket(shared, null, true);
        await db.query(
          "INSERT INTO ticket_feedback (business_id,branch_id,ticket_id,rating) VALUES ($1,$2,$3,$4)",
          [business, branch.id, ticket, rating],
        );
      }
      const commentTicket = await insertTicket(shared, null, true);
      await db.query(
        "INSERT INTO ticket_feedback (business_id,branch_id,ticket_id,comment) VALUES ($1,$2,$3,'Optional comment')",
        [business, branch.id, commentTicket],
      );

      app = await NestFactory.create(PublicBranchTestModule, { logger: false });
      app.setGlobalPrefix("api/v1");
      await app.listen(0, "127.0.0.1");
      const base = `${await app.getUrl()}/api/v1/public/branches/${branch.public_slug}`;
      const profileResponse = await fetch(base);
      assert.equal(profileResponse.status, 200);
      const profile = (await profileResponse.json()) as {
        shopName: string;
        mapsUrl: string;
        averageRating: number;
        reviewCount: number;
        photos: string[];
      };
      assert.equal(profile.shopName, "Test shop");
      assert.equal(
        profile.mapsUrl,
        "https://www.google.com/maps/search/?api=1&query=Bole%20Road",
      );
      assert.equal(profile.averageRating, 4);
      assert.equal(profile.reviewCount, 3);
      assert.equal(profile.photos.length, 1);
      const services = (await (
        await fetch(`${base}/services`)
      ).json()) as unknown;
      assert.deepEqual(services, [
        {
          id: service,
          name: "Cut",
          description: "Classic cut",
          durationMinutes: 30,
          price: "250.00",
          currency: "ETB",
        },
      ]);
      const queue = async () =>
        (await (await fetch(`${base}/queue`)).json()) as {
          totalWaiting: number;
          queueAvailability: string;
          barbers: {
            name: string;
            waitingCount: number;
            availability: string;
            workload: string;
          }[];
        };
      const initial = await queue();
      assert.equal(initial.totalWaiting, 9);
      assert.equal(initial.queueAvailability, "OPEN");
      assert.deepEqual(initial.barbers, [
        {
          name: "Barber A",
          waitingCount: 6,
          availability: "AVAILABLE",
          workload: "High",
        },
        {
          name: "Barber B",
          waitingCount: 1,
          availability: "AVAILABLE",
          workload: "Low",
        },
      ]);
      await db.query("UPDATE queue_sessions SET status='PAUSED' WHERE id=$1", [
        session,
      ]);
      assert.equal((await queue()).queueAvailability, "PAUSED");
      await db.query("UPDATE queue_sessions SET status='OPEN' WHERE id=$1", [
        session,
      ]);
      await db.query("UPDATE branches SET queue_capacity=9 WHERE id=$1", [
        branch.id,
      ]);
      assert.equal((await queue()).queueAvailability, "FULL");
      await db.query(
        "UPDATE queue_sessions SET status='CLOSED',closed_at=now() WHERE id=$1",
        [session],
      );
      assert.equal((await queue()).queueAvailability, "CLOSED");
    } finally {
      if (app) await app.close();
      await db.end();
    }
  },
);
