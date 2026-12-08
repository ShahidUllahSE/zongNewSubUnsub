/** Matches com.charging.gateway.model.ChargeprocessDaily / ChargingController. */
export const ChargeProcessDailyStatus = {
  SUCCESS: 100,
  FAILED_OR_INSUFFICIENT: -100,
  BOSS_ERROR: -2,
} as const;

export const CHARGE_TYPE_DAILY = 1;
export const CHARGE_PROCESSED_DONE = 1;
export const CHARGE_PROCESSED_PENDING = 0;