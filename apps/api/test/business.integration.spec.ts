import "reflect-metadata";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { AuditService } from "../src/audit/audit.service";
import { BusinessService } from "../src/business/business.service";
import { AuthService } from "../src/identity/auth.service";
import { hashPassword } from "../src/identity/password";

const databaseUrl = process.env.TEST_DATABASE_URL;

test(
  "owner onboarding, approval trials, branch isolation, invitations, recovery, session rotation, immutable audit",
  {
    skip:
      !databaseUrl && "Set TEST_DATABASE_URL to an isolated migrated database.",
  },
  async () => {
    const db = new Pool({ connectionString: databaseUrl });
    const sent: { to: string; text: string }[] = [];
    const email = {
      send: async (to: string, _subject: string, text: string) => {
        sent.push({ to, text });
      },
    };
    const audit = new AuditService(db);
    const service = new BusinessService(db, audit, email as never);
    const auth = new AuthService(db, audit);
    const suffix = randomUUID();
    const ownerEmail = `owner-${suffix}@example.test`;
    try {
      const registered = await service.registerOwner({
        email: ownerEmail,
        displayName: "Test Owner",
        password: "owner secure test password",
        businessName: "Test Business",
      });
      const pending = await db.query<{ approval_status: string }>(
        "SELECT approval_status FROM businesses WHERE id=$1",
        [registered.businessId],
      );
      assert.equal(pending.rows[0]!.approval_status, "PENDING_APPROVAL");
      const ownerLogin = await auth.login(
        ownerEmail,
        "owner secure test password",
      );
      const earlyBranch = await service.createBranch(
        ownerLogin.staff,
        registered.businessId,
        { name: "Before Approval" },
      );
      assert.equal(earlyBranch.trial_started_at, null);

      const adminId = randomUUID();
      const adminEmail = `admin-${suffix}@example.test`;
      await db.query(
        "INSERT INTO staff_users (id,email,display_name,password_hash) VALUES ($1,$2,$3,$4)",
        [
          adminId,
          adminEmail,
          "Platform Admin",
          await hashPassword("admin secure test password"),
        ],
      );
      await db.query("INSERT INTO platform_admin_users (user_id) VALUES ($1)", [
        adminId,
      ]);
      const pendingBusinesses = await service.listPendingBusinesses(adminId);
      assert.ok(
        pendingBusinesses.some(
          (business) =>
            (business as { id: string }).id === registered.businessId,
        ),
      );
      await assert.rejects(
        () => service.listPendingBusinesses(ownerLogin.staff.userId),
        { status: 404 },
      );
      await service.approveBusiness(adminId, registered.businessId);
      const approvedBranch = await service.createBranch(
        ownerLogin.staff,
        registered.businessId,
        { name: "After Approval" },
      );
      assert.ok(approvedBranch.trial_started_at);
      assert.equal(
        new Date(approvedBranch.trial_ends_at as string).getTime() -
          new Date(approvedBranch.trial_started_at as string).getTime(),
        14 * 24 * 60 * 60 * 1000,
      );

      const extraBranch = await service.createBranch(
        ownerLogin.staff,
        registered.businessId,
        { name: "Extra Assigned Branch" },
      );
      const managerId = randomUUID();
      const managerEmail = `manager-${suffix}@example.test`;
      await db.query(
        "INSERT INTO staff_users (id,email,display_name,password_hash) VALUES ($1,$2,$3,$4)",
        [
          managerId,
          managerEmail,
          "Test Manager",
          await hashPassword("manager secure test password"),
        ],
      );
      await db.query(
        "INSERT INTO staff_memberships (user_id,business_id,branch_id,role) VALUES ($1,$2,$3,'MANAGER'),($1,$2,$4,'MANAGER')",
        [managerId, registered.businessId, approvedBranch.id, extraBranch.id],
      );
      const manager = await auth.login(
        managerEmail,
        "manager secure test password",
      );
      const managerBranches = await service.listBranches(
        manager.staff,
        registered.businessId,
      );
      assert.deepEqual(
        new Set(managerBranches.map((branch) => (branch as { id: string }).id)),
        new Set([approvedBranch.id, extraBranch.id]),
      );

      const outsider = await service.registerOwner({
        email: `outsider-${suffix}@example.test`,
        displayName: "Other Owner",
        password: "outsider secure password",
        businessName: "Other Business",
      });
      const outsiderLogin = await auth.login(
        `outsider-${suffix}@example.test`,
        "outsider secure password",
      );
      await assert.rejects(
        () =>
          service.invite(
            outsiderLogin.staff,
            registered.businessId,
            approvedBranch.id,
            { email: `staff-${suffix}@example.test`, role: "BARBER" },
          ),
        { status: 404 },
      );
      assert.notEqual(outsider.businessId, registered.businessId);

      const inviteEmail = `staff-${suffix}@example.test`;
      await service.invite(
        ownerLogin.staff,
        registered.businessId,
        approvedBranch.id,
        { email: inviteEmail, role: "BARBER" },
      );
      assert.equal(sent.length, 1);
      const inviteToken = /token=([^\s]+)/.exec(sent[0]!.text)?.[1];
      assert.ok(inviteToken);
      const decodedInvite = decodeURIComponent(inviteToken);
      const storedInvite = await db.query<{ token_hash: Buffer }>(
        "SELECT token_hash FROM staff_invitations WHERE email=$1 ORDER BY created_at DESC LIMIT 1",
        [inviteEmail],
      );
      assert.equal(
        storedInvite.rows[0]!.token_hash.toString("hex"),
        createHash("sha256").update(decodedInvite).digest("hex"),
      );
      await service.activateInvitation(decodedInvite, {
        displayName: "Branch Barber",
        password: "staff secure test password",
      });
      await assert.rejects(
        () =>
          service.activateInvitation(decodedInvite, {
            displayName: "Branch Barber",
            password: "staff secure test password",
          }),
        { status: 400 },
      );
      await service.invite(
        ownerLogin.staff,
        registered.businessId,
        approvedBranch.id,
        { email: `expired-${suffix}@example.test`, role: "RECEPTIONIST" },
      );
      const expiredToken = decodeURIComponent(
        /token=([^\s]+)/.exec(sent[1]!.text)![1]!,
      );
      await db.query(
        "UPDATE staff_invitations SET created_at=now()-interval '1 day', expires_at=now()-interval '1 second' WHERE email=$1",
        [`expired-${suffix}@example.test`],
      );
      await assert.rejects(
        () =>
          service.activateInvitation(expiredToken, {
            displayName: "Expired Staff",
            password: "expired secure password",
          }),
        { status: 400 },
      );
      const staff = await auth.login(inviteEmail, "staff secure test password");
      assert.deepEqual(
        staff.staff.memberships.map((m) => m.branchId),
        [approvedBranch.id],
      );

      await service.requestPasswordReset(inviteEmail);
      assert.equal(sent.length, 3);
      await service.requestPasswordReset(`missing-${suffix}@example.test`);
      assert.equal(sent.length, 3);
      const resetToken = decodeURIComponent(
        /token=([^\s]+)/.exec(sent[2]!.text)![1]!,
      );
      const priorSession = await auth.login(
        inviteEmail,
        "staff secure test password",
      );
      await service.resetPassword(resetToken, "replacement secure password");
      await assert.rejects(() => auth.authenticate(priorSession.sessionToken), {
        status: 401,
      });
      await assert.rejects(
        () => service.resetPassword(resetToken, "another secure password"),
        { status: 400 },
      );
      const replacementSession = await auth.login(
        inviteEmail,
        "replacement secure password",
      );
      const rotated = await auth.rotateSession(
        (await auth.authenticate(replacementSession.sessionToken)).sessionId,
        staff.staff.userId,
      );
      await assert.rejects(
        () => auth.authenticate(replacementSession.sessionToken),
        { status: 401 },
      );
      assert.equal(
        (await auth.authenticate(rotated.sessionToken)).staff.userId,
        staff.staff.userId,
      );

      const auditId = await db.query<{ id: string }>(
        "SELECT id FROM audit_logs WHERE business_id=$1 ORDER BY occurred_at DESC LIMIT 1",
        [registered.businessId],
      );
      await assert.rejects(() =>
        db.query("UPDATE audit_logs SET action='tampered' WHERE id=$1", [
          auditId.rows[0]!.id,
        ]),
      );
      await assert.rejects(() =>
        db.query("DELETE FROM audit_logs WHERE id=$1", [auditId.rows[0]!.id]),
      );
      await assert.rejects(() => db.query("TRUNCATE audit_logs"));
    } finally {
      await db.end();
    }
  },
);
