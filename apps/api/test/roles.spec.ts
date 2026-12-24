import assert from "node:assert/strict";
import test from "node:test";
import { ForbiddenException } from "@nestjs/common";
import { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthRequest } from "../src/identity/auth.guard";
import {
  CapabilityGuard,
  REQUIRED_CAPABILITY,
} from "../src/identity/capability.guard";
import {
  AccessDeniedError,
  assertAccess,
  canAccess,
  canAccessBusiness,
  MembershipScope,
} from "../src/identity/roles";

const businessA = "business-a";
const branchA = "branch-a";
const branchB = "branch-b";
const user = "staff-1";

function context(
  role: MembershipScope["role"],
  branchId: string | null = branchA,
  businessId = businessA,
) {
  return {
    userId: user,
    memberships: [
      {
        businessId,
        branchId,
        branchIds: role === "OWNER" ? [branchA, branchB] : [branchId!],
        role,
        status: "ACTIVE" as const,
      },
    ],
  };
}

test("Owner has business-wide access across its branches, but not another business", () => {
  const owner = context("OWNER", null);
  assert.equal(canAccess(owner, businessA, branchA, "staff:manage"), true);
  assert.equal(canAccess(owner, businessA, branchB, "financial:read"), true);
  assert.equal(
    canAccess(owner, businessA, "branch-from-business-b", "financial:read"),
    false,
  );
  assert.equal(canAccess(owner, "business-b", branchA, "business:read"), false);
});

test("Manager gets broad assigned-branch operations only", () => {
  const manager = context("MANAGER");
  assert.equal(canAccessBusiness(manager, businessA, "business:read"), true);
  assert.equal(canAccessBusiness(manager, businessA, "business:manage"), false);
  assert.equal(
    canAccessBusiness(manager, "business-b", "business:read"),
    false,
  );
  for (const capability of [
    "financial:read",
    "reports:read",
    "staff:manage",
    "settings:manage",
    "queue:manage",
  ] as const) {
    assert.equal(canAccess(manager, businessA, branchA, capability), true);
  }
  assert.equal(canAccess(manager, businessA, branchB, "queue:manage"), false);
  assert.equal(
    canAccess(manager, "business-b", branchA, "queue:manage"),
    false,
  );
});

test("Receptionist can register/manage queue and record payments, without reports or staff administration", () => {
  const receptionist = context("RECEPTIONIST");
  for (const capability of [
    "customer:write",
    "queue:manage",
    "payments:record",
  ] as const) {
    assert.equal(canAccess(receptionist, businessA, branchA, capability), true);
  }
  for (const capability of [
    "reports:read",
    "financial:read",
    "staff:manage",
    "settings:manage",
  ] as const) {
    assert.equal(
      canAccess(receptionist, businessA, branchA, capability),
      false,
    );
  }
});

test("Barber is limited to personal operational capabilities and own queue", () => {
  const barber = context("BARBER");
  for (const capability of [
    "queue:own",
    "service:start",
    "service:complete",
    "breaks:manage",
    "performance:own",
  ] as const) {
    assert.equal(canAccess(barber, businessA, branchA, capability, user), true);
  }
  assert.equal(
    canAccess(barber, businessA, branchA, "queue:own", "other-staff"),
    false,
  );
  assert.equal(canAccess(barber, businessA, branchA, "financial:read"), false);
  assert.equal(canAccess(barber, businessA, branchA, "staff:manage"), false);
});

test("inactive membership is denied and denial is explicit", () => {
  const suspended = {
    userId: user,
    memberships: [
      { ...context("MANAGER").memberships[0]!, status: "SUSPENDED" as const },
    ],
  };
  assert.equal(canAccess(suspended, businessA, branchA, "queue:manage"), false);
  assert.throws(
    () => assertAccess(suspended, businessA, branchA, "queue:manage"),
    AccessDeniedError,
  );
});

test("branch and business scope cannot be inferred from a matching role alone", () => {
  const assigned = context("RECEPTIONIST");
  assert.equal(
    canAccess(assigned, businessA, branchB, "customer:write"),
    false,
  );
  assert.equal(
    canAccess(assigned, "business-b", branchA, "customer:write"),
    false,
  );
});

test("Nest capability guard enforces the requested branch on the server", () => {
  const handler = () => undefined;
  class ProtectedController {}
  Reflect.defineMetadata(REQUIRED_CAPABILITY, "queue:manage", handler);
  const guard = new CapabilityGuard(new Reflector());
  const request = {
    staff: context("MANAGER"),
    params: { businessId: businessA, branchId: branchA },
  } as unknown as AuthRequest;
  const executionContext = {
    getHandler: () => handler,
    getClass: () => ProtectedController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;

  assert.equal(guard.canActivate(executionContext), true);
  request.params.branchId = branchB;
  assert.throws(() => guard.canActivate(executionContext), ForbiddenException);
});
