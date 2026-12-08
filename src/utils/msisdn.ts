import { prisma } from '../db/prisma';
import type { Subscriber } from '@prisma/client';

/**
 * Zong reverse flow uses 92 + 10 digits (e.g. 923189350109).
 * Legacy `subscribers` table stores 10 digits without 92 (e.g. 3189350109).
 */

export function toSubscriberDbMsisdn(zongOrLocal: string): string {
  const t = zongOrLocal.trim();
  if (/^92[0-9]{10}$/.test(t)) {
    return t.slice(2);
  }
  return t;
}

export function toZongMsisdn(msisdn: string): string {
  const t = msisdn.trim();
  if (/^92[0-9]{10}$/.test(t)) {
    return t;
  }
  if (/^3[0-9]{9}$/.test(t)) {
    return `92${t}`;
  }
  return t;
}

/** Lookup legacy row whether PK was stored with or without 92. */
export async function findLegacySubscriber(zongMsisdn: string): Promise<Subscriber | null> {
  const dbKey = toSubscriberDbMsisdn(zongMsisdn);
  const primary = await prisma.subscriber.findUnique({ where: { msisdn: dbKey } });
  if (primary) {
    return primary;
  }
  const zongKey = toZongMsisdn(zongMsisdn);
  if (zongKey !== dbKey) {
    return prisma.subscriber.findUnique({ where: { msisdn: zongKey } });
  }
  return null;
}

/** PK for writes: keep existing row format, new rows use 10-digit (no 92). */
export async function resolveSubscriberPrimaryKey(zongMsisdn: string): Promise<string> {
  const existing = await findLegacySubscriber(zongMsisdn);
  if (existing) {
    return existing.msisdn;
  }
  return toSubscriberDbMsisdn(zongMsisdn);
}