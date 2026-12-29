-- 模板参考图（2026-12-05）：官方模板可以附带真实设计原作的参考图。
-- 记录结构见 server/src/templates/model.ts TemplateReferenceImage；seed 由代码
-- upsert 刷新，用户模板始终为空数组。图片本身由平台只读通道提供
-- （template-refs/ → /api/template-refs/*），不在数据库里存二进制。
ALTER TABLE templates
  ADD COLUMN IF NOT EXISTS reference_images JSONB NOT NULL DEFAULT '[]'::jsonb;
