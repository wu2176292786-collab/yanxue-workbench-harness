-- 007: 兑换码明文入库（2026-12-06 用户决策）
-- 原设计只存 hash+尾号、明文仅在生成时显示一次。运营实际需要事后查看完整码
-- （补复制、核对发出的是哪张）。库内既有 session/key 均为哈希，但兑换码威胁
-- 模型不同：能读本库者本就可以直接改余额，明文不增加实际风险。
-- 兑换核验仍走 code_hash（不变）；code_plain 仅供管理台展示。
ALTER TABLE credit_redemptions ADD COLUMN IF NOT EXISTS code_plain text;
