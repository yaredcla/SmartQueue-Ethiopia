import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CustomerRegistration } from "../app/components/customer-registration";
import {
  fetchBarberChoices,
  newRegistrationKey,
  normalizeEthiopianMobile,
  privateTicketLink,
  RegistrationError,
  submitRegistration,
  validateRegistration,
} from "../app/lib/customer-registration";
import type { PublicBranch, PublicService } from "../app/lib/public-branch";

const branch: PublicBranch = {
  branchId: "branch",
  slug: "sample",
  shopName: "Sample Studio",
  branchName: "Bole",
  logoUrl: null,
  address: null,
  mapsUrl: null,
  phone: null,
  openingHours: {},
  description: null,
  photos: [],
  averageRating: null,
  reviewCount: 0,
  allowsPreferredBarber: true,
};
const services: PublicService[] = [
  {
    id: "cut",
    name: "Cut",
    description: "Classic cut",
    durationMinutes: 30,
    price: "250.00",
    currency: "ETB",
  },
];
const input = {
  customerName: "Test Customer",
  phone: "+251912345678",
  serviceId: "cut",
  idempotencyKey: "a".repeat(32),
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

test("normalizes supported Ethiopian mobile formats and rejects invalid input", () => {
  assert.equal(normalizeEthiopianMobile("0912345678"), "+251912345678");
  assert.equal(normalizeEthiopianMobile("+251912345678"), "+251912345678");
  for (const value of ["", "123", "+12025550123", "091234567", "09123456789"])
    assert.equal(normalizeEthiopianMobile(value), null);
  assert.deepEqual(
    Object.keys(validateRegistration(" ", "invalid", "")).sort(),
    ["name", "phone", "service"],
  );
  assert.deepEqual(
    validateRegistration("Test Customer", input.phone, "cut"),
    {},
  );
});

test("renders registration and unavailable states with labelled controls", () => {
  const html = renderToStaticMarkup(
    <CustomerRegistration
      branch={branch}
      services={services}
      queueState="OPEN"
    />,
  );
  for (const text of [
    "Join the queue",
    "Cut",
    "Classic cut",
    "30 min",
    "ETB 250.00",
    "Ethiopian mobile number",
    "Review registration",
  ])
    assert.ok(html.includes(text), text);
  assert.match(html, /for="reg-phone"/);
  assert.match(html, /type="radio"/);
  for (const state of ["PAUSED", "CLOSED", "FULL", null] as const) {
    const unavailable = renderToStaticMarkup(
      <CustomerRegistration
        branch={branch}
        services={services}
        queueState={state}
      />,
    );
    assert.match(unavailable, /Registration unavailable/);
    assert.doesNotMatch(unavailable, /Review registration/);
  }
  assert.match(
    renderToStaticMarkup(
      <CustomerRegistration branch={branch} services={[]} queueState="OPEN" />,
    ),
    /No services available/,
  );
});

test("submits to the queue API and creates the private link from the result", async () => {
  let sent: RequestInit | undefined;
  const ticket = await submitRegistration(
    "branch",
    input,
    async (url, options) => {
      assert.match(url, /\/public\/branches\/branch\/queue\/tickets$/);
      sent = options;
      return json({ ticketNumber: 12, accessToken: "example-token" }, 201);
    },
  );
  assert.equal(sent?.method, "POST");
  assert.deepEqual(JSON.parse(String(sent?.body)), input);
  assert.equal(ticket.ticketNumber, 12);
  assert.equal(
    privateTicketLink("sample", ticket.accessToken),
    "/ticket/sample#token=example-token",
  );
  assert.match(newRegistrationKey(), /^[a-f0-9]{64}$/);
});

test("maps queue errors and network failures to understandable messages", async () => {
  for (const code of [
    "DUPLICATE_ACTIVE_REGISTRATION",
    "QUEUE_FULL",
    "QUEUE_PAUSED",
    "QUEUE_CLOSED",
    "BRANCH_UNAVAILABLE",
    "PREFERRED_BARBER_DISABLED",
  ]) {
    await assert.rejects(
      submitRegistration("branch", input, async () => json({ code }, 409)),
      (error: unknown) =>
        error instanceof RegistrationError &&
        error.code === code &&
        error.message.length > 0,
    );
  }
  await assert.rejects(
    submitRegistration("branch", input, async () => {
      throw new Error("offline");
    }),
    (error: unknown) =>
      error instanceof RegistrationError && error.code === "NETWORK",
  );
});

test("loads service-specific barber choices and handles unavailable choices", async () => {
  const result = await fetchBarberChoices("sample", "cut", async (url) => {
    assert.match(url, /\/sample\/services\/cut\/barbers$/);
    return json({ enabled: false, barbers: [] });
  });
  assert.deepEqual(result, { enabled: false, barbers: [] });
  await assert.rejects(
    fetchBarberChoices("sample", "cut", async () => json({}, 503)),
  );
});
