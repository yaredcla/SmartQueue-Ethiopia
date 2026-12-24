import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { Pool } from "pg";
import { DATABASE } from "../database/database.module";

type QueueAvailability = "OPEN" | "PAUSED" | "CLOSED" | "FULL";
type BarberAvailability = "AVAILABLE" | "BUSY" | "ON_BREAK" | "UNAVAILABLE";
type Workload = "Low" | "Medium" | "High";

interface PublicBranchRow {
  business_id: string;
  branch_id: string;
  public_slug: string;
  shop_name: string;
  logo_url: string | null;
  branch_name: string;
  address: string | null;
  contact_phone: string | null;
  opening_hours: Record<string, unknown>;
  public_description: string | null;
  public_photos: string[];
  allow_preferred_barber: boolean;
  queue_capacity: number;
  average_rating: number | null;
  review_count: number;
}

const days = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

function publicHours(input: Record<string, unknown>) {
  const result: Record<
    string,
    { open?: string; close?: string; closed?: boolean }
  > = {};
  for (const day of days) {
    const value = input[day];
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const hours = value as Record<string, unknown>;
    const entry: { open?: string; close?: string; closed?: boolean } = {};
    const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if (typeof hours.open === "string" && time.test(hours.open))
      entry.open = hours.open;
    if (typeof hours.close === "string" && time.test(hours.close))
      entry.close = hours.close;
    if (typeof hours.closed === "boolean") entry.closed = hours.closed;
    result[day] = entry;
  }
  return result;
}

export function workloadLabel(waiting: number): Workload {
  return waiting <= 2 ? "Low" : waiting <= 5 ? "Medium" : "High";
}

@Injectable()
export class PublicBranchService {
  constructor(@Inject(DATABASE) private readonly db: Pool) {}

  private async findBranch(slug: string): Promise<PublicBranchRow> {
    const result = await this.db.query<PublicBranchRow>(
      `SELECT branch.business_id,branch.id AS branch_id,branch.public_slug,
              business.name AS shop_name,business.logo_url,branch.name AS branch_name,
              branch.address,branch.contact_phone,branch.opening_hours,
              branch.public_description,branch.public_photos,branch.allow_preferred_barber,
              branch.queue_capacity,feedback.average_rating,feedback.review_count
       FROM branches branch JOIN businesses business ON business.id=branch.business_id
       CROSS JOIN LATERAL (
         SELECT avg(rating)::double precision AS average_rating,count(*)::integer AS review_count
         FROM ticket_feedback WHERE business_id=branch.business_id AND branch_id=branch.id
       ) feedback
       WHERE branch.public_slug=$1 AND branch.is_active AND business.approval_status='APPROVED'`,
      [slug],
    );
    if (!result.rowCount) throw new NotFoundException("Branch not found");
    return result.rows[0]!;
  }

  async profile(slug: string) {
    const branch = await this.findBranch(slug);
    const address = branch.address;
    return {
      branchId: branch.branch_id,
      slug: branch.public_slug,
      shopName: branch.shop_name,
      logoUrl: branch.logo_url,
      branchName: branch.branch_name,
      address,
      mapsUrl: address
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`
        : null,
      phone: branch.contact_phone,
      openingHours: publicHours(branch.opening_hours),
      description: branch.public_description,
      photos: branch.public_photos,
      averageRating: branch.average_rating,
      reviewCount: branch.review_count,
      allowsPreferredBarber: branch.allow_preferred_barber,
    };
  }

  async services(slug: string) {
    const branch = await this.findBranch(slug);
    const result = await this.db.query<{
      id: string;
      name: string;
      price_etb: string;
      description: string | null;
      duration_minutes: number;
    }>(
      `SELECT id,name,price_etb,description,duration_minutes FROM branch_services
       WHERE business_id=$1 AND branch_id=$2 AND is_active ORDER BY name,id`,
      [branch.business_id, branch.branch_id],
    );
    return result.rows.map((service) => ({
      id: service.id,
      name: service.name,
      description: service.description,
      durationMinutes: service.duration_minutes,
      price: service.price_etb,
      currency: "ETB" as const,
    }));
  }

  async barbers(slug: string, serviceId: string) {
    const branch = await this.findBranch(slug);
    const service = await this.db.query(
      `SELECT 1 FROM branch_services WHERE business_id=$1 AND branch_id=$2 AND id=$3 AND is_active`,
      [branch.business_id, branch.branch_id, serviceId],
    );
    if (!service.rowCount) throw new NotFoundException("Service not found");
    if (!branch.allow_preferred_barber) return { enabled: false, barbers: [] };
    const result = await this.db.query<{ id: string; name: string }>(
      `SELECT barber.id,staff.display_name AS name FROM branch_barbers barber
       JOIN barber_service_eligibility eligible ON eligible.business_id=barber.business_id
         AND eligible.branch_id=barber.branch_id AND eligible.barber_id=barber.id
       JOIN staff_memberships membership ON membership.business_id=barber.business_id
         AND membership.branch_id=barber.branch_id AND membership.id=barber.membership_id
       JOIN staff_users staff ON staff.id=membership.user_id
       WHERE barber.business_id=$1 AND barber.branch_id=$2 AND eligible.service_id=$3
         AND membership.role='BARBER' AND membership.status='ACTIVE' AND staff.is_active
       ORDER BY staff.display_name,barber.id`,
      [branch.business_id, branch.branch_id, serviceId],
    );
    return { enabled: true, barbers: result.rows };
  }

  async queue(slug: string) {
    const branch = await this.findBranch(slug);
    const result = await this.db.query<{
      status: "OPEN" | "PAUSED" | null;
      total_waiting: number;
      barbers: {
        name: string;
        waitingCount: number;
        availability: BarberAvailability;
      }[];
    }>(
      `WITH session AS (
         SELECT id,status FROM queue_sessions WHERE business_id=$1 AND branch_id=$2
           AND status IN ('OPEN','PAUSED')
       ), tickets AS (
         SELECT ticket.status,ticket.assigned_barber_id,lane.lane_type,lane.barber_id
         FROM queue_tickets ticket JOIN queue_lanes lane
           ON lane.business_id=ticket.business_id AND lane.branch_id=ticket.branch_id
          AND lane.session_id=ticket.session_id AND lane.id=ticket.lane_id
         JOIN session ON session.id=ticket.session_id
         WHERE ticket.business_id=$1 AND ticket.branch_id=$2
           AND ticket.status IN ('WAITING','CALLED','IN_SERVICE')
       ), barbers AS (
         SELECT barber.id,staff.display_name AS name,
           (SELECT count(*)::integer FROM tickets WHERE status='WAITING' AND
             ((lane_type='DEDICATED' AND barber_id=barber.id) OR
              (lane_type='SHARED' AND assigned_barber_id=barber.id))) AS waiting_count,
           CASE WHEN NOT EXISTS (SELECT 1 FROM session WHERE status='OPEN') THEN 'UNAVAILABLE'
             WHEN barber.on_break THEN 'ON_BREAK'
             WHEN EXISTS (SELECT 1 FROM tickets WHERE assigned_barber_id=barber.id
               AND status IN ('CALLED','IN_SERVICE')) THEN 'BUSY'
             WHEN barber.is_available THEN 'AVAILABLE' ELSE 'UNAVAILABLE' END AS availability
         FROM branch_barbers barber JOIN staff_memberships membership
           ON membership.business_id=barber.business_id AND membership.branch_id=barber.branch_id
          AND membership.id=barber.membership_id
         JOIN staff_users staff ON staff.id=membership.user_id
         WHERE barber.business_id=$1 AND barber.branch_id=$2 AND membership.status='ACTIVE'
           AND membership.role='BARBER' AND staff.is_active
       )
       SELECT (SELECT status::text FROM session) AS status,
         (SELECT count(*)::integer FROM tickets WHERE status='WAITING') AS total_waiting,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('name',name,'waitingCount',waiting_count,
           'availability',availability) ORDER BY name,id) FROM barbers),'[]'::jsonb) AS barbers`,
      [branch.business_id, branch.branch_id],
    );
    const row = result.rows[0]!;
    const availability: QueueAvailability =
      row.status === "PAUSED"
        ? "PAUSED"
        : row.status !== "OPEN"
          ? "CLOSED"
          : row.total_waiting >= branch.queue_capacity
            ? "FULL"
            : "OPEN";
    return {
      totalWaiting: row.total_waiting,
      queueAvailability: availability,
      barbers: row.barbers.map((barber) => ({
        ...barber,
        workload: workloadLabel(barber.waitingCount),
      })),
    };
  }
}
