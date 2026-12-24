export type TicketStatus =
  "WAITING" | "CALLED" | "IN_SERVICE" | "COMPLETED" | "CANCELLED";

export type CustomerTicket = {
  ticketNumber: number;
  status: TicketStatus;
  position: number | null;
  peopleAhead: number;
  estimatedWaitRangeMinutes: { minimum: number; maximum: number } | null;
  feedbackSubmitted?: boolean;
};

export class TicketError extends Error {
  constructor(public readonly kind: "expired" | "conflict" | "unavailable") {
    super(kind);
  }
}

const apiBase =
  process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";

export function ticketToken(fragment: string): string | null {
  const token = new URLSearchParams(fragment.replace(/^#/, "")).get("token");
  return token && /^[A-Za-z0-9_-]{40,64}$/.test(token) ? token : null;
}

export function canCancelTicket(status: TicketStatus): boolean {
  return status === "WAITING" || status === "CALLED";
}

export function isCustomerTicket(value: unknown): value is CustomerTicket {
  if (!value || typeof value !== "object") return false;
  const ticket = value as Partial<CustomerTicket>;
  const range = ticket.estimatedWaitRangeMinutes;
  return (
    Number.isInteger(ticket.ticketNumber) &&
    ["WAITING", "CALLED", "IN_SERVICE", "COMPLETED", "CANCELLED"].includes(
      String(ticket.status),
    ) &&
    (ticket.position === null || Number.isInteger(ticket.position)) &&
    Number.isInteger(ticket.peopleAhead) &&
    (range === null ||
      (!!range &&
        Number.isFinite(range.minimum) &&
        Number.isFinite(range.maximum)))
  );
}

type Fetcher = (url: string, options: RequestInit) => Promise<Response>;

async function ticketRequest(
  action: "lookup" | "cancel",
  token: string,
  fetcher: Fetcher,
  signal?: AbortSignal,
): Promise<unknown> {
  try {
    const response = await fetcher(
      `${apiBase}/public/branches/ticket/queue/tickets/${action}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessToken: token }),
        credentials: "omit",
        cache: "no-store",
        ...(signal ? { signal } : {}),
      },
    );
    if (response.status === 404) throw new TicketError("expired");
    if (response.status === 409) throw new TicketError("conflict");
    if (!response.ok) throw new TicketError("unavailable");
    return await response.json();
  } catch (error) {
    if (error instanceof TicketError) throw error;
    throw new TicketError("unavailable");
  }
}

export async function lookupTicket(
  token: string,
  fetcher: Fetcher = fetch,
  signal?: AbortSignal,
): Promise<CustomerTicket> {
  const data = await ticketRequest("lookup", token, fetcher, signal);
  if (!isCustomerTicket(data)) throw new TicketError("unavailable");
  return data;
}

export async function cancelTicket(
  token: string,
  fetcher: Fetcher = fetch,
): Promise<void> {
  await ticketRequest("cancel", token, fetcher);
}

export function ticketSocketUrl(): string {
  const url = new URL(`${apiBase.replace(/\/$/, "")}/queue/live`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

type SocketLike = Pick<
  WebSocket,
  "onopen" | "onmessage" | "onclose" | "onerror" | "send" | "close"
>;

export function connectTicketLive(options: {
  token?: string;
  branchId?: string;
  onConnection: (state: "connecting" | "live" | "offline") => void;
  onTicket: (ticket: CustomerTicket) => void;
  onRefresh: () => void;
  makeSocket?: (url: string) => SocketLike;
  schedule?: (
    callback: () => void,
    delay: number,
  ) => ReturnType<typeof setTimeout>;
  cancelSchedule?: (timer: ReturnType<typeof setTimeout>) => void;
}): () => void {
  const makeSocket =
    options.makeSocket ?? ((url: string) => new WebSocket(url));
  const schedule = options.schedule ?? setTimeout;
  const cancelSchedule = options.cancelSchedule ?? clearTimeout;
  let stopped = false;
  let socket: SocketLike | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  const seen = new Set<string>();
  function retry() {
    if (stopped || timer !== undefined) return;
    options.onConnection("offline");
    timer = schedule(
      () => {
        timer = undefined;
        connect();
      },
      Math.min(15000, 1000 * 2 ** Math.min(attempts++, 4)),
    );
  }
  function connect() {
    if (stopped) return;
    options.onConnection("connecting");
    try {
      socket = makeSocket(ticketSocketUrl());
      socket.onopen = () => {
        if (stopped) return;
        attempts = 0;
        options.onConnection("live");
        socket?.send(
          JSON.stringify(
            options.branchId
              ? { type: "subscribe-branch", branchId: options.branchId }
              : { type: "subscribe-ticket", accessToken: options.token },
          ),
        );
        options.onRefresh();
      };
      socket.onmessage = (event) => {
        if (stopped) return;
        try {
          const message = JSON.parse(String(event.data)) as {
            type?: string;
            data?: unknown;
            eventId?: string;
          };
          if (message.eventId) {
            if (seen.has(message.eventId)) return;
            seen.add(message.eventId);
            if (seen.size > 256) seen.delete(seen.values().next().value!);
          }
          if (
            message.type === "ticket-status" &&
            isCustomerTicket(message.data)
          )
            options.onTicket(message.data);
          else if (
            message.type === "queue-changed" ||
            message.type === "error" ||
            message.type === "subscribed"
          )
            options.onRefresh();
        } catch {
          options.onRefresh();
        }
      };
      socket.onclose = retry;
      socket.onerror = () => socket?.close();
    } catch {
      retry();
    }
  }
  connect();
  return () => {
    stopped = true;
    if (timer !== undefined) cancelSchedule(timer);
    socket?.close();
  };
}

export async function submitFeedback(
  token: string,
  rating: number,
  comment: string,
  fetcher: Fetcher = fetch,
): Promise<void> {
  try {
    const response = await fetcher(`${apiBase}/public/ticket-feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        accessToken: token,
        rating,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      }),
      credentials: "omit",
    });
    if (response.status === 404) throw new TicketError("expired");
    if (response.status === 409) throw new TicketError("conflict");
    if (!response.ok) throw new TicketError("unavailable");
  } catch (error) {
    if (error instanceof TicketError) throw error;
    throw new TicketError("unavailable");
  }
}
