"use client";

import React, { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { SupportContact } from "./support-contact";
import type {
  PublicBranch,
  PublicService,
  QueueState,
} from "../lib/public-branch";
import {
  fetchBarberChoices,
  newRegistrationKey,
  normalizeEthiopianMobile,
  privateTicketLink,
  RegistrationError,
  submitRegistration,
  validateRegistration,
  type BarberChoices,
  type RegistrationResult,
} from "../lib/customer-registration";

type Props = {
  branch: PublicBranch;
  services: PublicService[] | null;
  queueState: QueueState | null;
};

const price = new Intl.NumberFormat("en", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const unavailable: Record<Exclude<QueueState, "OPEN">, string> = {
  PAUSED: "The queue is paused. Please return when it resumes.",
  CLOSED: "The queue is closed and is not accepting registrations.",
  FULL: "The queue is full. Please try again later.",
};

export function CustomerRegistration({ branch, services, queueState }: Props) {
  const [step, setStep] = useState<"details" | "review" | "success">("details");
  const [serviceId, setServiceId] = useState("");
  const [barberId, setBarberId] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [choices, setChoices] = useState<BarberChoices | null>(null);
  const [choiceError, setChoiceError] = useState(false);
  const [choiceRefresh, setChoiceRefresh] = useState(0);
  const [errors, setErrors] = useState<ReturnType<typeof validateRegistration>>(
    {},
  );
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<RegistrationResult | null>(null);
  const requestKey = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const validationSummary = useRef<HTMLParagraphElement>(null);
  const previousStep = useRef(step);

  useEffect(() => {
    if (Object.keys(errors).length) validationSummary.current?.focus();
  }, [errors]);

  useEffect(() => {
    if (previousStep.current !== step) {
      previousStep.current = step;
      heading.current?.focus();
    }
  }, [step]);

  useEffect(() => {
    if (!serviceId || !branch.allowsPreferredBarber) return;
    const controller = new AbortController();
    fetchBarberChoices(branch.slug, serviceId, fetch, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setChoices(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setChoiceError(true);
      });
    return () => controller.abort();
  }, [branch.slug, branch.allowsPreferredBarber, serviceId, choiceRefresh]);

  const selected = services?.find((service) => service.id === serviceId);
  const selectedBarber = choices?.barbers.find(
    (barber) => barber.id === barberId,
  );
  const branchPath = `/b/${encodeURIComponent(branch.slug)}`;
  function changed() {
    requestKey.current = null;
    setSubmitError("");
  }
  function selectService(id: string) {
    changed();
    setServiceId(id);
    setBarberId("");
    setChoices(null);
    setChoiceError(false);
  }
  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors = validateRegistration(name, phone, serviceId);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length === 0 && selected) {
      setSubmitError("");
      setStep("review");
    }
  }
  async function submit() {
    if (submitting) return;
    const normalized = normalizeEthiopianMobile(phone);
    if (!normalized || !selected) {
      setStep("details");
      return;
    }
    setSubmitting(true);
    setSubmitError("");
    requestKey.current ??= newRegistrationKey();
    try {
      const ticket = await submitRegistration(branch.branchId, {
        customerName: name.trim(),
        phone: normalized,
        serviceId,
        ...(barberId ? { preferredBarberId: barberId } : {}),
        idempotencyKey: requestKey.current,
      });
      setResult(ticket);
      setStep("success");
    } catch (error) {
      setSubmitError(
        error instanceof RegistrationError
          ? error.message
          : "Registration is unavailable. Please retry.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (queueState !== "OPEN")
    return (
      <section className="reg-card" aria-labelledby="reg-unavailable">
        <h1 id="reg-unavailable">Registration unavailable</h1>
        <p role="status">
          {queueState
            ? unavailable[queueState]
            : "Queue information is unavailable. Please try again."}
        </p>
        <a className="reg-secondary" href={`${branchPath}/join`}>
          Refresh availability
        </a>
      </section>
    );
  if (!services?.length)
    return (
      <section className="reg-card" aria-labelledby="reg-no-services">
        <h1 id="reg-no-services">No services available</h1>
        <p role="status">
          {services === null
            ? "Services could not be loaded. Please try again."
            : "This branch has no active services listed."}
        </p>
        <a className="reg-secondary" href={`${branchPath}/join`}>
          Refresh services
        </a>
      </section>
    );

  return (
    <section className="reg-card" aria-labelledby="reg-title">
      <p className="pb-eyebrow">
        {branch.shopName} · {branch.branchName}
      </p>
      {step === "details" && (
        <>
          <p className="reg-step">Step 1 of 2 · Details</p>
          <h1 id="reg-title" ref={heading} tabIndex={-1}>
            Join the queue
          </h1>
          <p className="reg-intro">
            Choose a service and enter your details. No account or SMS
            verification is needed.
          </p>
          <form className="reg-form" onSubmit={review} noValidate>
            {Object.keys(errors).length > 0 && (
              <p
                className="reg-alert"
                role="alert"
                tabIndex={-1}
                ref={validationSummary}
              >
                Check the highlighted fields before continuing.
              </p>
            )}
            <fieldset
              aria-describedby={
                errors.service ? "reg-service-error" : undefined
              }
            >
              <legend>1. Select a service</legend>
              <div className="reg-services">
                {services.map((service) => (
                  <label className="reg-option" key={service.id}>
                    <input
                      type="radio"
                      name="service"
                      value={service.id}
                      checked={serviceId === service.id}
                      onChange={() => selectService(service.id)}
                    />
                    <span>
                      <strong>{service.name}</strong>
                      {service.description && (
                        <span className="reg-option-description">
                          {service.description}
                        </span>
                      )}
                      <span className="reg-option-meta">
                        {service.durationMinutes} min · ETB{" "}
                        {price.format(Number(service.price))}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
              {errors.service && (
                <p id="reg-service-error" className="reg-field-error">
                  {errors.service}
                </p>
              )}
            </fieldset>
            {branch.allowsPreferredBarber && serviceId && (
              <fieldset>
                <legend>
                  2. Preferred barber{" "}
                  <span className="reg-optional">Optional</span>
                </legend>
                <label htmlFor="reg-barber">Barber choice</label>
                <select
                  id="reg-barber"
                  value={barberId}
                  onChange={(event) => {
                    changed();
                    setBarberId(event.target.value);
                  }}
                >
                  <option value="">First available eligible barber</option>
                  {choices?.enabled &&
                    choices.barbers.map((barber) => (
                      <option key={barber.id} value={barber.id}>
                        {barber.name}
                      </option>
                    ))}
                </select>
                {!choices && !choiceError && (
                  <p className="reg-hint" role="status">
                    Loading eligible barbers…
                  </p>
                )}
                {choices?.enabled === false && (
                  <p className="reg-hint">
                    Barber selection is unavailable for this branch.
                  </p>
                )}
                {choices?.enabled && choices.barbers.length === 0 && (
                  <p className="reg-hint">
                    No preferred barbers are listed for this service.
                  </p>
                )}
                {choiceError && (
                  <p className="reg-field-error" role="status">
                    Barber choices couldn’t be loaded. You can join the shared
                    queue or{" "}
                    <button
                      type="button"
                      className="reg-inline"
                      onClick={() => {
                        setChoiceError(false);
                        setChoiceRefresh((value) => value + 1);
                      }}
                    >
                      retry
                    </button>
                    .
                  </p>
                )}
              </fieldset>
            )}
            <fieldset>
              <legend>
                {branch.allowsPreferredBarber ? "3" : "2"}. Your details
              </legend>
              <label htmlFor="reg-name">Name</label>
              <input
                id="reg-name"
                autoComplete="name"
                maxLength={160}
                value={name}
                aria-invalid={!!errors.name}
                aria-describedby={errors.name ? "reg-name-error" : undefined}
                onChange={(event) => {
                  changed();
                  setName(event.target.value);
                }}
              />
              {errors.name && (
                <p id="reg-name-error" className="reg-field-error">
                  {errors.name}
                </p>
              )}
              <label htmlFor="reg-phone">Ethiopian mobile number</label>
              <input
                id="reg-phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="0912345678"
                value={phone}
                aria-invalid={!!errors.phone}
                aria-describedby={
                  errors.phone
                    ? "reg-phone-hint reg-phone-error"
                    : "reg-phone-hint"
                }
                onChange={(event) => {
                  changed();
                  setPhone(event.target.value);
                }}
              />
              <p id="reg-phone-hint" className="reg-hint">
                Use 09… or +251… format.
              </p>
              {errors.phone && (
                <p id="reg-phone-error" className="reg-field-error">
                  {errors.phone}
                </p>
              )}
            </fieldset>
            <button className="reg-primary" type="submit">
              Review registration
            </button>
          </form>
        </>
      )}
      {step === "review" && (
        <>
          <p className="reg-step">Step 2 of 2 · Review</p>
          <h1 id="reg-title" ref={heading} tabIndex={-1}>
            Review your registration
          </h1>
          <p className="reg-intro">
            Check your details before joining. They cannot be edited after
            registration.
          </p>
          <dl className="reg-review">
            <div>
              <dt>Service</dt>
              <dd>{selected?.name}</dd>
            </div>
            <div>
              <dt>Price</dt>
              <dd>ETB {price.format(Number(selected?.price))}</dd>
            </div>
            <div>
              <dt>Barber</dt>
              <dd>
                {selectedBarber?.name ?? "First available eligible barber"}
              </dd>
            </div>
            <div>
              <dt>Name</dt>
              <dd>{name.trim()}</dd>
            </div>
            <div>
              <dt>Mobile</dt>
              <dd>{normalizeEthiopianMobile(phone)}</dd>
            </div>
          </dl>
          {submitError && (
            <p className="reg-alert" role="alert">
              {submitError}
            </p>
          )}
          <div className="reg-actions">
            <button
              className="reg-primary"
              type="button"
              disabled={submitting}
              onClick={() => void submit()}
            >
              {submitting ? "Joining…" : "Confirm and join"}
            </button>
            <button
              className="reg-secondary"
              type="button"
              disabled={submitting}
              onClick={() => {
                setSubmitError("");
                setStep("details");
              }}
            >
              Edit details
            </button>
          </div>
        </>
      )}
      {step === "success" && result && (
        <>
          <p className="reg-step">Registration complete</p>
          <h1 id="reg-title" ref={heading} tabIndex={-1}>
            You’re in the queue
          </h1>
          <p className="reg-intro">Your ticket number is</p>
          <div className="reg-ticket-number">{result.ticketNumber}</div>
          <p>
            Keep your private ticket link. It will be used to view your ticket
            when tracking is available.
          </p>
          <a
            className="reg-primary"
            href={privateTicketLink(branch.slug, result.accessToken)}
          >
            Open private ticket link
          </a>
        </>
      )}
      <SupportContact />
      <Link className="reg-back" href={branchPath} prefetch={false}>
        Back to branch
      </Link>
    </section>
  );
}
