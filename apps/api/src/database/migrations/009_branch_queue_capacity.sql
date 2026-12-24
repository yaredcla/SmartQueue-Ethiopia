ALTER TABLE branches
  ADD COLUMN queue_capacity integer NOT NULL DEFAULT 20,
  ADD CONSTRAINT branches_queue_capacity_positive CHECK (queue_capacity > 0);
