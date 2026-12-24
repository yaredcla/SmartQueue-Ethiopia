CREATE TYPE queue_session_status AS ENUM ('OPEN', 'PAUSED', 'CLOSED');
CREATE TYPE queue_lane_type AS ENUM ('SHARED', 'DEDICATED');
CREATE TYPE queue_ticket_status AS ENUM (
  'WAITING', 'CALLED', 'IN_SERVICE', 'COMPLETED', 'CANCELLED'
);
CREATE TYPE queue_join_source AS ENUM ('CUSTOMER', 'WALK_IN');

-- Composite keys make tenant and branch scope part of every operational reference.
ALTER TABLE staff_memberships
  ADD CONSTRAINT staff_memberships_scope_id_unique
  UNIQUE (business_id, branch_id, id);

CREATE TABLE branch_services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 1 AND 480),
  price_etb numeric(12,2) NOT NULL DEFAULT 0 CHECK (price_etb >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id)
    REFERENCES branches(business_id, id) ON DELETE RESTRICT
);
CREATE INDEX branch_services_active_idx
  ON branch_services (business_id, branch_id, name) WHERE is_active;

CREATE TABLE branch_barbers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  is_available boolean NOT NULL DEFAULT true,
  available_since timestamptz NOT NULL DEFAULT now(),
  on_break boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, id),
  UNIQUE (business_id, branch_id, membership_id),
  FOREIGN KEY (business_id, branch_id)
    REFERENCES branches(business_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, branch_id, membership_id)
    REFERENCES staff_memberships(business_id, branch_id, id) ON DELETE RESTRICT
);
CREATE INDEX branch_barbers_available_idx
  ON branch_barbers (business_id, branch_id, available_since, id)
  WHERE is_available AND NOT on_break;

CREATE TABLE barber_service_eligibility (
  business_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  barber_id uuid NOT NULL,
  service_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, branch_id, barber_id, service_id),
  FOREIGN KEY (business_id, branch_id, barber_id)
    REFERENCES branch_barbers(business_id, branch_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, branch_id, service_id)
    REFERENCES branch_services(business_id, branch_id, id) ON DELETE RESTRICT
);

CREATE TABLE queue_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  operating_date date NOT NULL,
  status queue_session_status NOT NULL DEFAULT 'OPEN',
  scheduled_close_at timestamptz,
  next_ticket_number integer NOT NULL DEFAULT 1 CHECK (next_ticket_number > 0),
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  created_by_user_id uuid REFERENCES staff_users(id) ON DELETE RESTRICT,
  UNIQUE (business_id, branch_id, id),
  FOREIGN KEY (business_id, branch_id)
    REFERENCES branches(business_id, id) ON DELETE RESTRICT,
  CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL))
);
CREATE UNIQUE INDEX queue_sessions_one_open_per_branch
  ON queue_sessions (business_id, branch_id)
  WHERE status IN ('OPEN', 'PAUSED');
CREATE INDEX queue_sessions_history_idx
  ON queue_sessions (business_id, branch_id, operating_date DESC);

CREATE TABLE queue_lanes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  session_id uuid NOT NULL,
  lane_type queue_lane_type NOT NULL,
  barber_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, branch_id, session_id, id),
  UNIQUE NULLS NOT DISTINCT (session_id, lane_type, barber_id),
  FOREIGN KEY (business_id, branch_id, session_id)
    REFERENCES queue_sessions(business_id, branch_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, branch_id, barber_id)
    REFERENCES branch_barbers(business_id, branch_id, id) ON DELETE RESTRICT,
  CHECK ((lane_type = 'SHARED' AND barber_id IS NULL)
      OR (lane_type = 'DEDICATED' AND barber_id IS NOT NULL))
);

CREATE TABLE queue_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  session_id uuid NOT NULL,
  lane_id uuid NOT NULL,
  ticket_number integer NOT NULL CHECK (ticket_number > 0),
  queue_order bigint NOT NULL CHECK (queue_order > 0),
  status queue_ticket_status NOT NULL DEFAULT 'WAITING',
  customer_name text NOT NULL CHECK (length(btrim(customer_name)) BETWEEN 1 AND 160),
  phone_e164 text NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  service_id uuid NOT NULL,
  service_name_snapshot text NOT NULL CHECK (length(btrim(service_name_snapshot)) BETWEEN 1 AND 120),
  service_duration_minutes_snapshot integer NOT NULL CHECK (service_duration_minutes_snapshot BETWEEN 1 AND 480),
  preferred_barber_id uuid,
  assigned_barber_id uuid,
  join_source queue_join_source NOT NULL,
  miss_count smallint NOT NULL DEFAULT 0 CHECK (miss_count BETWEEN 0 AND 2),
  ticket_access_token_hash bytea NOT NULL UNIQUE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  called_at timestamptz,
  service_started_at timestamptz,
  service_completed_at timestamptz,
  cancelled_at timestamptz,
  created_by_user_id uuid REFERENCES staff_users(id) ON DELETE RESTRICT,
  UNIQUE (business_id, branch_id, session_id, ticket_number),
  UNIQUE (business_id, branch_id, session_id, lane_id, queue_order),
  FOREIGN KEY (business_id, branch_id, session_id)
    REFERENCES queue_sessions(business_id, branch_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, branch_id, session_id, lane_id)
    REFERENCES queue_lanes(business_id, branch_id, session_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, branch_id, service_id)
    REFERENCES branch_services(business_id, branch_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, branch_id, preferred_barber_id)
    REFERENCES branch_barbers(business_id, branch_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (business_id, branch_id, assigned_barber_id)
    REFERENCES branch_barbers(business_id, branch_id, id) ON DELETE RESTRICT,
  CHECK (status NOT IN ('IN_SERVICE', 'COMPLETED') OR service_started_at IS NOT NULL),
  CHECK ((status = 'COMPLETED') = (service_completed_at IS NOT NULL)),
  CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL))
);
CREATE INDEX queue_tickets_lane_order_idx
  ON queue_tickets (business_id, branch_id, session_id, lane_id, queue_order)
  WHERE status IN ('WAITING', 'CALLED', 'IN_SERVICE');
CREATE INDEX queue_tickets_assignment_idx
  ON queue_tickets (business_id, branch_id, session_id, assigned_barber_id, status);
CREATE UNIQUE INDEX queue_tickets_one_active_phone_per_branch
  ON queue_tickets (business_id, branch_id, phone_e164)
  WHERE status IN ('WAITING', 'CALLED', 'IN_SERVICE');

CREATE TABLE queue_outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  session_id uuid NOT NULL,
  event_type text NOT NULL CHECK (length(btrim(event_type)) BETWEEN 1 AND 120),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  FOREIGN KEY (business_id, branch_id, session_id)
    REFERENCES queue_sessions(business_id, branch_id, id) ON DELETE RESTRICT
);
CREATE INDEX queue_outbox_pending_idx
  ON queue_outbox_events (created_at, id) WHERE published_at IS NULL;
