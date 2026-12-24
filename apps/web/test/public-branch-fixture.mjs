import { createServer } from "node:http";

// Local visual fixture for the public branch page. No database is used.
const profile = {
  branchId: "sample",
  slug: "open",
  shopName: "Sample Studio",
  logoUrl: null,
  branchName: "Bole Branch",
  address: "Bole Road, Addis Ababa",
  mapsUrl: "https://www.google.com/maps/search/?api=1&query=Bole%20Road",
  phone: "+251911000000",
  openingHours: {
    monday: { open: "09:00", close: "18:00" },
    tuesday: { open: "09:00", close: "18:00" },
    sunday: { closed: true },
  },
  description: "A neighborhood barbershop in Bole.",
  photos: ["http://127.0.0.1:4100/photo.svg"],
  averageRating: 4.5,
  reviewCount: 12,
  allowsPreferredBarber: true,
};
const services = [
  {
    id: "cut",
    name: "Classic haircut",
    description: "Haircut and finish.",
    durationMinutes: 30,
    price: "250.00",
    currency: "ETB",
  },
  {
    id: "beard",
    name: "Beard trim",
    description: "Shape and tidy.",
    durationMinutes: 20,
    price: "150.00",
    currency: "ETB",
  },
];
const barbers = [
  {
    name: "Barber A",
    waitingCount: 2,
    availability: "AVAILABLE",
    workload: "Low",
  },
  {
    name: "Barber B",
    waitingCount: 4,
    availability: "BUSY",
    workload: "Medium",
  },
];

createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1:4100");
  if (url.pathname === "/viewports") {
    const mobile = url.searchParams.get("size") === "mobile";
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(
      `<!doctype html><html lang="en"><title>Branch viewport preview</title><body style="margin:0;background:#d8e0eb;font:16px Arial"><p style="margin:12px">${mobile ? "Mobile · 375 px" : "Desktop · 1120 px"}</p><iframe title="Branch page viewport" src="http://127.0.0.1:3100/b/open" style="width:${mobile ? 375 : 1120}px;height:820px;border:1px solid #899bb2;display:block;margin:auto"></iframe></body></html>`,
    );
    return;
  }
  if (url.pathname === "/photo.svg") {
    response.writeHead(200, { "Content-Type": "image/svg+xml" });
    response.end(
      '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320" viewBox="0 0 480 320"><rect width="480" height="320" fill="#dce8fa"/><rect x="50" y="46" width="380" height="230" rx="12" fill="#244d86"/><rect x="76" y="70" width="328" height="120" rx="6" fill="#a9c5eb"/><path d="M180 276v-62h120v62" fill="#e7effc"/></svg>',
    );
    return;
  }
  const match = url.pathname.match(
    /^\/api\/v1\/public\/branches\/(open|paused|closed|full|empty|partial|error)(?:\/(services|queue))?$/,
  );
  if (!match || match[1] === "error") {
    response.writeHead(match ? 503 : 404).end();
    return;
  }
  const [, slug, section] = match;
  if (slug === "partial" && section) {
    response.writeHead(503).end();
    return;
  }
  const empty = slug === "empty";
  const data =
    section === "services"
      ? empty
        ? []
        : services
      : section === "queue"
        ? {
            totalWaiting: empty ? 0 : 6,
            queueAvailability:
              slug === "open" || empty || slug === "partial"
                ? "OPEN"
                : slug.toUpperCase(),
            barbers: empty ? [] : barbers,
          }
        : {
            ...profile,
            slug,
            ...(empty
              ? {
                  logoUrl: null,
                  address: null,
                  mapsUrl: null,
                  phone: null,
                  openingHours: {},
                  description: null,
                  photos: [],
                  averageRating: null,
                  reviewCount: 0,
                }
              : {}),
          };
  response
    .writeHead(200, { "Content-Type": "application/json" })
    .end(JSON.stringify(data));
}).listen(4100, "127.0.0.1", () =>
  process.stdout.write("Public branch fixture listening on 4100\n"),
);
