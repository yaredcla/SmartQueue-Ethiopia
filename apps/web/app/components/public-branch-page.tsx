import React, { type ReactNode } from "react";
import Image from "next/image";
import type { PublicBranchData, QueueState } from "../lib/public-branch";
import { SupportContact } from "./support-contact";

type IconName =
  | "pin"
  | "phone"
  | "clock"
  | "scissors"
  | "people"
  | "arrow"
  | "star"
  | "refresh"
  | "image";

const icons: Record<IconName, ReactNode> = {
  pin: (
    <>
      <path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
  phone: (
    <path d="M7 3 4 5c-2 5 10 17 15 15l2-3-5-3-2 2c-3-1-5-3-6-6l2-2-3-5Z" />
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  scissors: (
    <>
      <circle cx="6" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="m8 8 12 12M8 16 20 4" />
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6M18 14a5 5 0 0 1 3 5v1" />
    </>
  ),
  arrow: (
    <>
      <path d="M4 12h15M13 6l6 6-6 6" />
    </>
  ),
  star: (
    <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z" />
  ),
  refresh: (
    <>
      <path d="M20 7v5h-5M4 17v-5h5" />
      <path d="M5.5 9A7 7 0 0 1 18 6l2 6M4 12l2 6a7 7 0 0 0 12.5-3" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8" cy="9" r="1.5" />
      <path d="m4 17 5-5 3 3 4-5 5 7" />
    </>
  ),
};

function Icon({ name }: { name: IconName }) {
  return (
    <svg
      className="pb-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {icons[name]}
    </svg>
  );
}

const stateText: Record<QueueState, { label: string; detail: string }> = {
  OPEN: { label: "Open", detail: "The queue is accepting customers." },
  PAUSED: { label: "Paused", detail: "New joins are temporarily paused." },
  CLOSED: { label: "Closed", detail: "The queue is not accepting customers." },
  FULL: { label: "Full", detail: "The waiting queue is at capacity." },
};

const availabilityText = {
  AVAILABLE: "Available",
  BUSY: "Busy",
  ON_BREAK: "On break",
  UNAVAILABLE: "Unavailable",
};
const days = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];
const money = new Intl.NumberFormat("en", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function BrandMark() {
  return (
    <span className="pb-mark" aria-hidden="true">
      <svg viewBox="0 0 32 32" fill="none">
        <path
          d="M8 10h15M8 16h11M8 22h7"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <circle cx="23" cy="22" r="3" fill="currentColor" />
      </svg>
    </span>
  );
}

export function PublicBranchPage({
  data,
  connection,
  stale,
}: {
  data: PublicBranchData;
  connection?: "connecting" | "live" | "offline";
  stale?: boolean;
}) {
  const { profile: branch, services, queue } = data;
  const state = queue ? stateText[queue.queueAvailability] : null;
  const canJoin = queue?.queueAvailability === "OPEN" && !!services?.length;
  const branchPath = `/b/${encodeURIComponent(branch.slug)}`;
  const hours = days.filter((day) => branch.openingHours[day]);
  return (
    <div className="pb-page">
      <a className="pb-skip" href="#pb-main">
        Skip to branch information
      </a>
      <div className="pb-topbar">
        <div className="pb-wrap pb-topbar-inner">
          <div className="pb-brand">
            <BrandMark />
            <span>
              SmartQueue <span className="pb-brand-country">Ethiopia</span>
            </span>
          </div>
          <span className="pb-top-label">Branch page</span>
        </div>
      </div>
      <main id="pb-main" className="pb-wrap" tabIndex={-1}>
        <section className="pb-hero" aria-labelledby="pb-title">
          <div className="pb-hero-content">
            <div className="pb-shop-name">
              {branch.logoUrl ? (
                <Image
                  className="pb-logo"
                  src={branch.logoUrl}
                  alt=""
                  width={52}
                  height={52}
                  unoptimized
                />
              ) : (
                <span className="pb-logo-fallback" aria-hidden="true">
                  {branch.shopName.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span>{branch.shopName}</span>
            </div>
            <h1 id="pb-title">{branch.branchName}</h1>
            {branch.description && (
              <p className="pb-description">{branch.description}</p>
            )}
            <div className="pb-hero-meta">
              {branch.address && (
                <span>
                  <Icon name="pin" />
                  {branch.address}
                </span>
              )}
              {(branch.averageRating !== null || branch.reviewCount > 0) && (
                <span>
                  <Icon name="star" />
                  {branch.averageRating !== null &&
                    `${branch.averageRating.toFixed(1)} / 5 · `}
                  {branch.reviewCount}{" "}
                  {branch.reviewCount === 1 ? "review" : "reviews"}
                </span>
              )}
            </div>
            <div className="pb-hero-action">
              {canJoin ? (
                <a className="pb-join" href={`${branchPath}/join`}>
                  Join queue <Icon name="arrow" />
                </a>
              ) : (
                <span className="pb-join pb-join-disabled" aria-disabled="true">
                  Join queue
                </span>
              )}
              <span className="pb-hero-note">
                {!queue
                  ? "Queue information unavailable"
                  : !services
                    ? "Services unavailable"
                    : !services.length
                      ? "No services available"
                      : state?.detail}
              </span>
            </div>
          </div>
        </section>
        <div className="pb-grid">
          <section
            className="pb-card pb-queue"
            aria-labelledby="pb-queue-title"
          >
            <div className="pb-card-heading">
              <div>
                <p className="pb-eyebrow">Queue overview</p>
                <h2 id="pb-queue-title">Current queue</h2>
              </div>
              <Icon name="people" />
            </div>
            {connection && (
              <p className="pb-muted" role="status">
                {connection === "live"
                  ? "Live updates connected"
                  : connection === "connecting"
                    ? "Connecting to live updates"
                    : "Live updates offline; reconnecting"}
                {stale ? " · Queue information may be out of date" : ""}
              </p>
            )}
            {queue && state ? (
              <>
                <div className="pb-queue-summary">
                  <div>
                    <strong>{queue.totalWaiting}</strong>
                    <span>Waiting customers</span>
                  </div>
                  <span
                    className={`pb-status pb-status-${queue.queueAvailability.toLowerCase()}`}
                  >
                    <span className="pb-dot" />
                    {state.label}
                  </span>
                </div>
                <p className="pb-muted">{state.detail}</p>
                <h3 className="pb-subtitle">Barber workloads</h3>
                {queue.barbers.length ? (
                  <ul className="pb-barbers">
                    {queue.barbers.map((barber, index) => (
                      <li key={`${barber.name}-${index}`}>
                        <div>
                          <strong>{barber.name}</strong>
                          <span>
                            {barber.waitingCount} waiting ·{" "}
                            {availabilityText[barber.availability]}
                          </span>
                        </div>
                        <span
                          className={`pb-workload pb-workload-${barber.workload.toLowerCase()}`}
                        >
                          {barber.workload}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="pb-muted">
                    No barber workloads are available yet.
                  </p>
                )}
              </>
            ) : (
              <p className="pb-error" role="status">
                Queue information is unavailable right now.
              </p>
            )}
            <a className="pb-text-link" href={branchPath}>
              <Icon name="refresh" /> Refresh queue
            </a>
          </section>
          <section
            className="pb-card pb-services"
            aria-labelledby="pb-services-title"
          >
            <div className="pb-card-heading">
              <div>
                <p className="pb-eyebrow">Service menu</p>
                <h2 id="pb-services-title">Services &amp; prices</h2>
              </div>
              <Icon name="scissors" />
            </div>
            {services === null ? (
              <p className="pb-error" role="status">
                Services are unavailable right now. Refresh to try again.
              </p>
            ) : services.length === 0 ? (
              <p className="pb-muted">
                No active services are listed for this branch.
              </p>
            ) : (
              <ul className="pb-service-list">
                {services.map((service) => (
                  <li key={service.id}>
                    <span className="pb-service-icon">
                      <Icon name="scissors" />
                    </span>
                    <div className="pb-service-info">
                      <h3>{service.name}</h3>
                      {service.description && <p>{service.description}</p>}
                      <span className="pb-duration">
                        <Icon name="clock" />
                        {service.durationMinutes} min
                      </span>
                    </div>
                    <strong className="pb-price">
                      ETB {money.format(Number(service.price))}
                    </strong>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section
            className="pb-card pb-details"
            aria-labelledby="pb-details-title"
          >
            <div className="pb-card-heading">
              <div>
                <p className="pb-eyebrow">Visit information</p>
                <h2 id="pb-details-title">Branch details</h2>
              </div>
              <Icon name="pin" />
            </div>
            {branch.address ? (
              <div className="pb-detail">
                <Icon name="pin" />
                <div>
                  <strong>Address</strong>
                  <p>{branch.address}</p>
                  {branch.mapsUrl && (
                    <a href={branch.mapsUrl}>Open in Google Maps</a>
                  )}
                </div>
              </div>
            ) : (
              <p className="pb-muted">Address not provided.</p>
            )}
            {branch.phone ? (
              <div className="pb-detail">
                <Icon name="phone" />
                <div>
                  <strong>Phone</strong>
                  <p>
                    <a href={`tel:${branch.phone}`}>{branch.phone}</a>
                  </p>
                </div>
              </div>
            ) : (
              <p className="pb-muted">Phone not provided.</p>
            )}
            <div className="pb-detail">
              <Icon name="clock" />
              <div>
                <strong>Opening hours</strong>
                {hours.length ? (
                  <dl className="pb-hours">
                    {hours.map((day) => {
                      const time = branch.openingHours[day]!;
                      return (
                        <div key={day}>
                          <dt>{day}</dt>
                          <dd>
                            {time.closed
                              ? "Closed"
                              : time.open && time.close
                                ? `${time.open} – ${time.close}`
                                : "Not provided"}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                ) : (
                  <p className="pb-muted">Hours not provided.</p>
                )}
              </div>
            </div>
          </section>
          <section
            className="pb-card pb-photos"
            aria-labelledby="pb-photos-title"
          >
            <div className="pb-card-heading">
              <div>
                <p className="pb-eyebrow">Gallery</p>
                <h2 id="pb-photos-title">Branch photos</h2>
              </div>
              <Icon name="image" />
            </div>
            {branch.photos.length ? (
              <div className="pb-photo-grid">
                {branch.photos.slice(0, 5).map((photo, index) => (
                  <Image
                    key={`${photo}-${index}`}
                    src={photo}
                    alt={`${branch.branchName} photo ${index + 1}`}
                    width={480}
                    height={320}
                    unoptimized
                  />
                ))}
              </div>
            ) : (
              <p className="pb-muted">No branch photos have been added.</p>
            )}
          </section>
        </div>
      </main>
      <footer className="pb-footer pb-wrap">
        SmartQueue Ethiopia · Branch queue information
        <SupportContact />
      </footer>
    </div>
  );
}
