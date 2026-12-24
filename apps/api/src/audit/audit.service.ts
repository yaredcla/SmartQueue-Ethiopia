import { Inject, Injectable } from "@nestjs/common";
import { Pool, PoolClient } from "pg";
import { DATABASE } from "../database/database.module";

export interface AuditEntry {
  actorUserId: string | null;
  businessId: string | null;
  branchId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string;
  reason?: string;
  beforeState?: Record<string, unknown>;
  afterState?: Record<string, unknown>;
  requestId?: string;
}

@Injectable()
export class AuditService {
  constructor(@Inject(DATABASE) private readonly db: Pool) {}

  async record(entry: AuditEntry, transaction?: PoolClient): Promise<void> {
    const sql = `INSERT INTO audit_logs
       (actor_user_id, business_id, branch_id, action, resource_type, resource_id, reason, before_state, after_state, request_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`;
    const values = [
      entry.actorUserId,
      entry.businessId,
      entry.branchId,
      entry.action,
      entry.resourceType,
      entry.resourceId ?? null,
      entry.reason ?? null,
      entry.beforeState ?? null,
      entry.afterState ?? null,
      entry.requestId ?? null,
    ];
    if (transaction) await transaction.query(sql, values);
    else await this.db.query(sql, values);
  }
}
