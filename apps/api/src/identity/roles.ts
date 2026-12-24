export const STAFF_ROLES = [
  "OWNER",
  "MANAGER",
  "RECEPTIONIST",
  "BARBER",
] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const CAPABILITIES = [
  "business:read",
  "business:manage",
  "branch:read",
  "branch:manage",
  "staff:manage",
  "settings:manage",
  "financial:read",
  "reports:read",
  "customer:write",
  "queue:manage",
  "payments:record",
  "queue:own",
  "service:start",
  "service:complete",
  "breaks:manage",
  "performance:own",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

const allBusinessCapabilities: ReadonlySet<Capability> = new Set(CAPABILITIES);
const roleCapabilities: Record<
  Exclude<StaffRole, "OWNER">,
  ReadonlySet<Capability>
> = {
  MANAGER: new Set([
    "business:read",
    "branch:read",
    "branch:manage",
    "staff:manage",
    "settings:manage",
    "financial:read",
    "reports:read",
    "customer:write",
    "queue:manage",
    "payments:record",
    "queue:own",
    "service:start",
    "service:complete",
    "breaks:manage",
    "performance:own",
  ]),
  RECEPTIONIST: new Set([
    "branch:read",
    "customer:write",
    "queue:manage",
    "payments:record",
  ]),
  BARBER: new Set([
    "branch:read",
    "queue:own",
    "service:start",
    "service:complete",
    "breaks:manage",
    "performance:own",
  ]),
};

export interface MembershipScope {
  businessId: string;
  branchId: string | null;
  branchIds: readonly string[];
  role: StaffRole;
  status: "ACTIVE" | "SUSPENDED" | "REVOKED";
}

export interface AuthorizationContext {
  userId: string;
  memberships: readonly MembershipScope[];
}

export class AccessDeniedError extends Error {
  constructor() {
    super("Access denied");
    this.name = "AccessDeniedError";
  }
}

export function canAccess(
  context: AuthorizationContext,
  businessId: string,
  branchId: string,
  capability: Capability,
  targetUserId?: string,
): boolean {
  const membership = context.memberships.find(
    (candidate) =>
      candidate.status === "ACTIVE" &&
      candidate.businessId === businessId &&
      (candidate.role === "OWNER"
        ? candidate.branchId === null
        : candidate.branchId === branchId),
  );
  if (!membership) return false;
  if (!membership.branchIds.includes(branchId)) return false;
  if (membership.role === "OWNER")
    return allBusinessCapabilities.has(capability);
  if (!roleCapabilities[membership.role].has(capability)) return false;
  if (
    membership.role === "BARBER" &&
    capability === "queue:own" &&
    targetUserId !== context.userId
  )
    return false;
  return true;
}

export function canAccessBusiness(
  context: AuthorizationContext,
  businessId: string,
  capability: Capability,
): boolean {
  return context.memberships.some(
    (membership) =>
      membership.status === "ACTIVE" &&
      membership.businessId === businessId &&
      ((membership.role === "OWNER" && membership.branchId === null) ||
        (membership.role === "MANAGER" && capability === "business:read")),
  );
}

export function assertAccess(
  context: AuthorizationContext,
  businessId: string,
  branchId: string,
  capability: Capability,
  targetUserId?: string,
): void {
  if (!canAccess(context, businessId, branchId, capability, targetUserId))
    throw new AccessDeniedError();
}
