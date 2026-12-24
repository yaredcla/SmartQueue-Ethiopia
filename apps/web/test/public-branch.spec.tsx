import React from "react";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PublicBranchPage } from "../app/components/public-branch-page";
import {
  loadPublicBranch,
  type PublicBranchData,
  type QueueState,
} from "../app/lib/public-branch";

const sample: PublicBranchData = {
  profile: {
    branchId: "sample",
    slug: "sample",
    shopName: "Sample Studio",
    logoUrl: null,
    branchName: "Bole Branch",
    address: "Bole Road",
    mapsUrl: "https://www.google.com/maps/search/?api=1&query=Bole%20Road",
    phone: "+251911000000",
    openingHours: { monday: { open: "09:00", close: "18:00" } },
    description: "A neighborhood barbershop.",
    photos: [],
    averageRating: 4.5,
    reviewCount: 2,
    allowsPreferredBarber: true,
  },
  services: [
    {
      id: "cut",
      name: "Classic cut",
      description: "Cut and finish",
      durationMinutes: 30,
      price: "250.00",
      currency: "ETB",
    },
  ],
  queue: {
    totalWaiting: 4,
    queueAvailability: "OPEN",
    barbers: [
      {
        name: "Barber A",
        waitingCount: 3,
        availability: "AVAILABLE",
        workload: "Medium",
      },
    ],
  },
};

const render = (data: PublicBranchData) =>
  renderToStaticMarkup(<PublicBranchPage data={data} />);

test("renders branch details, services, queue and a future join link", () => {
  const html = render(sample);
  for (const text of [
    "Sample Studio",
    "Bole Branch",
    "Bole Road",
    "Classic cut",
    "Cut and finish",
    "ETB 250.00",
    "30 min",
    "4.5 / 5",
    "2 reviews",
    "Barber A",
    "3 waiting",
    "Medium",
    "Monday",
  ]) {
    assert.ok(html.toLowerCase().includes(text.toLowerCase()), text);
  }
  assert.match(html, /href="tel:\+251911000000"/);
  assert.match(html, /href="https:\/\/www.google.com\/maps/);
  assert.match(html, /href="\/b\/sample\/join"/);
  assert.match(html, /<main id="pb-main"/);
  assert.match(html, /href="#pb-main"/);
  assert.match(html, /aria-labelledby="pb-queue-title"/);
  assert.match(html, /aria-hidden="true"/);
});

test("handles absent optional fields, empty services and unavailable API sections", () => {
  const empty: PublicBranchData = {
    profile: {
      ...sample.profile,
      address: null,
      mapsUrl: null,
      phone: null,
      openingHours: {},
      description: null,
      photos: [],
      averageRating: null,
      reviewCount: 0,
    },
    services: [],
    queue: null,
  };
  const html = render(empty);
  for (const text of [
    "Address not provided",
    "Phone not provided",
    "Hours not provided",
    "No branch photos",
    "No active services",
    "Queue information is unavailable",
  ])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /href="\/b\/sample\/join"/);
  assert.match(
    render({ ...sample, services: null }),
    /Services are unavailable/,
  );
});

test("each queue state is visible and only open queues offer joining", () => {
  for (const state of ["OPEN", "PAUSED", "CLOSED", "FULL"] as QueueState[]) {
    const html = render({
      ...sample,
      queue: { ...sample.queue!, queueAvailability: state },
    });
    assert.match(html, new RegExp(`pb-status-${state.toLowerCase()}`));
    assert.equal(html.includes('href="/b/sample/join"'), state === "OPEN");
  }
});

test("photo gallery is limited to five images", () => {
  const html = render({
    ...sample,
    profile: {
      ...sample.profile,
      photos: Array.from({ length: 6 }, (_, i) => `/photo-${i}.jpg`),
    },
  });
  assert.match(html, /Bole Branch photo 5/);
  assert.doesNotMatch(html, /Bole Branch photo 6/);
});

test("loader handles missing branches, failures and partial API responses", async () => {
  const response = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status });
  assert.equal(
    await loadPublicBranch("missing", async () => response({}, 404)),
    null,
  );
  await assert.rejects(
    loadPublicBranch("sample", async () => response({}, 500)),
  );
  const data = await loadPublicBranch(
    "sample",
    async (url) => {
      if (url.endsWith("/services")) return response({}, 503);
      if (url.endsWith("/queue")) throw new Error("offline");
      return response(sample.profile);
    },
    "http://example.test/api/v1",
  );
  assert.deepEqual(data, {
    profile: sample.profile,
    services: null,
    queue: null,
  });
});

test("styles include mobile-first and desktop layouts plus visible focus", async () => {
  const css = await readFile(
    resolve(process.cwd(), "../web/app/b/[slug]/public-branch.css"),
    "utf8",
  );
  assert.match(
    css,
    /grid-template-areas:\s*"queue"\s*"services"\s*"details"\s*"photos"/,
  );
  assert.match(css, /@media\s*\(min-width:\s*900px\)/);
  assert.match(
    css,
    /grid-template-areas:\s*"services queue"\s*"photos details"/,
  );
  assert.match(css, /:focus-visible\s*\{[^}]*outline:\s*3px solid/);
});

test("primary text and status colors meet AA contrast", () => {
  function luminance(hex: string) {
    const channels = [0, 2, 4].map((offset) => {
      const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return value <= 0.04045
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4;
    });
    return (
      0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
    );
  }
  for (const [foreground, background] of [
    ["182a43", "ffffff"],
    ["485b71", "ffffff"],
    ["185a36", "dcf5e8"],
    ["734400", "fff0cd"],
    ["872525", "fce5e5"],
    ["e1ebfa", "174788"],
  ]) {
    const a = luminance(foreground!);
    const b = luminance(background!);
    assert.ok(
      (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5,
      `${foreground} on ${background}`,
    );
  }
});
