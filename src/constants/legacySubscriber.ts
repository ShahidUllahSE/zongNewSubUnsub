/** Legacy `subscribers.status` (vipcall / provisioning comments). */
export const LegacySubscriberStatus = {
  INACTIVE: 0,
  ACTIVE: 1,
  PENDING: 2,
  UNSUB: 6,
} as const;

/** Daily prepaid charge eligibility (charging gateway uses opr_type 0 or 2). */
export const LEGACY_OPR_TYPE_PREPAID = 0;
export const LEGACY_SERVICE_ID = 1;

export function isActiveLegacyStatus(status: number | null | undefined): boolean {
  return status === LegacySubscriberStatus.ACTIVE;
}

export function isUnsubscribedLegacyStatus(status: number | null | undefined): boolean {
  return (
    status === LegacySubscriberStatus.INACTIVE ||
    status === LegacySubscriberStatus.UNSUB ||
    status === undefined ||
    status === null
  );
}

export function addDays(base: Date, days: number): Date {
  const d = new Date(base.getTime());
  d.setDate(d.getDate() + days);
  return d;
}