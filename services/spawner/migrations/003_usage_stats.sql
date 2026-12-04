-- 运营控制台 v1：用量统计所需的明文密钥指纹表。
--
-- 生图张数配额以「虚拟密钥明文的 SHA-256」作为 Redis 计数键（image-quota D7），
-- 而明文密钥不落库。实例启动轮换密钥时在这里记下指纹与用户的归属关系，
-- 后台按指纹聚合 Redis 计数；指纹不可逆推明文，不构成秘密。
-- LiteLLM 侧用量按 key token（instances.gateway_key_id）关联，不需要这张表。

CREATE TABLE user_key_hashes (
  key_hash    text PRIMARY KEY,
  user_id     text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_id      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX user_key_hashes_user_idx ON user_key_hashes (user_id);
