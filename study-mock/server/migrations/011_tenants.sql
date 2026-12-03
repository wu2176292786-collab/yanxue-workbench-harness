-- 租户隔离（TASK-5.1 / 契约 3 §7）。
-- forward-only：只加列与索引，不改写业务字段；旧数据按契约回填，便于回溯。

-- 1) projects：租户列 + 回填（旧数据归到 userId，缺省 legacy）
ALTER TABLE projects ADD COLUMN IF NOT EXISTS tenant_id TEXT;
UPDATE projects SET tenant_id = COALESCE(user_id, 'legacy') WHERE tenant_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_projects_tenant_created
  ON projects (tenant_id, created_at DESC);

-- 2) templates：种子 tenant_id 保持 NULL（公开），用户模板归租户
ALTER TABLE templates ADD COLUMN IF NOT EXISTS tenant_id TEXT;
UPDATE templates SET tenant_id = user_id WHERE origin = 'user' AND tenant_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_templates_tenant
  ON templates (tenant_id) WHERE tenant_id IS NOT NULL;

-- 3) assets / asset_folders：记录是 JSONB，新增生成列并按 ownerUserId 回填。
--    注意顺序：先加列、再更新 record（更新会触发 STORED 生成列重算）。
ALTER TABLE assets
  ADD COLUMN IF NOT EXISTS tenant_id TEXT
  GENERATED ALWAYS AS (record->>'tenantId') STORED;
UPDATE assets
  SET record = record || jsonb_build_object('tenantId', record->>'ownerUserId')
  WHERE record->>'tenantId' IS NULL AND record->>'ownerUserId' IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_assets_tenant_created
  ON assets (tenant_id, (record->>'createdAt') DESC);

ALTER TABLE asset_folders
  ADD COLUMN IF NOT EXISTS tenant_id TEXT
  GENERATED ALWAYS AS (record->>'tenantId') STORED;
UPDATE asset_folders
  SET record = record || jsonb_build_object('tenantId', record->>'ownerUserId')
  WHERE record->>'tenantId' IS NULL AND record->>'ownerUserId' IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_folders_tenant
  ON asset_folders (tenant_id);
