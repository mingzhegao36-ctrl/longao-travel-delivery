// Explicit local/approved migration only. Never run during application startup.
const scope = 'VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin';
const id = 'CHAR(36) CHARACTER SET ascii COLLATE ascii_bin';
export const cloudAftersalesSchema = [
  `CREATE TABLE IF NOT EXISTS cloud_bus_rebookings (
    appid ${scope} NOT NULL, id ${id} NOT NULL, owner_id ${id} NOT NULL,
    source_order_id ${id} NOT NULL, target_order_id ${id} NOT NULL, refund_id ${id} NOT NULL,
    request_key VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    payload_hash CHAR(64) NOT NULL, state VARCHAR(24) NOT NULL, updated_ms BIGINT NOT NULL,
    body MEDIUMTEXT NOT NULL, PRIMARY KEY(appid,id),
    UNIQUE KEY rebook_request(appid,owner_id,request_key),
    UNIQUE KEY rebook_target(appid,target_order_id), UNIQUE KEY rebook_refund(appid,refund_id),
    INDEX rebook_source(appid,source_order_id), INDEX rebook_recovery(appid,state,updated_ms)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cloud_bus_incidents (
    appid ${scope} NOT NULL, id ${id} NOT NULL, trip_id ${id} NOT NULL, actor_id ${id} NOT NULL,
    request_key VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    payload_hash CHAR(64) NOT NULL, created_ms BIGINT NOT NULL, body MEDIUMTEXT NOT NULL,
    PRIMARY KEY(appid,id), UNIQUE KEY incident_request(appid,actor_id,request_key),
    INDEX incident_trip(appid,trip_id,created_ms)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cloud_bus_care (
    appid ${scope} NOT NULL, id ${id} NOT NULL, owner_id ${id} NOT NULL,
    order_id ${id} NOT NULL, incident_id ${id} NOT NULL, actor_id ${id} NOT NULL,
    request_key VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    payload_hash CHAR(64) NOT NULL, state VARCHAR(24) NOT NULL, version INT NOT NULL,
    updated_ms BIGINT NOT NULL, body MEDIUMTEXT NOT NULL, PRIMARY KEY(appid,id),
    UNIQUE KEY care_request(appid,actor_id,request_key),
    INDEX care_order(appid,order_id,state), INDEX care_owner(appid,owner_id,updated_ms),
    INDEX care_recovery(appid,state,updated_ms)
  ) ENGINE=InnoDB`,
];
