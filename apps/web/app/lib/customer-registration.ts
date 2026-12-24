export type RegistrationInput = {
  customerName: string;
  phone: string;
  serviceId: string;
  preferredBarberId?: string;
  idempotencyKey: string;
};

export type RegistrationResult = { ticketNumber: number; accessToken: string };
export type BarberChoices = {
  enabled: boolean;
  barbers: { id: string; name: string }[];
};

export class RegistrationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function normalizeEthiopianMobile(input: string): string | null {
  const compact = input.trim().replace(/[\s()-]/g, "");
  if (/^\+251[79]\d{8}$/.test(compact)) return compact;
  if (/^251[79]\d{8}$/.test(compact)) return `+${compact}`;
  if (/^0[79]\d{8}$/.test(compact)) return `+251${compact.slice(1)}`;
  if (/^[79]\d{8}$/.test(compact)) return `+251${compact}`;
  return null;
}

export function validateRegistration(
  name: string,
  phone: string,
  serviceId: string,
) {
  const errors: { name?: string; phone?: string; service?: string } = {};
  if (!name.trim() || name.trim().length > 160)
    errors.name = "Enter your name, up to 160 characters.";
  if (!normalizeEthiopianMobile(phone))
    errors.phone =
      "Enter an Ethiopian mobile number such as 0912345678 or +251912345678.";
  if (!serviceId) errors.service = "Select a service to continue.";
  return errors;
}

const apiBase =
  process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
type Fetcher = (url: string, options: RequestInit) => Promise<Response>;

export async function fetchBarberChoices(
  slug: string,
  serviceId: string,
  fetcher: Fetcher = fetch,
  signal?: AbortSignal,
): Promise<BarberChoices> {
  const response = await fetcher(
    `${apiBase}/public/branches/${encodeURIComponent(slug)}/services/${encodeURIComponent(serviceId)}/barbers`,
    { cache: "no-store", ...(signal ? { signal } : {}) },
  );
  if (!response.ok)
    throw new RegistrationError(
      "CHOICES_UNAVAILABLE",
      "Barber choices are unavailable.",
    );
  return response.json() as Promise<BarberChoices>;
}

export async function submitRegistration(
  branchId: string,
  input: RegistrationInput,
  fetcher: Fetcher = fetch,
): Promise<RegistrationResult> {
  let response: Response;
  try {
    response = await fetcher(
      `${apiBase}/public/branches/${encodeURIComponent(branchId)}/queue/tickets`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        credentials: "omit",
      },
    );
  } catch {
    throw new RegistrationError(
      "NETWORK",
      "We couldn’t confirm your registration. Retry with the same details.",
    );
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      code?: string;
      message?: string | string[];
    };
    const messages: Record<string, string> = {
      DUPLICATE_ACTIVE_REGISTRATION:
        "An active registration already exists for this phone at this branch.",
      QUEUE_FULL: "The queue is full. Please try again later.",
      QUEUE_PAUSED: "The queue is paused. Please try again when it resumes.",
      QUEUE_CLOSED: "The queue is closed and is not accepting registrations.",
      BRANCH_UNAVAILABLE: "This branch is unavailable.",
      PREFERRED_BARBER_DISABLED:
        "Barber selection is no longer available. Choose the shared queue.",
    };
    const code =
      body.code ??
      (response.status === 429
        ? "RATE_LIMIT"
        : response.status >= 500
          ? "UNAVAILABLE"
          : "INVALID_INPUT");
    const message =
      messages[code] ??
      (code === "RATE_LIMIT"
        ? "Too many attempts. Please try again shortly."
        : code === "UNAVAILABLE"
          ? "Registration is temporarily unavailable. Please retry."
          : typeof body.message === "string"
            ? body.message
            : "Check your registration details and try again.");
    throw new RegistrationError(code, message);
  }
  return response.json() as Promise<RegistrationResult>;
}

export function privateTicketLink(slug: string, accessToken: string): string {
  return `/ticket/${encodeURIComponent(slug)}#token=${encodeURIComponent(accessToken)}`;
}

export function newRegistrationKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
