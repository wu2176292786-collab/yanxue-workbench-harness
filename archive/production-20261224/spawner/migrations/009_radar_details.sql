-- 商机雷达 v2（2026-12-07）：公告详情缓存与「采用」。
--
-- 详情只在剑鱼付费接口里（每次 20 剑鱼币），所以：
-- - radar_notice_details 是平台级共享缓存：任何用户采用过，全平台再看不再扣费；
-- - 是否可看详情按用户「采用」控制（radar_followups.adopted_at），采用时才可能触发付费抓取；
-- - 详情抓取与监测检索共用平台每日调用上限（engine.callsToday 合并计数）。

CREATE TABLE radar_notice_details (
  notice_id   text PRIMARY KEY REFERENCES radar_notices (notice_id) ON DELETE CASCADE,
  detail      jsonb NOT NULL,
  fetched_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE radar_followups ADD COLUMN adopted_at timestamptz;
