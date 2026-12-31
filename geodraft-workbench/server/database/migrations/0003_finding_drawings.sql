-- What a project is about. Empty until someone fills it in.
ALTER TABLE projects ADD COLUMN number text NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN client text NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN location text NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN description text NOT NULL DEFAULT '';

-- Archived projects and drawings are only hidden from the lists. Nothing is deleted.
ALTER TABLE projects ADD COLUMN archived_at timestamptz;
ALTER TABLE drawings ADD COLUMN archived_at timestamptz;

-- The drawing that a copy was made from.
ALTER TABLE drawings ADD COLUMN copied_from text REFERENCES drawings;

-- Where each person left each drawing: map position, visible layers and step. Null until they have looked at it.
CREATE TABLE workspace_states (
  user_id uuid NOT NULL REFERENCES users,
  drawing_id text NOT NULL REFERENCES drawings,
  opened_at timestamptz NOT NULL DEFAULT now(),
  view jsonb,
  PRIMARY KEY (user_id, drawing_id)
);
