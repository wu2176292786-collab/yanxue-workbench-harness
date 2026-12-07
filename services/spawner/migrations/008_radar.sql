-- 商机雷达 v1（2026-12-07）：平台后台监测招投标公告，按用户规则匹配并站内推送。
--
-- 设计纪律（Study-Radar.md §05/§09）：
-- - 公告库（radar_notices / radar_notice_versions）与租户数据（规则、匹配、收藏、通知）分离。
-- - 金额未知存 NULL，不补 0；只有日期的截止日存 deadline_date，不补成精确时刻。
-- - 同一公告实质修改形成新版本；匹配与通知按「公告 + 版本」幂等。
-- - 调度租约在库里（lease_until），服务重启 / 重复调度不会把同一规则跑两次。
-- - 抓取游标只在公告可靠落库后推进。

CREATE TABLE radar_notices (
  notice_id         text PRIMARY KEY,
  provider          text NOT NULL,
  source_notice_id  text NOT NULL,
  project_no        text,
  title             text NOT NULL,
  buyer             text,
  region_code       text,
  region_name       text,
  notice_type       text,
  budget_cny        numeric(18,2),
  published_at      timestamptz,
  deadline_at       timestamptz,
  deadline_date     text,
  source_url        text,
  summary           text,
  content_hash      text NOT NULL,
  version           integer NOT NULL DEFAULT 1,
  fetched_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, source_notice_id)
);

CREATE INDEX radar_notices_published_idx ON radar_notices (published_at DESC NULLS LAST);
CREATE INDEX radar_notices_project_idx ON radar_notices (project_no) WHERE project_no IS NOT NULL;

CREATE TABLE radar_notice_versions (
  notice_id     text NOT NULL REFERENCES radar_notices (notice_id) ON DELETE CASCADE,
  version       integer NOT NULL,
  content_hash  text NOT NULL,
  change_kind   text NOT NULL CHECK (change_kind IN ('created', 'deadline_changed', 'budget_changed', 'type_changed', 'content_changed')),
  changed_fields text[] NOT NULL DEFAULT '{}',
  snapshot      jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notice_id, version)
);

CREATE TABLE radar_rules (
  rule_id            text PRIMARY KEY,
  tenant_id          text NOT NULL,
  owner_id           text NOT NULL,
  name               text NOT NULL,
  filter_spec        jsonb NOT NULL,
  schedule_spec      jsonb NOT NULL,
  notification_spec  jsonb NOT NULL,
  enabled            boolean NOT NULL DEFAULT true,
  revision           integer NOT NULL DEFAULT 1,
  next_run_at        timestamptz,
  last_run_at        timestamptz,
  last_success_at    timestamptz,
  lease_until        timestamptz,
  lease_owner        text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz
);

CREATE INDEX radar_rules_owner_idx ON radar_rules (owner_id) WHERE deleted_at IS NULL;
CREATE INDEX radar_rules_due_idx ON radar_rules (next_run_at) WHERE enabled AND deleted_at IS NULL;

CREATE TABLE radar_runs (
  run_id          text PRIMARY KEY,
  rule_id         text NOT NULL REFERENCES radar_rules (rule_id) ON DELETE CASCADE,
  owner_id        text NOT NULL,
  rule_revision   integer NOT NULL,
  trigger         text NOT NULL CHECK (trigger IN ('schedule', 'manual')),
  scheduled_at    timestamptz,
  started_at      timestamptz NOT NULL DEFAULT now(),
  ended_at        timestamptz,
  status          text NOT NULL CHECK (status IN ('running', 'succeeded', 'partial', 'failed', 'skipped')),
  api_calls       integer NOT NULL DEFAULT 0,
  fetched         integer NOT NULL DEFAULT 0,
  matched         integer NOT NULL DEFAULT 0,
  new_matches     integer NOT NULL DEFAULT 0,
  error_kind      text,
  error_summary   text
);

CREATE INDEX radar_runs_rule_idx ON radar_runs (rule_id, started_at DESC);
CREATE INDEX radar_runs_day_idx ON radar_runs (started_at DESC);

CREATE TABLE radar_matches (
  id              bigserial PRIMARY KEY,
  tenant_id       text NOT NULL,
  owner_id        text NOT NULL,
  rule_id         text NOT NULL REFERENCES radar_rules (rule_id) ON DELETE CASCADE,
  notice_id       text NOT NULL REFERENCES radar_notices (notice_id) ON DELETE CASCADE,
  notice_version  integer NOT NULL,
  run_id          text,
  reason          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_id, notice_id, notice_version)
);

CREATE INDEX radar_matches_owner_idx ON radar_matches (owner_id, created_at DESC);

CREATE TABLE radar_followups (
  owner_id          text NOT NULL,
  tenant_id         text NOT NULL,
  notice_id         text NOT NULL REFERENCES radar_notices (notice_id) ON DELETE CASCADE,
  starred           boolean NOT NULL DEFAULT false,
  followup_status   text NOT NULL DEFAULT 'none' CHECK (followup_status IN ('none', 'following', 'bidding', 'won', 'lost', 'dropped')),
  note              text,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, notice_id)
);

-- 站内消息即 MVP 的通知 Outbox：同一接收人 + 公告版本 + 事件只写一条（dedup_key 唯一），
-- 多条规则命中同一公告时合并成一条。外部渠道接入后在此表上加投递状态推进。
CREATE TABLE radar_notifications (
  id               bigserial PRIMARY KEY,
  dedup_key        text NOT NULL UNIQUE,
  tenant_id        text NOT NULL,
  recipient_id     text NOT NULL,
  event_type       text NOT NULL CHECK (event_type IN ('new', 'changed', 'digest', 'run_failed')),
  notice_id        text REFERENCES radar_notices (notice_id) ON DELETE CASCADE,
  notice_version   integer,
  rule_ids         text[] NOT NULL DEFAULT '{}',
  title            text NOT NULL,
  body             text NOT NULL DEFAULT '',
  channel          text NOT NULL DEFAULT 'in_app',
  delivery_status  text NOT NULL DEFAULT 'delivered' CHECK (delivery_status IN ('pending', 'delivered', 'failed')),
  attempts         integer NOT NULL DEFAULT 0,
  read_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX radar_notifications_recipient_idx ON radar_notifications (recipient_id, created_at DESC);

CREATE TABLE radar_provider_cursors (
  provider_id        text NOT NULL,
  query_fingerprint  text NOT NULL,
  watermark          timestamptz,
  cursor             text,
  last_success_at    timestamptz,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_id, query_fingerprint)
);
