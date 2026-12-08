import { prisma } from '../db/prisma';
import { config } from '../config/env';
import { ZongResponseCode, ZongResponseDescription, ChannelOption } from '../constants/zongCodes';
import { RawSubUnsubRequest, SubUnsubResult, ValidatedSubUnsubRequest } from '../types/soap';
import {
  isActiveLegacyStatus,
  isUnsubscribedLegacyStatus,
  LEGACY_OPR_TYPE_PREPAID,
  LEGACY_SERVICE_ID,
} from '../constants/legacySubscriber';
import { ChargeProcessDailyStatus } from '../constants/chargeProcessDaily';
import { ZongBossGateway } from './zongBossGateway';
import { ZongChargingBossClient } from './zongChargingBossClient';
import {
  insertChargeProcessDailyRow,
  CHARGE_PROCESSED_DONE,
  CHARGE_PROCESSED_PENDING,
} from './chargeProcessDailyStore';
import {
  markSubscriberActive,
  markSubscriberInactiveAfterFailedBundle,
  markSubscriberPending,
  markSubscriberUnsubscribed,
  recordSuccessfulCharge,
} from './legacySubscriberStore';
import { findLegacySubscriber } from '../utils/msisdn';

export class ReverseFlowService {
  /**
   * Validate parameters according to Zong Reverse Flow specifications:
   * -1: Missing Parameters
   * -2: Invalid IdService
   * -3: Invalid Parameters
   */
  public static validateRequest(
    raw: RawSubUnsubRequest
  ): { isValid: true; data: ValidatedSubUnsubRequest } | { isValid: false; result: SubUnsubResult } {
    const { msisdn, idService, idChannel, idChannelOption, idBundle, timestamp } = raw;

    // 1. Check for missing mandatory parameters
    if (
      !msisdn ||
      !idService ||
      !idChannel ||
      !idChannelOption ||
      !timestamp ||
      msisdn.trim() === '' ||
      idService.trim() === '' ||
      idChannel.trim() === '' ||
      idChannelOption.trim() === '' ||
      timestamp.trim() === ''
    ) {
      return {
        isValid: false,
        result: {
          code: ZongResponseCode.MISSING_PARAMETERS,
          description: ZongResponseDescription[ZongResponseCode.MISSING_PARAMETERS],
        },
      };
    }

    const cleanMsisdn = msisdn.trim();
    const cleanIdService = idService.trim();
    const cleanIdChannel = idChannel.trim();
    const cleanIdChannelOption = idChannelOption.trim();
    const cleanTimestamp = timestamp.trim();
    const cleanIdBundle = idBundle && idBundle.trim() !== '' ? idBundle.trim() : undefined;

    // 2. Validate IdService (Must be "1" as per Zong document)
    if (cleanIdService !== config.expectedServiceId) {
      return {
        isValid: false,
        result: {
          code: ZongResponseCode.INVALID_ID_SERVICE,
          description: ZongResponseDescription[ZongResponseCode.INVALID_ID_SERVICE],
        },
      };
    }

    // 3. Validate IdChannelOption (Must be '1' for Subscription or '2' for Un-subscription)
    if (
      cleanIdChannelOption !== ChannelOption.SUBSCRIPTION &&
      cleanIdChannelOption !== ChannelOption.UNSUBSCRIPTION
    ) {
      return {
        isValid: false,
        result: {
          code: ZongResponseCode.INVALID_PARAMETERS,
          description: ZongResponseDescription[ZongResponseCode.INVALID_PARAMETERS],
        },
      };
    }

    // 4. Validate MSISDN format (Pakistan format: e.g. 923001234567 - 12 digits starting with 92)
    const msisdnRegex = /^92[0-9]{10}$/;
    if (!msisdnRegex.test(cleanMsisdn)) {
      return {
        isValid: false,
        result: {
          code: ZongResponseCode.INVALID_PARAMETERS,
          description: ZongResponseDescription[ZongResponseCode.INVALID_PARAMETERS],
        },
      };
    }

    // 5. Validate Timestamp format (yyyymmddhhmmss - exactly 14 numeric digits)
    const timestampRegex = /^\d{14}$/;
    if (!timestampRegex.test(cleanTimestamp)) {
      return {
        isValid: false,
        result: {
          code: ZongResponseCode.INVALID_PARAMETERS,
          description: ZongResponseDescription[ZongResponseCode.INVALID_PARAMETERS],
        },
      };
    }

    // 6. Validate Channel (18=CRM, 19=MZA as per Zong doc)
    if (!config.allowedChannels.includes(cleanIdChannel)) {
      return {
        isValid: false,
        result: {
          code: ZongResponseCode.INVALID_PARAMETERS,
          description: ZongResponseDescription[ZongResponseCode.INVALID_PARAMETERS],
        },
      };
    }

    return {
      isValid: true,
      data: {
        msisdn: cleanMsisdn,
        idService: cleanIdService,
        idChannel: cleanIdChannel,
        idChannelOption: cleanIdChannelOption as '1' | '2',
        idBundle: cleanIdBundle,
        timestamp: cleanTimestamp,
      },
    };
  }

  /**
   * After successful ospSubBundle: try balance query + deduct (Java/provisioning style).
   * Does not change the SOAP response to Zong — subscribe already succeeded.
   */
  public static async runPostSubscribeChargeAttempt(msisdn: string): Promise<void> {
    if (!config.zongBoss.enabled) {
      console.warn('[ReverseFlowService] Post-subscribe charge skipped: zongBoss.enabled is false');
      return;
    }
    if (!config.zongCharging.enabled) {
      console.warn(
        '[ReverseFlowService] Post-subscribe charge skipped: zongCharging disabled. ' +
          'Set zongBoss.chargingEnabled=true and zongBoss.cmpakSoapUrl in config.json on server.'
      );
      return;
    }

    if (!config.zongCharging.endpointUrl) {
      console.error('[ReverseFlowService] Post-subscribe charge skipped: cmpakSoapUrl missing');
      return;
    }

    try {
      console.log(`[ReverseFlowService] Post-subscribe charge starting msisdn=${msisdn}`);
      const subscriber = await findLegacySubscriber(msisdn);
      if (!subscriber) {
        console.error(`[ReverseFlowService] Post-subscribe charge skipped: no subscriber row msisdn=${msisdn}`);
        return;
      }
      const serviceId = subscriber.serviceId ?? LEGACY_SERVICE_ID;
      const oprType = subscriber.oprType ?? LEGACY_OPR_TYPE_PREPAID;
      if (serviceId !== 1) {
        console.warn(
          `[ReverseFlowService] Post-subscribe charge skipped: service_id=${serviceId} (need 1) msisdn=${msisdn}`
        );
        return;
      }
      if (oprType !== 0 && oprType !== 2) {
        console.warn(
          `[ReverseFlowService] Post-subscribe charge skipped: opr_type=${oprType} msisdn=${msisdn}`
        );
        return;
      }

      const now = new Date();
      const retryCount = 1;
      const chargeAmount = config.zongCharging.chargeAmount;
      const baseLog = {
        msisdn,
        serviceId,
        oprType,
        retryCount,
        now,
      };

      const balanceResult = await ZongChargingBossClient.balanceQuery(msisdn);
      console.log(
        `[ReverseFlowService] Post-subscribe ospQueryBalanceByDnSoap msisdn=${msisdn} RETN=${balanceResult.retn} BAL=${balanceResult.balance}`
      );

      if (balanceResult.retn.toLowerCase() !== '0000') {
        const parsed = /^-?\d+$/.test(balanceResult.retn.trim())
          ? parseInt(balanceResult.retn.trim(), 10)
          : ChargeProcessDailyStatus.FAILED_OR_INSUFFICIENT;
        await insertChargeProcessDailyRow({
          ...baseLog,
          amount: 0,
          balance: -1,
          status: parsed,
          errorCode: balanceResult.description || balanceResult.retn,
          processed: CHARGE_PROCESSED_PENDING,
        });
        return;
      }

      const balance = balanceResult.balance;

      if (balance < config.zongCharging.chargeMinBalance) {
        console.log(
          `[ReverseFlowService] Post-subscribe deduct skipped: low balance ${balance} < ${config.zongCharging.chargeMinBalance} msisdn=${msisdn}`
        );
        await insertChargeProcessDailyRow({
          ...baseLog,
          amount: chargeAmount,
          balance,
          status: ChargeProcessDailyStatus.FAILED_OR_INSUFFICIENT,
          errorCode: `insufficient balance ${balance}`,
          processed: CHARGE_PROCESSED_PENDING,
        });
        return;
      }

      const deductResult = await ZongChargingBossClient.deductBalance(msisdn);
      console.log(
        `[ReverseFlowService] Post-subscribe ospDeductBalanceSoap msisdn=${msisdn} RETN=${deductResult.retn} DESC=${deductResult.description}`
      );

      let status: number;
      let errorCode: string | null = null;
      if (deductResult.retn.toLowerCase() === '0000') {
        status = ChargeProcessDailyStatus.SUCCESS;
        await recordSuccessfulCharge(msisdn, now);
      } else if (deductResult.retn.toLowerCase() === '-2') {
        status = ChargeProcessDailyStatus.BOSS_ERROR;
        errorCode = deductResult.description;
      } else {
        status = ChargeProcessDailyStatus.FAILED_OR_INSUFFICIENT;
        errorCode = deductResult.description;
      }

      await insertChargeProcessDailyRow({
        ...baseLog,
        amount: chargeAmount,
        balance,
        status,
        errorCode,
        processed: CHARGE_PROCESSED_DONE,
      });
    } catch (error) {
      console.error('[ReverseFlowService] Post-subscribe charge error:', error);
    }
  }

  /**
   * Process subscription or unsubscription:
   * 1. Check local subscriber state
   * 2. Call Zong BOSS SOAP API (ospSubBundle without OTP / ospUnSubBundle)
   * 3. Sync MySQL subscriber state based on BOSS response
   * 4. Return exact Zong Reverse Flow response code (0, 1, 2, 3, 4)
   */
  public static async processSubUnsub(data: ValidatedSubUnsubRequest): Promise<SubUnsubResult> {
    try {
      const existingSubscriber = await findLegacySubscriber(data.msisdn);

      const now = new Date();

      if (data.idChannelOption === ChannelOption.SUBSCRIPTION) {
        // Option 1: Subscription
        if (existingSubscriber && isActiveLegacyStatus(existingSubscriber.status)) {
          return {
            code: ZongResponseCode.ALREADY_SUBSCRIBED,
            description: ZongResponseDescription[ZongResponseCode.ALREADY_SUBSCRIBED],
          };
        }

        if (!config.zongBoss.enabled) {
          await markSubscriberPending({ msisdn: data.msisdn, channelId: data.idChannel, now });
          await markSubscriberActive({ msisdn: data.msisdn, channelId: data.idChannel, now });
          return {
            code: ZongResponseCode.SUCCESS,
            description: ZongResponseDescription[ZongResponseCode.SUCCESS],
          };
        }

        await markSubscriberPending({ msisdn: data.msisdn, channelId: data.idChannel, now });

        // Call Zong BOSS ospSubBundle (NO OTP tag for CRM/MZA)
        const bossResult = await ZongBossGateway.subscribe({
          msisdn: data.msisdn,
          bundleId: data.idBundle,
          channelId: data.idChannel,
        });

        console.log(
          `[ReverseFlowService] BOSS ospSubBundle msisdn=${data.msisdn} tx=${bossResult.transactionId} bundle=${bossResult.bundleId} mappedCode=${bossResult.code} bossCode=${bossResult.bossStatusCode ?? 'n/a'} bossMsg=${bossResult.bossMessage ?? 'n/a'} http=${bossResult.httpStatus ?? 'n/a'}`
        );

        if (bossResult.code === ZongResponseCode.SUCCESS) {
          await markSubscriberActive({
            msisdn: data.msisdn,
            channelId: data.idChannel,
            now,
          });

          await ReverseFlowService.runPostSubscribeChargeAttempt(data.msisdn);

          return {
            code: ZongResponseCode.SUCCESS,
            description: ZongResponseDescription[ZongResponseCode.SUCCESS],
          };
        }

        if (bossResult.code === ZongResponseCode.ALREADY_SUBSCRIBED) {
          await markSubscriberActive({
            msisdn: data.msisdn,
            channelId: data.idChannel,
            now,
          });

          return {
            code: ZongResponseCode.ALREADY_SUBSCRIBED,
            description: ZongResponseDescription[ZongResponseCode.ALREADY_SUBSCRIBED],
          };
        }

        await markSubscriberInactiveAfterFailedBundle(data.msisdn, now);

        return {
          code: bossResult.code,
          description: bossResult.description,
        };
      } else {
        // Option 2: Un-Subscription
        if (!existingSubscriber || isUnsubscribedLegacyStatus(existingSubscriber.status)) {
          return {
            code: ZongResponseCode.ALREADY_UNSUBSCRIBED,
            description: ZongResponseDescription[ZongResponseCode.ALREADY_UNSUBSCRIBED],
          };
        }

        if (!config.zongBoss.enabled) {
          if (!existingSubscriber || isUnsubscribedLegacyStatus(existingSubscriber.status)) {
            return {
              code: ZongResponseCode.ALREADY_UNSUBSCRIBED,
              description: ZongResponseDescription[ZongResponseCode.ALREADY_UNSUBSCRIBED],
            };
          }
          await markSubscriberUnsubscribed({
            msisdn: data.msisdn,
            unsubChannelId: data.idChannel,
            now,
          });
          return {
            code: ZongResponseCode.SUCCESS,
            description: ZongResponseDescription[ZongResponseCode.SUCCESS],
          };
        }

        // Call Zong BOSS ospUnSubBundle
        const effectiveBundleId = data.idBundle || config.zongBoss.defaultBundleId || undefined;
        const bossResult = await ZongBossGateway.unsubscribe({
          msisdn: data.msisdn,
          bundleId: effectiveBundleId,
          channelId: data.idChannel,
        });

        console.log(
          `[ReverseFlowService] BOSS ospUnSubBundle msisdn=${data.msisdn} tx=${bossResult.transactionId} bundle=${bossResult.bundleId} mappedCode=${bossResult.code} bossCode=${bossResult.bossStatusCode ?? 'n/a'}`
        );

        if (bossResult.code === ZongResponseCode.SUCCESS) {
          await markSubscriberUnsubscribed({
            msisdn: data.msisdn,
            unsubChannelId: data.idChannel,
            now,
          });

          return {
            code: ZongResponseCode.SUCCESS,
            description: ZongResponseDescription[ZongResponseCode.SUCCESS],
          };
        }

        if (bossResult.code === ZongResponseCode.ALREADY_UNSUBSCRIBED) {
          await markSubscriberUnsubscribed({
            msisdn: data.msisdn,
            unsubChannelId: data.idChannel,
            now,
          });

          return {
            code: ZongResponseCode.ALREADY_UNSUBSCRIBED,
            description: ZongResponseDescription[ZongResponseCode.ALREADY_UNSUBSCRIBED],
          };
        }

        return {
          code: bossResult.code,
          description: bossResult.description,
        };
      }
    } catch (error) {
      console.error('[ReverseFlowService] Execution error:', error);
      return {
        code: ZongResponseCode.INTERNAL_ERROR,
        description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
      };
    }
  }

  /**
   * Save request/response audit log safely
   */
  public static async logTransaction(params: {
    msisdn?: string;
    serviceId?: string;
    channelId?: string;
    channelOption?: string;
    bundleId?: string;
    zongTimestamp?: string;
    rawRequest: string;
    rawResponse: string;
    responseCode: number;
    responseDescription: string;
    clientIp?: string;
    executionTimeMs: number;
  }): Promise<void> {
    try {
      await prisma.reverseFlowLog.create({
        data: {
          msisdn: params.msisdn,
          serviceId: params.serviceId,
          channelId: params.channelId,
          channelOption: params.channelOption,
          bundleId: params.bundleId,
          zongTimestamp: params.zongTimestamp,
          rawRequest: params.rawRequest,
          rawResponse: params.rawResponse,
          responseCode: params.responseCode,
          responseDescription: params.responseDescription,
          clientIp: params.clientIp,
          executionTimeMs: params.executionTimeMs,
        },
      });
    } catch (error) {
      console.error('[ReverseFlowService] Failed to save reverse flow log:', error);
    }
  }
}
