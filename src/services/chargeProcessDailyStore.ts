import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { config } from '../config/env';
import {
  CHARGE_PROCESSED_DONE,
  CHARGE_PROCESSED_PENDING,
  CHARGE_TYPE_DAILY,
} from '../constants/chargeProcessDaily';
import { buildChargeRefId } from '../utils/chargeRefId';
import { toSubscriberDbMsisdn } from '../utils/msisdn';

export interface ChargeProcessDailyWriteParams {
  msisdn: string;
  serviceId: number;
  oprType: number;
  amount: number;
  balance: number;
  status: number;
  errorCode: string | null;
  processed: number;
  retryCount: number;
  subType?: number | null;
  now: Date;
}

function randomPriority(): number {
  const serverNo = Math.max(2, Number(config.zongCharging.serverNo ?? 5));
  return Math.floor(Math.random() * serverNo) + 1;
}

function buildChargeRowData(params: ChargeProcessDailyWriteParams) {
  const dbMsisdn = toSubscriberDbMsisdn(params.msisdn);
  return {
    dbMsisdn,
    amount: params.amount > 0 ? new Prisma.Decimal(params.amount) : null,
    common: {
      amount: params.amount > 0 ? new Prisma.Decimal(params.amount) : null,
      status: params.status,
      chargeType: CHARGE_TYPE_DAILY,
      created: params.now,
      updated: params.now,
      retryCount: params.retryCount,
      oprType: params.oprType,
      subType: params.subType ?? null,
      refId: buildChargeRefId(params.now),
      errorCode: params.errorCode,
      serviceId: params.serviceId,
      processed: params.processed,
    },
  };
}

export async function insertChargeProcessDailyRow(params: ChargeProcessDailyWriteParams): Promise<void> {
  const { dbMsisdn, common } = buildChargeRowData(params);

  try {
    await prisma.chargeProcessDaily.create({
      data: {
        msisdn: dbMsisdn,
        ...common,
        balance: params.balance,
        priority: randomPriority(),
      },
    });
    console.log(
      `[ChargeProcessDaily] Inserted charge_process_daily msisdn=${dbMsisdn} status=${params.status}`
    );
    return;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[ChargeProcessDaily] charge_process_daily insert failed: ${message}`);
  }

  try {
    await prisma.chargeProcessLegacy.create({
      data: {
        bParty: dbMsisdn,
        ...common,
      },
    });
    console.log(`[ChargeProcessDaily] Inserted charge_process (legacy) b_party=${dbMsisdn} status=${params.status}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `[ChargeProcessDaily] charge_process insert failed: ${message}. ` +
        'Confirm table exists: SHOW TABLES LIKE "%charge%";'
    );
  }
}

export { CHARGE_PROCESSED_DONE, CHARGE_PROCESSED_PENDING };