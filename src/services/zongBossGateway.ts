import { config } from '../config/env';
import { ZongBossClient, BossCallParams, BossCallResult } from './zongBossClient';
import { ProvisioningBossClient } from './provisioningBossClient';

export interface BossGatewayParams extends BossCallParams {
  channelId: string;
}

export class ZongBossGateway {
  public static async subscribe(params: BossGatewayParams): Promise<BossCallResult> {
    if (config.zongBoss.integrationType === 'provisioning-rest') {
      return ProvisioningBossClient.subscribe(params);
    }
    return ZongBossClient.subscribe(params);
  }

  public static async unsubscribe(params: BossGatewayParams): Promise<BossCallResult> {
    if (config.zongBoss.integrationType === 'provisioning-rest') {
      return ProvisioningBossClient.unsubscribe(params);
    }
    return ZongBossClient.unsubscribe(params);
  }
}