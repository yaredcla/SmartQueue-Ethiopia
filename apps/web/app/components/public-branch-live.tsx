"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { connectTicketLive } from "../lib/customer-ticket";
import type {
  PublicBranch,
  PublicBranchData,
  PublicQueue,
} from "../lib/public-branch";
import { PublicBranchPage } from "./public-branch-page";

const apiBase =
  process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";

export function PublicBranchLive({ initial }: { initial: PublicBranchData }) {
  const [data, setData] = useState(initial);
  const [connection, setConnection] = useState<
    "connecting" | "live" | "offline"
  >("connecting");
  const [stale, setStale] = useState(false);
  const generation = useRef(0);
  const { branchId, slug } = initial.profile;
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    const url = `${apiBase}/public/branches/${encodeURIComponent(slug)}`;
    const read = async <T,>(path: string): Promise<T> => {
      const response = await fetch(`${url}${path}`, {
        cache: "no-store",
        credentials: "omit",
      });
      if (!response.ok) throw new Error("Unavailable");
      return response.json() as Promise<T>;
    };
    const [queue, profile] = await Promise.allSettled([
      read<PublicQueue>("/queue"),
      read<PublicBranch>(""),
    ]);
    if (request !== generation.current) return;
    setStale(queue.status === "rejected");
    setData((previous) => ({
      ...previous,
      queue: queue.status === "fulfilled" ? queue.value : null,
      ...(profile.status === "fulfilled" ? { profile: profile.value } : {}),
    }));
  }, [slug]);

  useEffect(() => {
    const stop = connectTicketLive({
      branchId,
      onConnection: setConnection,
      onTicket: () => {},
      onRefresh: () => void refresh(),
    });
    const timer = window.setInterval(() => void refresh(), 30000);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      generation.current++;
      stop();
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [branchId, refresh]);
  return <PublicBranchPage data={data} connection={connection} stale={stale} />;
}
