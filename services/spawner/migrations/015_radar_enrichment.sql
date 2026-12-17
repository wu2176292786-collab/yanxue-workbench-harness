-- 自动化丰富管线（2026-12-17）：新命中公告后台免费补齐联系方式/预算/截止时间。
-- enrich 结果按 notice 持久化，UI 直接读取；不重跑——公开信息会过期，用户手动刷新。

CREATE TABLE IF NOT EXISTS radar_notice_enrichment (
  notice_id     TEXT PRIMARY KEY,
  -- 提取到的联系方式：[{phones, emails, source, channel}]
  hits          JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- 瀑布各层尝试记录：[{channel, ok, note}]
  attempts      JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- 从全文（tier0/tier1.5）提取的预算（分）与截止时间；null 表示未找到
  budget_cny    BIGINT,
  deadline_at   TIMESTAMPTZ,
  -- 状态：done=完成（含零命中） / running / failed
  status        TEXT NOT NULL DEFAULT 'done',
  error         TEXT,
  enriched_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS radar_notice_enrichment_status ON radar_notice_enrichment(status, enriched_at DESC);
