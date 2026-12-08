import dotenv from 'dotenv';
import {
  JAVA_CHARGE_ELIGIBILITY_MIN_BALANCE,
  JAVA_DEFAULT_CHARGE_AMOUNT,
} from '../constants/javaCharging';
import { buildMysqlUrl, loadAppConfig } from './loadConfig';

dotenv.config();

const fileConfig = loadAppConfig();

const parseCsvList = (value: string | undefined, fallback: string[]): string[] => {
  if (!value || value.trim() === '') return fallback;
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
};

const defaultChannels = parseCsvList(process.env.ALLOWED_CHANNELS, ['18', '19']);

const bossFile = fileConfig.zongBoss;

function trimUrl(url: string | undefined): string {
  return (url ?? '').trim().replace(/\/$/, '');
}

const bossEndpointBase = trimUrl(bossFile?.endpointBase);
const bossLegacyUrl = trimUrl(bossFile?.endpointUrl ?? process.env.ZONG_BOSS_SOAP_URL);
const bossSubscribeUrl =
  trimUrl(bossFile?.subscribeEndpointUrl) ||
  (bossEndpointBase ? `${bossEndpointBase}/ospSubBundle` : bossLegacyUrl);
const bossUnsubscribeUrl =
  trimUrl(bossFile?.unsubscribeEndpointUrl) ||
  (bossEndpointBase ? `${bossEndpointBase}/ospUnSubBundle` : bossLegacyUrl);

const chargingFile = fileConfig.zongCharging;
const chargingEndpointUrl = trimUrl(
  chargingFile?.endpointUrl ??
    bossFile?.cmpakSoapUrl ??
    process.env.ZONG_CMPAK_SOAP_URL ??
    process.env.ZONG_CHARGING_BOSS_URL ??
    ''
);
const chargingUsername =
  chargingFile?.username ?? bossFile?.username ?? process.env.ZONG_BOSS_USERNAME ?? '';
const chargingPassword =
  chargingFile?.password ?? bossFile?.password ?? process.env.ZONG_BOSS_PASSWORD ?? '';
const chargingAmount = Number(
  chargingFile?.chargeAmount ??
    bossFile?.chargeAmount ??
    process.env.ZONG_CHARGE_AMOUNT ??
    JAVA_DEFAULT_CHARGE_AMOUNT
);
const chargeMinBalance = Number(
  chargingFile?.chargeMinBalance ??
    bossFile?.chargeMinBalance ??
    process.env.ZONG_CHARGE_MIN_BALANCE ??
    JAVA_CHARGE_ELIGIBILITY_MIN_BALANCE
);
const chargingRequested =
  chargingFile?.enabled ??
  bossFile?.chargingEnabled ??
  (process.env.ZONG_CHARGING_ENABLED === 'true' || process.env.ZONG_CHARGING_ENABLED === '1');
const chargingEnabled = chargingRequested === true && Boolean(chargingEndpointUrl);

export const config = {
  port: Number(fileConfig.port),
  nodeEnv: process.env.NODE_ENV || 'development',
  databaseUrl: buildMysqlUrl(fileConfig.db),
  db: fileConfig.db,
  expectedServiceId:
    fileConfig.expectedServiceId ?? process.env.EXPECTED_SERVICE_ID ?? '1',
  allowedChannels: fileConfig.allowedChannels ?? defaultChannels,
  zongBoss: {
    endpointUrl: bossLegacyUrl,
    subscribeEndpointUrl: bossSubscribeUrl,
    unsubscribeEndpointUrl: bossUnsubscribeUrl,
    username: bossFile?.username ?? process.env.ZONG_BOSS_USERNAME ?? '',
    password: bossFile?.password ?? process.env.ZONG_BOSS_PASSWORD ?? '',
    vendorId: bossFile?.vendorId ?? process.env.ZONG_BOSS_VENDOR_ID ?? '',
    defaultBundleId: bossFile?.defaultBundleId ?? process.env.ZONG_BOSS_DEFAULT_BUNDLE_ID ?? '',
    sourceType: bossFile?.sourceType ?? process.env.ZONG_BOSS_SOURCE_TYPE ?? '',
    timeoutMs: Number(bossFile?.timeoutMs ?? process.env.ZONG_BOSS_TIMEOUT_MS ?? 15000),
    successCodes: (
      bossFile?.successCodes ??
      parseCsvList(process.env.ZONG_BOSS_SUCCESS_CODES, ['0', '00', '200', '0000', 'success'])
    ).map((c) => c.toLowerCase()),
    alreadySubscribedCodes: (
      bossFile?.alreadySubscribedCodes ??
      parseCsvList(process.env.ZONG_BOSS_ALREADY_SUB_CODES, [
        '0001',
        '1003',
        '2',
        'already subscribed',
        'already have this promotion',
        'already have',
      ])
    ).map((c) => c.toLowerCase()),
    alreadyUnsubscribedCodes: (
      bossFile?.alreadyUnsubscribedCodes ??
      parseCsvList(process.env.ZONG_BOSS_ALREADY_UNSUB_CODES, [
        '3',
        'already unsubscribed',
        'not subscribed',
      ])
    ).map((c) => c.toLowerCase()),
    lowBalanceCodes: (
      bossFile?.lowBalanceCodes ??
      parseCsvList(process.env.ZONG_BOSS_LOW_BALANCE_CODES, [
        '4',
        'low balance',
        'insufficient balance',
        'insufficient funds',
      ])
    ).map((c) => c.toLowerCase()),
    enabled:
      bossFile?.enabled ??
      (process.env.ZONG_BOSS_ENABLED === 'true' || process.env.ZONG_BOSS_ENABLED === '1'),
    integrationType:
      bossFile?.integrationType ??
      (process.env.ZONG_BOSS_INTEGRATION_TYPE === 'provisioning-rest'
        ? 'provisioning-rest'
        : 'soap'),
    provisioningBaseUrl: trimUrl(
      bossFile?.provisioningBaseUrl ?? process.env.ZONG_PROVISIONING_BASE_URL ?? 'http://127.0.0.1:8081'
    ),
  },
  zongCharging: {
    enabled: chargingEnabled,
    endpointUrl: chargingEndpointUrl,
    username: chargingUsername,
    password: chargingPassword,
    chargeAmount: chargingAmount,
    chargeMinBalance,
    serviceName:
      chargingFile?.serviceName ??
      bossFile?.chargeServiceName ??
      process.env.ZONG_CHARGE_SERVICE_NAME ??
      'Mosafir Daily Prepaid',
    subType:
      chargingFile?.subType ??
      bossFile?.chargeSubType ??
      process.env.ZONG_CHARGE_SUB_TYPE ??
      'P',
    timeoutMs: Number(chargingFile?.timeoutMs ?? process.env.ZONG_CHARGING_TIMEOUT_MS ?? bossFile?.timeoutMs ?? 15000),
    serverNo: Number(chargingFile?.serverNo ?? process.env.ZONG_CHARGING_SERVER_NO ?? 5),
  },
};
