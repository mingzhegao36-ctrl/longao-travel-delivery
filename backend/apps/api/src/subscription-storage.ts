export const subscriptionSchema=[
 `CREATE TABLE IF NOT EXISTS cloud_subscription_consents (
 appid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 owner_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 kind VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 result VARCHAR(12) NOT NULL DEFAULT 'PENDING', consumed_by CHAR(36) NULL,
 created_ms BIGINT NOT NULL, expires_ms BIGINT NOT NULL,
 PRIMARY KEY(appid,owner_id,request_id,kind), INDEX consent_owner(appid,owner_id,kind,result)) ENGINE=InnoDB`,
 `CREATE TABLE IF NOT EXISTS cloud_subscription_outbox (
 appid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 owner_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 kind VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 event_id VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 state VARCHAR(24) NOT NULL, body TEXT NOT NULL,
 created_ms BIGINT NOT NULL, updated_ms BIGINT NOT NULL, error_code VARCHAR(60) NULL,
 PRIMARY KEY(appid,id), UNIQUE KEY notification_event(appid,owner_id,kind,event_id),
 INDEX notification_work(appid,state,created_ms), INDEX notification_owner(appid,owner_id,created_ms)) ENGINE=InnoDB`,
];
