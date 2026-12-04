import dotenv from 'dotenv';
import { buildMysqlUrl, loadAppConfig, resolveZongBossConfig } from './loadConfig';

dotenv.config();

const fileConfig = loadAppConfig();
const zongBoss = resolveZongBossConfig(fileConfig);

const defaultChannels = (process.env.ALLOWED_CHANNELS || '18,19')
  .split(',')
  .map((c) => c.trim());

export const config = {
  port: Number(fileConfig.port),
  nodeEnv: process.env.NODE_ENV || 'development',
  databaseUrl: buildMysqlUrl(fileConfig.db),
  db: fileConfig.db,
  expectedServiceId:
    fileConfig.expectedServiceId ?? process.env.EXPECTED_SERVICE_ID ?? '1',
  allowedChannels: fileConfig.allowedChannels ?? defaultChannels,
  zongBoss,
};