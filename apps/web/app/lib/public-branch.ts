export type PublicBranch = {
  branchId: string;
  slug: string;
  shopName: string;
  logoUrl: string | null;
  branchName: string;
  address: string | null;
  mapsUrl: string | null;
  phone: string | null;
  openingHours: Record<
    string,
    { open?: string; close?: string; closed?: boolean }
  >;
  description: string | null;
  photos: string[];
  averageRating: number | null;
  reviewCount: number;
  allowsPreferredBarber: boolean;
};

export type PublicService = {
  id: string;
  name: string;
  description: string | null;
  durationMinutes: number;
  price: string;
  currency: "ETB";
};

export type QueueState = "OPEN" | "PAUSED" | "CLOSED" | "FULL";
export type PublicQueue = {
  totalWaiting: number;
  queueAvailability: QueueState;
  barbers: {
    name: string;
    waitingCount: number;
    availability: "AVAILABLE" | "BUSY" | "ON_BREAK" | "UNAVAILABLE";
    workload: "Low" | "Medium" | "High";
  }[];
};

export type PublicBranchData = {
  profile: PublicBranch;
  services: PublicService[] | null;
  queue: PublicQueue | null;
};

type Fetcher = (url: string, options: RequestInit) => Promise<Response>;

export async function loadPublicBranch(
  slug: string,
  fetcher: Fetcher = fetch,
  base = process.env.API_INTERNAL_BASE_URL ??
    process.env.NEXT_PUBLIC_API_BASE_URL ??
    "http://localhost:4000/api/v1",
): Promise<PublicBranchData | null> {
  if (!/^[a-z0-9][a-z0-9-]{0,158}[a-z0-9]$/.test(slug)) return null;
  const url = `${base.replace(/\/$/, "")}/public/branches/${encodeURIComponent(slug)}`;
  const options: RequestInit = { cache: "no-store" };
  const response = await fetcher(url, options);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Branch information is unavailable");
  const profile = (await response.json()) as PublicBranch;
  async function optional<T>(path: string): Promise<T | null> {
    try {
      const result = await fetcher(`${url}/${path}`, options);
      return result.ok ? ((await result.json()) as T) : null;
    } catch {
      return null;
    }
  }
  const [services, queue] = await Promise.all([
    optional<PublicService[]>("services"),
    optional<PublicQueue>("queue"),
  ]);
  return { profile, services, queue };
}
