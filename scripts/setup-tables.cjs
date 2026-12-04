/**
 * Safe setup for shared MySQL databases: only CREATE TABLE IF NOT EXISTS.
 * Do NOT use "prisma db push" on zong_mosafir_db — it tries to drop other tables.
 */
const fs = require('fs');
const path = require('path');
const { PrismaClient } = require('@prisma/client');

function buildMysqlUrl(db) {
  const port = db.port ?? 3306;
  return `mysql://${encodeURIComponent(db.user)}:${encodeURIComponent(db.password)}@${db.host}:${port}/${db.database}`;
}

const configPath = path.join(process.cwd(), 'config.json');
if (!fs.existsSync(configPath)) {
  console.error('Missing config.json. Copy config.example.json to config.json and edit db settings.');
  process.exit(1);
}

const configRaw = fs.readFileSync(configPath, 'utf8').trim();
if (!configRaw) {
  console.error(`config.json is empty (${configPath}). Recreate it with port and db settings.`);
  process.exit(1);
}

let fileConfig;
try {
  fileConfig = JSON.parse(configRaw);
} catch {
  console.error(`config.json is not valid JSON (${configPath}). Check for typos or a truncated file.`);
  process.exit(1);
}

const { db } = fileConfig;
if (!db?.host || !db?.user || db.password === undefined || !db?.database) {
  console.error('config.json: db.host, db.user, db.password, db.database are required.');
  process.exit(1);
}

const port = db.port ?? 3306;
console.log(
  `[db:setup] Safe table setup only → ${db.user}@${db.host}:${port}/${db.database}`
);

const prisma = new PrismaClient({
  datasources: { db: { url: buildMysqlUrl(db) } },
});

const subscribersSql = `
CREATE TABLE IF NOT EXISTS \`subscribers_new_requirement\` (
  \`id\` INT NOT NULL AUTO_INCREMENT,
  \`msisdn\` VARCHAR(20) NOT NULL,
  \`service_id\` VARCHAR(20) NOT NULL DEFAULT '1',
  \`channel_id\` VARCHAR(20) NOT NULL COMMENT '18=CRM, 19=MZA',
  \`bundle_id\` VARCHAR(50) NULL COMMENT 'Promo / Bundle ID (e.g. 95006464)',
  \`status\` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'INACTIVE',
  \`subscribed_at\` DATETIME(3) NULL,
  \`unsubscribed_at\` DATETIME(3) NULL,
  \`last_zong_timestamp\` VARCHAR(20) NULL COMMENT 'yyyymmddhhmmss from Zong',
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uniq_subscribers_msisdn\` (\`msisdn\`),
  KEY \`idx_subscribers_status\` (\`status\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;

const logsSql = `
CREATE TABLE IF NOT EXISTS \`reverse_flow_logs_new_requirement\` (
  \`id\` INT NOT NULL AUTO_INCREMENT,
  \`msisdn\` VARCHAR(20) NULL,
  \`service_id\` VARCHAR(20) NULL,
  \`channel_id\` VARCHAR(20) NULL,
  \`channel_option\` VARCHAR(10) NULL COMMENT '1=Sub, 2=Unsub',
  \`bundle_id\` VARCHAR(50) NULL,
  \`zong_timestamp\` VARCHAR(20) NULL,
  \`raw_request\` TEXT NOT NULL COMMENT 'Full incoming SOAP XML',
  \`raw_response\` TEXT NOT NULL COMMENT 'Full outgoing SOAP XML response',
  \`response_code\` INT NOT NULL COMMENT '0=Success, 2=Already Sub, 3=Already Unsub, etc.',
  \`response_description\` VARCHAR(255) NOT NULL,
  \`client_ip\` VARCHAR(50) NULL,
  \`execution_time_ms\` INT NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (\`id\`),
  KEY \`idx_reverse_flow_logs_msisdn\` (\`msisdn\`),
  KEY \`idx_reverse_flow_logs_code\` (\`response_code\`),
  KEY \`idx_reverse_flow_logs_created_at\` (\`created_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;

async function main() {
  try {
    await prisma.$connect();
    await prisma.$executeRawUnsafe(subscribersSql);
    console.log('  ✔ subscribers_new_requirement');
    await prisma.$executeRawUnsafe(logsSql);
    console.log('  ✔ reverse_flow_logs_new_requirement');
    console.log('[db:setup] Done. No other tables were modified.');
  } catch (err) {
    console.error('[db:setup] Failed:', err);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

main();