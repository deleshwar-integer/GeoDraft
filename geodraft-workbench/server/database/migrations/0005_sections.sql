-- Areas inside a drawing that divide the work. They change nothing in the drawing itself.
CREATE TABLE sections (
  drawing_id text NOT NULL REFERENCES drawings,
  -- A copied drawing keeps these ids, so that a checkpoint fits both.
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  -- The order in the list.
  number integer NOT NULL CHECK (number > 0),
  name text NOT NULL CHECK (name <> ''),
  -- One or more outlines: [[[longitude, latitude], ...], ...]. json returns exactly the coordinates that were saved.
  area json NOT NULL,
  color text NOT NULL,
  status text NOT NULL DEFAULT 'not-started' CHECK (status IN ('not-started', 'in-progress', 'in-review', 'done')),
  responsible_id uuid REFERENCES users,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (drawing_id, id)
);

-- The sections as they were. Null in a checkpoint from before there were sections.
ALTER TABLE checkpoints ADD COLUMN sections json;
