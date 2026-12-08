import fs from 'fs';
import path from 'path';

export interface DbConfig {
  host: string;
  user: string;
  password: string;
  database: string;
  port?: number;
}

export interface ZongChargingConfigFile {
  /** Optional override; otherwise use zongBoss.cmpakSoapUrl */
  endpointUrl?: string;
  username?: string;
  password?: string;
  chargeAmount?: number;
  chargeMinBalance?: number;
  serviceName?: string;
  subType?: string;
  timeoutMs?: number;
  enabled?: boolean;
  /** Java server.no — random priority 1..serverNo for charge_process_daily */
  serverNo?: number;
}

export interface ZongBossConfigFile {
  endpointUrl?: string;
  /** Zong BOSS base; used for …/ospSubBundle and …/ospUnSubBundle when per-op URLs omitted */
  endpointBase?: string;
  subscribeEndpointUrl?: string;
  unsubscribeEndpointUrl?: string;
  /** Zong CMPAK SOAP URL for ospQueryBalanceByDnSoap + ospDeductBalanceSoap (direct from Node). */
  cmpakSoapUrl?: string;
  chargingEnabled?: boolean;
  chargeAmount?: number;
  /** Min balance to attempt deduct after subscribe (Java charging uses 598). */
  chargeMinBalance?: number;
  chargeServiceName?: string;
  chargeSubType?: string;
  username: string;
  password: string;
  vendorId: string;
  defaultBundleId: string;
  sourceType?: string;
  timeoutMs?: number;
  successCodes?: string[];
  alreadySubscribedCodes?: string[];
  alreadyUnsubscribedCodes?: string[];
  lowBalanceCodes?: string[];
  /** When false, reverse flow only updates MySQL (Zong UAT) without calling BOSS. */
  enabled?: boolean;
  /** soap = ospSubBundle XML (e.g. :8088/mockSoapServiceSOAP). provisioning-rest = :8081/subscribers/… */
  integrationType?: 'soap' | 'provisioning-rest';
  provisioningBaseUrl?: string;
}

export interface AppConfigFile {
  port: number;
  db: DbConfig;
  expectedServiceId?: string;
  allowedChannels?: string[];
  zongBoss?: ZongBossConfigFile;
  zongCharging?: ZongChargingConfigFile;
}

const CONFIG_FILE = path.join(process.cwd(), 'config.json');

export function buildMysqlUrl(db: DbConfig): string {
  const port = db.port ?? 3306;
  const user = encodeURIComponent(db.user);
  const password = encodeURIComponent(db.password);
  return `mysql://${user}:${password}@${db.host}:${port}/${db.database}`;
}

export function loadAppConfig(): AppConfigFile {
  if (!fs.existsSync(CONFIG_FILE)) {
    throw new Error(
      `Missing ${CONFIG_FILE}. Copy config.example.json to config.json and set port, db, and zongBoss settings.`
    );
  }

  const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) as AppConfigFile;

  if (parsed.port == null || Number.isNaN(Number(parsed.port))) {
    throw new Error('config.json: "port" must be a number');
  }

  const { db } = parsed;
  if (!db?.host || !db?.user || db.password === undefined || !db?.database) {
    throw new Error('config.json: db.host, db.user, db.password, and db.database are required');
  }

  return parsed;
}
