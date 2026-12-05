ALTER TABLE credit_wallets ADD COLUMN IF NOT EXISTS reserved_credits numeric(18,6) NOT NULL DEFAULT 0 CHECK (reserved_credits >= 0);

CREATE TABLE IF NOT EXISTS credit_reservations (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  tenant_id text NOT NULL,
  amount_credits numeric(18,6) NOT NULL CHECK (amount_credits > 0),
  status text NOT NULL CHECK (status IN ('active','settled','released','expired')),
  actual_credits numeric(18,6),
  expires_at timestamptz NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS credit_reservations_expiry_idx ON credit_reservations (status, expires_at);
CREATE INDEX IF NOT EXISTS credit_reservations_user_idx ON credit_reservations (user_id, created_at DESC);
