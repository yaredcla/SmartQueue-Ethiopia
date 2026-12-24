"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, FormMessage, Panel } from "../lib/api";

type PendingBusiness = {
  id: string;
  name: string;
  created_at: string;
  owner_name: string;
  owner_email: string;
};

export default function PlatformPage() {
  const router = useRouter();
  const [items, setItems] = useState<PendingBusiness[]>([]);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  async function load() {
    setItems(await api<PendingBusiness[]>("/platform/businesses/pending"));
  }

  useEffect(() => {
    load().catch((cause) =>
      setError(
        cause instanceof Error ? cause.message : "Could not load approvals",
      ),
    );
  }, []);

  async function approve(id: string) {
    setError("");
    setSuccess("");
    try {
      await api(`/platform/businesses/${id}/approve`, {
        method: "POST",
        body: "{}",
      });
      setSuccess(
        "Business approved. Existing branches now begin their 14-day trial.",
      );
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not approve business",
      );
    }
  }

  async function logout() {
    try {
      await api("/auth/logout", { method: "POST" });
    } finally {
      sessionStorage.removeItem("sq_csrf");
      router.push("/login");
    }
  }

  return (
    <main className="shell">
      <header>
        <Link href="/">SmartQueue Ethiopia</Link>
        <button className="secondary" onClick={() => void logout()}>
          Sign out
        </button>
      </header>
      <h1>Platform approval</h1>
      <p>
        Approving a business starts the 14-day trial for its existing branches.
      </p>
      <FormMessage error={error} success={success} />
      <Panel title="Businesses pending approval">
        {items.length === 0 ? (
          <p>No businesses are waiting for approval.</p>
        ) : (
          <ul className="branch-list">
            {items.map((item) => (
              <li key={item.id}>
                <strong>{item.name}</strong>
                <span>
                  Owner: {item.owner_name} ({item.owner_email})
                </span>
                <span>
                  Registered {new Date(item.created_at).toLocaleString()}
                </span>
                <button type="button" onClick={() => void approve(item.id)}>
                  Approve business
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </main>
  );
}
