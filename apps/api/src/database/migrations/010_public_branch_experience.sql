ALTER TABLE businesses ADD COLUMN logo_url text;

ALTER TABLE branches
  ADD COLUMN public_slug text NOT NULL DEFAULT gen_random_uuid()::text,
  ADD COLUMN public_description text,
  ADD COLUMN public_photos text[] NOT NULL DEFAULT '{}',
  ADD COLUMN allow_preferred_barber boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT branches_public_slug_format
    CHECK (public_slug ~ '^[a-z0-9][a-z0-9-]{0,158}[a-z0-9]$'),
  ADD CONSTRAINT branches_public_photos_limit CHECK (cardinality(public_photos) <= 5),
  ADD CONSTRAINT branches_public_slug_unique UNIQUE (public_slug);

-- A review can only reference a completed ticket in the same branch.
ALTER TABLE queue_tickets ADD CONSTRAINT queue_tickets_scope_id_status_unique
  UNIQUE (business_id, branch_id, id, status);

CREATE TABLE ticket_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  ticket_id uuid NOT NULL UNIQUE,
  ticket_status queue_ticket_status NOT NULL DEFAULT 'COMPLETED' CHECK (ticket_status = 'COMPLETED'),
  rating smallint CHECK (rating BETWEEN 1 AND 5),
  comment text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (rating IS NOT NULL OR NULLIF(btrim(comment), '') IS NOT NULL),
  FOREIGN KEY (business_id, branch_id, ticket_id, ticket_status)
    REFERENCES queue_tickets(business_id, branch_id, id, status) ON DELETE RESTRICT
);
CREATE INDEX ticket_feedback_branch_idx ON ticket_feedback (business_id, branch_id);
