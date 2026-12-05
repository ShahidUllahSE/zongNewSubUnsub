import http from 'http';
import https from 'https';
import { XMLParser } from 'fast-xml-parser';
import { config } from '../config/env';
import { ZongResponseCode, ZongResponseDescription } from '../constants/zongCodes';

/** Direct HTTP — Node fetch uses HTTP_PROXY and breaks 127.0.0.1 BOSS on same host. */
function postSoapDirect(
  urlString: string,
  soapActionHeader: string,
  body: string,
  timeoutMs: number
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          SOAPAction: soapActionHeader,
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body: data }));
      }
    );
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('BOSS SOAP request timed out')));
    req.write(body);
    req.end();
  });
}

export type BossAction = 'SUBSCRIBE' | 'UNSUBSCRIBE';

export interface BossCallParams {
  msisdn: string;
  bundleId?: string;
}

export interface BossCallResult {
  code: ZongResponseCode;
  description: string;
  transactionId: string;
  bundleId: string;
  bossStatusCode?: string;
  bossMessage?: string;
  httpStatus?: number;
}

const SOAP_ACTION_SUB = '"http://tempuri.org/ospSubBundle"';
const SOAP_ACTION_UNSUB = '"http://tempuri.org/ospUnSubBundle"';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: true,
  parseTagValue: false,
  removeNSPrefix: true,
});

let txSequence = 0;

/**
 * Escapes XML special characters to prevent XML injection and safely send special chars in passwords.
 */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Generates a unique 16-digit TransactionID in ddMMyyyyHHmmss + 2-digit sequence format
 * (matching Zong BOSS format e.g. 2411202613000001).
 */
export function generateTransactionId(now: Date = new Date()): string {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const dd = pad2(now.getDate());
  const mm = pad2(now.getMonth() + 1);
  const yyyy = String(now.getFullYear());
  const hh = pad2(now.getHours());
  const min = pad2(now.getMinutes());
  const ss = pad2(now.getSeconds());

  txSequence = (txSequence % 99) + 1;
  const seq = pad2(txSequence);

  return `${dd}${mm}${yyyy}${hh}${min}${ss}${seq}`;
}

/**
 * Builds the exact ospSubBundle SOAP envelope for CRM / MZA channels.
 * Note: <tem:OTP> is intentionally omitted because Reverse Flow only uses CRM (18) and MZA (19).
 */
export function buildOspSubBundleXml(params: {
  password: string;
  username: string;
  bundleId: string;
  transactionId: string;
  msisdn: string;
  vendorId: string;
  sourceType: string;
}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tem="http://tempuri.org/">
  <soapenv:Header/>
  <soapenv:Body>
    <tem:ospSubBundle>
      <tem:Password>${escapeXml(params.password)}</tem:Password>
      <tem:Username>${escapeXml(params.username)}</tem:Username>
      <tem:BundleID>${escapeXml(params.bundleId)}</tem:BundleID>
      <tem:TransactionID>${escapeXml(params.transactionId)}</tem:TransactionID>
      <tem:MSISDN>${escapeXml(params.msisdn)}</tem:MSISDN>
      <tem:vendorId>${escapeXml(params.vendorId)}</tem:vendorId>
      <tem:sourceType>${escapeXml(params.sourceType)}</tem:sourceType>
    </tem:ospSubBundle>
  </soapenv:Body>
</soapenv:Envelope>`;
}

/**
 * Builds the exact ospUnSubBundle SOAP envelope.
 * Note: SUBFLAG, Date, OTP, and SysID are intentionally omitted as per BOSS spec.
 */
export function buildOspUnSubBundleXml(params: {
  vendorId: string;
  sourceType: string;
  bundleId: string;
  transactionId: string;
  username: string;
  password: string;
  msisdn: string;
}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tem="http://tempuri.org/">
  <soapenv:Header/>
  <soapenv:Body>
    <tem:ospUnSubBundle>
      <tem:vendorId>${escapeXml(params.vendorId)}</tem:vendorId>
      <tem:sourceType>${escapeXml(params.sourceType)}</tem:sourceType>
      <tem:BundleID>${escapeXml(params.bundleId)}</tem:BundleID>
      <tem:TransactionID>${escapeXml(params.transactionId)}</tem:TransactionID>
      <tem:Username>${escapeXml(params.username)}</tem:Username>
      <tem:Password>${escapeXml(params.password)}</tem:Password>
      <tem:MSISDN>${escapeXml(params.msisdn)}</tem:MSISDN>
    </tem:ospUnSubBundle>
  </soapenv:Body>
</soapenv:Envelope>`;
}

/** Zong SoapService often returns `<retn>` / `<desc>`; regex works even when the XML parser shape differs. */
function extractZongBossFieldsFromXml(rawXml: string): { retn?: string; desc?: string } {
  const result: { retn?: string; desc?: string } = {};
  const retnMatch = rawXml.match(/<(?:[A-Za-z0-9_]+:)?retn\b[^>]*>\s*([^<]+?)\s*<\//i);
  if (retnMatch?.[1]?.trim()) result.retn = retnMatch[1].trim();

  const descMatch = rawXml.match(/<(?:[A-Za-z0-9_]+:)?desc\b[^>]*>\s*([^<]+?)\s*<\//i);
  if (descMatch?.[1]?.trim()) result.desc = descMatch[1].trim();

  if (!result.retn) {
    const inline = rawXml.match(
      /<(?:[A-Za-z0-9_]+:)?osp(?:Un)?SubBundleResult\b[^>]*>\s*([^<]+?)\s*<\//i
    );
    if (inline?.[1]?.trim()) result.retn = inline[1].trim();
  }
  return result;
}

function findScalarByKeys(obj: unknown, candidateKeys: string[]): string | undefined {
  if (!obj || typeof obj !== 'object') return undefined;

  const record = obj as Record<string, unknown>;
  const lowerCandidates = new Set(candidateKeys.map((k) => k.toLowerCase()));

  for (const key of Object.keys(record)) {
    if (lowerCandidates.has(key.toLowerCase())) {
      const value = record[key];
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        const trimmed = String(value).trim();
        if (trimmed !== '') return trimmed;
      }
    }
    if (key === '#text' && lowerCandidates.has('#text')) {
      const trimmed = String(record[key]).trim();
      if (trimmed !== '') return trimmed;
    }
  }

  for (const key of Object.keys(record)) {
    const child = record[key];
    if (child && typeof child === 'object') {
      const found = findScalarByKeys(child, candidateKeys);
      if (found !== undefined) return found;
    }
  }

  return undefined;
}

function hasSoapFault(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  const record = obj as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === 'fault') return true;
    const child = record[key];
    if (child && typeof child === 'object' && hasSoapFault(child)) {
      return true;
    }
  }
  return false;
}

function matchesAny(value: string | undefined, candidates: string[]): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return candidates.some((c) => normalized === c || (c.length > 3 && normalized.includes(c)));
}

/** Zong SoapService e.g. RETN 1003 + "You already have this promotion". */
function isBossAlreadySubscribedPromotion(message: string | undefined): boolean {
  if (!message) return false;
  const m = message.trim().toLowerCase();
  return (
    m.includes('already have this promotion') ||
    (m.includes('already have') && m.includes('promotion'))
  );
}

/**
 * Maps a Zong BOSS SOAP response body into the vendor Reverse Flow response code (0, 1, 2, 3, 4).
 */
export function mapBossResponse(
  rawXml: string,
  action: BossAction
): { code: ZongResponseCode; description: string; bossStatusCode?: string; bossMessage?: string } {
  if (!rawXml || rawXml.trim() === '') {
    return {
      code: ZongResponseCode.INTERNAL_ERROR,
      description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
    };
  }

  try {
    const fromXmlTags = extractZongBossFieldsFromXml(rawXml);
    const parsed = xmlParser.parse(rawXml);

    if (!fromXmlTags.retn && hasSoapFault(parsed)) {
      const faultString = findScalarByKeys(parsed, ['faultstring', 'Reason', 'Text']);
      console.error(
        `[ZongBossClient] BOSS SOAP Fault (no retn): ${faultString ?? 'unknown'} body=${rawXml.replace(/\s+/g, ' ').slice(0, 500)}`
      );
      return {
        code: ZongResponseCode.INTERNAL_ERROR,
        description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
        bossMessage: faultString,
      };
    }

    const bossStatusCode =
      fromXmlTags.retn ??
      findScalarByKeys(parsed, [
        'retn',
        'Retn',
        'RETN',
        'ResultCode',
        'ResponseCode',
        'StatusCode',
        'ErrorCode',
        'ospSubBundleResult',
        'ospUnSubBundleResult',
        'return',
        'Code',
      ]);

    const bossMessage =
      fromXmlTags.desc ??
      findScalarByKeys(parsed, [
        'desc',
        'Desc',
        'DESC',
        'ResultDesc',
        'ResponseDesc',
        'Message',
        'ErrorMessage',
        'Status',
        'Description',
      ]);

    const { zongBoss } = config;

    // 1. Check Low Balance (Subscribe)
    if (
      action === 'SUBSCRIBE' &&
      (matchesAny(bossStatusCode, zongBoss.lowBalanceCodes) ||
        matchesAny(bossMessage, zongBoss.lowBalanceCodes))
    ) {
      return {
        code: ZongResponseCode.LOW_BALANCE,
        description: ZongResponseDescription[ZongResponseCode.LOW_BALANCE],
        bossStatusCode,
        bossMessage,
      };
    }

    // 2. Check Already Subscribed (Subscribe)
    if (
      action === 'SUBSCRIBE' &&
      (matchesAny(bossStatusCode, zongBoss.alreadySubscribedCodes) ||
        matchesAny(bossMessage, zongBoss.alreadySubscribedCodes) ||
        isBossAlreadySubscribedPromotion(bossMessage))
    ) {
      return {
        code: ZongResponseCode.ALREADY_SUBSCRIBED,
        description: ZongResponseDescription[ZongResponseCode.ALREADY_SUBSCRIBED],
        bossStatusCode,
        bossMessage,
      };
    }

    // 3. Check Already Unsubscribed (Unsubscribe)
    if (
      action === 'UNSUBSCRIBE' &&
      (matchesAny(bossStatusCode, zongBoss.alreadyUnsubscribedCodes) ||
        matchesAny(bossMessage, zongBoss.alreadyUnsubscribedCodes))
    ) {
      return {
        code: ZongResponseCode.ALREADY_UNSUBSCRIBED,
        description: ZongResponseDescription[ZongResponseCode.ALREADY_UNSUBSCRIBED],
        bossStatusCode,
        bossMessage,
      };
    }

    // 4. Check Success
    if (
      matchesAny(bossStatusCode, zongBoss.successCodes) ||
      (!bossStatusCode && matchesAny(bossMessage, zongBoss.successCodes))
    ) {
      return {
        code: ZongResponseCode.SUCCESS,
        description: ZongResponseDescription[ZongResponseCode.SUCCESS],
        bossStatusCode,
        bossMessage,
      };
    }

    console.error(
      `[ZongBossClient] Unmapped BOSS ${action} retn=${bossStatusCode ?? 'n/a'} desc=${bossMessage ?? 'n/a'} body=${rawXml.replace(/\s+/g, ' ').slice(0, 500)}`
    );
    return {
      code: ZongResponseCode.INTERNAL_ERROR,
      description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
      bossStatusCode,
      bossMessage,
    };
  } catch (error) {
    console.error('[ZongBossClient] Failed to parse BOSS SOAP XML response:', error);
    return {
      code: ZongResponseCode.INTERNAL_ERROR,
      description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
    };
  }
}

export class ZongBossClient {
  private static ensureConfigured(): { valid: true } | { valid: false; reason: string } {
    const { subscribeEndpointUrl, unsubscribeEndpointUrl, username, password, vendorId } =
      config.zongBoss;
    if (!subscribeEndpointUrl) {
      return {
        valid: false,
        reason: 'zongBoss.endpointBase or subscribeEndpointUrl is not configured',
      };
    }
    if (!unsubscribeEndpointUrl) {
      return {
        valid: false,
        reason: 'zongBoss.endpointBase or unsubscribeEndpointUrl is not configured',
      };
    }
    if (!username) return { valid: false, reason: 'zongBoss.username is not configured' };
    if (!password) return { valid: false, reason: 'zongBoss.password is not configured' };
    if (!vendorId) return { valid: false, reason: 'zongBoss.vendorId is not configured' };
    return { valid: true };
  }

  private static resolveBundleId(requestBundleId?: string): string {
    const trimmed = requestBundleId?.trim();
    if (trimmed && trimmed.length > 0) {
      return trimmed;
    }
    return config.zongBoss.defaultBundleId;
  }

  private static async sendSoap(
    action: BossAction,
    soapActionHeader: string,
    xmlPayload: string,
    transactionId: string,
    bundleId: string,
    endpointUrl: string
  ): Promise<BossCallResult> {
    const timeoutMs = config.zongBoss.timeoutMs > 0 ? config.zongBoss.timeoutMs : 15000;

    try {
      const response = await postSoapDirect(endpointUrl, soapActionHeader, xmlPayload, timeoutMs);

      const responseText = response.body;
      const mapped = mapBossResponse(responseText, action);

      if (response.statusCode >= 400 && mapped.code === ZongResponseCode.SUCCESS) {
        return {
          code: ZongResponseCode.INTERNAL_ERROR,
          description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
          transactionId,
          bundleId,
          httpStatus: response.statusCode,
          bossMessage: `Unexpected HTTP ${response.statusCode}`,
        };
      }

      return {
        ...mapped,
        transactionId,
        bundleId,
        httpStatus: response.statusCode,
      };
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : String(error);
      console.error(`[ZongBossClient] ${action} call failed (tx=${transactionId}):`, errMsg);
      return {
        code: ZongResponseCode.INTERNAL_ERROR,
        description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
        transactionId,
        bundleId,
        bossMessage: errMsg,
      };
    }
  }

  public static async subscribe(params: BossCallParams): Promise<BossCallResult> {
    const transactionId = generateTransactionId();
    const bundleId = this.resolveBundleId(params.bundleId);

    const check = this.ensureConfigured();
    if (!check.valid) {
      console.error(`[ZongBossClient] Cannot call ospSubBundle: ${check.reason}`);
      return {
        code: ZongResponseCode.INTERNAL_ERROR,
        description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
        transactionId,
        bundleId,
        bossMessage: check.reason,
      };
    }

    if (!bundleId) {
      console.error('[ZongBossClient] Cannot call ospSubBundle: BundleID is empty and no defaultBundleId configured');
      return {
        code: ZongResponseCode.INTERNAL_ERROR,
        description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
        transactionId,
        bundleId: '',
        bossMessage: 'Missing BundleID',
      };
    }

    const xml = buildOspSubBundleXml({
      password: config.zongBoss.password,
      username: config.zongBoss.username,
      bundleId,
      transactionId,
      msisdn: params.msisdn,
      vendorId: config.zongBoss.vendorId,
      sourceType: config.zongBoss.sourceType,
    });

    return this.sendSoap(
      'SUBSCRIBE',
      SOAP_ACTION_SUB,
      xml,
      transactionId,
      bundleId,
      config.zongBoss.subscribeEndpointUrl
    );
  }

  public static async unsubscribe(params: BossCallParams): Promise<BossCallResult> {
    const transactionId = generateTransactionId();
    const bundleId = this.resolveBundleId(params.bundleId);

    const check = this.ensureConfigured();
    if (!check.valid) {
      console.error(`[ZongBossClient] Cannot call ospUnSubBundle: ${check.reason}`);
      return {
        code: ZongResponseCode.INTERNAL_ERROR,
        description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
        transactionId,
        bundleId,
        bossMessage: check.reason,
      };
    }

    if (!bundleId) {
      console.error('[ZongBossClient] Cannot call ospUnSubBundle: BundleID is empty and no defaultBundleId configured');
      return {
        code: ZongResponseCode.INTERNAL_ERROR,
        description: ZongResponseDescription[ZongResponseCode.INTERNAL_ERROR],
        transactionId,
        bundleId: '',
        bossMessage: 'Missing BundleID',
      };
    }

    const xml = buildOspUnSubBundleXml({
      vendorId: config.zongBoss.vendorId,
      sourceType: config.zongBoss.sourceType,
      bundleId,
      transactionId,
      username: config.zongBoss.username,
      password: config.zongBoss.password,
      msisdn: params.msisdn,
    });

    return this.sendSoap(
      'UNSUBSCRIBE',
      SOAP_ACTION_UNSUB,
      xml,
      transactionId,
      bundleId,
      config.zongBoss.unsubscribeEndpointUrl
    );
  }
}
