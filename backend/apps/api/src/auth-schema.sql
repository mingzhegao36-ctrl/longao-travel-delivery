-- PostgreSQL reference only; executable schema source is database-schema.ts (npm run db:init:auth).
-- Apply explicitly to the intended PostgreSQL database before real WeChat login.
BEGIN;
CREATE TABLE IF NOT EXISTS auth_users (
  id uuid PRIMARY KEY,
  appid text NOT NULL,
  openid text NOT NULL,
  identity jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(appid, openid)
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK(role IN ('USER','MERCHANT','ADMIN','DRIVER')),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_sessions_expiry ON auth_sessions(expires_at);
COMMIT;
