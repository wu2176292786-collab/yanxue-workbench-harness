-- Project layer: one 研学项目 (shared activity data) + its material checklist rows.
-- Generation state stays in `tasks`; project_materials.task_id is a soft link
-- (no FK — tasks may predate/exit independently, and JSONL dev mode has no PG at all).

CREATE TABLE IF NOT EXISTS projects (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NULL,
  name            TEXT NOT NULL,
  school          TEXT NULL,
  theme           TEXT NULL,
  activity_date   TEXT NULL,
  location        TEXT NULL,
  audience        TEXT NULL,
  headcount       INTEGER NULL,
  courses         JSONB NOT NULL DEFAULT '[]'::jsonb,
  logo_upload_id  TEXT NULL,
  brand_color     TEXT NULL,
  extra           JSONB NOT NULL DEFAULT '{}'::jsonb,
  status          TEXT NOT NULL DEFAULT 'active',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_projects_created_at ON projects (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_projects_user_id ON projects (user_id) WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS project_materials (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  material_id TEXT NOT NULL,
  quantity    INTEGER NOT NULL DEFAULT 1,
  specs       JSONB NOT NULL DEFAULT '{}'::jsonb,
  status      TEXT NOT NULL DEFAULT 'pending',
  task_id     TEXT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_project_materials_project ON project_materials (project_id);
