-- 全局模型 / 插件管理台（2026-12-04）。
--
-- 老板在 /admin/models 与 /admin/plugins 里添加的条目落在这里，再由
-- PlatformService 物化成 /etc/yx/agent-config/catalog.json（不分发任何密钥），
-- 实例启动时拉取该目录：模型进 dsh 模型选择器，插件装进 profile。
--
-- 密钥不落库：platform_models.api_key_file 只存 /etc/yx/agent-config/keys/
-- 下的 0400 文件名；LiteLLM 侧由它自己的 LITELLM_SALT_KEY（默认等于
-- master key）加密后存入 LiteLLM_ProxyModelTable，同样不是明文。
-- 插件包按 id 存成 /etc/yx/agent-config/plugins/<id>.tgz（0400）。

CREATE TABLE platform_models (
  id                     text PRIMARY KEY,
  model_name             text NOT NULL UNIQUE,
  kind                   text NOT NULL CHECK (kind IN ('text', 'image')),
  upstream_model         text NOT NULL,
  api_base               text NOT NULL,
  -- 相对 /etc/yx/agent-config/keys/ 的文件名；0600/0400，文件在宿主机。
  api_key_file           text NOT NULL,
  -- 记账单价（LiteLLM 的 USD/token）；展示单价另存人民币。
  input_cost_per_token   double precision NOT NULL DEFAULT 0,
  output_cost_per_token  double precision NOT NULL DEFAULT 0,
  display_price_cny      double precision NOT NULL DEFAULT 0,
  display_price_unit     text NOT NULL DEFAULT 'per_million_tokens',
  context_window         integer NOT NULL DEFAULT 128000,
  max_tokens             integer NOT NULL DEFAULT 8192,
  supports_image         boolean NOT NULL DEFAULT false,
  -- LiteLLM /model/new 返回的 model_info.id；删除时要用。
  litellm_model_id       text,
  enabled                boolean NOT NULL DEFAULT true,
  created_by             text,
  created_at             timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_plugins (
  id             text PRIMARY KEY,
  package_name   text NOT NULL,
  version        text NOT NULL,
  -- 相对 /etc/yx/agent-config/plugins/ 的文件名。
  tarball_file   text NOT NULL,
  enabled        boolean NOT NULL DEFAULT true,
  created_by     text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX platform_plugins_name_key ON platform_plugins (package_name);

-- 分发版本号：每次变更 +1，实例侧可观测自己拉到的是哪一版。
CREATE TABLE platform_meta (
  key   text PRIMARY KEY,
  value text NOT NULL
);

INSERT INTO platform_meta (key, value) VALUES ('config_revision', '1');
