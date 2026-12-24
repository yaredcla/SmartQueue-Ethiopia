CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE staff_role AS ENUM ('OWNER', 'MANAGER', 'RECEPTIONIST', 'BARBER');
CREATE TYPE membership_status AS ENUM ('ACTIVE', 'SUSPENDED', 'REVOKED');

CREATE TABLE businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  timezone text NOT NULL DEFAULT 'Africa/Addis_Ababa',
  currency char(3) NOT NULL DEFAULT 'ETB',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);

CREATE TABLE staff_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 160),
  password_hash text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT staff_users_email_normalized CHECK (email = lower(btrim(email)))
);
CREATE UNIQUE INDEX staff_users_email_unique ON staff_users (email);

CREATE TABLE staff_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  branch_id uuid,
  role staff_role NOT NULL,
  status membership_status NOT NULL DEFAULT 'ACTIVE',
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id) ON DELETE RESTRICT,
  CONSTRAINT owner_is_business_wide CHECK ((role = 'OWNER' AND branch_id IS NULL) OR (role <> 'OWNER' AND branch_id IS NOT NULL)),
  UNIQUE NULLS NOT DISTINCT (user_id, business_id, branch_id)
);
CREATE INDEX staff_memberships_user_business_idx ON staff_memberships (user_id, business_id, status);
CREATE INDEX staff_memberships_branch_idx ON staff_memberships (business_id, branch_id, status);

CREATE TABLE staff_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  session_token_hash bytea NOT NULL UNIQUE,
  csrf_token_hash bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  user_agent text,
  CHECK (expires_at > created_at)
);
CREATE INDEX staff_sessions_user_active_idx ON staff_sessions (user_id, expires_at) WHERE revoked_at IS NULL;

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid REFERENCES staff_users(id) ON DELETE SET NULL,
  business_id uuid REFERENCES businesses(id) ON DELETE RESTRICT,
  branch_id uuid,
  action text NOT NULL CHECK (length(btrim(action)) BETWEEN 1 AND 120),
  resource_type text NOT NULL CHECK (length(btrim(resource_type)) BETWEEN 1 AND 120),
  resource_id text,
  reason text,
  before_state jsonb,
  after_state jsonb,
  request_id text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id) ON DELETE RESTRICT
);
CREATE INDEX audit_logs_scope_time_idx ON audit_logs (business_id, branch_id, occurred_at DESC);
CREATE INDEX audit_logs_actor_time_idx ON audit_logs (actor_user_id, occurred_at DESC);

