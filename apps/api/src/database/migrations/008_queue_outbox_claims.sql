ALTER TABLE queue_outbox_events
  ADD COLUMN claimed_at timestamptz,
  ADD COLUMN claim_owner uuid;
