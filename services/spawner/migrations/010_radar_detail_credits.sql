-- 雷达详情扣费（2026-12-07）：用户点「采用」看原文扣 80 积分。
--
-- 产品决策（用户拍板）：每条公告每个用户首次看都扣，与平台级缓存是否命中
-- 无关；余额不足硬拦截并引导充值——因此这条流水需要一个独立 source 便于
-- 对账时区分 LLM 消费（软约束+欠费）与雷达解锁（硬拦截+足额才放行）。

ALTER TABLE credit_ledger DROP CONSTRAINT IF EXISTS credit_ledger_source_check;
ALTER TABLE credit_ledger ADD CONSTRAINT credit_ledger_source_check
  CHECK (source IN ('text_token', 'image_count', 'daily', 'redemption', 'admin', 'refund', 'reconcile', 'radar_detail'));
