import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { Pool } from "pg";
import { AuditService } from "../audit/audit.service";
import { DATABASE } from "../database/database.module";
import { verifyPassword } from "./password";
import { MembershipScope, StaffRole } from "./roles";

export interface AuthenticatedStaff {
  userId: string;
  email: string;
  displayName: string;
  memberships: MembershipScope[];
}

export interface SessionCredentials {
  sessionToken: string;
  csrfToken: string;
  expiresAt: Date;
  staff: AuthenticatedStaff;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(DATABASE) private readonly db: Pool,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async login(
    emailInput: string,
    password: string,
    userAgent?: string,
  ): Promise<SessionCredentials> {
    const email = emailInput.trim().toLowerCase();
    const result = await this.db.query<{
      id: string;
      email: string;
      display_name: string;
      password_hash: string;
      is_active: boolean;
    }>(
      "SELECT id, email, display_name, password_hash, is_active FROM staff_users WHERE email = $1",
      [email],
    );
    const user = result.rows[0];
    if (
      !user ||
      !user.is_active ||
      !(await verifyPassword(password, user.password_hash))
    ) {
      throw new UnauthorizedException("Invalid email or password");
    }

    const sessionToken = randomBytes(32).toString("base64url");
    const csrfToken = randomBytes(32).toString("base64url");
    const hours = Number(process.env.SESSION_TTL_HOURS ?? "12");
    if (!Number.isInteger(hours) || hours < 1 || hours > 24) {
      throw new Error("SESSION_TTL_HOURS must be between 1 and 24");
    }
    const transaction = await this.db.connect();
    let expiresAt: Date;
    try {
      await transaction.query("BEGIN");
      const session = await transaction.query<{ expires_at: Date }>(
        `INSERT INTO staff_sessions (user_id, session_token_hash, csrf_token_hash, expires_at, user_agent)
         VALUES ($1,$2,$3,now() + ($4::int * interval '1 hour'),$5)
         RETURNING expires_at`,
        [
          user.id,
          digest(sessionToken),
          digest(csrfToken),
          hours,
          userAgent?.slice(0, 512) ?? null,
        ],
      );
      expiresAt = session.rows[0]!.expires_at;
      await this.audit.record(
        {
          actorUserId: user.id,
          businessId: null,
          branchId: null,
          action: "staff.session.created",
          resourceType: "staff_session",
        },
        transaction,
      );
      await transaction.query("COMMIT");
    } catch (error) {
      await transaction.query("ROLLBACK");
      throw error;
    } finally {
      transaction.release();
    }
    return {
      sessionToken,
      csrfToken,
      expiresAt,
      staff: await this.staffView(user.id),
    };
  }

  async authenticate(sessionToken: string): Promise<{
    sessionId: string;
    staff: AuthenticatedStaff;
    csrfTokenHash: Buffer;
  }> {
    const result = await this.db.query<{
      session_id: string;
      csrf_token_hash: Buffer;
      user_id: string;
      email: string;
      display_name: string;
    }>(
      `SELECT s.id AS session_id, s.csrf_token_hash, u.id AS user_id, u.email, u.display_name
       FROM staff_sessions s JOIN staff_users u ON u.id = s.user_id
       WHERE s.session_token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.is_active = true`,
      [digest(sessionToken)],
    );
    const row = result.rows[0];
    if (!row) throw new UnauthorizedException("Authentication required");
    await this.db.query(
      `UPDATE staff_sessions SET last_seen_at = now() WHERE id = $1 AND last_seen_at < now() - interval '5 minutes'`,
      [row.session_id],
    );
    return {
      sessionId: row.session_id,
      csrfTokenHash: row.csrf_token_hash,
      staff: {
        userId: row.user_id,
        email: row.email,
        displayName: row.display_name,
        memberships: await this.memberships(row.user_id),
      },
    };
  }

  async logout(sessionId: string, userId: string): Promise<void> {
    const transaction = await this.db.connect();
    try {
      await transaction.query("BEGIN");
      await transaction.query(
        "UPDATE staff_sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL",
        [sessionId, userId],
      );
      await this.audit.record(
        {
          actorUserId: userId,
          businessId: null,
          branchId: null,
          action: "staff.session.revoked",
          resourceType: "staff_session",
          resourceId: sessionId,
        },
        transaction,
      );
      await transaction.query("COMMIT");
    } catch (error) {
      await transaction.query("ROLLBACK");
      throw error;
    } finally {
      transaction.release();
    }
  }

  async rotateSession(
    sessionId: string,
    userId: string,
    userAgent?: string,
  ): Promise<SessionCredentials> {
    const sessionToken = randomBytes(32).toString("base64url");
    const csrfToken = randomBytes(32).toString("base64url");
    const hours = Number(process.env.SESSION_TTL_HOURS ?? "12");
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT id FROM staff_sessions WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at > now() FOR UPDATE",
        [sessionId, userId],
      );
      if (!current.rowCount)
        throw new UnauthorizedException("Authentication required");
      await client.query(
        "UPDATE staff_sessions SET revoked_at=now() WHERE id=$1",
        [sessionId],
      );
      const result = await client.query<{ expires_at: Date }>(
        "INSERT INTO staff_sessions (user_id,session_token_hash,csrf_token_hash,expires_at,user_agent) VALUES ($1,$2,$3,now()+($4::int*interval '1 hour'),$5) RETURNING expires_at",
        [
          userId,
          digest(sessionToken),
          digest(csrfToken),
          hours,
          userAgent?.slice(0, 512) ?? null,
        ],
      );
      await this.audit.record(
        {
          actorUserId: userId,
          businessId: null,
          branchId: null,
          action: "staff.session.rotated",
          resourceType: "staff_session",
          resourceId: sessionId,
        },
        client,
      );
      await client.query("COMMIT");
      return {
        sessionToken,
        csrfToken,
        expiresAt: result.rows[0]!.expires_at,
        staff: await this.staffView(userId),
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async verifyCsrf(
    expectedHash: Buffer,
    token: string | undefined,
  ): Promise<boolean> {
    if (!token || token.length > 128) return false;
    const actualHash = digest(token);
    return (
      expectedHash.length === actualHash.length &&
      timingSafeEqual(actualHash, expectedHash)
    );
  }

  private async staffView(userId: string): Promise<AuthenticatedStaff> {
    const result = await this.db.query<{ email: string; display_name: string }>(
      "SELECT email, display_name FROM staff_users WHERE id = $1 AND is_active = true",
      [userId],
    );
    const user = result.rows[0];
    if (!user) throw new UnauthorizedException("Authentication required");
    return {
      userId,
      email: user.email,
      displayName: user.display_name,
      memberships: await this.memberships(userId),
    };
  }

  private async memberships(userId: string): Promise<MembershipScope[]> {
    const result = await this.db.query<{
      business_id: string;
      branch_id: string | null;
      branch_ids: string[];
      role: StaffRole;
      status: MembershipScope["status"];
    }>(
      `SELECT m.business_id, m.branch_id, m.role, m.status,
              COALESCE(array_agg(b.id) FILTER (WHERE b.id IS NOT NULL), ARRAY[]::uuid[]) AS branch_ids
       FROM staff_memberships m
       LEFT JOIN branches b ON b.business_id = m.business_id AND (m.branch_id IS NULL OR b.id = m.branch_id)
       WHERE m.user_id = $1
       GROUP BY m.business_id, m.branch_id, m.role, m.status
       ORDER BY m.business_id, m.branch_id NULLS FIRST`,
      [userId],
    );
    return result.rows.map((row) => ({
      businessId: row.business_id,
      branchId: row.branch_id,
      branchIds: row.branch_ids,
      role: row.role,
      status: row.status,
    }));
  }
}
