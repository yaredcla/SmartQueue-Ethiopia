import { randomUUID } from "node:crypto";
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { Pool } from "pg";
import { DATABASE } from "../database/database.module";
import { QueueGateway, QueueOutboxEvent } from "./queue.gateway";

interface ClaimedEvent {
  id: string;
  business_id: string;
  branch_id: string;
  session_id: string;
  event_type: string;
  payload: Record<string, unknown>;
}

@Injectable()
export class QueueOutboxPublisher implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QueueOutboxPublisher.name);
  private readonly workerId = randomUUID();
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private activeRun: Promise<void> | undefined;

  constructor(
    @Inject(DATABASE) private readonly db: Pool,
    @Inject(QueueGateway) private readonly gateway: QueueGateway,
  ) {}

  onModuleInit(): void {
    void this.runOnce();
    this.timer = setInterval(() => void this.runOnce(), 1_000);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.activeRun;
  }

  private async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.activeRun = this.processBatch();
    try {
      await this.activeRun;
    } catch {
      this.logger.error("Queue outbox delivery run failed");
    } finally {
      this.activeRun = undefined;
      this.running = false;
    }
  }

  private async processBatch(): Promise<void> {
    const events = await this.claimBatch();
    for (const event of events) await this.publishOne(event);
  }

  private async claimBatch(): Promise<ClaimedEvent[]> {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const rows = await client.query<ClaimedEvent>(
        `SELECT id,business_id,branch_id,session_id,event_type,payload
         FROM queue_outbox_events
         WHERE published_at IS NULL
           AND (claimed_at IS NULL OR claimed_at < now()-interval '10 seconds')
         ORDER BY created_at,id LIMIT 50 FOR UPDATE SKIP LOCKED`,
      );
      if (rows.rowCount) {
        await client.query(
          `UPDATE queue_outbox_events SET claimed_at=now(),claim_owner=$1
           WHERE id=ANY($2::uuid[])`,
          [this.workerId, rows.rows.map((row) => row.id)],
        );
      }
      await client.query("COMMIT");
      return rows.rows;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async publishOne(row: ClaimedEvent): Promise<void> {
    try {
      const event: QueueOutboxEvent = {
        id: row.id,
        businessId: row.business_id,
        branchId: row.branch_id,
        sessionId: row.session_id,
        eventType: row.event_type,
        payload: row.payload,
      };
      await this.gateway.publish(event);
      await this.db.query(
        `UPDATE queue_outbox_events SET published_at=now(),claimed_at=NULL,
           claim_owner=NULL,attempts=attempts+1
         WHERE id=$1 AND claim_owner=$2 AND published_at IS NULL`,
        [row.id, this.workerId],
      );
    } catch {
      await this.db.query(
        `UPDATE queue_outbox_events SET claimed_at=NULL,claim_owner=NULL,
           attempts=attempts+1 WHERE id=$1 AND claim_owner=$2
           AND published_at IS NULL`,
        [row.id, this.workerId],
      );
      this.logger.warn("Queue outbox event delivery failed");
    }
  }
}
