import { prisma } from '../db/prisma';
import {
  LEGACY_OPR_TYPE_PREPAID,
  LEGACY_SERVICE_ID,
  LegacySubscriberStatus,
  addDays,
} from '../constants/legacySubscriber';
import { resolveSubscriberPrimaryKey } from '../utils/msisdn';

export async function markSubscriberPending(params: {
  msisdn: string;
  channelId: string;
  now: Date;
}): Promise<void> {
  const { msisdn: zongMsisdn, channelId, now } = params;
  const msisdn = await resolveSubscriberPrimaryKey(zongMsisdn);
  await prisma.subscriber.upsert({
    where: { msisdn },
    create: {
      msisdn,
      oprType: LEGACY_OPR_TYPE_PREPAID,
      serviceId: LEGACY_SERVICE_ID,
      channel: channelId,
      status: LegacySubscriberStatus.PENDING,
      statusUpdateDt: now,
      createdDate: now,
    },
    update: {
      channel: channelId,
      status: LegacySubscriberStatus.PENDING,
      statusUpdateDt: now,
      serviceId: LEGACY_SERVICE_ID,
      oprType: LEGACY_OPR_TYPE_PREPAID,
    },
  });
}

export async function markSubscriberActive(params: {
  msisdn: string;
  channelId: string;
  now: Date;
}): Promise<void> {
  const { msisdn: zongMsisdn, channelId, now } = params;
  const msisdn = await resolveSubscriberPrimaryKey(zongMsisdn);
  await prisma.subscriber.upsert({
    where: { msisdn },
    create: {
      msisdn,
      oprType: LEGACY_OPR_TYPE_PREPAID,
      serviceId: LEGACY_SERVICE_ID,
      channel: channelId,
      status: LegacySubscriberStatus.ACTIVE,
      statusUpdateDt: now,
      createdDate: now,
      subDate: now,
      hlractivationDate: now,
    },
    update: {
      channel: channelId,
      status: LegacySubscriberStatus.ACTIVE,
      statusUpdateDt: now,
      subDate: now,
      hlractivationDate: now,
      unsubDate: null,
      unsubChannel: null,
      hlrDeactivationDate: null,
    },
  });
}

/** Only roll back rows we marked pending in this subscribe attempt (status 2 → 0). */
export async function markSubscriberInactiveAfterFailedBundle(zongMsisdn: string, now: Date): Promise<void> {
  const msisdn = await resolveSubscriberPrimaryKey(zongMsisdn);
  await prisma.subscriber.updateMany({
    where: { msisdn, status: LegacySubscriberStatus.PENDING },
    data: {
      status: LegacySubscriberStatus.INACTIVE,
      statusUpdateDt: now,
    },
  });
}

export async function markSubscriberUnsubscribed(params: {
  msisdn: string;
  unsubChannelId: string;
  now: Date;
}): Promise<void> {
  const { msisdn: zongMsisdn, unsubChannelId, now } = params;
  const msisdn = await resolveSubscriberPrimaryKey(zongMsisdn);
  await prisma.subscriber.upsert({
    where: { msisdn },
    create: {
      msisdn,
      oprType: LEGACY_OPR_TYPE_PREPAID,
      serviceId: LEGACY_SERVICE_ID,
      channel: unsubChannelId,
      status: LegacySubscriberStatus.INACTIVE,
      statusUpdateDt: now,
      createdDate: now,
      unsubDate: now,
      unsubChannel: unsubChannelId,
      hlrDeactivationDate: now,
    },
    update: {
      status: LegacySubscriberStatus.INACTIVE,
      statusUpdateDt: now,
      unsubDate: now,
      unsubChannel: unsubChannelId,
      hlrDeactivationDate: now,
    },
  });
}

export async function recordSuccessfulCharge(zongMsisdn: string, now: Date): Promise<void> {
  const msisdn = await resolveSubscriberPrimaryKey(zongMsisdn);
  const next = addDays(now, 1);
  await prisma.subscriber.updateMany({
    where: { msisdn },
    data: {
      chargeDt: now,
      nextChargeDt: next,
    },
  });
}