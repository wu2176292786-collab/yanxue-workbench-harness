-- 020_bid.sql — 研学标书域（harness 移植）: 项目、文件、18 项解析结果，以及标书任务记录。
-- Forward-only, re-runnable. 标书任务与旧平台契约结构一致，但只由标书域读写。

CREATE TABLE IF NOT EXISTS tasks (
  id          TEXT PRIMARY KEY,
  state       TEXT NOT NULL,
  user_id     TEXT NULL,
  request     JSONB NOT NULL DEFAULT '{}'::jsonb,
  outputs     JSONB NOT NULL DEFAULT '{}'::jsonb,
  task_body   JSONB NOT NULL DEFAULT '{}'::jsonb,
  log         JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tasks_created_at ON tasks (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_user_id ON tasks (user_id) WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS bid_projects (
  id              TEXT PRIMARY KEY,          -- p_bid_<16 hex>
  tenant_id       TEXT NOT NULL,
  user_id         TEXT NULL,
  name            TEXT NOT NULL,
  school_name     TEXT NULL,
  stage           TEXT NOT NULL DEFAULT 'created',   -- created | parsed | analyzed
  config          JSONB NOT NULL DEFAULT '{}'::jsonb,
  active_file_id  TEXT NULL,
  outline_revision INTEGER NOT NULL DEFAULT 0,
  revision        INTEGER NOT NULL DEFAULT 0,        -- OCC
  archived_at     TIMESTAMPTZ NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bid_projects_tenant_updated ON bid_projects (tenant_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS bid_files (
  id              TEXT PRIMARY KEY,          -- f_bid_<16 hex>
  project_id      TEXT NOT NULL REFERENCES bid_projects(id) ON DELETE CASCADE,
  tenant_id       TEXT NOT NULL,
  role            TEXT NOT NULL DEFAULT 'tender',   -- tender | original_plan | clarification | reference
  filename        TEXT NOT NULL,
  mime_type       TEXT NOT NULL,
  byte_size       BIGINT NOT NULL,
  sha256          TEXT NOT NULL,
  storage_key     TEXT NOT NULL,
  parse_status    TEXT NOT NULL DEFAULT 'pending',  -- pending | parsing | ready | needs_ocr | failed
  parser          TEXT NULL,                         -- pdf | docx | xlsx | text | csv
  markdown_key    TEXT NULL,
  line_count      INTEGER NULL,
  parse_error     JSONB NULL,                        -- {code?, message?, warnings?: string[]}
  parse_task_id   TEXT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bid_files_project_role ON bid_files (project_id, role);

CREATE TABLE IF NOT EXISTS bid_analysis_items (
  id              TEXT PRIMARY KEY,          -- ai_bid_<16 hex>
  project_id      TEXT NOT NULL REFERENCES bid_projects(id) ON DELETE CASCADE,
  file_id         TEXT NOT NULL,             -- 解析项归属文件（不同招标文件互不覆盖）
  tenant_id       TEXT NOT NULL,
  section_id      TEXT NOT NULL DEFAULT '',  -- 主标段为空串（B3 引入真实标段）
  task_id         TEXT NULL,
  item_id         TEXT NOT NULL,
  label           TEXT NOT NULL,
  output_mode     TEXT NOT NULL DEFAULT 'json',
  result_json     JSONB NULL,
  result_markdown TEXT NULL,
  input_signature TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'missing',  -- missing | success | error | edited | stale
  error           TEXT NULL,
  edited_by       TEXT NULL,
  revision        INTEGER NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_bid_analysis_item UNIQUE (project_id, file_id, section_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_bid_analysis_items_project ON bid_analysis_items (project_id, file_id, section_id);
