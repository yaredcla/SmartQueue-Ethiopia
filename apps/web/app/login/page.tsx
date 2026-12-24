"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, FormMessage, Panel } from "../lib/api";

export default function LoginPage() {
  const router = useRouter();
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const result = await api<{
        csrfToken: string;
        staff: { memberships: { businessId: string }[] };
      }>("/auth/login", { method: "POST", body: JSON.stringify(data) });
      sessionStorage.setItem("sq_csrf", result.csrfToken);
      if (result.staff.memberships[0]) {
        sessionStorage.setItem(
          "sq_business_id",
          result.staff.memberships[0].businessId,
        );
        router.push("/business");
      } else {
        router.push("/platform");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Sign-in failed");
    }
  }
  return (
    <main className="shell">
      <header>
        <Link href="/">SmartQueue Ethiopia</Link>
      </header>
      <Panel title="Staff sign in">
        <FormMessage error={error} />
        <form onSubmit={submit} className="form-grid">
          <label>
            Email
            <input name="email" type="email" required autoComplete="username" />
          </label>
          <label>
            Password
            <input
              name="password"
              type="password"
              required
              autoComplete="current-password"
            />
          </label>
          <button type="submit">Sign in</button>
        </form>
        <p>
          <Link href="/password-recovery">Forgot password?</Link>
        </p>
        <p>
          <Link href="/register">Register as a barbershop Owner</Link>
        </p>
      </Panel>
    </main>
  );
}
