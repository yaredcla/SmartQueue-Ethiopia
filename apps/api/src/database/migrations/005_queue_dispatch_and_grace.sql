ALTER TABLE branches
  ADD COLUMN missed_turn_grace_period_minutes integer NOT NULL DEFAULT 5,
  ADD CONSTRAINT branches_missed_turn_grace_positive
    CHECK (missed_turn_grace_period_minutes > 0);

ALTER TABLE queue_tickets
  ADD COLUMN missed_grace_seconds_remaining bigint NOT NULL DEFAULT 0,
  ADD COLUMN missed_grace_started_at timestamptz,
  ADD COLUMN missed_grace_seconds_snapshot bigint NOT NULL DEFAULT 0,
  ADD CONSTRAINT queue_tickets_grace_nonnegative
    CHECK (missed_grace_seconds_remaining >= 0 AND missed_grace_seconds_snapshot >= 0);

CREATE INDEX queue_tickets_called_grace_idx
  ON queue_tickets (business_id, branch_id, session_id, missed_grace_started_at)
  WHERE status='CALLED';
