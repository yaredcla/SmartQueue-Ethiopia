import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool, PoolClient } from "pg";

const databaseUrl = process.env.TEST_DATABASE_URL;

test(
  "queue foundation enforces tenant-safe references and active uniqueness",
  { skip: !databaseUrl && "Set TEST_DATABASE_URL to a dedicated M3 database." },
  async () => {
    const db = new Pool({ connectionString: databaseUrl });
    const client = await db.connect();
    try {
      const target = await client.query<{ name: string }>(
        "SELECT current_database() AS name",
      );
      assert.match(target.rows[0]!.name, /^smartqueue_m3_test(?:_|$)/);
      assert.notEqual(target.rows[0]!.name, "smartqueue");
      assert.notEqual(target.rows[0]!.name, "smartqueue_m2_test");
      await client.query("BEGIN");
      const fixture = await insertFixture(client);

      await client.query(
        `INSERT INTO queue_tickets
           (business_id, branch_id, session_id, lane_id, ticket_number, queue_order,
            customer_name, phone_e164, service_id, service_name_snapshot,
            service_duration_minutes_snapshot, join_source, ticket_access_token_hash)
         VALUES ($1,$2,$3,$4,1,1,'Fixture','+251911000001',$5,'Basic cut',30,'CUSTOMER',digest($6,'sha256'))`,
        [
          fixture.businessId,
          fixture.branchId,
          fixture.sessionId,
          fixture.laneId,
          fixture.serviceId,
          randomUUID(),
        ],
      );
      await expectConstraintFailure(
        client,
        `INSERT INTO queue_tickets
           (business_id, branch_id, session_id, lane_id, ticket_number, queue_order,
            customer_name, phone_e164, service_id, service_name_snapshot,
            service_duration_minutes_snapshot, join_source, ticket_access_token_hash)
         VALUES ($1,$2,$3,$4,2,2,'Duplicate','+251911000001',$5,'Basic cut',30,'CUSTOMER',digest($6,'sha256'))`,
        [
          fixture.businessId,
          fixture.branchId,
          fixture.sessionId,
          fixture.laneId,
          fixture.serviceId,
          randomUUID(),
        ],
      );
      // A second session for the same branch violates the one-open-session rule.
      await expectConstraintFailure(
        client,
        `INSERT INTO queue_sessions (business_id, branch_id, operating_date)
         VALUES ($1,$2,CURRENT_DATE)`,
        [fixture.businessId, fixture.branchId],
      );

      // An operational record cannot point to another tenant's service.
      const other = await insertOtherTenant(client);
      await expectConstraintFailure(
        client,
        `INSERT INTO queue_tickets
           (business_id, branch_id, session_id, lane_id, ticket_number, queue_order,
            customer_name, phone_e164, service_id, service_name_snapshot,
            service_duration_minutes_snapshot, join_source, ticket_access_token_hash)
         VALUES ($1,$2,$3,$4,2,2,'Other tenant service','+251911000002',$5,'Other service',30,'CUSTOMER',digest($6,'sha256'))`,
        [
          fixture.businessId,
          fixture.branchId,
          fixture.sessionId,
          fixture.laneId,
          other.serviceId,
          randomUUID(),
        ],
      );
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await db.end();
    }
  },
);

async function insertFixture(client: PoolClient) {
  const business = await client.query<{ id: string }>(
    "INSERT INTO businesses (name) VALUES ($1) RETURNING id",
    [`M3 Fixture ${randomUUID()}`],
  );
  const businessId = business.rows[0]!.id;
  const branch = await client.query<{ id: string }>(
    "INSERT INTO branches (business_id, name) VALUES ($1,$2) RETURNING id",
    [businessId, "M3 Fixture Branch"],
  );
  const branchId = branch.rows[0]!.id;
  const service = await client.query<{ id: string }>(
    `INSERT INTO branch_services (business_id, branch_id, name, duration_minutes)
     VALUES ($1,$2,'Basic cut',30) RETURNING id`,
    [businessId, branchId],
  );
  const session = await client.query<{ id: string }>(
    `INSERT INTO queue_sessions (business_id, branch_id, operating_date)
     VALUES ($1,$2,CURRENT_DATE) RETURNING id`,
    [businessId, branchId],
  );
  const lane = await client.query<{ id: string }>(
    `INSERT INTO queue_lanes (business_id, branch_id, session_id, lane_type)
     VALUES ($1,$2,$3,'SHARED') RETURNING id`,
    [businessId, branchId, session.rows[0]!.id],
  );
  return {
    businessId,
    branchId,
    serviceId: service.rows[0]!.id,
    sessionId: session.rows[0]!.id,
    laneId: lane.rows[0]!.id,
  };
}

async function expectConstraintFailure(
  client: PoolClient,
  sql: string,
  values: unknown[],
) {
  await client.query("SAVEPOINT expected_constraint_failure");
  try {
    await client.query(sql, values);
  } catch {
    await client.query("ROLLBACK TO SAVEPOINT expected_constraint_failure");
    await client.query("RELEASE SAVEPOINT expected_constraint_failure");
    return;
  }
  await client.query("ROLLBACK TO SAVEPOINT expected_constraint_failure");
  await client.query("RELEASE SAVEPOINT expected_constraint_failure");
  assert.fail("Expected PostgreSQL to reject an invalid queue record");
}

async function insertOtherTenant(client: PoolClient) {
  const business = await client.query<{ id: string }>(
    "INSERT INTO businesses (name) VALUES ($1) RETURNING id",
    [`M3 Other Tenant ${randomUUID()}`],
  );
  const branch = await client.query<{ id: string }>(
    "INSERT INTO branches (business_id, name) VALUES ($1,$2) RETURNING id",
    [business.rows[0]!.id, "Other Branch"],
  );
  const service = await client.query<{ id: string }>(
    `INSERT INTO branch_services (business_id, branch_id, name, duration_minutes)
     VALUES ($1,$2,'Other service',30) RETURNING id`,
    [business.rows[0]!.id, branch.rows[0]!.id],
  );
  return { serviceId: service.rows[0]!.id };
}
