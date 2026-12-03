-- TASK-3.3：实例生命周期所需的表结构调整。
--
-- 预热实例（prewarmed）尚未绑定租户，因此 user_id / tenant_id 必须允许为空；
-- 绑定租户时按契约 §9.2 销毁预热行、为租户新建实例行，不复用旧行。
-- host_port 记录本机 macOS/测试场景下 127.0.0.1 映射端口；生产 container-ip
-- 模式留空。端口不是秘密，但也不是稳定契约（容器重建后变化）。

ALTER TABLE instances ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE instances ALTER COLUMN tenant_id DROP NOT NULL;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS host_port integer;

-- 预热池按创建时间取最旧的一个回收。
CREATE INDEX IF NOT EXISTS instances_prewarmed_created_idx
  ON instances (created_at)
  WHERE status = 'prewarmed';

-- 查询「某租户的最近一次实例」以复用 host / volume（含 stopped / failed）。
CREATE INDEX IF NOT EXISTS instances_tenant_recent_idx
  ON instances (tenant_id, created_at DESC)
  WHERE tenant_id IS NOT NULL;
