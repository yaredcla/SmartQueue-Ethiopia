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
import { AuthenticatedStaff } from "../identity/auth.service";
import { assertAccess } from "../identity/roles";
import { QueueService } from "../queue/queue.service";

@Injectable()
export class FeedbackService {
  constructor(
    @Inject(DATABASE) private readonly db: Pool,
    @Inject(QueueService) private readonly queue: QueueService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async submit(input: {
    accessToken: string;
    rating: number;
    comment?: string;
  }) {
    if (
      !Number.isInteger(input.rating) ||
      input.rating < 1 ||
      input.rating > 5 ||
      (input.comment !== undefined &&
        (typeof input.comment !== "string" || input.comment.length > 1000))
    )
      throw new BadRequestException(
        "Enter a rating from 1 to 5 and a comment of up to 1000 characters",
      );
    const id = await this.queue.getCustomerTicketId(input.accessToken);
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const ticket = await client.query<{
        business_id: string;
        branch_id: string;
        session_id: string;
        status: string;
      }>(
        `SELECT business_id,branch_id,session_id,status FROM queue_tickets WHERE id=$1
         AND (ticket_access_expires_at IS NULL OR ticket_access_expires_at>now()) FOR UPDATE`,
        [id],
      );
      if (!ticket.rowCount) throw new NotFoundException("Ticket not found");
      const row = ticket.rows[0]!;
      if (row.status !== "COMPLETED")
        throw new ConflictException("Feedback requires a completed ticket");
      const inserted = await client.query(
        `INSERT INTO ticket_feedback (business_id,branch_id,ticket_id,rating,comment)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (ticket_id) DO NOTHING RETURNING id`,
        [
          row.business_id,
          row.branch_id,
          id,
          input.rating,
          input.comment?.trim() || null,
        ],
      );
      if (!inserted.rowCount)
        throw new ConflictException("Feedback has already been submitted");
      await this.audit.record(
        {
          actorUserId: null,
          businessId: row.business_id,
          branchId: row.branch_id,
          action: "CUSTOMER_FEEDBACK_SUBMITTED",
          resourceType: "ticket_feedback",
          resourceId: inserted.rows[0].id as string,
        },
        client,
      );
      await client.query(
        `INSERT INTO queue_outbox_events (business_id,branch_id,session_id,event_type,payload)
         VALUES ($1,$2,$3,'FEEDBACK_SUBMITTED','{}'::jsonb)`,
        [row.business_id, row.branch_id, row.session_id],
      );
      await client.query("COMMIT");
      return { submitted: true };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async list(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    offset: number,
  ) {
    assertAccess(staff, businessId, branchId, "reports:read");
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647)
      throw new BadRequestException("Invalid offset");
    const result = await this.db.query<{
      id: string;
      rating: number | null;
      comment: string | null;
      created_at: Date;
    }>(
      `SELECT id,rating,comment,created_at FROM ticket_feedback
       WHERE business_id=$1 AND branch_id=$2 ORDER BY created_at DESC,id DESC LIMIT 100 OFFSET $3`,
      [businessId, branchId, offset],
    );
    return {
      items: result.rows,
      nextOffset: result.rows.length === 100 ? offset + 100 : null,
    };
  }
}
