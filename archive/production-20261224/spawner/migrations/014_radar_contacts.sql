-- 联系方式只存按账号和公告版本隔离的核验结果，不保存搜索摘要或原网页。
CREATE TABLE radar_contact_checks (
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notice_id text NOT NULL REFERENCES radar_notices(notice_id) ON DELETE CASCADE,
  version integer NOT NULL,
  provider text NOT NULL,
  result jsonb,
  checked_at timestamptz,
  lease_id text,
  lease_until timestamptz,
  PRIMARY KEY(owner_id, notice_id, version, provider)
);

-- 仅记录日期与次数，不在预算表中写入客户资料。
CREATE TABLE radar_contact_usage (
  day date PRIMARY KEY,
  lookups integer NOT NULL CHECK (lookups >= 0)
);
CREATE INDEX radar_contact_expiry_idx ON radar_contact_checks(checked_at);
