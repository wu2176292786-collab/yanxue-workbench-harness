-- 路由组（主备 / 渠道池）与成员体检（2026-12-18）。
--
-- 一个路由组对外表现为「一个新的可调用模型名」，组内成员是已有的模型名
-- （内置模型或管理台添加的模型）。发布时由 PlatformService 同步成 LiteLLM
-- 的 routing_groups（priority 策略）：优先级数字小的先试，失败自动换下一个，
-- 相同优先级分摊请求（同一模型多把密钥的渠道池）。
--
-- 成员保留 platform_model_id（可为空：内置模型不在 platform_models 里），
-- 模型改名时同步改这里的 model_name；被路由组引用的模型不允许直接删除。

CREATE TABLE platform_route_groups (
  id          text PRIMARY KEY,
  name        text NOT NULL UNIQUE,
  -- v1 只允许文字模型：生图失败自动重试可能重复计费。
  kind        text NOT NULL DEFAULT 'text' CHECK (kind = 'text'),
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_route_members (
  group_id          text NOT NULL REFERENCES platform_route_groups(id) ON DELETE CASCADE,
  model_name        text NOT NULL,
  platform_model_id text REFERENCES platform_models(id) ON DELETE RESTRICT,
  priority          integer NOT NULL CHECK (priority >= 1 AND priority <= 999),
  PRIMARY KEY (group_id, model_name)
);

CREATE INDEX platform_route_members_model_idx ON platform_route_members (platform_model_id);

-- 最近一次体检结果。以模型名为主键：内置模型后续若也能体检可直接复用。
CREATE TABLE platform_model_health (
  model_name           text PRIMARY KEY,
  status               text NOT NULL CHECK (status IN ('ok', 'bad')),
  latency_ms           integer,
  message              text,
  checked_at           timestamptz NOT NULL DEFAULT now(),
  consecutive_failures integer NOT NULL DEFAULT 0
);
