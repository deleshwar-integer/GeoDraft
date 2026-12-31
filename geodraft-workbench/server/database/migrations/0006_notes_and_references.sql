-- Remarks on a project, on one of its drawings, or on a place in it.
CREATE TABLE notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects,
  -- Null for a note on the project as a whole.
  drawing_id text REFERENCES drawings,
  -- A section can be deleted, and come back with a checkpoint. The note stays, so this is not a foreign key.
  section_id uuid,
  -- [longitude, latitude]. json returns exactly the coordinates that were saved.
  point json,
  body text NOT NULL CHECK (body <> ''),
  user_id uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES users,
  -- Deleted notes are only hidden.
  removed_at timestamptz,
  CHECK (drawing_id IS NOT NULL OR (section_id IS NULL AND point IS NULL))
);
CREATE INDEX notes_project ON notes (project_id);

-- Screenshots and other files. The contents are on disk, in the attachments folder, under the id.
CREATE TABLE attachments (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects,
  -- Null for a file of the project as a whole.
  note_id uuid REFERENCES notes,
  name text NOT NULL CHECK (name <> ''),
  type text NOT NULL,
  size integer NOT NULL CHECK (size > 0),
  sha256 text NOT NULL,
  user_id uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);
CREATE INDEX attachments_project ON attachments (project_id);

-- From a project to another one, or to a web page.
CREATE TABLE project_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects,
  linked_project_id uuid REFERENCES projects,
  url text,
  description text NOT NULL DEFAULT '',
  user_id uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((linked_project_id IS NULL) <> (url IS NULL)),
  CHECK (linked_project_id <> project_id)
);
CREATE INDEX project_links_project ON project_links (project_id);

-- Other drawings shown underneath a drawing, read-only.
CREATE TABLE drawing_references (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drawing_id text NOT NULL REFERENCES drawings,
  referenced_id text NOT NULL REFERENCES drawings,
  -- Null follows the latest saved version.
  checkpoint_id uuid REFERENCES checkpoints,
  visible boolean NOT NULL DEFAULT true,
  user_id uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drawing_id, referenced_id),
  CHECK (drawing_id <> referenced_id)
);
