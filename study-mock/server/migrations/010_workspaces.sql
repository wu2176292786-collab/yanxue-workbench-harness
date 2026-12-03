-- Team collaboration v1: workspace root, memberships, phone invites, ownership
-- extension on projects/assets/templates.
--
-- Design: COLLAB-ENTERPRISE-REFS.md §5.2 / §6. No code is copied from the
-- surveyed AGPL/BSL/EE projects; only the data shape was used as a reference.

CREATE TABLE IF NOT EXISTS workspaces (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL DEFAULT 'team' CHECK (kind IN ('personal', 'team')),
  brand_color   TEXT NULL,
  logo_asset_id TEXT NULL,
  plan          TEXT NOT NULL DEFAULT 'free',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- One personal workspace per user.
CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_personal_owner
  ON workspaces (owner_user_id) WHERE kind = 'personal';
CREATE INDEX IF NOT EXISTS idx_workspaces_owner ON workspaces (owner_user_id);

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'editor', 'viewer')),
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active')),
  invited_by   TEXT NULL,
  joined_at    TIMESTAMPTZ NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON workspace_members (user_id, status);

CREATE TABLE IF NOT EXISTS workspace_invites (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  phone        TEXT NOT NULL,
  role         TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
  token_hash   TEXT NOT NULL UNIQUE,
  invited_by   TEXT NOT NULL,
  expires_at   TIMESTAMPTZ NOT NULL,
  accepted_at  TIMESTAMPTZ NULL,
  accepted_by  TEXT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_workspace_invites_phone
  ON workspace_invites (phone, accepted_at, expires_at);
CREATE INDEX IF NOT EXISTS idx_workspace_invites_workspace
  ON workspace_invites (workspace_id, created_at DESC);

-- Ownership extension: NULL = personal/legacy (visible by user_id as before).
-- origin='seed' templates keep workspace_id NULL = official public templates.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS workspace_id TEXT NULL;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS anon_key TEXT NULL;
CREATE INDEX IF NOT EXISTS idx_projects_workspace ON projects (workspace_id, created_at DESC) WHERE workspace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_projects_anon_key ON projects (anon_key) WHERE anon_key IS NOT NULL;

ALTER TABLE templates ADD COLUMN IF NOT EXISTS workspace_id TEXT NULL;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS anon_key TEXT NULL;
CREATE INDEX IF NOT EXISTS idx_templates_workspace ON templates (workspace_id) WHERE workspace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_templates_anon_key ON templates (anon_key) WHERE anon_key IS NOT NULL;

-- Assets store their entity as JSONB; expose workspace/anon ownership as
-- generated columns so list/visibility filters stay index-backed.
ALTER TABLE assets ADD COLUMN IF NOT EXISTS workspace_id TEXT
  GENERATED ALWAYS AS (record->>'workspaceId') STORED;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS anon_key TEXT
  GENERATED ALWAYS AS (record->>'anonKey') STORED;
CREATE INDEX IF NOT EXISTS idx_assets_workspace_created
  ON assets (workspace_id, (record->>'createdAt') DESC) WHERE workspace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_assets_anon_key ON assets (anon_key) WHERE anon_key IS NOT NULL;
