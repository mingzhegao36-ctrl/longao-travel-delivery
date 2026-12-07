// Included in dist: explicit initialization and cloud bootstrap share this schema.
export const authSchema = {
  postgres: [
    `CREATE TABLE IF NOT EXISTS auth_users (id uuid PRIMARY KEY, appid text NOT NULL, openid text NOT NULL, identity jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(appid,openid))`,
    `CREATE TABLE IF NOT EXISTS auth_sessions (token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE, role text NOT NULL CHECK(role IN ('USER','MERCHANT','ADMIN','DRIVER')), expires_at timestamptz NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS auth_sessions_expiry ON auth_sessions(expires_at)`,
  ],
  mysql: [
    `CREATE TABLE IF NOT EXISTS auth_users (id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, appid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, openid VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, identity JSON NOT NULL, updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), UNIQUE KEY auth_user_wechat(appid,openid)) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS auth_sessions (token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, role ENUM('USER','MERCHANT','ADMIN','DRIVER') NOT NULL, expires_at DATETIME(3) NOT NULL, INDEX auth_sessions_expiry(expires_at), CONSTRAINT auth_sessions_user FOREIGN KEY(user_id) REFERENCES auth_users(id) ON DELETE CASCADE) ENGINE=InnoDB`,
  ],
};
