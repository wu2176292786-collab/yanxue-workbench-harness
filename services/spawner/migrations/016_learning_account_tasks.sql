-- 退出后仍需原 tenant_id 重放。只保存未确认的任务，成功后仅 audit_log 留最小回执。
CREATE TABLE learning_account_tasks (
  id bigserial PRIMARY KEY,
  request_id text NOT NULL UNIQUE,
  user_id text NOT NULL,
  tenant_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('disable', 'enable', 'exit')),
  actor text NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX learning_account_order ON learning_account_tasks(user_id, id);
CREATE INDEX learning_account_retry ON learning_account_tasks(next_attempt_at);

-- 退出不可逆。实例销毁中断时，禁止管理员重新启用该账号，重试删除沿用原编号。
ALTER TABLE users ADD COLUMN learning_exit_request_id text;
