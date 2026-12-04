import fs from 'fs';
import path from 'path';

export interface DbConfig {
  host: string;
  user: string;
  password: string;
  database: string;
  port?: number;
}

export interface ZongBossConfigFile {
  /** Single SOAP URL (legacy). Prefer endpointBase or per-operation URLs on Spring Boot BOSS. */
  endpointUrl?: string;
  /** e.g. http://127.0.0.1:8081/zong → …/ospSubBundle and …/ospUnSubBundle */
  endpointBase?: string;
  subscribeEndpointUrl?: string;
  unsubscribeEndpointUrl?: string;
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
