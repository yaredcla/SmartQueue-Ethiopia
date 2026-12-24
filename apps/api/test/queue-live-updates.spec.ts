import "reflect-metadata";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import test from "node:test";
import type { WebSocket } from "ws";
import { QueueGateway } from "../src/queue/queue.gateway";
import type { QueueService } from "../src/queue/queue.service";

test("queue changes invalidate public views and refresh other active ticket positions", async () => {
  const branchId = "123e4567-e89b-42d3-a456-426614174000";
  const token = "a".repeat(43);
  const projection = {
    ticketNumber: 7,
    status: "WAITING",
    position: 1,
    peopleAhead: 0,
    estimatedWaitRangeMinutes: { minimum: 0, maximum: 0 },
  };
  const queue = {
    getCustomerTicketId: async () => "ticket-7",
    getCustomerTicketById: async () => projection,
    getCustomerTicketIdsForSession: async () => ["ticket-7"],
  } as unknown as QueueService;
  class Client extends EventEmitter {
    readyState = 1;
    messages: string[] = [];
    send(message: string) {
      this.messages.push(message);
    }
    close() {}
  }
  const client = new Client();
  const gateway = new QueueGateway(queue);
  gateway.handleConnection(
    client as unknown as WebSocket,
    {
      headers: { origin: process.env.WEB_ORIGIN ?? "http://localhost:3000" },
    } as IncomingMessage,
  );
  client.emit(
    "message",
    Buffer.from(JSON.stringify({ type: "subscribe-branch", branchId })),
  );
  client.emit(
    "message",
    Buffer.from(
      JSON.stringify({ type: "subscribe-ticket", accessToken: token }),
    ),
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  client.messages = [];
  await gateway.publish({
    id: "event-1",
    businessId: "business",
    branchId,
    sessionId: "session",
    eventType: "QUEUE_BARBER_BREAK_STARTED",
    payload: { barberId: "barber" },
  });
  const messages = client.messages.map(
    (message) => JSON.parse(message) as unknown,
  );
  assert.deepEqual(messages, [
    { type: "queue-changed", eventId: "event-1" },
    { type: "ticket-status", eventId: "event-1", data: projection },
  ]);
  gateway.handleDisconnect(client as unknown as WebSocket);
});
