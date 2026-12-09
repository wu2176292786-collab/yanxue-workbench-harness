-- 图像工作台第一期：每个项目一份版本化的视觉规范，外加一张确认过的项目主视觉。
-- forward-only。规范与主视觉各存一列 JSONB；spec_revision 单独成列用于「比较并写入」，
-- 防止旧结果覆盖新编辑。主视觉不参与版本号：换主视觉不会让别的物料变成「按旧规范生成」。
-- 项目删除时由应用层同步删除（projects 表在 JSONL 模式下不存在，这里不建外键）。
CREATE TABLE IF NOT EXISTS project_visual (
  project_id    TEXT PRIMARY KEY,
  tenant_id     TEXT,
  spec_revision INTEGER NOT NULL DEFAULT 0 CHECK (spec_revision >= 0),
  spec          JSONB,
  hero          JSONB,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_visual_tenant ON project_visual (tenant_id);
