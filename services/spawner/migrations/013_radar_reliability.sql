-- 旧缓存没有记录版本。仅能确认未变更过的公告，其他快照保留为版本未知（0）。
ALTER TABLE radar_notice_details ADD COLUMN notice_version integer NOT NULL DEFAULT 0;
UPDATE radar_notice_details d SET notice_version = 1
  FROM radar_notices n WHERE n.notice_id=d.notice_id AND n.version=1;
ALTER TABLE radar_notice_details DROP CONSTRAINT radar_notice_details_pkey,
  ADD PRIMARY KEY (notice_id, notice_version);
ALTER TABLE radar_notice_details ALTER COLUMN notice_version DROP DEFAULT;

-- 隐藏是用户对整条公告的选择，跨规则、跨版本保留。
ALTER TABLE radar_followups ADD COLUMN hidden_at timestamptz;
INSERT INTO radar_followups (owner_id, tenant_id, notice_id, hidden_at)
SELECT owner_id, tenant_id, notice_id, max(hidden_at) FROM radar_matches
 WHERE hidden_at IS NOT NULL GROUP BY owner_id, tenant_id, notice_id
ON CONFLICT (owner_id, notice_id) DO UPDATE SET hidden_at=EXCLUDED.hidden_at;
CREATE INDEX radar_followups_notice_idx ON radar_followups (notice_id) WHERE hidden_at IS NULL;
ALTER TABLE radar_rules ADD COLUMN match_cursor jsonb;
CREATE INDEX radar_match_scan_idx ON radar_notices (provider, updated_at, notice_id);

-- 记录每次尝试，包括重试、失败和进程中断。升级当天继承之前已知的调用量。
CREATE TABLE radar_call_attempts (
  id bigserial PRIMARY KEY,
  started_at timestamptz NOT NULL,
  run_id text REFERENCES radar_runs(run_id) ON DELETE SET NULL,
  notice_id text REFERENCES radar_notices(notice_id) ON DELETE SET NULL,
  notice_version integer,
  units integer NOT NULL DEFAULT 1 CHECK (units > 0),
  state text NOT NULL CHECK (state IN ('running','succeeded','failed','legacy')),
  lease_until timestamptz
);
CREATE INDEX radar_calls_day_idx ON radar_call_attempts (started_at);
CREATE INDEX radar_calls_pending_idx ON radar_call_attempts (notice_id, notice_version) WHERE state='running';
INSERT INTO radar_call_attempts(started_at,run_id,units,state)
SELECT started_at,run_id,api_calls,'legacy' FROM radar_runs
 WHERE api_calls>0 AND started_at>=now()-interval '24 hours';
INSERT INTO radar_call_attempts(started_at,notice_id,notice_version,state)
SELECT fetched_at,notice_id,notice_version,'legacy' FROM radar_notice_details
 WHERE fetched_at>=now()-interval '24 hours';
