import http from 'http';
import https from 'https';
import { config } from '../config/env';
import { ZongResponseCode, ZongResponseDescription } from '../constants/zongCodes';
import { BossCallParams, BossCallResult, generateTransactionId } from './zongBossClient';

function httpRequest(
  urlString: string,
  method: string,
  timeoutMs: number,
  body?: string
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const lib = url.protocol === 'https:' ? https : http;
    const payload = body ?? '';
    const req = lib.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        method,
        headers: {
          'Content-Type': 'application/json',
          Accept: '*/*',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body: data }));
      }
    );
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Provisioning request timed out')));
    if (payload) req.write(payload);
    req.end();
  });
}

function mapProvisioningBody(statusCode: number, body: string, action: 'SUBSCRIBE' | 'UNSUBSCRIBE'): BossCallResult {
  const transactionId = generateTransactionId();
  const bundleId = config.zongBoss.defaultBundleId;
  const lower = body.toLowerCase();

  if (statusCode >= 200 && statusCode < 300) {
    if (lower.includes('not successful') || lower.includes('unsuccessful') || lower.includes('failed')) {
      if (lower.includes('already') && action === 'SUBSCRIBE') {
        return {
          code: ZongResponseCode.ALREADY_SUBSCRIBED,
          description: ZongResponseDescription[ZongResponseCode.ALREADY_SUBSCRIBED],
          transactionId,
          bundleId,
          httpStatus: statusCode,
          bossMessage: body.trim(),
        };
      }
      if (lower.includes('already') || lower.includes('not subscribed')) {
        return {
          code: ZongResponseCode.ALREADY_UNSUBSCRIBED,
          description: ZongResponseDescription[ZongResponseCode.ALREADY_UNSUBSCRIBED],
          transactionId,
          bundleId,
          httpStatus: statusCode,
          bossMessage: body.trim(),
        };
      }
      return {
        code: ZongResponseCode.INTERNAL_ERROR,
        description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
        transactionId,
        bundleId,
        httpStatus: statusCode,
        bossMessage: body.trim() || `HTTP ${statusCode}`,
      };
    }
    return {
      code: ZongResponseCode.SUCCESS,
      description: ZongResponseDescription[ZongResponseCode.SUCCESS],
      transactionId,
      bundleId,
      httpStatus: statusCode,
      bossMessage: body.trim(),
    };
  }

  if (statusCode === 404 && action === 'UNSUBSCRIBE') {
    return {
      code: ZongResponseCode.ALREADY_UNSUBSCRIBED,
      description: ZongResponseDescription[ZongResponseCode.ALREADY_UNSUBSCRIBED],
      transactionId,
      bundleId,
      httpStatus: statusCode,
    };
  }

  return {
    code: ZongResponseCode.INTERNAL_ERROR,
    description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
    transactionId,
    bundleId,
    httpStatus: statusCode,
    bossMessage: body.trim() || `HTTP ${statusCode}`,
  };
}

function subscriberChannelUrl(msisdn: string, channelId: string): string {
  const base = config.zongBoss.provisioningBaseUrl.replace(/\/$/, '');
  return `${base}/subscribers/${encodeURIComponent(msisdn)}/${encodeURIComponent(channelId)}`;
}

export interface ProvisioningBossCallParams extends BossCallParams {
  channelId: string;
}

export class ProvisioningBossClient {
  public static async subscribe(params: ProvisioningBossCallParams): Promise<BossCallResult> {
    const transactionId = generateTransactionId();
    const bundleId = params.bundleId || config.zongBoss.defaultBundleId;
    const url = subscriberChannelUrl(params.msisdn, params.channelId);
    const timeoutMs = config.zongBoss.timeoutMs > 0 ? config.zongBoss.timeoutMs : 15000;

    for (const method of ['PUT', 'POST'] as const) {
      try {
        const res = await httpRequest(url, method, timeoutMs);
        console.log(
          `[ProvisioningBossClient] SUBSCRIBE ${method} ${url} → HTTP ${res.statusCode} body=${res.body.slice(0, 120)}`
        );
        if (res.statusCode === 405) continue;
        const mapped = mapProvisioningBody(res.statusCode, res.body, 'SUBSCRIBE');
        return { ...mapped, transactionId, bundleId: bundleId || mapped.bundleId };
      } catch (err) {
        console.error(`[ProvisioningBossClient] SUBSCRIBE ${method} failed:`, err);
      }
    }

    return {
      code: ZongResponseCode.INTERNAL_ERROR,
      description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
      transactionId,
      bundleId,
      bossMessage: 'No subscribe method on provisioning API (Swagger only documents DELETE)',
    };
  }

  public static async unsubscribe(params: ProvisioningBossCallParams): Promise<BossCallResult> {
    const transactionId = generateTransactionId();
    const bundleId = params.bundleId || config.zongBoss.defaultBundleId;
    const url = subscriberChannelUrl(params.msisdn, params.channelId);
    const timeoutMs = config.zongBoss.timeoutMs > 0 ? config.zongBoss.timeoutMs : 15000;

    try {
      const res = await httpRequest(url, 'DELETE', timeoutMs);
      console.log(
        `[ProvisioningBossClient] UNSUBSCRIBE DELETE ${url} → HTTP ${res.statusCode} body=${res.body.slice(0, 120)}`
      );
      const mapped = mapProvisioningBody(res.statusCode, res.body, 'UNSUBSCRIBE');
      return { ...mapped, transactionId, bundleId: bundleId || mapped.bundleId };
    } catch (err) {
      console.error('[ProvisioningBossClient] UNSUBSCRIBE failed:', err);
      return {
        code: ZongResponseCode.INTERNAL_ERROR,
        description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
        transactionId,
        bundleId,
        bossMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }
}