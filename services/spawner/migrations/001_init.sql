-- M3 TASK-3.1 初始表结构：users / invites / sessions / instances / audit_log
-- 只由迁移执行器在事务中运行；不要在应用代码里拼接 DDL。
-- 不存任何明文密钥：密码只存 argon2id PHC 字符串，会话 token 与邀请码只存 SHA-256。

CREATE TABLE users (
  id               text PRIMARY KEY,
  tenant_id        text NOT NULL UNIQUE,
  username         text NOT NULL,
  display_name     text,
  password_hash    text NOT NULL,
  role             text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  last_login_at    timestamptz,
  password_updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_username_len CHECK (char_length(username) BETWEEN 3 AND 32)
);

-- 登录按 lower(username) 查询；唯一性也按大小写不敏感。
CREATE UNIQUE INDEX users_username_lower_key ON users (lower(username));
CREATE INDEX users_status_idx ON users (status);

CREATE TABLE invites (
  id               text PRIMARY KEY,
  code_hash        text NOT NULL UNIQUE,
  code_hint        text NOT NULL,
  note             text,
  max_uses         integer NOT NULL DEFAULT 1 CHECK (max_uses >= 1),
  used_count       integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  used_by_user_id  text REFERENCES users(id) ON DELETE SET NULL,
  used_at          timestamptz,
  expires_at       timestamptz,
  revoked_at       timestamptz,
  created_by       text,
  created_ip       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invites_used_le_max CHECK (used_count <= max_uses)
);

CREATE INDEX invites_created_at_idx ON invites (created_at DESC);

CREATE TABLE sessions (
  token_hash       text PRIMARY KEY,
  user_id          text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  revoked_at       timestamptz,
  ip               text,
  user_agent       text
);

CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

CREATE TABLE instances (
  id               text PRIMARY KEY,
  user_id          text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id        text NOT NULL,
  status           text NOT NULL CHECK (status IN (
                     'requested', 'creating', 'booting', 'ready', 'idle',
                     'stopping', 'stopped', 'starting', 'failed',
                     'destroying', 'destroyed', 'prewarmed')),
  host             text,
  container_id     text,
  container_ip     text,
  volume_name      text,
  -- 只存网关返回的可展示 key id；虚拟密钥明文只允许存在实例环境变量/内存。
  gateway_key_id   text,
  last_active_at   timestamptz,
  idle_stop_at     timestamptz,
  error            text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- 每实例一个子域名（契约 §3 硬性约束 4）：未销毁的 host 不得重复。
CREATE UNIQUE INDEX instances_live_host_key ON instances (host)
  WHERE host IS NOT NULL AND status <> 'destroyed';

-- 一个用户同一时刻最多一个活动实例；防止并发创建/重复调度。
CREATE UNIQUE INDEX instances_one_live_per_user ON instances (user_id)
  WHERE status IN ('requested', 'creating', 'booting', 'ready', 'idle',
                   'stopping', 'starting', 'prewarmed');

CREATE INDEX instances_status_idx ON instances (status);
CREATE INDEX instances_last_active_idx ON instances (last_active_at);

CREATE TABLE audit_log (
  id               bigserial PRIMARY KEY,
  -- 故意不设外键：用户删除后审计记录仍保留（TASK-3.6）。
  actor_user_id    text,
  actor_ip         text,
  action           text NOT NULL,
  target_type      text,
  target_id        text,
  metadata         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_log_created_at_idx ON audit_log (created_at DESC);
CREATE INDEX audit_log_actor_idx ON audit_log (actor_user_id, created_at DESC);
CREATE INDEX audit_log_action_idx ON audit_log (action, created_at DESC);
