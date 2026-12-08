-- 商机隐藏：用户从列表删除商机时软隐藏匹配行。
-- 必须软删而非硬删：engine 以 ON CONFLICT DO NOTHING 幂等插入，
-- 硬删的行下次扫描会被重新插入、删不掉；行存在即挡住复活。
ALTER TABLE radar_matches ADD COLUMN IF NOT EXISTS hidden_at timestamptz;
CREATE INDEX IF NOT EXISTS radar_matches_owner_visible_idx ON radar_matches (owner_id, created_at DESC) WHERE hidden_at IS NULL;
