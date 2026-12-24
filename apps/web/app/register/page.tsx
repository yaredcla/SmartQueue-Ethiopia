"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { api, FormMessage, Panel } from "../lib/api";

export default function RegisterPage() {
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    try {
      const result = await api<{ businessId: string; approvalStatus: string }>(
        "/auth/register",
        { method: "POST", body: JSON.stringify(data) },
      );
      sessionStorage.setItem("sq_business_id", result.businessId);
      setMessage(
        "Your Owner account and business were created. The business is pending platform approval. Sign in to continue.",
      );
      form.reset();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Registration failed");
    }
  }
  return (
    <main className="shell">
      <header>
        <Link href="/">SmartQueue Ethiopia</Link>
      </header>
      <Panel title="Register your barbershop">
        <p>
          Owner registration creates a business pending platform approval. A
          branch trial begins only after approval.
        </p>
        <FormMessage error={error} success={message} />
        <form onSubmit={submit} className="form-grid">
          <label>
            Owner name
            <input
              name="displayName"
              required
              minLength={2}
              maxLength={120}
              autoComplete="name"
            />
          </label>
          <label>
            Email
            <input
              name="email"
              type="email"
              required
              maxLength={254}
              autoComplete="email"
            />
          </label>
          <label>
            Password
            <input
              name="password"
              type="password"
              required
              minLength={12}
              maxLength={256}
              autoComplete="new-password"
            />
          </label>
          <label>
            Business name
            <input name="businessName" required minLength={2} maxLength={160} />
          </label>
          <button type="submit">Create Owner account</button>
        </form>
        <p>
          <Link href="/login">Already registered? Sign in</Link>
        </p>
      </Panel>
    </main>
  );
}
