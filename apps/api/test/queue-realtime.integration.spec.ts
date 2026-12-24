import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AddressInfo } from "node:net";
import { once } from "node:events";
import test from "node:test";
import { NestFactory } from "@nestjs/core";
import { WsAdapter } from "@nestjs/platform-ws";
import { Pool } from "pg";
import { WebSocket, WebSocketServer } from "ws";
import { AuditService } from "../src/audit/audit.service";
import { AuthenticatedStaff } from "../src/identity/auth.service";
import { QueueGateway } from "../src/queue/queue.gateway";
import { QueueOutboxPublisher } from "../src/queue/queue-outbox-publisher";
import { QueueService } from "../src/queue/queue.service";
import { AppModule } from "../src/app.module";

const databaseUrl = process.env.TEST_DATABASE_URL;
process.env.QUEUE_TICKET_TOKEN_SECRET ??=
  "m3-test-only-secret-32-bytes-minimum-value";

test(
  "outbox WebSocket delivery scopes customer updates to their ticket",
  { skip: !databaseUrl && "Set TEST_DATABASE_URL to a dedicated M3 database." },
  async () => {
    const db = new Pool({ connectionString: databaseUrl });
    const queue = new QueueService(db, new AuditService(db));
    const gateway = new QueueGateway(queue);
    const publisher = new QueueOutboxPublisher(db, gateway);
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    const clients: WebSocket[] = [];
    const priorOrigin = process.env.WEB_ORIGIN;
    process.env.WEB_ORIGIN = "http://localhost:3000";
    server.on("connection", (client, request) => {
      clients.push(client);
      gateway.handleConnection(client, request);
    });
    try {
      const database = await db.query<{ name: string }>(
        "SELECT current_database() AS name",
      );
      assert.match(database.rows[0]!.name, /^smartqueue_m3_test(?:_|$)/);
      const setup = await setupBranch(db);
      const owner = staffFor(setup);
      await queue.openSession(owner, setup.businessId, setup.branchId);
      const own = await queue.joinQueue({
        branchId: setup.branchId,
        customerName: "Private customer one",
        phone: "0914000001",
        serviceId: setup.serviceId,
        idempotencyKey: randomUUID().replaceAll("-", ""),
      });
      const other = await queue.joinQueue({
        branchId: setup.branchId,
        customerName: "Private customer two",
        phone: "0914000002",
        serviceId: setup.serviceId,
        idempotencyKey: randomUUID().replaceAll("-", ""),
      });

      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const client = new WebSocket(`ws://127.0.0.1:${address.port}`, {
        headers: { Origin: "http://localhost:3000" },
      });
      clients.push(client);
      await once(client, "open");
      const initialMessage = waitForMessage(client);
      client.send(
        JSON.stringify({
          type: "subscribe-ticket",
          accessToken: own.accessToken,
        }),
      );
      const initial = await initialMessage;
      assert.equal(initial.type, "ticket-status");
      assert.equal(initial.data.ticketNumber, own.ticketNumber);
      assert.equal("customerName" in initial.data, false);
      assert.equal("phone" in initial.data, false);

      publisher.onModuleInit();
      await waitForNoPendingEvents(db);
      while (await nextMessage(client, 20)) {
        // Drain committed setup events before checking subscription isolation.
      }
      await queue.cancelCustomerTicket(other.accessToken);
      await waitForNoPendingEvents(db);
      assert.equal(await nextMessage(client, 150), null);

      const ownUpdate = waitForMessage(client);
      await queue.callTicket(
        owner,
        setup.businessId,
        setup.branchId,
        own.ticketId,
      );
      const delivered = await ownUpdate;
      assert.equal(delivered.type, "ticket-status");
      assert.equal(delivered.data.ticketNumber, own.ticketNumber);
      assert.equal(delivered.data.status, "CALLED");
      assert.equal(JSON.stringify(delivered).includes(other.ticketId), false);
      assert.equal(
        JSON.stringify(delivered).includes("Private customer"),
        false,
      );
    } finally {
      await publisher.onModuleDestroy();
      for (const client of clients) client.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.end();
      if (priorOrigin === undefined) delete process.env.WEB_ORIGIN;
      else process.env.WEB_ORIGIN = priorOrigin;
    }
  },
);

test(
  "Nest WebSocket adapter binds ticket-capability subscriptions",
  { skip: !databaseUrl && "Set TEST_DATABASE_URL to a dedicated M3 database." },
  async () => {
    const app = await NestFactory.create(AppModule, { logger: false });
    app.useWebSocketAdapter(new WsAdapter(app));
    const db = new Pool({ connectionString: databaseUrl });
    let socket: WebSocket | undefined;
    try {
      await app.listen(0, "127.0.0.1");
      const address = app.getHttpServer().address() as AddressInfo;
      const queue = app.get(QueueService);
      const setup = await setupBranch(db);
      const owner = staffFor(setup);
      await queue.openSession(owner, setup.businessId, setup.branchId);
      const joined = await queue.joinQueue({
        branchId: setup.branchId,
        customerName: "Nest gateway customer",
        phone: "0914000003",
        serviceId: setup.serviceId,
        idempotencyKey: randomUUID().replaceAll("-", ""),
      });
      socket = new WebSocket(
        `ws://127.0.0.1:${address.port}/api/v1/queue/live`,
        {
          headers: {
            Origin: process.env.WEB_ORIGIN ?? "http://localhost:3000",
          },
        },
      );
      await once(socket, "open");
      const response = waitForMessage(socket);
      socket.send(
        JSON.stringify({
          type: "subscribe-ticket",
          accessToken: joined.accessToken,
        }),
      );
      const message = await response;
      assert.equal(message.type, "ticket-status");
      assert.equal(message.data.ticketNumber, joined.ticketNumber);
      assert.equal("customerName" in message.data, false);
      assert.equal("phone" in message.data, false);
    } finally {
      socket?.close();
      await app.close();
      await db.end();
    }
  },
);

interface TicketMessage {
  type: string;
  data: Record<string, unknown>;
}

function waitForMessage(client: WebSocket): Promise<TicketMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("WebSocket message timed out")),
      3000,
    );
    client.once("message", (data) => {
      clearTimeout(timer);
      resolve(JSON.parse(data.toString()) as TicketMessage);
    });
    client.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function nextMessage(
  client: WebSocket,
  timeoutMs: number,
): Promise<TicketMessage | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    client.once("message", (data) => {
      clearTimeout(timer);
      resolve(JSON.parse(data.toString()) as TicketMessage);
    });
    client.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function waitForNoPendingEvents(db: Pool): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const result = await db.query<{ pending: number }>(
      "SELECT count(*)::integer AS pending FROM queue_outbox_events WHERE published_at IS NULL",
    );
    if (result.rows[0]!.pending === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Queue outbox did not drain");
}

async function setupBranch(db: Pool) {
  const business = await db.query<{ id: string }>(
    "INSERT INTO businesses (name) VALUES ($1) RETURNING id",
    [`M3 realtime test ${randomUUID()}`],
  );
  const businessId = business.rows[0]!.id;
  const branch = await db.query<{ id: string }>(
    "INSERT INTO branches (business_id,name) VALUES ($1,'Realtime test branch') RETURNING id",
    [businessId],
  );
  const branchId = branch.rows[0]!.id;
  const ownerUser = await db.query<{ id: string }>(
    `INSERT INTO staff_users (email,display_name,password_hash)
     VALUES ($1,'Test owner','not-used') RETURNING id`,
    [`m3-realtime-owner-${randomUUID()}@example.test`],
  );
  await db.query(
    "INSERT INTO staff_memberships (user_id,business_id,branch_id,role) VALUES ($1,$2,NULL,'OWNER')",
    [ownerUser.rows[0]!.id, businessId],
  );
  const barberUser = await db.query<{ id: string }>(
    `INSERT INTO staff_users (email,display_name,password_hash)
     VALUES ($1,'Realtime barber','not-used') RETURNING id`,
    [`m3-realtime-barber-${randomUUID()}@example.test`],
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
