"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { api, FormMessage, Panel } from "../lib/api";

export default function RecoveryPage() {
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    try {
      await api("/auth/password-recovery", {
        method: "POST",
        body: JSON.stringify(
          Object.fromEntries(new FormData(event.currentTarget)),
        ),
      });
      setSuccess(
        "If the account is eligible, password reset instructions will be sent.",
      );
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not submit request",
      );
    }
  }
  return (
    <main className="shell">
      <header>
        <Link href="/">SmartQueue Ethiopia</Link>
      </header>
      <Panel title="Reset your password">
        <FormMessage error={error} success={success} />
        <form onSubmit={submit} className="form-grid">
          <label>
            Account email
            <input name="email" type="email" required autoComplete="email" />
          </label>
          <button type="submit">Send recovery link</button>
        </form>
        <p>
          <Link href="/login">Back to sign in</Link>
        </p>
      </Panel>
    </main>
  );
}
