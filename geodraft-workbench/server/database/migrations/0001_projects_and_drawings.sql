-- Never change a migration that has been released. Add the next number instead.

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (name <> ''),
  -- Drawings that were not made in a project. There is one such project at most.
  is_unfiled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_unfiled_project ON projects (is_unfiled) WHERE is_unfiled;

-- One extraction by the engine. Its files are in the engine's run folder of the same name.
CREATE TABLE runs (
  id text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{32}$'),
  project_id uuid NOT NULL REFERENCES projects,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX runs_project ON runs (project_id);

-- The first drawing of a run has the id of the run. Copies get an id of their own.
CREATE TABLE drawings (
  id text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{32}$'),
  project_id uuid NOT NULL REFERENCES projects,
  run_id text NOT NULL REFERENCES runs,
  name text NOT NULL CHECK (name <> ''),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX drawings_project ON drawings (project_id);
CREATE INDEX drawings_run ON drawings (run_id);

-- What a drawing started from. The columns are json, not jsonb, because json returns exactly the text that was saved.
CREATE TABLE drawing_bases (
  drawing_id text PRIMARY KEY REFERENCES drawings,
  revision integer NOT NULL CHECK (revision >= 0),
  document json NOT NULL
);

-- Every confirmed edit, with the coordinates before and after it. Rows are only ever added.
CREATE TABLE drawing_edits (
  drawing_id text NOT NULL REFERENCES drawings,
  -- The revision the edit led to.
  revision integer NOT NULL CHECK (revision > 0),
  operation_id text NOT NULL,
  operation text NOT NULL,
  tag text,
  changes json NOT NULL,
  saved_at timestamptz NOT NULL,
  PRIMARY KEY (drawing_id, revision),
  UNIQUE (drawing_id, operation_id)
);
