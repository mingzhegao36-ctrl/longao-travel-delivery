// Explicit bootstrap only; never called during application startup.
const scope = 'VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin';
const id = 'CHAR(36) CHARACTER SET ascii COLLATE ascii_bin';
export const cloudTicketSchema = [
  `CREATE TABLE IF NOT EXISTS cloud_bus_payments (
    appid ${scope} NOT NULL, order_id ${id} NOT NULL,
    trade_no VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    state VARCHAR(24) NOT NULL, updated_ms BIGINT NOT NULL, body MEDIUMTEXT NOT NULL,
    PRIMARY KEY(appid,order_id), UNIQUE KEY payment_trade(appid,trade_no),
    INDEX payment_recovery(appid,state,updated_ms)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cloud_bus_tickets (
    appid ${scope} NOT NULL, id ${id} NOT NULL, order_id ${id} NOT NULL,
    passenger_id ${id} NOT NULL, state VARCHAR(24) NOT NULL,
    token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    body MEDIUMTEXT NOT NULL, PRIMARY KEY(appid,id),
    UNIQUE KEY ticket_passenger(appid,order_id,passenger_id),
    UNIQUE KEY ticket_token(appid,token_hash), INDEX ticket_order(appid,order_id,state)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cloud_bus_refunds (
    appid ${scope} NOT NULL, id ${id} NOT NULL, order_id ${id} NOT NULL,
    owner_id ${id} NOT NULL, request_key VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    payload_hash CHAR(64) NOT NULL, state VARCHAR(24) NOT NULL,
    version INT NOT NULL, updated_ms BIGINT NOT NULL, body MEDIUMTEXT NOT NULL,
    PRIMARY KEY(appid,id), UNIQUE KEY refund_request(appid,owner_id,request_key),
    INDEX refund_order(appid,order_id,state), INDEX refund_owner(appid,owner_id,updated_ms),
    INDEX refund_recovery(appid,state,updated_ms)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cloud_pay_notifications (
    appid ${scope} NOT NULL, event_id VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    payload_hash CHAR(64) NOT NULL, order_id ${id} NOT NULL,
    event_type VARCHAR(32) NOT NULL, processed_ms BIGINT NOT NULL,
    PRIMARY KEY(appid,event_id)
  ) ENGINE=InnoDB`,
];
export const cloudCheckinSchema = [
  `CREATE TABLE IF NOT EXISTS cloud_checkin_plans (
    appid ${scope} NOT NULL, trip_id ${id} NOT NULL, version INT NOT NULL,
    driver_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    merchant_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    trip_version INT NOT NULL, route_version INT NOT NULL,
    updated_ms BIGINT NOT NULL, body JSON NOT NULL,
    PRIMARY KEY(appid,trip_id)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cloud_checkin_grants (
    appid ${scope} NOT NULL, trip_id ${id} NOT NULL, user_id ${id} NOT NULL,
    role VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    version INT NOT NULL, enabled TINYINT(1) NOT NULL, plan_version INT NOT NULL,
    updated_ms BIGINT NOT NULL, body JSON NOT NULL,
    PRIMARY KEY(appid,trip_id,user_id,role), INDEX grant_trip(appid,trip_id)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cloud_checkins (
    appid ${scope} NOT NULL, ticket_id ${id} NOT NULL, trip_id ${id} NOT NULL,
    order_id ${id} NOT NULL, station_id ${id} NOT NULL, actor_id ${id} NOT NULL,
    role VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_key VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    checked_ms BIGINT NOT NULL, body JSON NOT NULL,
    PRIMARY KEY(appid,ticket_id), UNIQUE KEY checkin_request(appid,actor_id,request_key),
    INDEX checkin_trip(appid,trip_id,checked_ms)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cloud_checkin_events (
    seq BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    appid ${scope} NOT NULL, trip_id ${id} NOT NULL, actor_id ${id} NOT NULL,
    kind VARCHAR(16) NOT NULL, before_json JSON, after_json JSON NOT NULL,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX checkin_event_trip(appid,trip_id,seq)
  ) ENGINE=InnoDB`,
];
