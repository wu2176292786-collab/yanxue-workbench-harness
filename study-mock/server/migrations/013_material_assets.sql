-- 物料归档（2026-12-05，P0-3）：项目物料在素材中心登记后关联真实 asset id。
-- 之前只有 task_id（旧生成管线遗留）和 status 字符串；没有字段能证明
-- “这个物料已经有可下载的成品”。asset_id 是 Agent 登记成功后的唯一凭据。
ALTER TABLE project_materials
  ADD COLUMN IF NOT EXISTS asset_id TEXT NULL;

-- 按素材反查物料（“这个素材属于哪个项目的哪一行”）。
CREATE INDEX IF NOT EXISTS idx_project_materials_asset
  ON project_materials (asset_id)
  WHERE asset_id IS NOT NULL;
