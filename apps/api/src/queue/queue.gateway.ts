import type { IncomingMessage } from "node:http";
import { Inject, Logger } from "@nestjs/common";
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  WebSocketGateway,
  WebSocketServer,
} from "@nestjs/websockets";
import { WebSocket, WebSocketServer as WsServer } from "ws";
import { QueueService } from "./queue.service";

interface Subscription {
  branchIds: Set<string>;
  tickets: Map<string, string>;
}

export interface QueueOutboxEvent {
  id: string;
  businessId: string;
  branchId: string;
  sessionId: string;
  eventType: string;
  payload: Record<string, unknown>;
}

@WebSocketGateway({ path: "/api/v1/queue/live" })
export class QueueGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(QueueGateway.name);
  private readonly subscriptions = new Map<WebSocket, Subscription>();

  @WebSocketServer()
  server!: WsServer;

  constructor(@Inject(QueueService) private readonly queue: QueueService) {}

  handleConnection(client: WebSocket, request: IncomingMessage): void {
    const expectedOrigin = process.env.WEB_ORIGIN ?? "http://localhost:3000";
    if (request.headers.origin !== expectedOrigin) {
      client.close(1008, "Origin not allowed");
      return;
    }
    this.subscriptions.set(client, {
      branchIds: new Set(),
      tickets: new Map(),
    });
    client.on("message", (data) => {
      void this.handleMessage(client, data).catch(() => {
        this.send(client, { type: "error", code: "INVALID_SUBSCRIPTION" });
      });
    });
  }

  handleDisconnect(client: WebSocket): void {
    this.subscriptions.delete(client);
  }

  async publish(event: QueueOutboxEvent): Promise<void> {
    const affected = this.affectedTicketIds(event);
    // A change to any ticket or barber can change another ticket's position
    // or estimate. Refresh projections for all active tickets in the session.
    if (
      [...this.subscriptions.values()].some(
        (subscription) => subscription.tickets.size > 0,
      )
    ) {
      for (const id of await this.queue.getCustomerTicketIdsForSession(
        event.businessId,
        event.branchId,
        event.sessionId,
      ))
        affected.add(id);
    }
    for (const [client, subscription] of this.subscriptions) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (subscription.branchIds.has(event.branchId))
        this.send(client, { type: "queue-changed", eventId: event.id });
      for (const [ticketId, token] of subscription.tickets) {
        if (!affected.has(ticketId)) continue;
        try {
          const data = await this.queue.getCustomerTicketById(token, ticketId);
          this.send(client, { type: "ticket-status", eventId: event.id, data });
        } catch {
          // Expired or revoked capabilities receive no further ticket updates.
        }
      }
    }
  }

  private async handleMessage(
    client: WebSocket,
    data: Buffer | ArrayBuffer | Buffer[],
  ) {
    const messageText = Array.isArray(data)
      ? Buffer.concat(data).toString("utf8")
      : data instanceof ArrayBuffer
        ? Buffer.from(data).toString("utf8")
        : data.toString("utf8");
    if (messageText.length > 2048) {
      client.close(1009, "Message too large");
      return;
    }
    const parsed: unknown = JSON.parse(messageText);
    if (!parsed || typeof parsed !== "object") return;
    const message = parsed as Record<string, unknown>;
    const subscription = this.subscriptions.get(client);
    if (!subscription) return;
    if (
      message.type === "subscribe-branch" &&
      typeof message.branchId === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        message.branchId,
      )
    ) {
      subscription.branchIds.add(message.branchId);
      this.send(client, { type: "subscribed", scope: "branch" });
      return;
    }
    if (
      message.type === "subscribe-ticket" &&
      typeof message.accessToken === "string" &&
      /^[A-Za-z0-9_-]{40,64}$/.test(message.accessToken)
    ) {
      const ticketId = await this.queue.getCustomerTicketId(
        message.accessToken,
      );
      subscription.tickets.set(ticketId, message.accessToken);
      const data = await this.queue.getCustomerTicketById(
        message.accessToken,
        ticketId,
      );
      this.send(client, { type: "ticket-status", data });
      return;
    }
    this.send(client, { type: "error", code: "INVALID_SUBSCRIPTION" });
  }

  private affectedTicketIds(event: QueueOutboxEvent): Set<string> {
    const result = new Set<string>();
    if (typeof event.payload.ticketId === "string")
      result.add(event.payload.ticketId);
    for (const key of ["cancelledTicketIds", "affectedTicketIds"]) {
      const ids = event.payload[key];
      if (Array.isArray(ids))
        for (const id of ids) if (typeof id === "string") result.add(id);
    }
    return result;
  }

  private send(client: WebSocket, message: Record<string, unknown>) {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(JSON.stringify(message));
      } catch {
        this.logger.warn("Queue WebSocket message delivery failed");
      }
    }
  }
}
