-- 研学策划工作台（Study Planning Studio）：每个项目一份版本化的策划文档。
-- forward-only。文档整体存 JSONB；revision 单独成列用于「比较并写入」，防止旧结果覆盖新编辑。
-- 项目删除时由应用层同步删除（projects 表在 JSONL 模式下不存在，这里不建外键）。
CREATE TABLE IF NOT EXISTS project_planning (
  project_id  TEXT PRIMARY KEY,
  tenant_id   TEXT,
  revision    INTEGER NOT NULL CHECK (revision >= 1),
  doc         JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_planning_tenant ON project_planning (tenant_id);
