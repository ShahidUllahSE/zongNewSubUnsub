-- Safe setup: audit logs only.
-- The legacy `subscribers` table already exists in production — NEVER create or ALTER it from this project.

CREATE TABLE IF NOT EXISTS `reverse_flow_logs_new_requirement` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `msisdn` VARCHAR(20) NULL,
  `service_id` VARCHAR(20) NULL,
  `channel_id` VARCHAR(20) NULL,
  `channel_option` VARCHAR(10) NULL COMMENT '1=Sub, 2=Unsub',
  `bundle_id` VARCHAR(50) NULL,
  `zong_timestamp` VARCHAR(20) NULL,
  `raw_request` TEXT NOT NULL COMMENT 'Full incoming SOAP XML',
  `raw_response` TEXT NOT NULL COMMENT 'Full outgoing SOAP XML response',
  `response_code` INT NOT NULL COMMENT '0=Success, 2=Already Sub, 3=Already Unsub, etc.',
  `response_description` VARCHAR(255) NOT NULL,
  `client_ip` VARCHAR(50) NULL,
  `execution_time_ms` INT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_reverse_flow_logs_msisdn` (`msisdn`),
  KEY `idx_reverse_flow_logs_code` (`response_code`),
  KEY `idx_reverse_flow_logs_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;