"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { api, FormMessage, Panel } from "../../lib/api";

export default function ResetPasswordPage() {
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
      await api("/auth/password-recovery/complete", {
        method: "POST",
        body: JSON.stringify({ ...data, token }),
      });
      sessionStorage.removeItem("sq_csrf");
      setSuccess("Password updated. Sign in with your new password.");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Password reset failed",
      );
    }
  }
  return (
    <main className="shell">
      <header>
        <Link href="/">SmartQueue Ethiopia</Link>
      </header>
      <Panel title="Choose a new password">
        {!token && <p>This reset link is missing its token.</p>}
        <FormMessage error={error} success={success} />
        {!success && token && (
          <form onSubmit={submit} className="form-grid">
            <label>
              New password
              <input
                name="password"
                type="password"
                required
                minLength={12}
                maxLength={256}
                autoComplete="new-password"
              />
            </label>
            <button type="submit">Update password</button>
          </form>
        )}
        <p>
          <Link href="/login">Back to sign in</Link>
        </p>
      </Panel>
    </main>
  );
}
