-- WeChat mini-program login: users can authenticate via openid instead of
-- phone+SMS. Phone becomes optional (wechat-only users have no phone);
-- wechat_openid is nullable and unique when present (one openid = one user).

ALTER TABLE users ALTER COLUMN phone DROP NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS wechat_openid TEXT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_wechat_openid ON users (wechat_openid) WHERE wechat_openid IS NOT NULL;
