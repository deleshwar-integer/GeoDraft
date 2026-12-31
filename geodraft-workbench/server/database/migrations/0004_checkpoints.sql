-- Versions of a drawing to come back to. Rows are only ever added.
CREATE TABLE checkpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drawing_id text NOT NULL REFERENCES drawings,
  -- The revision the drawing was at.
  revision integer NOT NULL CHECK (revision >= 0),
  name text NOT NULL CHECK (name <> ''),
  comment text NOT NULL DEFAULT '',
  -- 'manual' was made by a person. The others were made before a restore, before discarding all edits, and at an export.
  kind text NOT NULL CHECK (kind IN ('manual', 'restore', 'discard', 'export')),
  -- The whole drawing, so that a checkpoint does not depend on the edits before it. json returns exactly the text that was saved.
  document json NOT NULL,
  user_id uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX checkpoints_drawing ON checkpoints (drawing_id, revision);
