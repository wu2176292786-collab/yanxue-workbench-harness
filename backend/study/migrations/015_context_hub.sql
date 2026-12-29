-- 企业业务上下文中心（Study Context Hub）V1：供应商 / 服务 / 报价 / 导入批次 / 方案参考库 / 企业经营档案。
-- forward-only。一张泛型表：scope 由服务端决定（tenant:<id> / user:<id> / local），跨作用域互不可见。
-- rev 是行版本，用于「比较并写入」；业务版本（报价版本等）在 record 里。
CREATE TABLE IF NOT EXISTS context_entities (
  scope       TEXT NOT NULL,
  kind        TEXT NOT NULL,
  id          TEXT NOT NULL,
  rev         INTEGER NOT NULL CHECK (rev >= 1),
  record      JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, kind, id)
);
CREATE INDEX IF NOT EXISTS idx_context_entities_scope_kind ON context_entities (scope, kind);
