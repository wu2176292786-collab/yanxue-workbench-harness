-- 薄积分层 v1（2026-12-04）：钱包 / 不可变流水 / 兑换码 / 每日免费额度 / 定价表。
--
-- 设计纪律（R4-BILLING-REFS.md）：
-- - 流水只增不改：credit_ledger 由触发器拒绝 UPDATE/DELETE；余额只是流水的缓存。
-- - 成本与售价分离：同一行同时记 cost_cny（上游成本）与 price_credits（用户价）。
-- - 余额永不为负：钱包 balance_credits 有 CHECK >= 0；扣费先免费额度、后付费余额，
--   不足的部分记 uncovered_credits（欠费），不把余额压成负数。
-- - 不存任何明文兑换码：只存 SHA-256 与尾号提示。
--
-- 1 积分 = ¥0.1（老板拍板）。文本用户价 = 成本价 ×1.2 折积分：
--   credits_per_1M = cost_cny_per_1M × text_markup / cny_per_credit。
--   例：M3.1-Flash 输入 ¥1.00/M → 1.00 × 1.2 / 0.1 = 12 积分/M token。
-- 生图统一 10 积分/张（¥1.0/张）。成本价仅用于内部核算，不对用户展示。

CREATE TABLE credit_wallets (
  user_id           text PRIMARY KEY,
  tenant_id         text NOT NULL,
  -- 付费余额（充值/兑换/管理员调整/退款）。免费额度单独一列，见 free_remaining。
  balance_credits   numeric(18,6) NOT NULL DEFAULT 0 CHECK (balance_credits >= 0),
  -- 当日免费额度剩余；每天 00:00（Asia/Shanghai）补满到 daily_free_credits。
  free_remaining    numeric(18,6) NOT NULL DEFAULT 0 CHECK (free_remaining >= 0),
  free_day          text,
  -- 余额不足时未覆盖的用户价（欠费）；不抵减余额，单独显示与对账。
  arrears_credits   numeric(18,6) NOT NULL DEFAULT 0 CHECK (arrears_credits >= 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX credit_wallets_tenant_idx ON credit_wallets (tenant_id);

CREATE TABLE credit_ledger (
  id                 bigserial PRIMARY KEY,
  -- 故意不设外键：用户删除后财务流水仍保留（与 audit_log 同口径）。
  user_id            text NOT NULL,
  tenant_id          text,
  kind               text NOT NULL CHECK (kind IN (
                       'consume', 'grant_free', 'grant_paid', 'adjust', 'refund', 'expire')),
  source             text NOT NULL CHECK (source IN (
                       'text_token', 'image_count', 'daily', 'redemption', 'admin', 'refund', 'reconcile')),
  -- 对「付费余额」的有符号增量：消费为负，充值/调整为带符号值，免费额度为 0。
  amount_credits     numeric(18,6) NOT NULL DEFAULT 0,
  -- 本事件完整的用户价（正数），与 amount_credits 分开记，便于审计售价策略。
  price_credits      numeric(18,6) NOT NULL DEFAULT 0,
  -- 本事件的上游成本（人民币）；生图按定价表的单张成本估算，文本来自 LiteLLM spend。
  cost_cny           numeric(18,6) NOT NULL DEFAULT 0,
  free_credits       numeric(18,6) NOT NULL DEFAULT 0,
  paid_credits       numeric(18,6) NOT NULL DEFAULT 0,
  uncovered_credits  numeric(18,6) NOT NULL DEFAULT 0,
  model              text,
  input_tokens       bigint,
  output_tokens      bigint,
  image_count        integer,
  ref_id             text,
  detail             jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Asia/Shanghai 自然日（YYYY-MM-DD），所有按日聚合都走这一列，避免时区歧义。
  day                text NOT NULL,
  expires_at         timestamptz,
  -- 幂等键全局唯一：消费按 LiteLLM request_id / 生图事件 id，赠送按天，兑换按码 id。
  idempotency_key    text NOT NULL UNIQUE,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX credit_ledger_user_day_idx ON credit_ledger (user_id, day);
CREATE INDEX credit_ledger_day_idx ON credit_ledger (day);
CREATE INDEX credit_ledger_idempotency_idx ON credit_ledger (idempotency_key);

-- 不可变流水：任何 UPDATE / DELETE 都直接报错（连管理员也不能改历史账）。
CREATE FUNCTION credit_ledger_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'credit_ledger is append-only (attempted %)', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER credit_ledger_no_update_delete
  BEFORE UPDATE OR DELETE ON credit_ledger
  FOR EACH ROW EXECUTE FUNCTION credit_ledger_append_only();

-- 每日免费额度发放记录：主键 (user_id, day) 天然保证每人每天只发一次。
CREATE TABLE credit_daily_grants (
  user_id      text NOT NULL,
  day          text NOT NULL,
  credits      numeric(18,6) NOT NULL CHECK (credits >= 0),
  ledger_id    bigint,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day)
);

CREATE TABLE credit_redemptions (
  id                  text PRIMARY KEY,
  code_hash           text NOT NULL UNIQUE,
  code_hint           text NOT NULL,
  credits             numeric(18,6) NOT NULL CHECK (credits > 0),
  note                text,
  created_by          text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz,
  revoked_at          timestamptz,
  redeemed_by_user_id text,
  redeemed_at         timestamptz
);

CREATE INDEX credit_redemptions_created_idx ON credit_redemptions (created_at DESC);
CREATE INDEX credit_redemptions_redeemed_idx ON credit_redemptions (redeemed_by_user_id);

-- 定价表（用户价）与成本基准（LiteLLM 成本配置的双写源）。
-- 文本：cost_*_cny_per_mtok 是上游人民币成本；*_credits_per_mtok 是用户价。
-- 生图：cost_image_cny 是单张成本估算；image_credits 是单张用户价。
CREATE TABLE credit_pricing (
  model                        text PRIMARY KEY,
  kind                         text NOT NULL CHECK (kind IN ('text', 'image')),
  cost_input_cny_per_mtok      numeric(18,6),
  cost_output_cny_per_mtok     numeric(18,6),
  cost_image_cny               numeric(18,6),
  input_credits_per_mtok       numeric(18,6),
  output_credits_per_mtok      numeric(18,6),
  image_credits                numeric(18,6),
  -- true = 管理员显式覆盖用户价，不再随成本/倍率自动推导。
  credits_overridden           boolean NOT NULL DEFAULT false,
  updated_at                   timestamptz NOT NULL DEFAULT now(),
  updated_by                   text
);

-- 全局参数（单行）。
CREATE TABLE credit_settings (
  id                  boolean PRIMARY KEY DEFAULT true CHECK (id),
  cny_per_credit      numeric(18,6) NOT NULL DEFAULT 0.1 CHECK (cny_per_credit > 0),
  text_markup         numeric(18,6) NOT NULL DEFAULT 1.2 CHECK (text_markup > 0),
  daily_free_credits  numeric(18,6) NOT NULL DEFAULT 50 CHECK (daily_free_credits >= 0),
  usd_per_cny         numeric(18,10) NOT NULL DEFAULT 0.139 CHECK (usd_per_cny > 0),
  -- LiteLLM 成本配置双写状态：not_configured / staged / written / applied / failed
  litellm_sync_status text NOT NULL DEFAULT 'not_configured',
  litellm_synced_at   timestamptz,
  litellm_sync_detail text,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- 记账游标：生图 Redis Stream 的最后处理 id；LiteLLM 每日清零的 last day。
CREATE TABLE credit_ingest_state (
  source      text PRIMARY KEY,
  cursor      text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO credit_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

-- 初始定价（2026-12-04 定版，见 deploy/gateway/PRICING.md）。
-- 用户价按默认 1 积分=¥0.1、文本 ×1.2 推导；管理员在「积分与定价」里可改。
INSERT INTO credit_pricing
  (model, kind, cost_input_cny_per_mtok, cost_output_cny_per_mtok,
   input_credits_per_mtok, output_credits_per_mtok)
VALUES
  ('MiniMax-M3.1-Flash',      'text', 1.00, 4.00,  12.0, 48.0),
  ('MiniMax-M3',              'text', 2.10, 8.40,  25.2, 100.8),
  ('MiniMax-M2.7',            'text', 2.10, 8.40,  25.2, 100.8),
  ('MiniMax-M2.7-highspeed',  'text', 4.20, 16.80, 50.4, 201.6),
  ('MiniMax-M3.1-Flash-backup','text',1.00, 4.00,  12.0, 48.0),
  ('MiniMax-M3-backup',       'text', 2.10, 8.40,  25.2, 100.8),
  ('MiniMax-M2.7-backup',     'text', 2.10, 8.40,  25.2, 100.8),
  ('MiniMax-M2.7-highspeed-backup','text',4.20,16.80,50.4,201.6),
  ('yx-text-auto',            'text', 1.00, 4.00,  12.0, 48.0)
ON CONFLICT (model) DO NOTHING;

-- 生图渠道实际单价 TBD（PRICING.md 遗留 1）。按实测 $0.00819/张
-- ÷ 0.139 ≈ ¥0.0589/张 作为成本估算；渠道确认后管理员可改。
INSERT INTO credit_pricing (model, kind, cost_image_cny, image_credits)
VALUES
  ('gpt-image-2.6-flare', 'image', 0.0589, 10),
  ('gpt-image-2.6-sunburst', 'image', 0.0589, 10),
  ('gpt-image-2.6-flare-backup', 'image', 0.0589, 10),
  ('gpt-image-2.6-sunburst-backup', 'image', 0.0589, 10)
ON CONFLICT (model) DO NOTHING;
