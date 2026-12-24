"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { api, FormMessage, Panel } from "../../lib/api";

export default function ActivatePage() {
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  useEffect(
    () =>
      setToken(
        new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "",
      ),
    [],
  );
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      await api("/auth/invitations/accept", {
        method: "POST",
        body: JSON.stringify({ ...data, token }),
      });
      setSuccess("Your staff account is active. You can now sign in.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Activation failed");
    }
  }
  return (
    <main className="shell">
      <header>
        <Link href="/">SmartQueue Ethiopia</Link>
      </header>
      <Panel title="Activate staff account">
        {!token && <p>This invitation link is missing its token.</p>}
        <FormMessage error={error} success={success} />
        {!success && token && (
          <form onSubmit={submit} className="form-grid">
            <label>
              Your name
              <input
                name="displayName"
                required
                minLength={2}
                maxLength={120}
                autoComplete="name"
              />
            </label>
            <label>
              Create password
              <input
                name="password"
                type="password"
                required
                minLength={12}
                maxLength={256}
                autoComplete="new-password"
              />
            </label>
            <button type="submit">Activate account</button>
          </form>
        )}
        <p>
          <Link href="/login">Go to staff sign in</Link>
        </p>
      </Panel>
    </main>
  );
}
