-- 镜像内置插件的平台级控制（2026-12-08）。
--
-- 内置插件的完整清单由 Spawner 镜像里的 builtin-plugin-inventory.json 提供；
-- 数据库只保存管理员覆盖状态。空表 = 全部按镜像默认启用。
-- platform_plugins.replaces_builtin 表示上传包替代哪个内置插件：同名包会在
-- 实例启动时覆盖 node_modules 链接；异名包会同时把旧 bundle 从 profile 摘除。

CREATE TABLE platform_builtin_plugin_overrides (
  package_name   text PRIMARY KEY,
  enabled        boolean NOT NULL DEFAULT true,
  updated_by     text,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE platform_plugins
  ADD COLUMN replaces_builtin text;

CREATE INDEX platform_plugins_replaces_builtin_key
  ON platform_plugins (replaces_builtin)
  WHERE replaces_builtin IS NOT NULL;
