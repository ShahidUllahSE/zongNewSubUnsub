import fs from 'fs';
import path from 'path';

export interface DbConfig {
  host: string;
  user: string;
  password: string;
  database: string;
  port?: number;
}

export interface AppConfigFile {
  port: number;
  db: DbConfig;
  expectedServiceId?: string;
  allowedChannels?: string[];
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
      `Missing ${CONFIG_FILE}. Copy config.example.json to config.json and set port and db settings.`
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