import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TicketDetails } from "../app/components/customer-ticket";
import {
  canCancelTicket,
  cancelTicket,
  connectTicketLive,
  lookupTicket,
  submitFeedback,
  ticketToken,
  TicketError,
  type CustomerTicket,
  type TicketStatus,
} from "../app/lib/customer-ticket";

const token = "a".repeat(43);
const waiting: CustomerTicket = {
  ticketNumber: 12,
  status: "WAITING",
  position: 3,
  peopleAhead: 2,
  estimatedWaitRangeMinutes: { minimum: 15, maximum: 20 },
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status });

test("reads the private fragment and renders every ticket state", () => {
  assert.equal(ticketToken(`#token=${token}`), token);
  assert.equal(ticketToken(""), null);
  for (const status of [
    "WAITING",
    "CALLED",
    "IN_SERVICE",
    "COMPLETED",
    "CANCELLED",
  ] as TicketStatus[]) {
    const html = renderToStaticMarkup(
      <TicketDetails ticket={{ ...waiting, status }} />,
    );
    assert.match(html, /Ticket number/);
    assert.match(html, /15–20 min/);
    assert.equal(
      canCancelTicket(status),
      status === "WAITING" || status === "CALLED",
    );
    assert.equal(html.includes("Queue position"), status === "WAITING");
  }
});

test("feedback submits a rating and optional comment once", async () => {
  await submitFeedback(token, 5, "  Good service  ", async (url, options) => {
    assert.match(url, /\/public\/ticket-feedback$/);
    assert.deepEqual(JSON.parse(String(options.body)), {
      accessToken: token,
      rating: 5,
      comment: "Good service",
    });
    return json({ submitted: true }, 201);
  });
  await assert.rejects(
    submitFeedback(token, 3, "", async () => json({}, 409)),
    (error: unknown) =>
      error instanceof TicketError && error.kind === "conflict",
  );
});

test("public live updates use invalidations and ignore duplicate event IDs", () => {
  let onopen: (() => void) | undefined;
  let onmessage: ((event: { data: string }) => void) | undefined;
  const sent: string[] = [];
  let refreshes = 0;
  const socket = {
    set onopen(handler: () => void) {
      onopen = handler;
    },
    set onmessage(handler: (event: { data: string }) => void) {
      onmessage = handler;
    },
    send: (message: string) => sent.push(message),
    close: () => {},
  };
  const stop = connectTicketLive({
    branchId: "sample-branch",
    onConnection: () => {},
    onTicket: () => {},
    onRefresh: () => {
      refreshes++;
    },
    makeSocket: () => socket as unknown as WebSocket,
  });
  (onopen as (() => void) | undefined)?.();
  const event = {
    data: JSON.stringify({ type: "queue-changed", eventId: "event-1" }),
  };
  (onmessage as ((event: { data: string }) => void) | undefined)?.(event);
  (onmessage as ((event: { data: string }) => void) | undefined)?.(event);
  assert.deepEqual(JSON.parse(sent[0]!), {
    type: "subscribe-branch",
    branchId: "sample-branch",
  });
  assert.equal(refreshes, 2);
  stop();
});

test("lookup and cancellation use the existing ticket actions and handle expiry and conflicts", async () => {
  assert.deepEqual(
    await lookupTicket(token, async (url, options) => {
      assert.match(url, /\/queue\/tickets\/lookup$/);
      assert.deepEqual(JSON.parse(String(options.body)), {
        accessToken: token,
      });
      return json(waiting);
    }),
    waiting,
  );
  await cancelTicket(token, async (url) => {
    assert.match(url, /\/queue\/tickets\/cancel$/);
    return json({ status: "CANCELLED" }, 201);
  });
  await assert.rejects(
    lookupTicket(token, async () => json({}, 404)),
    (error: unknown) =>
      error instanceof TicketError && error.kind === "expired",
  );
  await assert.rejects(
    cancelTicket(token, async () => json({}, 409)),
    (error: unknown) =>
      error instanceof TicketError && error.kind === "conflict",
  );
  await assert.rejects(
    lookupTicket(token, async () => {
      throw new Error("offline");
    }),
    (error: unknown) =>
      error instanceof TicketError && error.kind === "unavailable",
  );
  await assert.rejects(
    lookupTicket(token, async () => json({ status: "WAITING" })),
  );
});

test("live connection resubscribes and refreshes after interruption", () => {
  type FakeSocket = {
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onclose?: () => void;
    onerror?: () => void;
    send: (message: string) => void;
    close: () => void;
  };
  const sockets: FakeSocket[] = [];
  const sent: string[] = [];
  const states: string[] = [];
  const received: CustomerTicket[] = [];
  let scheduled: (() => void) | undefined;
  let refreshes = 0;
  const stop = connectTicketLive({
    token,
    onConnection: (state) => states.push(state),
    onTicket: (ticket) => received.push(ticket),
    onRefresh: () => {
      refreshes++;
    },
    makeSocket: (url) => {
      assert.match(url, /^wss?:\/\//);
      const socket: FakeSocket = {
        send: (message) => sent.push(message),
        close: () => socket.onclose?.(),
      };
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    schedule: (callback) => {
      scheduled = callback;
      return 1 as unknown as ReturnType<typeof setTimeout>;
    },
    cancelSchedule: () => {
      scheduled = undefined;
    },
  });
  sockets[0]!.onopen?.();
  sockets[0]!.onmessage?.({
    data: JSON.stringify({
      type: "ticket-status",
      data: { ...waiting, status: "CALLED" },
    }),
  });
  sockets[0]!.onclose?.();
  assert.ok(states.includes("offline"));
  assert.ok(scheduled);
  (scheduled as () => void)();
  sockets[1]!.onopen?.();
  assert.equal(refreshes, 2);
  assert.equal(received[0]?.status, "CALLED");
  assert.equal(sent.length, 2);
  assert.deepEqual(JSON.parse(sent[1]!), {
    type: "subscribe-ticket",
    accessToken: token,
  });
  stop();
});
