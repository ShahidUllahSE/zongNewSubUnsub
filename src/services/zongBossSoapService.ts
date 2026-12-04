import http from 'http';
import https from 'https';
import { XMLParser } from 'fast-xml-parser';
import { config } from '../config/env';
import { ZongResponseCode, ZongResponseDescription } from '../constants/zongCodes';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  trimValues: true,
  parseTagValue: false,
  removeNSPrefix: true,
});

export interface BossSoapOutcome {
  ok: boolean;
  reverseCode: ZongResponseCode;
  description: string;
  rawResponse: string;
  transactionId: string;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildTransactionId(reverseTimestamp: string): string {
  const suffix = String(Date.now() % 10000).padStart(4, '0');
  return `${reverseTimestamp}${suffix}`;
}

function buildOspSubBundleXml(params: {
  msisdn: string;
  bundleId: string;
  transactionId: string;
}): string {
  const boss = config.zongBoss;
  return `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tem="http://tempuri.org/">
  <soapenv:Header/>
  <soapenv:Body>
    <tem:ospSubBundle>
      <tem:Password>${escapeXml(boss.password)}</tem:Password>
      <tem:Username>${escapeXml(boss.username)}</tem:Username>
      <tem:BundleID>${escapeXml(params.bundleId)}</tem:BundleID>
      <tem:TransactionID>${escapeXml(params.transactionId)}</tem:TransactionID>
      <tem:MSISDN>${escapeXml(params.msisdn)}</tem:MSISDN>
      <tem:vendorId>${escapeXml(boss.vendorId)}</tem:vendorId>
      <tem:sourceType>${escapeXml(boss.sourceType)}</tem:sourceType>
    </tem:ospSubBundle>
  </soapenv:Body>
</soapenv:Envelope>`;
}

function buildOspUnSubBundleXml(params: {
  msisdn: string;
  bundleId: string;
  transactionId: string;
}): string {
  const boss = config.zongBoss;
  return `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tem="http://tempuri.org/">
  <soapenv:Header/>
  <soapenv:Body>
    <tem:ospUnSubBundle>
      <tem:vendorId>${escapeXml(boss.vendorId)}</tem:vendorId>
      <tem:sourceType>${escapeXml(boss.sourceType)}</tem:sourceType>
      <tem:BundleID>${escapeXml(params.bundleId)}</tem:BundleID>
      <tem:TransactionID>${escapeXml(params.transactionId)}</tem:TransactionID>
      <tem:Username>${escapeXml(boss.username)}</tem:Username>
      <tem:Password>${escapeXml(boss.password)}</tem:Password>
      <tem:MSISDN>${escapeXml(params.msisdn)}</tem:MSISDN>
    </tem:ospUnSubBundle>
  </soapenv:Body>
</soapenv:Envelope>`;
}

function postSoap(urlString: string, soapAction: string, body: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const isHttps = url.protocol === 'https:';
    const lib = isHttps ? https : http;

    const req = lib.request(
      {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          SOAPAction: `"${soapAction}"`,
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(`BOSS HTTP ${res.statusCode}: ${data.slice(0, 500)}`));
            return;
          }
          resolve(data);
        });
      }
    );

    req.on('error', reject);
    req.setTimeout(config.zongBoss.timeoutMs, () => {
      req.destroy(new Error('BOSS SOAP request timed out'));
    });
    req.write(body);
    req.end();
  });
}

function findDeep(obj: unknown, keyLower: string): string | undefined {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (k.toLowerCase() === keyLower) {
      if (v !== null && v !== undefined) return String(v).trim();
      return undefined;
    }
    const nested = findDeep(v, keyLower);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

function interpretBossResponse(rawResponse: string): { ok: boolean; reverseCode: ZongResponseCode } {
  const lower = rawResponse.toLowerCase();
  if (lower.includes('fault') || lower.includes('soap:fault')) {
    if (lower.includes('low balance') || lower.includes('lowbalance') || lower.includes('insufficient')) {
      return { ok: false, reverseCode: ZongResponseCode.LOW_BALANCE };
    }
    return { ok: false, reverseCode: ZongResponseCode.INTERNAL_ERROR };
  }

  try {
    const parsed = xmlParser.parse(rawResponse);
    const codeStr =
      findDeep(parsed, 'resultcode') ||
      findDeep(parsed, 'responsecode') ||
      findDeep(parsed, 'returncode') ||
      findDeep(parsed, 'code');

    if (codeStr !== undefined) {
      const n = Number(codeStr);
      if (n === 0) return { ok: true, reverseCode: ZongResponseCode.SUCCESS };
      if (n === 4) return { ok: false, reverseCode: ZongResponseCode.LOW_BALANCE };
    }

    const desc =
      findDeep(parsed, 'description') ||
      findDeep(parsed, 'resultdescription') ||
      findDeep(parsed, 'message') ||
      '';

    if (/success|subscribed|activated/i.test(desc) || /ospSubBundleResponse|ospUnSubBundleResponse/i.test(rawResponse)) {
      if (!/fail|error|invalid/i.test(desc)) {
        return { ok: true, reverseCode: ZongResponseCode.SUCCESS };
      }
    }
  } catch {
    // fall through
  }

  if (/success/i.test(rawResponse) && !/unsuccess|fail/i.test(rawResponse)) {
    return { ok: true, reverseCode: ZongResponseCode.SUCCESS };
  }

  if (/low balance|lowbalance/i.test(rawResponse)) {
    return { ok: false, reverseCode: ZongResponseCode.LOW_BALANCE };
  }

  return { ok: false, reverseCode: ZongResponseCode.INTERNAL_ERROR };
}

async function callBoss(
  soapAction: string,
  body: string,
  transactionId: string
): Promise<BossSoapOutcome> {
  const url = config.zongBoss.soapUrl;
  try {
    const rawResponse = await postSoap(url, soapAction, body);
    const interpreted = interpretBossResponse(rawResponse);
    return {
      ok: interpreted.ok,
      reverseCode: interpreted.reverseCode,
      description: ZongResponseDescription[interpreted.reverseCode],
      rawResponse,
      transactionId,
    };
  } catch (error) {
    console.error('[ZongBossSoapService] BOSS call failed:', error);
    return {
      ok: false,
      reverseCode: ZongResponseCode.INTERNAL_ERROR,
      description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
      rawResponse: error instanceof Error ? error.message : String(error),
      transactionId,
    };
  }
}

export class ZongBossSoapService {
  public static async subscribe(params: {
    msisdn: string;
    bundleId?: string;
    reverseTimestamp: string;
  }): Promise<BossSoapOutcome> {
    const transactionId = buildTransactionId(params.reverseTimestamp);
    const bundleId = params.bundleId || config.zongBoss.defaultBundleId;
    const body = buildOspSubBundleXml({
      msisdn: params.msisdn,
      bundleId,
      transactionId,
    });
    return callBoss('http://tempuri.org/ospSubBundle', body, transactionId);
  }

  public static async unsubscribe(params: {
    msisdn: string;
    bundleId?: string;
    reverseTimestamp: string;
  }): Promise<BossSoapOutcome> {
    const transactionId = buildTransactionId(params.reverseTimestamp);
    const bundleId = params.bundleId || config.zongBoss.defaultBundleId;
    const body = buildOspUnSubBundleXml({
      msisdn: params.msisdn,
      bundleId,
      transactionId,
    });
    return callBoss('http://tempuri.org/ospUnSubBundle', body, transactionId);
  }
}