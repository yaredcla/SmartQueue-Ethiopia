import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { Pool, PoolClient } from "pg";
import { AuditService } from "../audit/audit.service";
import { DATABASE } from "../database/database.module";
import { AuthenticatedStaff } from "../identity/auth.service";
import { assertAccess, Capability } from "../identity/roles";
import { estimateSharedWait, EstimateTicket } from "./queue-wait-estimate";

type SessionStatus = "OPEN" | "PAUSED" | "CLOSED";
type TicketStatus =
  "WAITING" | "CALLED" | "IN_SERVICE" | "COMPLETED" | "CANCELLED";

// Three completed observations are the initial engineering threshold.
// Durations are scoped to the branch and service and rounded up to minutes.
const historicalDurations = `
  SELECT service_id, CEIL(avg(EXTRACT(EPOCH FROM
    (service_completed_at-service_started_at))/60))::integer AS minutes
  FROM queue_tickets
  WHERE business_id=$1 AND branch_id=$2 AND status='COMPLETED'
    AND service_completed_at >= now()-interval '30 days'
    AND service_completed_at <= now()
    AND service_completed_at > service_started_at
  GROUP BY service_id HAVING count(*) >= 3`;

@Injectable()
export class QueueService {
  constructor(
    @Inject(DATABASE) private readonly db: Pool,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async openSession(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
  ) {
    this.authorize(staff, businessId, branchId, "queue:manage");
    return this.transaction(async (client) => {
      await this.lockBranch(client, businessId, branchId);
      const existing = await client.query(
        `SELECT id FROM queue_sessions
         WHERE business_id=$1 AND branch_id=$2 AND status IN ('OPEN','PAUSED') FOR UPDATE`,
        [businessId, branchId],
      );
      if (existing.rowCount)
        throw new ConflictException("Queue session already open");

      const schedule = await this.getBranchSchedule(
        client,
        businessId,
        branchId,
        new Date(),
      );

      const result = await client.query<{ id: string }>(
        `INSERT INTO queue_sessions (business_id, branch_id, operating_date, scheduled_close_at)
         VALUES ($1,$2,$3,CASE WHEN $4::time IS NULL THEN NULL
           ELSE ($3::date + $4::time) AT TIME ZONE $5 END)
         RETURNING id`,
        [
          businessId,
          branchId,
          schedule.operatingDate,
          schedule.closeTime,
          schedule.timezone,
        ],
      );
      const sessionId = result.rows[0]!.id;
      await client.query(
        `INSERT INTO queue_lanes (business_id, branch_id, session_id, lane_type)
         VALUES ($1,$2,$3,'SHARED')`,
        [businessId, branchId, sessionId],
      );
      await client.query(
        `INSERT INTO queue_lanes (business_id, branch_id, session_id, lane_type, barber_id)
         SELECT business_id, branch_id, $3, 'DEDICATED', id
         FROM branch_barbers WHERE business_id=$1 AND branch_id=$2`,
        [businessId, branchId, sessionId],
      );
      await this.audit.record(
        {
          actorUserId: staff.userId,
          businessId,
          branchId,
          action: "QUEUE_SESSION_OPENED",
          resourceType: "queue_session",
          resourceId: sessionId,
        },
        client,
      );
      await this.enqueueEvent(
        client,
        businessId,
        branchId,
        sessionId,
        "SESSION_OPENED",
        {},
      );
      return { sessionId, status: "OPEN" as const };
    });
  }

  async pauseSession(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
  ) {
    this.authorize(staff, businessId, branchId, "queue:manage");
    return this.changeSessionStatus(
      staff,
      businessId,
      branchId,
      "OPEN",
      "PAUSED",
    );
  }

  async resumeSession(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
  ) {
    this.authorize(staff, businessId, branchId, "queue:manage");
    return this.changeSessionStatus(
      staff,
      businessId,
      branchId,
      "PAUSED",
      "OPEN",
    );
  }

  async closeSession(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    reason: string,
  ) {
    this.authorize(staff, businessId, branchId, "queue:manage");
    const normalizedReason = reason.trim();
    if (!normalizedReason || normalizedReason.length > 500)
      throw new BadRequestException("A close reason is required");
    return this.transaction(async (client) => {
      const session = await this.lockActiveSession(
        client,
        businessId,
        branchId,
      );
      const inService = await client.query<{ id: string }>(
        `SELECT id FROM queue_tickets WHERE business_id=$1 AND branch_id=$2
         AND session_id=$3 AND status='IN_SERVICE' ORDER BY id`,
        [businessId, branchId, session.id],
      );
      const cancelled = await client.query<{ id: string }>(
        `UPDATE queue_tickets SET status='CANCELLED', cancelled_at=now(),
           ticket_access_expires_at=now()+interval '24 hours'
         WHERE business_id=$1 AND branch_id=$2 AND session_id=$3
           AND status IN ('WAITING','CALLED') RETURNING id`,
        [businessId, branchId, session.id],
      );
      await client.query(
        `UPDATE queue_sessions SET status='CLOSED', closed_at=now(), close_reason=$4
         WHERE business_id=$1 AND branch_id=$2 AND id=$3`,
        [businessId, branchId, session.id, normalizedReason],
      );
      for (const ticket of cancelled.rows) {
        await this.audit.record(
          {
            actorUserId: staff.userId,
            businessId,
            branchId,
            action: "QUEUE_TICKET_CANCELLED_ON_SESSION_CLOSE",
            resourceType: "queue_ticket",
            resourceId: ticket.id,
            reason: normalizedReason,
            afterState: { status: "CANCELLED" },
          },
          client,
        );
      }
      await this.audit.record(
        {
          actorUserId: staff.userId,
          businessId,
          branchId,
          action: "QUEUE_SESSION_CLOSED_EARLY",
          resourceType: "queue_session",
          resourceId: session.id,
          reason: normalizedReason,
          afterState: {
            status: "CLOSED",
            cancelledTicketCount: cancelled.rowCount,
          },
        },
        client,
      );
      await this.enqueueEvent(
        client,
        businessId,
        branchId,
        session.id,
        "SESSION_CLOSED",
        {
          cancelledTicketIds: cancelled.rows.map((ticket) => ticket.id),
          affectedTicketIds: [
            ...cancelled.rows.map((ticket) => ticket.id),
            ...inService.rows.map((ticket) => ticket.id),
          ],
        },
      );
      return {
        sessionId: session.id,
        status: "CLOSED" as const,
        cancelled: cancelled.rowCount,
      };
    });
  }

  async runScheduledLifecycle(now = new Date()) {
    const closed = await this.closeDueSessions(now);
    const branches = await this.db.query<{
      business_id: string;
      branch_id: string;
    }>("SELECT business_id,id AS branch_id FROM branches WHERE is_active=true");
    let opened = 0;
    for (const branch of branches.rows) {
      const didOpen = await this.openScheduledSession(
        branch.business_id,
        branch.branch_id,
        now,
      );
      if (didOpen) opened++;
    }
    return { opened, closed };
  }

  async closeScheduledSessions(now = new Date()) {
    return this.closeDueSessions(now);
  }

  private async openScheduledSession(
    businessId: string,
    branchId: string,
    now: Date,
  ): Promise<boolean> {
    return this.transaction(async (client) => {
      await this.lockBranch(client, businessId, branchId);
      const schedule = await this.getBranchSchedule(
        client,
        businessId,
        branchId,
        now,
      );
      if (
        schedule.closed ||
        !schedule.openTime ||
        !schedule.closeTime ||
        schedule.localTime < schedule.openTime ||
        schedule.localTime >= schedule.closeTime
      )
        return false;
      const exists = await client.query(
        `SELECT 1 FROM queue_sessions WHERE business_id=$1 AND branch_id=$2
         AND operating_date=$3 FOR UPDATE`,
        [businessId, branchId, schedule.operatingDate],
      );
      if (exists.rowCount) return false;
      const active = await client.query(
        `SELECT 1 FROM queue_sessions WHERE business_id=$1 AND branch_id=$2
         AND status IN ('OPEN','PAUSED') FOR UPDATE`,
        [businessId, branchId],
      );
      if (active.rowCount) return false;
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO queue_sessions (business_id,branch_id,operating_date,scheduled_close_at)
         VALUES ($1,$2,$3,($3::date + $4::time) AT TIME ZONE $5) RETURNING id`,
        [
          businessId,
          branchId,
          schedule.operatingDate,
          schedule.closeTime,
          schedule.timezone,
        ],
      );
      const sessionId = inserted.rows[0]!.id;
      await this.createSessionLanes(client, businessId, branchId, sessionId);
      await this.audit.record(
        {
          actorUserId: null,
          businessId,
          branchId,
          action: "QUEUE_SESSION_AUTO_OPENED",
          resourceType: "queue_session",
          resourceId: sessionId,
        },
        client,
      );
      await this.enqueueEvent(
        client,
        businessId,
        branchId,
        sessionId,
        "SESSION_OPENED",
        { scheduled: true },
      );
      return true;
    });
  }

  private async closeDueSessions(now: Date): Promise<number> {
    const due = await this.db.query<{
      business_id: string;
      branch_id: string;
      session_id: string;
    }>(
      `SELECT business_id,branch_id,id AS session_id FROM queue_sessions
       WHERE status IN ('OPEN','PAUSED') AND scheduled_close_at <= $1
       ORDER BY scheduled_close_at,id`,
      [now],
    );
    let closed = 0;
    for (const candidate of due.rows) {
      const didClose = await this.transaction(async (client) => {
        const session = await client.query<{
          id: string;
          status: SessionStatus;
        }>(
          `SELECT id,status FROM queue_sessions WHERE business_id=$1 AND branch_id=$2
           AND id=$3 AND scheduled_close_at <= $4 FOR UPDATE`,
          [
            candidate.business_id,
            candidate.branch_id,
            candidate.session_id,
            now,
          ],
        );
        if (!session.rowCount || session.rows[0]!.status === "CLOSED")
          return false;
        const cancelled = await client.query<{ id: string }>(
          `UPDATE queue_tickets SET status='CANCELLED',cancelled_at=now(),
             ticket_access_expires_at=now()+interval '24 hours'
           WHERE business_id=$1 AND branch_id=$2 AND session_id=$3
             AND status IN ('WAITING','CALLED') RETURNING id`,
          [candidate.business_id, candidate.branch_id, candidate.session_id],
        );
        await client.query(
          `UPDATE queue_sessions SET status='CLOSED',closed_at=now(),
             close_reason='Scheduled closing'
           WHERE business_id=$1 AND branch_id=$2 AND id=$3`,
          [candidate.business_id, candidate.branch_id, candidate.session_id],
        );
        for (const ticket of cancelled.rows) {
          await this.audit.record(
            {
              actorUserId: null,
              businessId: candidate.business_id,
              branchId: candidate.branch_id,
              action: "QUEUE_TICKET_CANCELLED_ON_SESSION_CLOSE",
              resourceType: "queue_ticket",
              resourceId: ticket.id,
              reason: "Scheduled branch closing",
              afterState: { status: "CANCELLED" },
            },
            client,
          );
        }
        await this.audit.record(
          {
            actorUserId: null,
            businessId: candidate.business_id,
            branchId: candidate.branch_id,
            action: "QUEUE_SESSION_CLOSED_ON_SCHEDULE",
            resourceType: "queue_session",
            resourceId: candidate.session_id,
            afterState: {
              status: "CLOSED",
              cancelledTicketCount: cancelled.rowCount,
            },
          },
          client,
        );
        await this.enqueueEvent(
          client,
          candidate.business_id,
          candidate.branch_id,
          candidate.session_id,
          "SESSION_CLOSED",
          {
            affectedTicketIds: cancelled.rows.map((ticket) => ticket.id),
          },
        );
        return true;
      });
      if (didClose) closed++;
    }
    return closed;
  }

  async joinQueue(input: {
    branchId: string;
    customerName: string;
    phone: string;
    serviceId: string;
    preferredBarberId?: string;
    idempotencyKey: string;
  }) {
    const customerName = input.customerName.trim();
    const phone = normalizeEthiopianPhone(input.phone);
    if (!customerName || customerName.length > 160)
      throw new BadRequestException("Invalid customer name");
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(input.idempotencyKey))
      throw new BadRequestException("Invalid idempotency key");
    const tokenSecret = process.env.QUEUE_TICKET_TOKEN_SECRET;
    if (!tokenSecret || Buffer.byteLength(tokenSecret, "utf8") < 32)
      throw new Error(
        "QUEUE_TICKET_TOKEN_SECRET must contain at least 32 bytes",
      );

    return this.transaction(async (client) => {
      const branch = await client.query<{
        business_id: string;
        allow_preferred_barber: boolean;
      }>(
        `SELECT business_id,allow_preferred_barber FROM branches WHERE id=$1 AND is_active=true`,
        [input.branchId],
      );
      if (!branch.rowCount)
        throw new NotFoundException({
          code: "BRANCH_UNAVAILABLE",
          message: "Branch is unavailable",
        });
      const businessId = branch.rows[0]!.business_id;
      const session = await this.lockActiveSession(
        client,
        businessId,
        input.branchId,
      ).catch((error: unknown) => {
        if (error instanceof ConflictException)
          throw new ConflictException({
            code: "QUEUE_CLOSED",
            message: "The queue is closed",
          });
        throw error;
      });
      if (session.status !== "OPEN")
        throw new ConflictException({
          code: "QUEUE_PAUSED",
          message: "Queue is paused",
        });
      if (session.closeDue)
        throw new ConflictException({
          code: "QUEUE_CLOSED",
          message: "The queue is closed",
        });

      const prior = await client.query<{
        id: string;
        ticket_number: number;
        status: TicketStatus;
        assigned_barber_id: string | null;
        ticket_access_token_hash: Buffer;
        ticket_access_token_ciphertext: Buffer | null;
      }>(
        `SELECT id, ticket_number, status, assigned_barber_id, ticket_access_token_hash,
                ticket_access_token_ciphertext FROM queue_tickets
         WHERE business_id=$1 AND branch_id=$2 AND session_id=$3 AND idempotency_key=$4`,
        [businessId, input.branchId, session.id, input.idempotencyKey],
      );
      if (prior.rowCount) {
        if (!prior.rows[0]!.ticket_access_token_ciphertext)
          throw new ConflictException("Unable to register this ticket");
        const capability = this.decryptTicketCapability(
          tokenSecret,
          prior.rows[0]!.ticket_access_token_ciphertext,
          businessId,
          input.branchId,
          prior.rows[0]!.id,
        );
        if (
          !createHash("sha256")
            .update(capability)
            .digest()
            .equals(prior.rows[0]!.ticket_access_token_hash)
        )
          throw new ConflictException("Unable to register this ticket");
        return {
          ticketId: prior.rows[0]!.id,
          ticketNumber: prior.rows[0]!.ticket_number,
          status: prior.rows[0]!.status,
          assignedBarberId: prior.rows[0]!.assigned_barber_id,
          accessToken: capability,
        };
      }

      // All queue mutations hold the session lock, so concurrent joins cannot
      // both observe the same remaining capacity.
      const capacity = await client.query<{
        capacity: number;
        waiting: number;
      }>(
        `SELECT branch.queue_capacity AS capacity,
          (SELECT count(*)::integer FROM queue_tickets ticket
           WHERE ticket.business_id=branch.business_id AND ticket.branch_id=branch.id
             AND ticket.session_id=$3 AND ticket.status='WAITING') AS waiting
         FROM branches branch WHERE branch.business_id=$1 AND branch.id=$2`,
        [businessId, input.branchId, session.id],
      );
      if (capacity.rows[0]!.waiting >= capacity.rows[0]!.capacity)
        throw new ConflictException({
          code: "QUEUE_FULL",
          message: "Queue capacity reached",
        });

      const service = await client.query<{
        name: string;
        duration_minutes: number;
      }>(
        `SELECT name, duration_minutes FROM branch_services
         WHERE business_id=$1 AND branch_id=$2 AND id=$3 AND is_active=true`,
        [businessId, input.branchId, input.serviceId],
      );
      if (!service.rowCount)
        throw new BadRequestException("Service is unavailable");

      let laneId: string;
      if (input.preferredBarberId) {
        if (!branch.rows[0]!.allow_preferred_barber)
          throw new BadRequestException({
            code: "PREFERRED_BARBER_DISABLED",
            message: "Barber selection is unavailable",
          });
        const eligibility = await client.query<{ id: string }>(
          `SELECT lane.id FROM queue_lanes lane
           JOIN barber_service_eligibility eligible
             ON eligible.business_id=lane.business_id AND eligible.branch_id=lane.branch_id
            AND eligible.barber_id=lane.barber_id AND eligible.service_id=$4
           WHERE lane.business_id=$1 AND lane.branch_id=$2 AND lane.session_id=$3
             AND lane.lane_type='DEDICATED' AND lane.barber_id=$5`,
          [
            businessId,
            input.branchId,
            session.id,
            input.serviceId,
            input.preferredBarberId,
          ],
        );
        if (!eligibility.rowCount)
          throw new BadRequestException(
            "Barber is not eligible for this service",
          );
        laneId = eligibility.rows[0]!.id;
      } else {
        const lane = await client.query<{ id: string }>(
          `SELECT id FROM queue_lanes WHERE business_id=$1 AND branch_id=$2
           AND session_id=$3 AND lane_type='SHARED'`,
          [businessId, input.branchId, session.id],
        );
        if (!lane.rowCount)
          throw new ConflictException("Queue is not configured");
        laneId = lane.rows[0]!.id;
      }

      const number = await client.query<{ next_ticket_number: number }>(
        `UPDATE queue_sessions SET next_ticket_number=next_ticket_number+1
         WHERE business_id=$1 AND branch_id=$2 AND id=$3
         RETURNING next_ticket_number-1 AS next_ticket_number`,
        [businessId, input.branchId, session.id],
      );
      const order = await client.query<{ next_order: string }>(
        `SELECT COALESCE(max(queue_order),0)+1 AS next_order FROM queue_tickets
         WHERE business_id=$1 AND branch_id=$2 AND session_id=$3 AND lane_id=$4`,
        [businessId, input.branchId, session.id, laneId],
      );
      const accessToken = randomBytes(32).toString("base64url");
      const ticketId = randomUUID();
      const accessTokenCiphertext = this.encryptTicketCapability(
        tokenSecret,
        accessToken,
        businessId,
        input.branchId,
        ticketId,
      );
      let created;
      try {
        created = await client.query<{ id: string }>(
          `INSERT INTO queue_tickets
           (business_id, branch_id, session_id, lane_id, ticket_number, queue_order,
            customer_name, phone_e164, service_id, service_name_snapshot,
            service_duration_minutes_snapshot, preferred_barber_id, join_source,
            ticket_access_token_hash, ticket_access_token_ciphertext, idempotency_key, id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'CUSTOMER',$13,$14,$15,$16)
         RETURNING id`,
          [
            businessId,
            input.branchId,
            session.id,
            laneId,
            number.rows[0]!.next_ticket_number,
            order.rows[0]!.next_order,
            customerName,
            phone,
            input.serviceId,
            service.rows[0]!.name,
            service.rows[0]!.duration_minutes,
            input.preferredBarberId ?? null,
            createHash("sha256").update(accessToken).digest(),
            accessTokenCiphertext,
            input.idempotencyKey,
            ticketId,
          ],
        );
      } catch (error) {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "23505"
        ) {
          if (
            "constraint" in error &&
            error.constraint === "queue_tickets_one_active_phone_per_branch"
          )
            throw new ConflictException({
              code: "DUPLICATE_ACTIVE_REGISTRATION",
              message:
                "An active registration already exists for this phone at this branch",
            });
          throw new ConflictException("Unable to register this ticket");
        }
        throw error;
      }
      await this.audit.record(
        {
          actorUserId: null,
          businessId,
          branchId: input.branchId,
          action: "QUEUE_TICKET_JOINED",
          resourceType: "queue_ticket",
          resourceId: created.rows[0]!.id,
          afterState: { status: "WAITING", joinSource: "CUSTOMER" },
        },
        client,
      );
      await this.enqueueEvent(
        client,
        businessId,
        input.branchId,
        session.id,
        "TICKET_JOINED",
        {
          ticketId: created.rows[0]!.id,
        },
      );
      await this.dispatchAvailable(
        client,
        businessId,
        input.branchId,
        session.id,
      );
      const dispatched = await client.query<{
        status: TicketStatus;
        assigned_barber_id: string | null;
      }>(
        `SELECT status, assigned_barber_id FROM queue_tickets
         WHERE business_id=$1 AND branch_id=$2 AND id=$3`,
        [businessId, input.branchId, created.rows[0]!.id],
      );
      return {
        ticketId: created.rows[0]!.id,
        ticketNumber: number.rows[0]!.next_ticket_number,
        status: dispatched.rows[0]!.status,
        assignedBarberId: dispatched.rows[0]!.assigned_barber_id,
        accessToken,
      };
    });
  }

  async callTicket(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    ticketId: string,
  ) {
    this.authorize(staff, businessId, branchId, "queue:manage");
    return this.transaction(async (client) => {
      const { session, ticket } = await this.lockTicket(
        client,
        businessId,
        branchId,
        ticketId,
      );
      if (session.status !== "OPEN")
        throw new ConflictException("Queue is not accepting transitions");
      if (ticket.status !== "WAITING" || !ticket.assigned_barber_id)
        throw new ConflictException("Ticket has not been assigned to a barber");
      const barber = await client.query<{
        is_available: boolean;
        on_break: boolean;
      }>(
        `SELECT is_available,on_break FROM branch_barbers
         WHERE business_id=$1 AND branch_id=$2 AND id=$3 FOR UPDATE`,
        [businessId, branchId, ticket.assigned_barber_id],
      );
      if (
        !barber.rowCount ||
        !barber.rows[0]!.is_available ||
        barber.rows[0]!.on_break
      )
        throw new ConflictException("Assigned barber is unavailable");
      const grace = await client.query<{
        missed_turn_grace_period_minutes: number;
      }>(
        "SELECT missed_turn_grace_period_minutes FROM branches WHERE business_id=$1 AND id=$2",
        [businessId, branchId],
      );
      const seconds =
        Number(grace.rows[0]!.missed_turn_grace_period_minutes) * 60;
      await client.query(
        `UPDATE queue_tickets SET status='CALLED', called_at=now(),
           missed_grace_seconds_remaining=$4,
           missed_grace_seconds_snapshot=$4,
           missed_grace_started_at=now()
         WHERE business_id=$1 AND branch_id=$2 AND id=$3`,
        [businessId, branchId, ticketId, seconds],
      );
      await this.recordTicketEvent(
        client,
        staff,
        businessId,
        branchId,
        session.id,
        ticketId,
        "TICKET_CALLED",
        ticket.status,
        "CALLED",
      );
      return {
        ticketId,
        status: "CALLED" as const,
        gracePeriodSeconds: seconds,
      };
    });
  }

  async startService(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    ticketId: string,
    barberId: string,
  ) {
    this.authorize(staff, businessId, branchId, "service:start");
    return this.transaction(async (client) => {
      const { session, ticket } = await this.lockTicket(
        client,
        businessId,
        branchId,
        ticketId,
      );
      if (session.status !== "OPEN")
        throw new ConflictException("Queue is not accepting transitions");
      if (ticket.status !== "CALLED")
        throw new ConflictException("Ticket cannot start service");
      if (ticket.assigned_barber_id !== barberId)
        throw new ConflictException("Ticket is assigned to another barber");
      await this.assertBarberOwnsIdentity(
        client,
        staff,
        businessId,
        branchId,
        barberId,
      );
      const eligible = await client.query(
        `SELECT 1 FROM barber_service_eligibility eligibility
         JOIN branch_barbers barber ON barber.business_id=eligibility.business_id
           AND barber.branch_id=eligibility.branch_id AND barber.id=eligibility.barber_id
         WHERE eligibility.business_id=$1 AND eligibility.branch_id=$2
           AND eligibility.barber_id=$3 AND eligibility.service_id=$4
           AND barber.is_available AND NOT barber.on_break FOR UPDATE OF barber`,
        [businessId, branchId, barberId, ticket.service_id],
      );
      if (!eligible.rowCount)
        throw new BadRequestException(
          "Barber is not eligible for this service",
        );
      await client.query(
        `UPDATE queue_tickets SET status='IN_SERVICE', service_started_at=now(), assigned_barber_id=$4
         WHERE business_id=$1 AND branch_id=$2 AND id=$3`,
        [businessId, branchId, ticketId, barberId],
      );
      await client.query(
        `UPDATE branch_barbers SET is_available=false, updated_at=now()
         WHERE business_id=$1 AND branch_id=$2 AND id=$3`,
        [businessId, branchId, barberId],
      );
      await this.recordTicketEvent(
        client,
        staff,
        businessId,
        branchId,
        session.id,
        ticketId,
        "TICKET_SERVICE_STARTED",
        ticket.status,
        "IN_SERVICE",
      );
      return { ticketId, status: "IN_SERVICE" as const };
    });
  }

  async completeService(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    ticketId: string,
  ) {
    this.authorize(staff, businessId, branchId, "service:complete");
    return this.transaction(async (client) => {
      const { session, ticket } = await this.lockTicket(
        client,
        businessId,
        branchId,
        ticketId,
      );
      if (ticket.status !== "IN_SERVICE")
        throw new ConflictException("Ticket is not in service");
      await this.assertBarberOwnsIdentity(
        client,
        staff,
        businessId,
        branchId,
        ticket.assigned_barber_id,
      );
      await client.query(
        `UPDATE queue_tickets SET status='COMPLETED', service_completed_at=now(),
           ticket_access_expires_at=now()+interval '24 hours'
         WHERE business_id=$1 AND branch_id=$2 AND id=$3`,
        [businessId, branchId, ticketId],
      );
      await client.query(
        `UPDATE branch_barbers SET is_available=NOT on_break,
           available_since=CASE WHEN on_break THEN available_since ELSE now() END,
           updated_at=now()
         WHERE business_id=$1 AND branch_id=$2 AND id=$3`,
        [businessId, branchId, ticket.assigned_barber_id],
      );
      await this.recordTicketEvent(
        client,
        staff,
        businessId,
        branchId,
        session.id,
        ticketId,
        "TICKET_SERVICE_COMPLETED",
        ticket.status,
        "COMPLETED",
      );
      if (session.status === "OPEN")
        await this.dispatchAvailable(client, businessId, branchId, session.id);
      return {
        ticketId,
        status: "COMPLETED" as const,
        sessionStatus: session.status,
      };
    });
  }

  async cancelTicket(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    ticketId: string,
    reason: string,
  ) {
    this.authorize(staff, businessId, branchId, "queue:manage");
    const why = reason.trim();
    if (!why || why.length > 500)
      throw new BadRequestException("A cancellation reason is required");
    return this.transaction(async (client) => {
      const { session, ticket } = await this.lockTicket(
        client,
        businessId,
        branchId,
        ticketId,
      );
      if (session.status !== "OPEN")
        throw new ConflictException("Queue is not accepting transitions");
      if (
        !(["WAITING", "CALLED", "IN_SERVICE"] as TicketStatus[]).includes(
          ticket.status,
        )
      )
        throw new ConflictException("Ticket cannot be cancelled");
      await client.query(
        `UPDATE queue_tickets SET status='CANCELLED', cancelled_at=now(),
           ticket_access_expires_at=now()+interval '24 hours'
         WHERE business_id=$1 AND branch_id=$2 AND id=$3`,
        [businessId, branchId, ticketId],
      );
      if (ticket.assigned_barber_id) {
        await client.query(
          `UPDATE branch_barbers SET is_available=true, available_since=now(), updated_at=now()
           WHERE business_id=$1 AND branch_id=$2 AND id=$3 AND NOT on_break`,
          [businessId, branchId, ticket.assigned_barber_id],
        );
      }
      await this.audit.record(
        {
          actorUserId: staff.userId,
          businessId,
          branchId,
          action: "QUEUE_TICKET_CANCELLED",
          resourceType: "queue_ticket",
          resourceId: ticketId,
          reason: why,
          beforeState: { status: ticket.status },
          afterState: { status: "CANCELLED" },
        },
        client,
      );
      await this.enqueueEvent(
        client,
        businessId,
        branchId,
        session.id,
        "TICKET_CANCELLED",
        { ticketId },
      );
      if (session.status === "OPEN")
        await this.dispatchAvailable(client, businessId, branchId, session.id);
      return { ticketId, status: "CANCELLED" as const };
    });
  }

  async getCustomerTicket(accessToken: string) {
    const hash = this.hashCustomerToken(accessToken);
    const found = await this.db.query<{
      id: string;
      business_id: string;
      branch_id: string;
      session_id: string;
      lane_id: string;
      lane_type: "SHARED" | "DEDICATED";
      service_id: string;
      ticket_number: number;
      queue_order: string;
      status: TicketStatus;
      preferred_barber_id: string | null;
      assigned_barber_id: string | null;
      wait_buffer_minutes: number;
      feedback_submitted: boolean;
    }>(
      `SELECT ticket.id,ticket.business_id,ticket.branch_id,ticket.session_id,ticket.lane_id,
              lane.lane_type,ticket.service_id,ticket.ticket_number,ticket.queue_order,
              ticket.status,ticket.preferred_barber_id,ticket.assigned_barber_id,
              branch.wait_buffer_minutes,
              EXISTS(SELECT 1 FROM ticket_feedback feedback WHERE feedback.ticket_id=ticket.id) AS feedback_submitted
       FROM queue_tickets ticket JOIN branches branch
         ON branch.business_id=ticket.business_id AND branch.id=ticket.branch_id
       JOIN queue_lanes lane ON lane.business_id=ticket.business_id
         AND lane.branch_id=ticket.branch_id AND lane.session_id=ticket.session_id
         AND lane.id=ticket.lane_id
       WHERE ticket.ticket_access_token_hash=$1
         AND (ticket.ticket_access_expires_at IS NULL OR ticket.ticket_access_expires_at>now())`,
      [hash],
    );
    if (!found.rowCount) throw new NotFoundException("Ticket not found");
    const ticket = found.rows[0]!;
    const ahead = await this.db.query<{ people_ahead: number }>(
      `SELECT count(*)::integer AS people_ahead FROM queue_tickets
       WHERE business_id=$1 AND branch_id=$2 AND session_id=$3 AND lane_id=$4
         AND queue_order<$5 AND status IN ('WAITING','CALLED','IN_SERVICE')`,
      [
        ticket.business_id,
        ticket.branch_id,
        ticket.session_id,
        ticket.lane_id,
        ticket.queue_order,
      ],
    );
    const peopleAhead =
      ticket.status === "WAITING" ? ahead.rows[0]!.people_ahead : 0;
    const estimate =
      ticket.status === "WAITING"
        ? await this.estimateWaitRange(ticket)
        : ticket.status === "CALLED" || ticket.status === "IN_SERVICE"
          ? { minimum: 0, maximum: 0 }
          : null;
    return {
      ticketNumber: ticket.ticket_number,
      status: ticket.status,
      position: ticket.status === "WAITING" ? peopleAhead + 1 : null,
      peopleAhead,
      estimatedWaitRangeMinutes: estimate,
      ...(ticket.status === "COMPLETED"
        ? { feedbackSubmitted: ticket.feedback_submitted }
        : {}),
    };
  }

  private async estimateWaitRange(ticket: {
    business_id: string;
    branch_id: string;
    session_id: string;
    lane_id: string;
    lane_type: "SHARED" | "DEDICATED";
    service_id: string;
    id: string;
    queue_order: string;
    preferred_barber_id: string | null;
    assigned_barber_id: string | null;
    wait_buffer_minutes: number;
  }): Promise<{ minimum: number; maximum: number } | null> {
    if (ticket.lane_type === "SHARED") {
      return this.estimateSharedWaitRange(ticket);
    }
    const workloads = await this.db.query<{ minutes: number }>(
      `WITH history AS (${historicalDurations})
       SELECT COALESCE(sum(CASE
         WHEN current.status='IN_SERVICE' THEN GREATEST(
           COALESCE(history.minutes,current.service_duration_minutes_snapshot)
             - CEIL(EXTRACT(EPOCH FROM (now()-current.service_started_at))/60)::integer, 0)
         ELSE COALESCE(history.minutes,current.service_duration_minutes_snapshot) END),0)::integer AS minutes
       FROM branch_barbers barber
       JOIN barber_service_eligibility eligibility
         ON eligibility.business_id=barber.business_id AND eligibility.branch_id=barber.branch_id
        AND eligibility.barber_id=barber.id AND eligibility.service_id=$5
       LEFT JOIN queue_tickets current
         ON current.business_id=barber.business_id AND current.branch_id=barber.branch_id
        AND current.session_id=$3 AND current.assigned_barber_id=barber.id
        AND current.id<>$6 AND current.status IN ('WAITING','CALLED','IN_SERVICE')
       LEFT JOIN queue_lanes current_lane
         ON current_lane.business_id=current.business_id AND current_lane.branch_id=current.branch_id
        AND current_lane.session_id=current.session_id AND current_lane.id=current.lane_id
       LEFT JOIN history ON history.service_id=current.service_id
       WHERE barber.business_id=$1 AND barber.branch_id=$2 AND NOT barber.on_break
         AND ($4::uuid IS NULL OR barber.id=$4)
         AND (current.id IS NULL OR current.status='IN_SERVICE'
           OR (current.status IN ('WAITING','CALLED') AND (
             ($7='DEDICATED' AND current_lane.lane_type='DEDICATED'
               AND current_lane.barber_id=barber.id AND current.lane_id=$8 AND current.queue_order<$9)
             OR ($7='SHARED' AND (current_lane.lane_type='DEDICATED'
               OR (current_lane.lane_type='SHARED' AND current.queue_order<$9)))
           )))
       GROUP BY barber.id ORDER BY minutes`,
      [
        ticket.business_id,
        ticket.branch_id,
        ticket.session_id,
        ticket.assigned_barber_id ??
          (ticket.lane_type === "DEDICATED"
            ? ticket.preferred_barber_id
            : null),
        ticket.service_id,
        ticket.id,
        ticket.lane_type,
        ticket.lane_id,
        ticket.queue_order,
      ],
    );
    if (!workloads.rowCount) return null;
    const minimum = workloads.rows[0]!.minutes + ticket.wait_buffer_minutes;
    const maximum =
      workloads.rows[workloads.rowCount - 1]!.minutes +
      ticket.wait_buffer_minutes;
    return { minimum, maximum };
  }

  private async estimateSharedWaitRange(ticket: {
    business_id: string;
    branch_id: string;
    session_id: string;
    id: string;
    wait_buffer_minutes: number;
  }): Promise<{ minimum: number; maximum: number } | null> {
    const [barbers, tickets] = await Promise.all([
      this.db.query<{
        id: string;
        service_ids: string[];
        available_since: Date;
      }>(
        `SELECT barber.id,barber.available_since,array_agg(eligible.service_id) AS service_ids
         FROM branch_barbers barber JOIN barber_service_eligibility eligible
           ON eligible.business_id=barber.business_id AND eligible.branch_id=barber.branch_id
          AND eligible.barber_id=barber.id
         WHERE barber.business_id=$1 AND barber.branch_id=$2 AND NOT barber.on_break
           AND (barber.is_available OR EXISTS (
             SELECT 1 FROM queue_tickets active WHERE active.business_id=$1 AND active.branch_id=$2
               AND active.session_id=$3 AND active.assigned_barber_id=barber.id AND active.status='IN_SERVICE'))
         GROUP BY barber.id,barber.available_since`,
        [ticket.business_id, ticket.branch_id, ticket.session_id],
      ),
      this.db.query<{
        id: string;
        lane_type: "SHARED" | "DEDICATED";
        barber_id: string | null;
        assigned_barber_id: string | null;
        service_id: string;
        status: EstimateTicket["status"];
        queue_order: string;
        minutes: number;
      }>(
        `WITH history AS (${historicalDurations})
         SELECT ticket.id,lane.lane_type,lane.barber_id,ticket.assigned_barber_id,
                ticket.service_id,ticket.status,ticket.queue_order,
                CASE WHEN ticket.status='IN_SERVICE' THEN GREATEST(0,
                  COALESCE(history.minutes,ticket.service_duration_minutes_snapshot) -
                  CEIL(EXTRACT(EPOCH FROM (now()-ticket.service_started_at))/60)::integer)
                ELSE COALESCE(history.minutes,ticket.service_duration_minutes_snapshot) END AS minutes
         FROM queue_tickets ticket JOIN queue_lanes lane
           ON lane.business_id=ticket.business_id AND lane.branch_id=ticket.branch_id
          AND lane.session_id=ticket.session_id AND lane.id=ticket.lane_id
         LEFT JOIN history ON history.service_id=ticket.service_id
         WHERE ticket.business_id=$1 AND ticket.branch_id=$2 AND ticket.session_id=$3
           AND ticket.status IN ('WAITING','CALLED','IN_SERVICE')`,
        [ticket.business_id, ticket.branch_id, ticket.session_id],
      ),
    ]);
    const minutes = estimateSharedWait(
      ticket.id,
      barbers.rows.map((barber) => ({
        id: barber.id,
        serviceIds: barber.service_ids,
        availableSince: barber.available_since.getTime(),
      })),
      tickets.rows.map((item) => ({
        id: item.id,
        laneType: item.lane_type,
        laneBarberId: item.barber_id,
        assignedBarberId: item.assigned_barber_id,
        serviceId: item.service_id,
        status: item.status,
        order: Number(item.queue_order),
        minutes: item.minutes,
      })),
    );
    if (minutes === null) return null;
    const minimum = minutes + ticket.wait_buffer_minutes;
    return { minimum, maximum: minimum + Math.ceil(minutes * 0.15) };
  }

  async getCustomerTicketId(accessToken: string): Promise<string> {
    const hash = this.hashCustomerToken(accessToken);
    const found = await this.db.query<{ id: string }>(
      `SELECT id FROM queue_tickets WHERE ticket_access_token_hash=$1
       AND (ticket_access_expires_at IS NULL OR ticket_access_expires_at>now())`,
      [hash],
    );
    if (!found.rowCount) throw new NotFoundException("Ticket not found");
    return found.rows[0]!.id;
  }

  async getCustomerTicketById(accessToken: string, ticketId: string) {
    const actualId = await this.getCustomerTicketId(accessToken);
    if (actualId !== ticketId) throw new NotFoundException("Ticket not found");
    return this.getCustomerTicket(accessToken);
  }

  async getCustomerTicketIdsForSession(
    businessId: string,
    branchId: string,
    sessionId: string,
  ): Promise<string[]> {
    const found = await this.db.query<{ id: string }>(
      `SELECT id FROM queue_tickets WHERE business_id=$1 AND branch_id=$2
       AND session_id=$3 AND status IN ('WAITING','CALLED','IN_SERVICE')`,
      [businessId, branchId, sessionId],
    );
    return found.rows.map((row) => row.id);
  }

  async cancelCustomerTicket(accessToken: string) {
    const hash = this.hashCustomerToken(accessToken);
    return this.transaction(async (client) => {
      const found = await client.query<{
        id: string;
        business_id: string;
        branch_id: string;
        session_id: string;
        status: TicketStatus;
      }>(
        `SELECT id,business_id,branch_id,session_id,status FROM queue_tickets
         WHERE ticket_access_token_hash=$1
           AND (ticket_access_expires_at IS NULL OR ticket_access_expires_at>now())
         FOR UPDATE`,
        [hash],
      );
      if (!found.rowCount) throw new NotFoundException("Ticket not found");
      const ticket = found.rows[0]!;
      const session = await client.query<{ status: SessionStatus }>(
        `SELECT status FROM queue_sessions
         WHERE business_id=$1 AND branch_id=$2 AND id=$3 FOR UPDATE`,
        [ticket.business_id, ticket.branch_id, ticket.session_id],
      );
      if (
        session.rows[0]?.status !== "OPEN" ||
        (ticket.status !== "WAITING" && ticket.status !== "CALLED")
      )
        throw new ConflictException("Ticket cannot be cancelled now");
      await client.query(
        `UPDATE queue_tickets SET status='CANCELLED',cancelled_at=now(),
           ticket_access_expires_at=now()+interval '24 hours'
         WHERE ticket_access_token_hash=$1`,
        [hash],
      );
      await this.audit.record(
        {
          actorUserId: null,
          businessId: ticket.business_id,
          branchId: ticket.branch_id,
          action: "CUSTOMER_CANCELLED_QUEUE_TICKET",
          resourceType: "queue_ticket",
          resourceId: ticket.id,
          reason: "Customer used their ticket capability to cancel",
        },
        client,
      );
      await this.enqueueEvent(
        client,
        ticket.business_id,
        ticket.branch_id,
        ticket.session_id,
        "TICKET_CANCELLED",
        { ticketId: ticket.id },
      );
      await this.dispatchAvailable(
        client,
        ticket.business_id,
        ticket.branch_id,
        ticket.session_id,
      );
      return { status: "CANCELLED" as const };
    });
  }

  async reorderTicket(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    ticketId: string,
    position: number,
    reason: string,
  ) {
    this.authorize(staff, businessId, branchId, "queue:manage");
    const why = reason.trim();
    if (!Number.isSafeInteger(position) || position < 1)
      throw new BadRequestException("Invalid queue position");
    if (!why || why.length > 500)
      throw new BadRequestException("A reorder reason is required");
    return this.transaction(async (client) => {
      const { session, ticket } = await this.lockTicket(
        client,
        businessId,
        branchId,
        ticketId,
      );
      if (session.status !== "OPEN")
        throw new ConflictException("Queue is not accepting transitions");
      if (ticket.status !== "WAITING")
        throw new ConflictException("Only waiting tickets can be reordered");
      const result = await client.query<{
        id: string;
        queue_order: string;
      }>(
        `SELECT id, queue_order FROM queue_tickets
         WHERE business_id=$1 AND branch_id=$2 AND session_id=$3 AND lane_id=$4
           AND status='WAITING' ORDER BY queue_order FOR UPDATE`,
        [businessId, branchId, session.id, ticket.lane_id],
      );
      const waiting = result.rows;
      if (position > waiting.length)
        throw new BadRequestException(
          "Queue position is outside the waiting lane",
        );
      const beforePosition =
        waiting.findIndex((item) => item.id === ticketId) + 1;
      if (beforePosition === position)
        return { ticketId, position, changed: false };
      const reordered = [...waiting];
      const [selected] = reordered.splice(beforePosition - 1, 1);
      reordered.splice(position - 1, 0, selected!);
      const maximum = Math.max(
        ...waiting.map((item) => Number(item.queue_order)),
      );
      const temporaryBase = maximum + waiting.length + 1;
      for (let index = 0; index < waiting.length; index++) {
        await client.query(
          `UPDATE queue_tickets SET queue_order=$5
           WHERE business_id=$1 AND branch_id=$2 AND session_id=$3 AND id=$4`,
          [
            businessId,
            branchId,
            session.id,
            waiting[index]!.id,
            temporaryBase + index,
          ],
        );
      }
      const finalBase = temporaryBase + waiting.length + 1;
      for (let index = 0; index < reordered.length; index++) {
        await client.query(
          `UPDATE queue_tickets SET queue_order=$5
           WHERE business_id=$1 AND branch_id=$2 AND session_id=$3 AND id=$4`,
          [
            businessId,
            branchId,
            session.id,
            reordered[index]!.id,
            finalBase + index,
          ],
        );
      }
      await this.audit.record(
        {
          actorUserId: staff.userId,
          businessId,
          branchId,
          action: "QUEUE_TICKET_REORDERED",
          resourceType: "queue_ticket",
          resourceId: ticketId,
          reason: why,
          beforeState: { position: beforePosition },
          afterState: { position },
        },
        client,
      );
      await this.enqueueEvent(
        client,
        businessId,
        branchId,
        session.id,
        "TICKET_REORDERED",
        { ticketId, position },
      );
      return { ticketId, position, changed: true };
    });
  }

  async updateCapacity(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    capacity: number,
  ) {
    this.authorize(staff, businessId, branchId, "settings:manage");
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 2147483647)
      throw new BadRequestException(
        "Queue capacity must be a positive integer",
      );
    return this.transaction(async (client) => {
      await this.lockBranch(client, businessId, branchId);
      const sessions = await client.query<{ id: string }>(
        `SELECT id FROM queue_sessions WHERE business_id=$1 AND branch_id=$2
         AND status IN ('OPEN','PAUSED') FOR UPDATE`,
        [businessId, branchId],
      );
      const previous = await client.query<{ queue_capacity: number }>(
        "SELECT queue_capacity FROM branches WHERE business_id=$1 AND id=$2",
        [businessId, branchId],
      );
      await client.query(
        "UPDATE branches SET queue_capacity=$3,updated_at=now() WHERE business_id=$1 AND id=$2",
        [businessId, branchId, capacity],
      );
      await this.audit.record(
        {
          actorUserId: staff.userId,
          businessId,
          branchId,
          action: "QUEUE_CAPACITY_UPDATED",
          resourceType: "branch_queue_settings",
          resourceId: branchId,
          beforeState: { queueCapacity: previous.rows[0]!.queue_capacity },
          afterState: { queueCapacity: capacity },
        },
        client,
      );
      if (sessions.rows[0]) {
        await this.enqueueEvent(
          client,
          businessId,
          branchId,
          sessions.rows[0].id,
          "QUEUE_CAPACITY_UPDATED",
          {},
        );
      }
      return { queueCapacity: capacity };
    });
  }

  async updateGracePeriod(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    minutes: number,
  ) {
    this.authorize(staff, businessId, branchId, "settings:manage");
    if (!Number.isSafeInteger(minutes) || minutes < 1)
      throw new BadRequestException(
        "Grace period must be a positive number of minutes",
      );
    return this.transaction(async (client) => {
      const branch = await client.query<{
        missed_turn_grace_period_minutes: number;
      }>(
        `SELECT missed_turn_grace_period_minutes FROM branches
         WHERE business_id=$1 AND id=$2 FOR UPDATE`,
        [businessId, branchId],
      );
      if (!branch.rowCount) throw new NotFoundException("Branch not found");
      const before = branch.rows[0]!.missed_turn_grace_period_minutes;
      await client.query(
        "UPDATE branches SET missed_turn_grace_period_minutes=$3, updated_at=now() WHERE business_id=$1 AND id=$2",
        [businessId, branchId, minutes],
      );
      await this.audit.record(
        {
          actorUserId: staff.userId,
          businessId,
          branchId,
          action: "QUEUE_GRACE_PERIOD_UPDATED",
          resourceType: "branch_queue_settings",
          resourceId: branchId,
          beforeState: { missedTurnGracePeriodMinutes: before },
          afterState: { missedTurnGracePeriodMinutes: minutes },
        },
        client,
      );
      return { missedTurnGracePeriodMinutes: minutes };
    });
  }

  async confirmMissedTurn(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    ticketId: string,
  ) {
    this.authorize(staff, businessId, branchId, "queue:manage");
    return this.transaction(async (client) => {
      const { session, ticket } = await this.lockTicket(
        client,
        businessId,
        branchId,
        ticketId,
      );
      if (session.status !== "OPEN" || ticket.status !== "CALLED")
        throw new ConflictException(
          "Ticket is not eligible for missed-turn confirmation",
        );
      const due = await client.query<{
        miss_count: number;
        lane_id: string;
        assigned_barber_id: string | null;
        queue_order: string;
        eligible: boolean;
      }>(
        `SELECT ticket.miss_count, ticket.lane_id, ticket.assigned_barber_id,
           ticket.queue_order,
           ticket.missed_grace_started_at IS NOT NULL
             AND now() >= ticket.missed_grace_started_at
               + ticket.missed_grace_seconds_remaining * interval '1 second' AS eligible
         FROM queue_tickets ticket
         WHERE ticket.business_id=$1 AND ticket.branch_id=$2 AND ticket.id=$3
         FOR UPDATE`,
        [businessId, branchId, ticketId],
      );
      const current = due.rows[0]!;
      if (!current.eligible)
        throw new ConflictException("Missed-turn grace period has not elapsed");
      const nextMissCount = current.miss_count + 1;
      const cancelled = nextMissCount >= 2;
      let nextOrder: number | null = null;
      if (!cancelled) {
        const order = await client.query<{ next_order: string }>(
          `SELECT COALESCE(max(queue_order),0)+1 AS next_order FROM queue_tickets
           WHERE business_id=$1 AND branch_id=$2 AND session_id=$3 AND lane_id=$4`,
          [businessId, branchId, session.id, current.lane_id],
        );
        nextOrder = Number(order.rows[0]!.next_order);
      }
      await client.query(
        `UPDATE queue_tickets SET status=$4::queue_ticket_status,
           miss_count=$5, assigned_barber_id=NULL, queue_order=COALESCE($6,queue_order),
           called_at=NULL, cancelled_at=CASE WHEN $4::queue_ticket_status='CANCELLED' THEN now() ELSE NULL END,
           ticket_access_expires_at=CASE WHEN $4::queue_ticket_status='CANCELLED' THEN now()+interval '24 hours' ELSE NULL END,
           missed_grace_seconds_remaining=0, missed_grace_seconds_snapshot=0,
           missed_grace_started_at=NULL
         WHERE business_id=$1 AND branch_id=$2 AND id=$3`,
        [
          businessId,
          branchId,
          ticketId,
          cancelled ? "CANCELLED" : "WAITING",
          nextMissCount,
          nextOrder,
        ],
      );
      if (current.assigned_barber_id) {
        await client.query(
          `UPDATE branch_barbers SET is_available=true, available_since=now(), updated_at=now()
           WHERE business_id=$1 AND branch_id=$2 AND id=$3 AND NOT on_break`,
          [businessId, branchId, current.assigned_barber_id],
        );
      }
      await this.audit.record(
        {
          actorUserId: staff.userId,
          businessId,
          branchId,
          action: cancelled
            ? "QUEUE_TICKET_CANCELLED_AFTER_SECOND_MISS"
            : "QUEUE_TICKET_REQUEUED_AFTER_FIRST_MISS",
          resourceType: "queue_ticket",
          resourceId: ticketId,
          beforeState: { status: "CALLED", missCount: current.miss_count },
          afterState: {
            status: cancelled ? "CANCELLED" : "WAITING",
            missCount: nextMissCount,
            queueOrder: nextOrder,
          },
        },
        client,
      );
      await this.enqueueEvent(
        client,
        businessId,
        branchId,
        session.id,
        cancelled
          ? "TICKET_CANCELLED_AFTER_MISS"
          : "TICKET_REQUEUED_AFTER_MISS",
        { ticketId, missCount: nextMissCount },
      );
      if (session.status === "OPEN")
        await this.dispatchAvailable(client, businessId, branchId, session.id);
      return {
        ticketId,
        status: cancelled ? ("CANCELLED" as const) : ("WAITING" as const),
        missCount: nextMissCount,
        queueOrder: nextOrder,
      };
    });
  }

  async startBarberBreak(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    barberId: string,
  ) {
    this.authorize(staff, businessId, branchId, "breaks:manage");
    return this.setBreak(staff, businessId, branchId, barberId, true);
  }

  async endBarberBreak(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    barberId: string,
  ) {
    this.authorize(staff, businessId, branchId, "breaks:manage");
    return this.setBreak(staff, businessId, branchId, barberId, false);
  }

  async setBarberAvailable(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    barberId: string,
    available: boolean,
  ) {
    this.authorize(staff, businessId, branchId, "breaks:manage");
    return this.transaction(async (client) => {
      await this.assertBarberOwnsIdentity(
        client,
        staff,
        businessId,
        branchId,
        barberId,
      );
      const session = await this.lockActiveSession(
        client,
        businessId,
        branchId,
      );
      if (session.status !== "OPEN")
        throw new ConflictException(
          "Availability cannot change while the branch queue is paused",
        );
      const profile = await client.query<{ on_break: boolean }>(
        `SELECT on_break FROM branch_barbers
         WHERE business_id=$1 AND branch_id=$2 AND id=$3 FOR UPDATE`,
        [businessId, branchId, barberId],
      );
      if (!profile.rowCount) throw new NotFoundException("Barber not found");
      if (available && profile.rows[0]!.on_break)
        throw new ConflictException(
          "End the barber break before marking them available",
        );
      await client.query(
        `UPDATE branch_barbers SET is_available=$4,
           available_since=CASE WHEN $4 THEN now() ELSE available_since END,
           updated_at=now()
         WHERE business_id=$1 AND branch_id=$2 AND id=$3 AND NOT on_break`,
        [businessId, branchId, barberId, available],
      );
      if (!available) {
        await this.freezeBarberGraceTimers(
          client,
          businessId,
          branchId,
          session.id,
          barberId,
        );
        await this.releaseSharedAssignments(
          client,
          businessId,
          branchId,
          session.id,
          barberId,
          "Barber became unavailable",
        );
        await this.dispatchAvailable(client, businessId, branchId, session.id);
      } else {
        await this.resumeBarberGraceTimers(
          client,
          businessId,
          branchId,
          session.id,
          barberId,
        );
        await this.dispatchAvailable(client, businessId, branchId, session.id);
      }
      await this.audit.record(
        {
          actorUserId: staff.userId,
          businessId,
          branchId,
          action: available
            ? "QUEUE_BARBER_AVAILABLE"
            : "QUEUE_BARBER_UNAVAILABLE",
          resourceType: "barber_queue_availability",
          resourceId: barberId,
        },
        client,
      );
      await this.enqueueEvent(
        client,
        businessId,
        branchId,
        session.id,
        available ? "BARBER_AVAILABLE" : "BARBER_UNAVAILABLE",
        { barberId },
      );
      return { barberId, isAvailable: available };
    });
  }

  private async setBreak(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    barberId: string,
    onBreak: boolean,
  ) {
    return this.transaction(async (client) => {
      await this.assertBarberOwnsIdentity(
        client,
        staff,
        businessId,
        branchId,
        barberId,
      );
      const session = await this.lockActiveSession(
        client,
        businessId,
        branchId,
      );
      if (session.status !== "OPEN")
        throw new ConflictException(
          "Break state cannot change while the branch queue is paused",
        );
      const profile = await client.query(
        `SELECT id FROM branch_barbers WHERE business_id=$1 AND branch_id=$2 AND id=$3 FOR UPDATE`,
        [businessId, branchId, barberId],
      );
      if (!profile.rowCount) throw new NotFoundException("Barber not found");
      if (onBreak) {
        const active = await client.query(
          `SELECT id FROM queue_tickets WHERE business_id=$1 AND branch_id=$2
           AND session_id=$3 AND assigned_barber_id=$4
           AND status IN ('CALLED','IN_SERVICE') LIMIT 1`,
          [businessId, branchId, session.id, barberId],
        );
        if (active.rowCount)
          throw new ConflictException(
            "Barber cannot start a break with a called or in-service ticket",
          );
        await this.releaseSharedAssignments(
          client,
          businessId,
          branchId,
          session.id,
          barberId,
          "Barber started a break",
        );
        await this.freezeBarberGraceTimers(
          client,
          businessId,
          branchId,
          session.id,
          barberId,
        );
      }
      await client.query(
        `UPDATE branch_barbers SET on_break=$4, is_available=NOT $4,
           available_since=CASE WHEN $4 THEN available_since ELSE now() END,
           updated_at=now()
         WHERE business_id=$1 AND branch_id=$2 AND id=$3`,
        [businessId, branchId, barberId, onBreak],
      );
      const action = onBreak
        ? "QUEUE_BARBER_BREAK_STARTED"
        : "QUEUE_BARBER_BREAK_ENDED";
      await this.audit.record(
        {
          actorUserId: staff.userId,
          businessId,
          branchId,
          action,
          resourceType: "barber_queue_availability",
          resourceId: barberId,
        },
        client,
      );
      await this.enqueueEvent(
        client,
        businessId,
        branchId,
        session.id,
        action,
        { barberId },
      );
      if (!onBreak) {
        await this.resumeBarberGraceTimers(
          client,
          businessId,
          branchId,
          session.id,
          barberId,
        );
        await this.dispatchAvailable(client, businessId, branchId, session.id);
      } else {
        await this.dispatchAvailable(client, businessId, branchId, session.id);
      }
      return { barberId, onBreak };
    });
  }

  private async changeSessionStatus(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    from: SessionStatus,
    to: SessionStatus,
  ) {
    return this.transaction(async (client) => {
      const session = await this.lockActiveSession(
        client,
        businessId,
        branchId,
      );
      if (session.status !== from)
        throw new ConflictException("Queue session state changed");
      if (to === "PAUSED")
        await this.freezeGraceTimers(client, businessId, branchId, session.id);
      await client.query(
        "UPDATE queue_sessions SET status=$4 WHERE business_id=$1 AND branch_id=$2 AND id=$3",
        [businessId, branchId, session.id, to],
      );
      await this.audit.record(
        {
          actorUserId: staff.userId,
          businessId,
          branchId,
          action:
            to === "PAUSED" ? "QUEUE_SESSION_PAUSED" : "QUEUE_SESSION_RESUMED",
          resourceType: "queue_session",
          resourceId: session.id,
          beforeState: { status: from },
          afterState: { status: to },
        },
        client,
      );
      await this.enqueueEvent(
        client,
        businessId,
        branchId,
        session.id,
        to === "PAUSED" ? "SESSION_PAUSED" : "SESSION_RESUMED",
        {},
      );
      if (to === "OPEN") {
        await this.resumeGraceTimers(client, businessId, branchId, session.id);
        await this.dispatchAvailable(client, businessId, branchId, session.id);
      }
      return { sessionId: session.id, status: to };
    });
  }

  private async dispatchAvailable(
    client: PoolClient,
    businessId: string,
    branchId: string,
    sessionId: string,
  ) {
    const session = await client.query<{ status: SessionStatus }>(
      `SELECT status FROM queue_sessions
       WHERE business_id=$1 AND branch_id=$2 AND id=$3 FOR UPDATE`,
      [businessId, branchId, sessionId],
    );
    if (!session.rowCount || session.rows[0]!.status !== "OPEN") return;
    const released = await client.query<{ id: string; barber_id: string }>(
      `SELECT shared.id, shared.assigned_barber_id AS barber_id
       FROM queue_tickets shared
       JOIN queue_lanes shared_lane
         ON shared_lane.business_id=shared.business_id
        AND shared_lane.branch_id=shared.branch_id
        AND shared_lane.session_id=shared.session_id
        AND shared_lane.id=shared.lane_id
       WHERE shared.business_id=$1 AND shared.branch_id=$2 AND shared.session_id=$3
         AND shared.status='WAITING' AND shared.assigned_barber_id IS NOT NULL
         AND shared_lane.lane_type='SHARED'
         AND EXISTS (
           SELECT 1 FROM queue_tickets dedicated
           JOIN queue_lanes dedicated_lane
             ON dedicated_lane.business_id=dedicated.business_id
            AND dedicated_lane.branch_id=dedicated.branch_id
            AND dedicated_lane.session_id=dedicated.session_id
            AND dedicated_lane.id=dedicated.lane_id
           WHERE dedicated.business_id=$1 AND dedicated.branch_id=$2
             AND dedicated.session_id=$3 AND dedicated.status='WAITING'
             AND dedicated_lane.lane_type='DEDICATED'
             AND dedicated_lane.barber_id=shared.assigned_barber_id
         )
       FOR UPDATE OF shared`,
      [businessId, branchId, sessionId],
    );
    for (const ticket of released.rows) {
      await client.query(
        `UPDATE queue_tickets SET assigned_barber_id=NULL
         WHERE business_id=$1 AND branch_id=$2 AND session_id=$3 AND id=$4`,
        [businessId, branchId, sessionId, ticket.id],
      );
      await this.audit.record(
        {
          actorUserId: null,
          businessId,
          branchId,
          action: "QUEUE_SHARED_ASSIGNMENT_RELEASED_FOR_DEDICATED_PRIORITY",
          resourceType: "queue_ticket",
          resourceId: ticket.id,
          beforeState: { assignedBarberId: ticket.barber_id },
        },
        client,
      );
      await this.enqueueEvent(
        client,
        businessId,
        branchId,
        sessionId,
        "TICKET_ASSIGNMENT_RELEASED",
        { ticketId: ticket.id },
      );
    }
    const barbers = await client.query<{ id: string }>(
      `SELECT barber.id FROM branch_barbers barber
       WHERE barber.business_id=$1 AND barber.branch_id=$2
         AND barber.is_available AND NOT barber.on_break
         AND NOT EXISTS (
           SELECT 1 FROM queue_tickets active
           WHERE active.business_id=$1 AND active.branch_id=$2
             AND active.session_id=$3 AND active.assigned_barber_id=barber.id
             AND active.status IN ('WAITING','CALLED','IN_SERVICE')
         )
       ORDER BY barber.available_since, barber.id
       FOR UPDATE OF barber`,
      [businessId, branchId, sessionId],
    );
    for (const barber of barbers.rows) {
      let next = await client.query<{ id: string }>(
        `SELECT ticket.id FROM queue_tickets ticket
         JOIN queue_lanes lane ON lane.business_id=ticket.business_id
          AND lane.branch_id=ticket.branch_id AND lane.session_id=ticket.session_id
          AND lane.id=ticket.lane_id
         JOIN barber_service_eligibility eligible
          ON eligible.business_id=ticket.business_id AND eligible.branch_id=ticket.branch_id
          AND eligible.barber_id=$4 AND eligible.service_id=ticket.service_id
         WHERE ticket.business_id=$1 AND ticket.branch_id=$2 AND ticket.session_id=$3
           AND ticket.status='WAITING' AND ticket.assigned_barber_id IS NULL
           AND lane.lane_type='DEDICATED' AND lane.barber_id=$4
         ORDER BY ticket.queue_order, ticket.id
         LIMIT 1 FOR UPDATE OF ticket SKIP LOCKED`,
        [businessId, branchId, sessionId, barber.id],
      );
      if (!next.rowCount) {
        next = await client.query<{ id: string }>(
          `SELECT ticket.id FROM queue_tickets ticket
           JOIN queue_lanes lane ON lane.business_id=ticket.business_id
            AND lane.branch_id=ticket.branch_id AND lane.session_id=ticket.session_id
            AND lane.id=ticket.lane_id
           JOIN barber_service_eligibility eligible
            ON eligible.business_id=ticket.business_id AND eligible.branch_id=ticket.branch_id
            AND eligible.barber_id=$4 AND eligible.service_id=ticket.service_id
           WHERE ticket.business_id=$1 AND ticket.branch_id=$2 AND ticket.session_id=$3
             AND ticket.status='WAITING' AND ticket.assigned_barber_id IS NULL
             AND lane.lane_type='SHARED'
           ORDER BY ticket.queue_order, ticket.id
           LIMIT 1 FOR UPDATE OF ticket SKIP LOCKED`,
          [businessId, branchId, sessionId, barber.id],
        );
      }
      if (!next.rowCount) continue;
      const ticketId = next.rows[0]!.id;
      await client.query(
        `UPDATE queue_tickets SET assigned_barber_id=$4
         WHERE business_id=$1 AND branch_id=$2 AND session_id=$3 AND id=$5`,
        [businessId, branchId, sessionId, barber.id, ticketId],
      );
      await this.audit.record(
        {
          actorUserId: null,
          businessId,
          branchId,
          action: "QUEUE_TICKET_AUTO_ASSIGNED",
          resourceType: "queue_ticket",
          resourceId: ticketId,
          afterState: { assignedBarberId: barber.id },
        },
        client,
      );
      await this.enqueueEvent(
        client,
        businessId,
        branchId,
        sessionId,
        "TICKET_ASSIGNED",
        {
          ticketId,
          barberId: barber.id,
        },
      );
    }
  }

  private async releaseSharedAssignments(
    client: PoolClient,
    businessId: string,
    branchId: string,
    sessionId: string,
    barberId: string,
    reason: string,
  ) {
    const assigned = await client.query<{ id: string }>(
      `SELECT ticket.id FROM queue_tickets ticket
       JOIN queue_lanes lane ON lane.business_id=ticket.business_id
        AND lane.branch_id=ticket.branch_id AND lane.session_id=ticket.session_id
        AND lane.id=ticket.lane_id
       WHERE ticket.business_id=$1 AND ticket.branch_id=$2 AND ticket.session_id=$3
         AND ticket.assigned_barber_id=$4 AND ticket.status='WAITING'
         AND lane.lane_type='SHARED'
       FOR UPDATE OF ticket`,
      [businessId, branchId, sessionId, barberId],
    );
    for (const ticket of assigned.rows) {
      await client.query(
        `UPDATE queue_tickets SET assigned_barber_id=NULL
         WHERE business_id=$1 AND branch_id=$2 AND session_id=$3 AND id=$4`,
        [businessId, branchId, sessionId, ticket.id],
      );
      await this.audit.record(
        {
          actorUserId: null,
          businessId,
          branchId,
          action: "QUEUE_SHARED_ASSIGNMENT_RELEASED",
          resourceType: "queue_ticket",
          resourceId: ticket.id,
          reason,
          beforeState: { assignedBarberId: barberId },
          afterState: { assignedBarberId: null },
        },
        client,
      );
      await this.enqueueEvent(
        client,
        businessId,
        branchId,
        sessionId,
        "TICKET_ASSIGNMENT_RELEASED",
        { ticketId: ticket.id },
      );
    }
  }

  private async freezeGraceTimers(
    client: PoolClient,
    businessId: string,
    branchId: string,
    sessionId: string,
  ) {
    await client.query(
      `UPDATE queue_tickets
       SET missed_grace_seconds_remaining=GREATEST(
             0, missed_grace_seconds_remaining
               - CEIL(EXTRACT(EPOCH FROM (now()-missed_grace_started_at)))::bigint
           ),
           missed_grace_started_at=NULL
       WHERE business_id=$1 AND branch_id=$2 AND session_id=$3
         AND status='CALLED' AND missed_grace_started_at IS NOT NULL`,
      [businessId, branchId, sessionId],
    );
  }

  private async resumeGraceTimers(
    client: PoolClient,
    businessId: string,
    branchId: string,
    sessionId: string,
  ) {
    await client.query(
      `UPDATE queue_tickets ticket SET missed_grace_started_at=now()
       FROM branch_barbers barber
       WHERE ticket.business_id=$1 AND ticket.branch_id=$2 AND ticket.session_id=$3
         AND ticket.status='CALLED' AND ticket.missed_grace_started_at IS NULL
         AND ticket.assigned_barber_id=barber.id
         AND barber.business_id=$1 AND barber.branch_id=$2
         AND barber.is_available AND NOT barber.on_break`,
      [businessId, branchId, sessionId],
    );
  }

  private async freezeBarberGraceTimers(
    client: PoolClient,
    businessId: string,
    branchId: string,
    sessionId: string,
    barberId: string,
  ) {
    await client.query(
      `UPDATE queue_tickets
       SET missed_grace_seconds_remaining=GREATEST(
             0, missed_grace_seconds_remaining
               - CEIL(EXTRACT(EPOCH FROM (now()-missed_grace_started_at)))::bigint
           ),
           missed_grace_started_at=NULL
       WHERE business_id=$1 AND branch_id=$2 AND session_id=$3
         AND assigned_barber_id=$4 AND status='CALLED'
         AND missed_grace_started_at IS NOT NULL`,
      [businessId, branchId, sessionId, barberId],
    );
  }

  private async resumeBarberGraceTimers(
    client: PoolClient,
    businessId: string,
    branchId: string,
    sessionId: string,
    barberId: string,
  ) {
    await client.query(
      `UPDATE queue_tickets ticket SET missed_grace_started_at=now()
       FROM queue_sessions session, branch_barbers barber
       WHERE ticket.business_id=$1 AND ticket.branch_id=$2 AND ticket.session_id=$3
         AND ticket.status='CALLED' AND ticket.missed_grace_started_at IS NULL
         AND ticket.assigned_barber_id=$4
         AND session.business_id=$1 AND session.branch_id=$2 AND session.id=$3
         AND session.status='OPEN'
         AND barber.business_id=$1 AND barber.branch_id=$2 AND barber.id=$4
         AND barber.is_available AND NOT barber.on_break`,
      [businessId, branchId, sessionId, barberId],
    );
  }

  private async recordTicketEvent(
    client: PoolClient,
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    sessionId: string,
    ticketId: string,
    event: string,
    before: TicketStatus,
    after: TicketStatus,
  ) {
    await this.audit.record(
      {
        actorUserId: staff.userId,
        businessId,
        branchId,
        action: event,
        resourceType: "queue_ticket",
        resourceId: ticketId,
        beforeState: { status: before },
        afterState: { status: after },
      },
      client,
    );
    await this.enqueueEvent(client, businessId, branchId, sessionId, event, {
      ticketId,
      status: after,
    });
  }

  private hashCustomerToken(token: string): Buffer {
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(token))
      throw new NotFoundException("Ticket not found");
    return createHash("sha256").update(token).digest();
  }

  private async enqueueEvent(
    client: PoolClient,
    businessId: string,
    branchId: string,
    sessionId: string,
    eventType: string,
    payload: Record<string, unknown>,
  ) {
    await client.query(
      `INSERT INTO queue_outbox_events (business_id, branch_id, session_id, event_type, payload)
       VALUES ($1,$2,$3,$4,$5)`,
      [businessId, branchId, sessionId, eventType, payload],
    );
  }

  private async createSessionLanes(
    client: PoolClient,
    businessId: string,
    branchId: string,
    sessionId: string,
  ) {
    await client.query(
      `INSERT INTO queue_lanes (business_id,branch_id,session_id,lane_type)
       VALUES ($1,$2,$3,'SHARED')`,
      [businessId, branchId, sessionId],
    );
    await client.query(
      `INSERT INTO queue_lanes (business_id,branch_id,session_id,lane_type,barber_id)
       SELECT business_id,branch_id,$3,'DEDICATED',id FROM branch_barbers
       WHERE business_id=$1 AND branch_id=$2`,
      [businessId, branchId, sessionId],
    );
  }

  private async getBranchSchedule(
    client: PoolClient,
    businessId: string,
    branchId: string,
    now: Date,
  ) {
    const result = await client.query<{
      timezone: string;
      weekday: string;
      operatingDate: string;
      localTime: string;
      open_time: string | null;
      close_time: string | null;
      closed: string | null;
    }>(
      `SELECT branch.timezone,
              lower(to_char($3::timestamptz AT TIME ZONE branch.timezone,'FMDay')) AS weekday,
              ($3::timestamptz AT TIME ZONE branch.timezone)::date::text AS "operatingDate",
              ($3::timestamptz AT TIME ZONE branch.timezone)::time::text AS "localTime",
              branch.opening_hours -> lower(to_char($3::timestamptz AT TIME ZONE branch.timezone,'FMDay')) ->> 'open' AS open_time,
              branch.opening_hours -> lower(to_char($3::timestamptz AT TIME ZONE branch.timezone,'FMDay')) ->> 'close' AS close_time,
              branch.opening_hours -> lower(to_char($3::timestamptz AT TIME ZONE branch.timezone,'FMDay')) ->> 'closed' AS closed
       FROM branches branch WHERE branch.business_id=$1 AND branch.id=$2`,
      [businessId, branchId, now],
    );
    if (!result.rowCount) throw new NotFoundException("Branch not found");
    const row = result.rows[0]!;
    const validTime = (value: string | null) =>
      value !== null && /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value);
    return {
      ...row,
      openTime: validTime(row.open_time) ? row.open_time : null,
      closeTime: validTime(row.close_time) ? row.close_time : null,
      closed: row.closed === "true",
    };
  }

  private async lockBranch(
    client: PoolClient,
    businessId: string,
    branchId: string,
  ) {
    const branch = await client.query(
      "SELECT id FROM branches WHERE business_id=$1 AND id=$2 AND is_active=true FOR UPDATE",
      [businessId, branchId],
    );
    if (!branch.rowCount) throw new NotFoundException("Branch not found");
  }

  private async lockActiveSession(
    client: PoolClient,
    businessId: string,
    branchId: string,
  ) {
    const session = await client.query<{
      id: string;
      status: SessionStatus;
      closeDue: boolean;
    }>(
      `SELECT id,status,COALESCE(scheduled_close_at <= now(),false) AS "closeDue"
       FROM queue_sessions WHERE business_id=$1 AND branch_id=$2
       AND status IN ('OPEN','PAUSED') FOR UPDATE`,
      [businessId, branchId],
    );
    if (!session.rowCount) throw new ConflictException("No open queue session");
    return session.rows[0]!;
  }

  private async lockTicket(
    client: PoolClient,
    businessId: string,
    branchId: string,
    ticketId: string,
  ) {
    const found = await client.query<{
      session_id: string;
      session_status: SessionStatus;
    }>(
      `SELECT ticket.session_id, session.status AS session_status
       FROM queue_tickets ticket JOIN queue_sessions session
         ON session.business_id=ticket.business_id AND session.branch_id=ticket.branch_id AND session.id=ticket.session_id
       WHERE ticket.business_id=$1 AND ticket.branch_id=$2 AND ticket.id=$3 FOR UPDATE OF session`,
      [businessId, branchId, ticketId],
    );
    if (!found.rowCount) throw new NotFoundException("Ticket not found");
    const row = found.rows[0]!;
    // Read ticket state after acquiring the session lock. A competing command
    // may have changed it while this transaction waited for that lock.
    const ticketLock = await client.query<{
      status: TicketStatus;
      service_id: string;
      lane_id: string;
      assigned_barber_id: string | null;
    }>(
      `SELECT status,service_id,lane_id,assigned_barber_id FROM queue_tickets
       WHERE business_id=$1 AND branch_id=$2 AND id=$3 FOR UPDATE`,
      [businessId, branchId, ticketId],
    );
    if (!ticketLock.rowCount) throw new NotFoundException("Ticket not found");
    return {
      session: { id: row.session_id, status: row.session_status },
      ticket: {
        id: ticketId,
        ...ticketLock.rows[0]!,
      },
    };
  }

  private async assertBarberOwnsIdentity(
    client: PoolClient,
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    barberId: string | null,
  ) {
    const isBarber = staff.memberships.some(
      (membership) =>
        membership.businessId === businessId &&
        membership.branchIds.includes(branchId) &&
        membership.role === "BARBER" &&
        membership.status === "ACTIVE",
    );
    if (!isBarber) return;
    const ownsProfile = await client.query(
      `SELECT 1 FROM branch_barbers barber
       JOIN staff_memberships membership
         ON membership.business_id=barber.business_id AND membership.branch_id=barber.branch_id
        AND membership.id=barber.membership_id
       WHERE barber.business_id=$1 AND barber.branch_id=$2 AND barber.id=$3
         AND membership.user_id=$4 AND membership.role='BARBER' AND membership.status='ACTIVE'`,
      [businessId, branchId, barberId, staff.userId],
    );
    if (!ownsProfile.rowCount) throw new ForbiddenException("Access denied");
  }

  private authorize(
    staff: AuthenticatedStaff,
    businessId: string,
    branchId: string,
    capability: Capability,
  ) {
    try {
      assertAccess(staff, businessId, branchId, capability);
    } catch {
      throw new ForbiddenException("Access denied");
    }
  }

  private async transaction<T>(
    action: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const result = await action(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private encryptTicketCapability(
    secret: string,
    token: string,
    businessId: string,
    branchId: string,
    ticketId: string,
  ) {
    const nonce = randomBytes(12);
    const key = createHash("sha256").update(secret).digest();
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(`${businessId}:${branchId}:${ticketId}`));
    const encrypted = Buffer.concat([
      cipher.update(token, "utf8"),
      cipher.final(),
    ]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
  }

  private decryptTicketCapability(
    secret: string,
    ciphertext: Buffer,
    businessId: string,
    branchId: string,
    ticketId: string,
  ) {
    try {
      if (ciphertext.length < 29) throw new Error("Invalid ciphertext");
      const nonce = ciphertext.subarray(0, 12);
      const tag = ciphertext.subarray(12, 28);
      const encrypted = ciphertext.subarray(28);
      const key = createHash("sha256").update(secret).digest();
      const decipher = createDecipheriv("aes-256-gcm", key, nonce);
      decipher.setAAD(Buffer.from(`${businessId}:${branchId}:${ticketId}`));
      decipher.setAuthTag(tag);
      return Buffer.concat([
        decipher.update(encrypted),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      throw new ConflictException("Unable to register this ticket");
    }
  }
}

export function normalizeEthiopianPhone(input: string): string {
  const compact = input.trim().replace(/[\s()-]/g, "");
  let national: string;
  if (/^\+?251[79]\d{8}$/.test(compact))
    national = compact.replace(/^\+?251/, "");
  else if (/^0[79]\d{8}$/.test(compact)) national = compact.slice(1);
  else if (/^[79]\d{8}$/.test(compact)) national = compact;
  else throw new BadRequestException("Enter a valid Ethiopian phone number");
  return `+251${national}`;
}
