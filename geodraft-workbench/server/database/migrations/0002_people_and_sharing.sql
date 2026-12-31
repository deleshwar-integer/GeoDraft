CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (name <> ''),
  email text NOT NULL UNIQUE CHECK (email = lower(email) AND email <> ''),
  -- The account's object id in Microsoft 365. Empty until the first sign-in.
  microsoft_id text UNIQUE,
  role text NOT NULL CHECK (role IN ('engineer', 'admin')),
  is_active boolean NOT NULL DEFAULT true,
  -- Made for development login.
  is_test boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz
);

CREATE TABLE invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email) AND email <> ''),
  role text NOT NULL CHECK (role IN ('engineer', 'admin')),
  invited_by uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE TABLE sessions (
  -- SHA-256 of the token in the browser's cookie, so that a copy of this table lets nobody in.
  token_hash bytea PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users,
  -- How the person signed in. A session does not outlive a change of the login method.
  login text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

ALTER TABLE projects ADD COLUMN visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'team'));
-- The project that takes a person's drawings when they choose no other.
ALTER TABLE projects ADD COLUMN personal_for uuid UNIQUE REFERENCES users;
-- The one project for everybody's unfiled drawings goes to the first admin when the server starts.
DROP INDEX one_unfiled_project;
ALTER TABLE projects DROP COLUMN is_unfiled;

CREATE TABLE project_members (
  project_id uuid NOT NULL REFERENCES projects,
  user_id uuid NOT NULL REFERENCES users,
  access text NOT NULL CHECK (access IN ('viewer', 'reviewer', 'editor', 'owner')),
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX project_members_user ON project_members (user_id);

ALTER TABLE runs ADD COLUMN created_by uuid REFERENCES users;
ALTER TABLE runs ADD COLUMN status text NOT NULL DEFAULT 'success' CHECK (status IN ('running', 'success', 'failure'));

-- Empty for edits from before there was a login.
ALTER TABLE drawing_edits ADD COLUMN user_id uuid REFERENCES users;

-- Who is editing a drawing. A lock without activity for some minutes no longer counts.
CREATE TABLE drawing_locks (
  drawing_id text PRIMARY KEY REFERENCES drawings,
  user_id uuid NOT NULL REFERENCES users,
  active_at timestamptz NOT NULL DEFAULT now(),
  requested_by uuid REFERENCES users
);

-- Work of the engine outside any project, such as a field scan. Only the person who started it can read it.
CREATE TABLE engine_tasks (
  id text PRIMARY KEY,
  kind text NOT NULL,
  user_id uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE activity_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  user_id uuid REFERENCES users,
  action text NOT NULL,
  project_id uuid REFERENCES projects,
  drawing_id text,
  details jsonb
);
CREATE INDEX activity_log_project ON activity_log (project_id, at);
