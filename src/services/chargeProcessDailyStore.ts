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

export async function insertChargeProcessDailyRow(params: ChargeProcessDailyWriteParams): Promise<void> {
  try {
    await prisma.chargeProcessDaily.create({
      data: {
        msisdn: toSubscriberDbMsisdn(params.msisdn),
        amount:
          params.amount > 0 ? new Prisma.Decimal(params.amount) : null,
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
        balance: params.balance,
        priority: randomPriority(),
      },
    });
  } catch (error) {
    console.error('[ChargeProcessDaily] Failed to insert audit row:', error);
  }
}

export { CHARGE_PROCESSED_DONE, CHARGE_PROCESSED_PENDING };