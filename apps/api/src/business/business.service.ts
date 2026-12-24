import { randomBytes, createHash, randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Pool } from "pg";
import { AuditService } from "../audit/audit.service";
import { DATABASE } from "../database/database.module";
import { hashPassword } from "../identity/password";
import { AuthenticatedStaff } from "../identity/auth.service";
import { StaffRole } from "../identity/roles";
import { EmailService } from "../notifications/email.service";

const tokenHash = (token: string) =>
  createHash("sha256").update(token).digest();
const normalizeEmail = (email: string) => email.trim().toLowerCase();
const actionLink = (path: string, token: string) => {
  const origin = new URL(process.env.WEB_ORIGIN ?? "http://localhost:3000");
  if (process.env.NODE_ENV === "production" && origin.protocol !== "https:")
    throw new Error("WEB_ORIGIN must use HTTPS in production");
  return new URL(
    `${path}#token=${encodeURIComponent(token)}`,
    origin,
  ).toString();
};

@Injectable()
export class BusinessService {
  constructor(
    @Inject(DATABASE) private readonly db: Pool,
    private readonly audit: AuditService,
    private readonly email: EmailService,
  ) {}

  async registerOwner(input: {
    email: string;
    displayName: string;
    password: string;
    businessName: string;
  }) {
    const email = normalizeEmail(input.email);
    const client = await this.db.connect();
    const userId = randomUUID();
    const businessId = randomUUID();
    try {
      await client.query("BEGIN");
      await client.query(
        "INSERT INTO staff_users (id,email,display_name,password_hash) VALUES ($1,$2,$3,$4)",
        [
          userId,
          email,
          input.displayName.trim(),
          await hashPassword(input.password),
        ],
      );
      await client.query("INSERT INTO businesses (id,name) VALUES ($1,$2)", [
        businessId,
        input.businessName.trim(),
      ]);
      await client.query(
        "INSERT INTO staff_memberships (user_id,business_id,branch_id,role) VALUES ($1,$2,NULL,'OWNER')",
        [userId, businessId],
      );
      await this.audit.record(
        {
          actorUserId: userId,
          businessId,
          branchId: null,
          action: "business.registered",
          resourceType: "business",
          resourceId: businessId,
          afterState: { approvalStatus: "PENDING_APPROVAL" },
        },
        client,
      );
      await client.query("COMMIT");
      return {
        userId,
        businessId,
        approvalStatus: "PENDING_APPROVAL" as const,
      };
    } catch (error) {
      await client.query("ROLLBACK");
      if ((error as { code?: string }).code === "23505")
        throw new ConflictException(
          "An account with this email already exists",
        );
      throw error;
    } finally {
      client.release();
    }
  }

  async createBranch(
    actor: AuthenticatedStaff,
    businessId: string,
    input: {
      name: string;
      address?: string;
      contactPhone?: string;
      timezone?: string;
      currency?: string;
      openingHours?: Record<string, unknown>;
    },
  ) {
    const client = await this.db.connect();
    const id = randomUUID();
    try {
      await client.query("BEGIN");
      const owner = await client.query<{ approval_status: string }>(
        "SELECT approval_status FROM businesses b JOIN staff_memberships m ON m.business_id=b.id WHERE b.id=$1 AND m.user_id=$2 AND m.role='OWNER' AND m.status='ACTIVE' FOR UPDATE",
        [businessId, actor.userId],
      );
      if (!owner.rowCount) throw new NotFoundException("Business not found");
      const approved = owner.rows[0]!.approval_status === "APPROVED";
      const result = await client.query(
        "INSERT INTO branches (id,business_id,name,address,contact_phone,timezone,currency,opening_hours,trial_started_at,trial_ends_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $9 THEN now() ELSE NULL END,CASE WHEN $9 THEN now()+interval '14 days' ELSE NULL END) RETURNING id,name,address,contact_phone,timezone,currency,opening_hours,is_active,trial_started_at,trial_ends_at",
        [
          id,
          businessId,
          input.name.trim(),
          input.address?.trim() ?? null,
          input.contactPhone?.trim() ?? null,
          input.timezone ?? "Africa/Addis_Ababa",
          input.currency ?? "ETB",
          input.openingHours ?? {},
          approved,
        ],
      );
      await this.audit.record(
        {
          actorUserId: actor.userId,
          businessId,
          branchId: id,
          action: "branch.created",
          resourceType: "branch",
          resourceId: id,
          afterState: { name: input.name.trim() },
        },
        client,
      );
      await client.query("COMMIT");
      return result.rows[0];
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async listBranches(actor: AuthenticatedStaff, businessId: string) {
    const memberships = actor.memberships.filter(
      (membership) =>
        membership.businessId === businessId && membership.status === "ACTIVE",
    );
    if (!memberships.length) throw new NotFoundException("Business not found");
    const owner = memberships.some((membership) => membership.role === "OWNER");
    const branchIds = memberships.flatMap((membership) =>
      membership.role === "OWNER" ? [] : membership.branchIds,
    );
    const result = await this.db.query(
      "SELECT id,name,address,contact_phone,timezone,currency,opening_hours,is_active,trial_started_at,trial_ends_at FROM branches WHERE business_id=$1 AND ($2::boolean OR id=ANY($3::uuid[])) ORDER BY name",
      [businessId, owner, branchIds],
    );
    return result.rows;
  }

  async updateBusiness(
    actor: AuthenticatedStaff,
    businessId: string,
    name: string,
  ) {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        "UPDATE businesses b SET name=$3,updated_at=now() WHERE b.id=$1 AND EXISTS(SELECT 1 FROM staff_memberships m WHERE m.business_id=b.id AND m.user_id=$2 AND m.role='OWNER' AND m.status='ACTIVE') RETURNING id,name,approval_status,approved_at,created_at,updated_at",
        [businessId, actor.userId, name.trim()],
      );
      if (!result.rowCount) throw new NotFoundException("Business not found");
      await this.audit.record(
        {
          actorUserId: actor.userId,
          businessId,
          branchId: null,
          action: "business.updated",
          resourceType: "business",
          resourceId: businessId,
          afterState: { name: name.trim() },
        },
        client,
      );
      await client.query("COMMIT");
      return result.rows[0];
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async getBusiness(actor: AuthenticatedStaff, businessId: string) {
    const membership = actor.memberships.find(
      (item) => item.businessId === businessId && item.status === "ACTIVE",
    );
    if (!membership) throw new NotFoundException("Business not found");
    const result = await this.db.query(
      "SELECT id,name,approval_status,approved_at,created_at,updated_at FROM businesses WHERE id=$1",
      [businessId],
    );
    if (!result.rowCount) throw new NotFoundException("Business not found");
    return result.rows[0];
  }

  async updateBranch(
    actor: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    input: {
      name?: string;
      address?: string;
      contactPhone?: string;
      timezone?: string;
      currency?: string;
      openingHours?: Record<string, unknown>;
      isActive?: boolean;
    },
  ) {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const member = await client.query<{ role: StaffRole }>(
        "SELECT role FROM staff_memberships WHERE user_id=$1 AND business_id=$2 AND status='ACTIVE' AND (role='OWNER' OR branch_id=$3) FOR UPDATE",
        [actor.userId, businessId, branchId],
      );
      if (
        !member.rowCount ||
        !["OWNER", "MANAGER"].includes(member.rows[0]!.role)
      )
        throw new NotFoundException("Branch not found");
      const update = await client.query(
        "UPDATE branches SET name=COALESCE($3,name),address=COALESCE($4,address),contact_phone=COALESCE($5,contact_phone),timezone=COALESCE($6,timezone),currency=COALESCE($7,currency),opening_hours=COALESCE($8,opening_hours),is_active=COALESCE($9,is_active),updated_at=now() WHERE business_id=$1 AND id=$2 RETURNING id,name,address,contact_phone,timezone,currency,opening_hours,is_active,trial_started_at,trial_ends_at",
        [
          businessId,
          branchId,
          input.name?.trim() ?? null,
          input.address?.trim() ?? null,
          input.contactPhone?.trim() ?? null,
          input.timezone ?? null,
          input.currency ?? null,
          input.openingHours ?? null,
          input.isActive ?? null,
        ],
      );
      if (!update.rowCount) throw new NotFoundException("Branch not found");
      await this.audit.record(
        {
          actorUserId: actor.userId,
          businessId,
          branchId,
          action: "branch.updated",
          resourceType: "branch",
          resourceId: branchId,
          afterState: { ...input },
        },
        client,
      );
      await client.query("COMMIT");
      return update.rows[0];
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async approveBusiness(adminId: string, businessId: string) {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const admin = await client.query(
        "SELECT 1 FROM platform_admin_users WHERE user_id=$1",
        [adminId],
      );
      if (!admin.rowCount) throw new NotFoundException("Business not found");
      const result = await client.query(
        "UPDATE businesses SET approval_status='APPROVED',approved_at=now(),approved_by_platform_admin_id=$2,updated_at=now() WHERE id=$1 AND approval_status='PENDING_APPROVAL' RETURNING id",
        [businessId, adminId],
      );
      if (!result.rowCount)
        throw new NotFoundException("Pending business not found");
      await client.query(
        "UPDATE branches SET trial_started_at=now(),trial_ends_at=now()+interval '14 days' WHERE business_id=$1 AND trial_started_at IS NULL",
        [businessId],
      );
      await this.audit.record(
        {
          actorUserId: adminId,
          businessId,
          branchId: null,
          action: "business.approved",
          resourceType: "business",
          resourceId: businessId,
        },
        client,
      );
      await client.query("COMMIT");
      return { businessId, approvalStatus: "APPROVED" };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async listPendingBusinesses(adminId: string) {
    const admin = await this.db.query(
      "SELECT 1 FROM platform_admin_users WHERE user_id=$1",
      [adminId],
    );
    if (!admin.rowCount) throw new NotFoundException("Not found");
    const result = await this.db.query(
      `SELECT b.id, b.name, b.created_at, u.display_name AS owner_name, u.email AS owner_email
       FROM businesses b
       JOIN staff_memberships m ON m.business_id=b.id AND m.role='OWNER' AND m.status='ACTIVE'
       JOIN staff_users u ON u.id=m.user_id
       WHERE b.approval_status='PENDING_APPROVAL'
       ORDER BY b.created_at ASC`,
    );
    return result.rows;
  }

  async invite(
    actor: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    input: { email: string; role: Exclude<StaffRole, "OWNER"> },
  ) {
    const token = randomBytes(32).toString("base64url");
    const client = await this.db.connect();
    const normalized = normalizeEmail(input.email);
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [`${businessId}:${branchId}:${normalized}`],
      );
      const permitted = await client.query(
        "SELECT 1 FROM staff_memberships WHERE user_id=$1 AND business_id=$2 AND status='ACTIVE' AND (role='OWNER' OR (role='MANAGER' AND branch_id=$3)) AND (role='OWNER' OR branch_id=$3)",
        [actor.userId, businessId, branchId],
      );
      if (!permitted.rowCount) throw new NotFoundException("Branch not found");
      const existing = await client.query(
        "SELECT 1 FROM staff_users WHERE email=$1",
        [normalized],
      );
      if (existing.rowCount) {
        const member = await client.query(
          "SELECT 1 FROM staff_memberships WHERE business_id=$1 AND branch_id=$2 AND user_id=(SELECT id FROM staff_users WHERE email=$3) AND status IN ('ACTIVE','SUSPENDED')",
          [businessId, branchId, normalized],
        );
        if (member.rowCount)
          throw new ConflictException(
            "Staff member already has access to this branch",
          );
      }
      await client.query(
        "UPDATE staff_invitations SET revoked_at=now() WHERE business_id=$1 AND branch_id=$2 AND email=$3 AND accepted_at IS NULL AND revoked_at IS NULL",
        [businessId, branchId, normalized],
      );
      const result = await client.query<{ id: string }>(
        "INSERT INTO staff_invitations (business_id,branch_id,email,role,token_hash,invited_by_user_id,expires_at) VALUES ($1,$2,$3,$4,$5,$6,now()+interval '7 days') RETURNING id",
        [
          businessId,
          branchId,
          normalized,
          input.role,
          tokenHash(token),
          actor.userId,
        ],
      );
      await this.audit.record(
        {
          actorUserId: actor.userId,
          businessId,
          branchId,
          action: "staff.invitation.created",
          resourceType: "staff_invitation",
          resourceId: result.rows[0]!.id,
          afterState: { email: normalized, role: input.role },
        },
        client,
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    try {
      const link = actionLink("/staff/activate", token);
      await this.email.send(
        normalized,
        "SmartQueue staff invitation",
        `Use this single-use link within 7 days to activate your account: ${link}`,
      );
      await this.db.query(
        "UPDATE staff_invitations SET sent_at=now() WHERE token_hash=$1",
        [tokenHash(token)],
      );
    } catch {
      await this.db.query(
        "UPDATE staff_invitations SET revoked_at=now() WHERE token_hash=$1 AND accepted_at IS NULL",
        [tokenHash(token)],
      );
      throw new BadRequestException("Invitation email could not be sent");
    }
    return { sent: true };
  }

  async activateInvitation(
    token: string,
    input: { displayName: string; password: string },
  ) {
    const client = await this.db.connect();
    const hash = tokenHash(token);
    try {
      await client.query("BEGIN");
      const found = await client.query<{
        id: string;
        business_id: string;
        branch_id: string;
        email: string;
        role: StaffRole;
      }>(
        "SELECT id,business_id,branch_id,email,role FROM staff_invitations WHERE token_hash=$1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now() FOR UPDATE",
        [hash],
      );
      const invitation = found.rows[0];
      if (!invitation)
        throw new BadRequestException("Invitation is invalid or expired");
      const users = await client.query<{ id: string }>(
        "SELECT id FROM staff_users WHERE email=$1 FOR UPDATE",
        [invitation.email],
      );
      let userId = users.rows[0]?.id;
      if (!userId) {
        userId = randomUUID();
        await client.query(
          "INSERT INTO staff_users (id,email,display_name,password_hash) VALUES ($1,$2,$3,$4)",
          [
            userId,
            invitation.email,
            input.displayName.trim(),
            await hashPassword(input.password),
          ],
        );
      }
      await client.query(
        "INSERT INTO staff_memberships (user_id,business_id,branch_id,role) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
        [userId, invitation.business_id, invitation.branch_id, invitation.role],
      );
      await client.query(
        "UPDATE staff_invitations SET accepted_at=now() WHERE id=$1",
        [invitation.id],
      );
      await this.audit.record(
        {
          actorUserId: userId,
          businessId: invitation.business_id,
          branchId: invitation.branch_id,
          action: "staff.invitation.accepted",
          resourceType: "staff_invitation",
          resourceId: invitation.id,
          afterState: { role: invitation.role },
        },
        client,
      );
      await client.query("COMMIT");
      return { activated: true };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async requestPasswordReset(emailInput: string) {
    const email = normalizeEmail(emailInput);
    const token = randomBytes(32).toString("base64url");
    const client = await this.db.connect();
    let userId: string | undefined;
    try {
      await client.query("BEGIN");
      const user = await client.query<{ id: string }>(
        "SELECT id FROM staff_users WHERE email=$1 AND is_active=true FOR UPDATE",
        [email],
      );
      userId = user.rows[0]?.id;
      if (!userId) {
        await client.query("COMMIT");
        return;
      }
      await client.query(
        "UPDATE password_reset_tokens SET revoked_at=now() WHERE user_id=$1 AND used_at IS NULL AND revoked_at IS NULL",
        [userId],
      );
      await client.query(
        "INSERT INTO password_reset_tokens (user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '30 minutes')",
        [userId, tokenHash(token)],
      );
      await this.audit.record(
        {
          actorUserId: userId,
          businessId: null,
          branchId: null,
          action: "staff.password.reset.requested",
          resourceType: "staff_user",
          resourceId: userId,
        },
        client,
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    if (!userId) return;
    try {
      const link = actionLink("/staff/reset-password", token);
      await this.email.send(
        email,
        "SmartQueue password reset",
        `Use this single-use link within 30 minutes to reset your password: ${link}`,
      );
    } catch {
      await this.db.query(
        "UPDATE password_reset_tokens SET revoked_at=now() WHERE token_hash=$1 AND used_at IS NULL",
        [tokenHash(token)],
      );
      /* Generic response prevents account enumeration. */
    }
  }

  async resetPassword(token: string, password: string) {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query<{ id: string; user_id: string }>(
        "SELECT id,user_id FROM password_reset_tokens WHERE token_hash=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at>now() FOR UPDATE",
        [tokenHash(token)],
      );
      const row = found.rows[0];
      if (!row)
        throw new BadRequestException("Reset link is invalid or expired");
      const hash = await hashPassword(password);
      await client.query(
        "UPDATE staff_users SET password_hash=$2,updated_at=now() WHERE id=$1",
        [row.user_id, hash],
      );
      await client.query(
        "UPDATE password_reset_tokens SET used_at=now() WHERE id=$1",
        [row.id],
      );
      await client.query(
        "UPDATE password_reset_tokens SET revoked_at=now() WHERE user_id=$1 AND id<>$2 AND used_at IS NULL AND revoked_at IS NULL",
        [row.user_id, row.id],
      );
      await client.query(
        "UPDATE staff_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",
        [row.user_id],
      );
      await this.audit.record(
        {
          actorUserId: row.user_id,
          businessId: null,
          branchId: null,
          action: "staff.password.reset",
          resourceType: "staff_user",
          resourceId: row.user_id,
        },
        client,
      );
      await client.query("COMMIT");
      return { reset: true };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
