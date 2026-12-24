"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { SupportContact } from "./support-contact";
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
} from "../lib/customer-ticket";

const statusLabels: Record<TicketStatus, string> = {
  WAITING: "Waiting",
  CALLED: "Called",
  IN_SERVICE: "In service",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
};

export function TicketDetails({ ticket }: { ticket: CustomerTicket }) {
  const wait = ticket.estimatedWaitRangeMinutes;
  return (
    <div className="ct-details">
      <p className="ct-label">Ticket number</p>
      <p className="ct-number">{ticket.ticketNumber}</p>
      <dl className="ct-metrics">
        <div>
          <dt>Status</dt>
          <dd>{statusLabels[ticket.status]}</dd>
        </div>
        {ticket.status === "WAITING" && (
          <>
            <div>
              <dt>Queue position</dt>
              <dd>{ticket.position ?? "Unavailable"}</dd>
            </div>
            <div>
              <dt>People ahead</dt>
              <dd>{ticket.peopleAhead}</dd>
            </div>
          </>
        )}
        <div>
          <dt>Approximate wait</dt>
          <dd>
            {wait === null
              ? "Unavailable"
              : wait.minimum === wait.maximum
                ? `${wait.minimum} min`
                : `${wait.minimum}–${wait.maximum} min`}
          </dd>
        </div>
      </dl>
    </div>
  );
}

export function CustomerTicketPage({ reference }: { reference: string }) {
  const [token, setToken] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [ticket, setTicket] = useState<CustomerTicket | null>(null);
  const [error, setError] = useState<"expired" | "unavailable" | null>(null);
  const [connection, setConnection] = useState<
    "connecting" | "live" | "offline"
  >("connecting");
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [notice, setNotice] = useState("");
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | "unsupported"
  >("unsupported");
  const previousStatus = useRef<TicketStatus | null>(null);
  const generation = useRef(0);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);

  useEffect(() => {
    function readFragment() {
      generation.current++;
      setTicket(null);
      setError(null);
      setConfirming(false);
      setNotice("");
      setRating(0);
      setComment("");
      previousStatus.current = null;
      setToken(ticketToken(window.location.hash));
      setInitialized(true);
    }
    readFragment();
    window.addEventListener("hashchange", readFragment);
    return () => {
      generation.current++;
      window.removeEventListener("hashchange", readFragment);
    };
  }, []);

  useEffect(() => {
    setNotificationPermission(
      typeof Notification === "undefined"
        ? "unsupported"
        : Notification.permission,
    );
  }, []);

  useEffect(() => {
    const status = ticket?.status ?? null;
    if (
      status === "CALLED" &&
      previousStatus.current !== "CALLED" &&
      previousStatus.current !== null &&
      notificationPermission === "granted"
    ) {
      try {
        new Notification("SmartQueue Ethiopia", {
          body: "Your queue ticket has been called.",
        });
      } catch {
        // Some browsers cannot display notifications from an open page.
      }
    }
    previousStatus.current = status;
  }, [ticket?.status, notificationPermission]);

  async function enableNotifications() {
    try {
      setNotificationPermission(await Notification.requestPermission());
    } catch {
      setNotificationPermission("unsupported");
    }
  }

  const refresh = useCallback(async () => {
    if (!token) return;
    const request = ++generation.current;
    try {
      const data = await lookupTicket(token);
      if (request !== generation.current) return;
      setTicket(data);
      setError(null);
    } catch (cause) {
      if (request !== generation.current) return;
      const kind = cause instanceof TicketError ? cause.kind : "unavailable";
      setError(kind === "expired" ? "expired" : "unavailable");
      if (kind === "expired") setTicket(null);
    }
  }, [token]);

  useEffect(() => {
    if (!token) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30000);
    return () => {
      generation.current++;
      window.clearInterval(timer);
    };
  }, [token, refresh]);

  const hasTicket = ticket !== null;
  useEffect(() => {
    if (!token || !hasTicket) return;
    return connectTicketLive({
      token,
      onConnection: setConnection,
      onRefresh: () => void refresh(),
      // Events invalidate the projection. Fetching current state avoids
      // applying older outbox deliveries after a newer change.
      onTicket: () => void refresh(),
    });
  }, [token, hasTicket, refresh]);

  useEffect(() => {
    if (confirming) confirmButton.current?.focus();
    else if (wasConfirming.current) cancelButton.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  async function confirmCancellation() {
    if (!token || cancelling) return;
    setCancelling(true);
    setNotice("");
    try {
      await cancelTicket(token);
      setConfirming(false);
      await refresh();
      setNotice("Cancellation submitted.");
    } catch (cause) {
      setConfirming(false);
      setNotice(
        cause instanceof TicketError && cause.kind === "conflict"
          ? "This ticket can no longer be cancelled. The latest status is being checked."
          : "Cancellation could not be confirmed. Check the latest status before retrying.",
      );
      await refresh();
    } finally {
      setCancelling(false);
    }
  }

  async function sendFeedback(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || !rating || submittingFeedback) return;
    setSubmittingFeedback(true);
    setNotice("");
    try {
      await submitFeedback(token, rating, comment);
      setTicket((previous) =>
        previous ? { ...previous, feedbackSubmitted: true } : previous,
      );
      setNotice("Thank you for your feedback.");
    } catch (cause) {
      setNotice(
        cause instanceof TicketError && cause.kind === "conflict"
          ? "Feedback has already been submitted."
          : "Feedback could not be confirmed. Refresh and try again if needed.",
      );
    } finally {
      await refresh();
      setSubmittingFeedback(false);
    }
  }

  return (
    <main className="ct-page">
      <div className="ct-card">
        <p className="ct-brand">SmartQueue Ethiopia</p>
        <h1>Your ticket</h1>
        {!initialized || (token && !ticket && !error) ? (
          <p role="status">Loading your ticket…</p>
        ) : !token || error === "expired" ? (
          <p role="alert">
            This private ticket link is invalid or has expired. Links expire 24
            hours after completion or cancellation.
          </p>
        ) : !ticket && error === "unavailable" ? (
          <div role="alert">
            <p>Ticket information is unavailable. Please try again.</p>
            <button className="ct-button" onClick={() => void refresh()}>
              Retry
            </button>
          </div>
        ) : ticket ? (
          <>
            <p className="ct-connection" role="status">
              Connection:{" "}
              {connection === "live"
                ? "Live"
                : connection === "connecting"
                  ? "Connecting"
                  : "Offline, reconnecting"}
            </p>
            {error === "unavailable" && (
              <p role="alert">
                Updates may be delayed.{" "}
                <button className="ct-inline" onClick={() => void refresh()}>
                  Refresh
                </button>
              </p>
            )}
            <div aria-live="polite" aria-atomic="true">
              <TicketDetails ticket={ticket} />
            </div>
            {(ticket.status === "WAITING" || ticket.status === "CALLED") &&
              notificationPermission === "default" && (
                <button
                  className="ct-secondary"
                  onClick={() => void enableNotifications()}
                >
                  Enable browser notifications
                </button>
              )}
            {notificationPermission === "granted" &&
              (ticket.status === "WAITING" || ticket.status === "CALLED") && (
                <p className="ct-connection">
                  Browser alerts are best effort. This page shows the current
                  status.
                </p>
              )}
            {notice && <p role="status">{notice}</p>}
            {ticket.status === "COMPLETED" &&
              ticket.feedbackSubmitted === true && (
                <p>Feedback has been submitted for this ticket.</p>
              )}
            {ticket.status === "COMPLETED" &&
              ticket.feedbackSubmitted === false && (
                <form
                  className="ct-confirm"
                  onSubmit={(event) => void sendFeedback(event)}
                >
                  <fieldset>
                    <legend>Rate your service</legend>
                    {[1, 2, 3, 4, 5].map((value) => (
                      <label className="ct-rating" key={value}>
                        <input
                          type="radio"
                          name="rating"
                          value={value}
                          checked={rating === value}
                          onChange={() => setRating(value)}
                          required
                        />
                        {value} {value === 1 ? "star" : "stars"}
                      </label>
                    ))}
                  </fieldset>
                  <label htmlFor="ct-comment">Comment (optional)</label>
                  <textarea
                    id="ct-comment"
                    value={comment}
                    maxLength={1000}
                    onChange={(event) => setComment(event.target.value)}
                  />
                  <button
                    className="ct-button"
                    disabled={!rating || submittingFeedback}
                  >
                    {submittingFeedback ? "Submitting…" : "Submit feedback"}
                  </button>
                </form>
              )}
            {canCancelTicket(ticket.status) &&
              (confirming ? (
                <section
                  className="ct-confirm"
                  aria-label="Confirm cancellation"
                >
                  <p>Cancel this ticket? This cannot be undone.</p>
                  <div className="ct-actions">
                    <button
                      ref={confirmButton}
                      className="ct-button"
                      disabled={cancelling}
                      onClick={() => void confirmCancellation()}
                    >
                      {cancelling ? "Cancelling…" : "Confirm cancellation"}
                    </button>
                    <button
                      className="ct-secondary"
                      disabled={cancelling}
                      onClick={() => setConfirming(false)}
                    >
                      Keep ticket
                    </button>
                  </div>
                </section>
              ) : (
                <button
                  ref={cancelButton}
                  className="ct-secondary"
                  onClick={() => setConfirming(true)}
                >
                  Cancel ticket
                </button>
              ))}
          </>
        ) : null}
        <SupportContact />
        {/^[a-z0-9][a-z0-9-]*$/.test(reference) && (
          <Link
            className="ct-back"
            href={`/b/${encodeURIComponent(reference)}`}
            prefetch={false}
          >
            Back to branch
          </Link>
        )}
      </div>
    </main>
  );
}
