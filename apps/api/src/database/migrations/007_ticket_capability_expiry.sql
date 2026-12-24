ALTER TABLE queue_tickets
  ADD COLUMN ticket_access_expires_at timestamptz;

ALTER TABLE branches
  ADD COLUMN wait_buffer_minutes integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT branches_wait_buffer_nonnegative CHECK (wait_buffer_minutes >= 0);

UPDATE queue_tickets
SET ticket_access_expires_at = CASE
  WHEN status = 'COMPLETED' THEN service_completed_at + interval '24 hours'
  WHEN status = 'CANCELLED' THEN cancelled_at + interval '24 hours'
  ELSE NULL
END;

CREATE INDEX queue_tickets_capability_expiry_idx
  ON queue_tickets (ticket_access_expires_at)
  WHERE ticket_access_expires_at IS NOT NULL;
