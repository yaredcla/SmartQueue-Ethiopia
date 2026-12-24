CREATE TYPE business_approval_status AS ENUM ('PENDING_APPROVAL', 'APPROVED');

CREATE TABLE platform_admin_users (
  user_id uuid PRIMARY KEY REFERENCES staff_users(id) ON DELETE RESTRICT,
  granted_at timestamptz NOT NULL DEFAULT now(),
  granted_by_user_id uuid REFERENCES platform_admin_users(user_id) ON DELETE RESTRICT
);

ALTER TABLE businesses
  ADD COLUMN approval_status business_approval_status NOT NULL DEFAULT 'PENDING_APPROVAL',
  ADD COLUMN approved_at timestamptz,
  ADD COLUMN approved_by_platform_admin_id uuid REFERENCES platform_admin_users(user_id) ON DELETE RESTRICT,
  ADD CONSTRAINT businesses_approval_consistency CHECK (
    (approval_status = 'PENDING_APPROVAL' AND approved_at IS NULL AND approved_by_platform_admin_id IS NULL)
    OR (approval_status = 'APPROVED' AND approved_at IS NOT NULL AND approved_by_platform_admin_id IS NOT NULL)
  );

ALTER TABLE branches
  ADD COLUMN address text,
  ADD COLUMN contact_phone text,
  ADD COLUMN opening_hours jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN trial_started_at timestamptz,
  ADD COLUMN trial_ends_at timestamptz,
  ADD CONSTRAINT branches_opening_hours_object CHECK (jsonb_typeof(opening_hours) = 'object'),
  ADD CONSTRAINT branches_trial_consistency CHECK (
    (trial_started_at IS NULL AND trial_ends_at IS NULL)
    OR (trial_started_at IS NOT NULL AND trial_ends_at = trial_started_at + interval '14 days')
  );

ALTER TABLE staff_memberships
  DROP CONSTRAINT staff_memberships_user_id_business_id_branch_id_key;
CREATE UNIQUE INDEX staff_memberships_one_active_scope
  ON staff_memberships (user_id, business_id, branch_id) NULLS NOT DISTINCT
  WHERE status = 'ACTIVE';

CREATE TABLE staff_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  email text NOT NULL CHECK (email = lower(btrim(email))),
  role staff_role NOT NULL CHECK (role <> 'OWNER'),
  token_hash bytea NOT NULL UNIQUE,
  invited_by_user_id uuid NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  sent_at timestamptz,
  FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id) ON DELETE RESTRICT,
  CHECK (expires_at > created_at),
  CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);
CREATE INDEX staff_invitations_scope_email_idx
  ON staff_invitations (business_id, branch_id, email, created_at DESC);
CREATE INDEX staff_invitations_active_expiry_idx
  ON staff_invitations (expires_at) WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE TABLE password_reset_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
  token_hash bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK (used_at IS NULL OR revoked_at IS NULL)
);
CREATE INDEX password_reset_tokens_active_user_idx
  ON password_reset_tokens (user_id, expires_at) WHERE used_at IS NULL AND revoked_at IS NULL;

CREATE OR REPLACE FUNCTION reject_audit_log_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit logs are append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER audit_logs_reject_update_delete
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION reject_audit_log_mutation();
CREATE TRIGGER audit_logs_reject_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_log_mutation();
