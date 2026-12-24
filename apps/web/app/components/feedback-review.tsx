"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api } from "../lib/api";

type Feedback = {
  id: string;
  rating: number | null;
  comment: string | null;
  created_at: string;
};
type Page = { items: Feedback[]; nextOffset: number | null };

export function FeedbackReview({
  businessId,
  branchId,
}: {
  businessId: string;
  branchId: string;
}) {
  const [items, setItems] = useState<Feedback[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(
    async (offset: number) => {
      setLoading(true);
      setError("");
      try {
        const page = await api<Page>(
          `/businesses/${encodeURIComponent(businessId)}/branches/${encodeURIComponent(branchId)}/feedback?offset=${offset}`,
        );
        setItems((previous) =>
          offset === 0 ? page.items : [...previous, ...page.items],
        );
        setNext(page.nextOffset);
      } catch {
        setError(
          "Feedback could not be loaded. Check your branch access and try again.",
        );
      } finally {
        setLoading(false);
      }
    },
    [businessId, branchId],
  );
  useEffect(() => {
    void load(0);
  }, [load]);
  return (
    <main className="shell">
      <Link href="/business">Back to business</Link>
      <h1>Branch feedback</h1>
      {loading && <p role="status">Loading feedback…</p>}
      {error && (
        <p role="alert">
          {error} <button onClick={() => void load(0)}>Retry</button>
        </p>
      )}
      {!loading && !error && items.length === 0 && <p>No feedback yet.</p>}
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <strong>
              {item.rating === null ? "No rating" : `${item.rating} / 5 stars`}
            </strong>
            <p>{item.comment ?? "No comment"}</p>
            <time dateTime={item.created_at}>
              {new Date(item.created_at).toLocaleDateString("en-ET", {
                timeZone: "Africa/Addis_Ababa",
              })}
            </time>
          </li>
        ))}
      </ul>
      {next !== null && (
        <button disabled={loading} onClick={() => void load(next)}>
          Load more
        </button>
      )}
    </main>
  );
}
