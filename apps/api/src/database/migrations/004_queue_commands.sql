ALTER TABLE queue_tickets
  ADD COLUMN idempotency_key text,
  ADD CONSTRAINT queue_tickets_idempotency_key_length
    CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 32 AND 128);

CREATE UNIQUE INDEX queue_tickets_idempotency_scope_unique
  ON queue_tickets (business_id, branch_id, session_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE queue_sessions
  ADD COLUMN close_reason text,
  ADD CONSTRAINT queue_sessions_close_reason_length
    CHECK (close_reason IS NULL OR length(btrim(close_reason)) BETWEEN 1 AND 500);
