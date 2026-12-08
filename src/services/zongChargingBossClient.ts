import http from 'http';
import https from 'https';
import { XMLParser } from 'fast-xml-parser';
import { config } from '../config/env';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: true,
  parseTagValue: false,
  removeNSPrefix: true,
});

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function postXmlDirect(
  urlString: string,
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
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Charging BOSS SOAP request timed out')));
    req.write(body);
    req.end();
  });
}

function findFirstTagText(node: unknown, tagName: string): string | undefined {
  if (node == null || typeof node !== 'object') return undefined;
  const record = node as Record<string, unknown>;
  if (tagName in record && (typeof record[tagName] === 'string' || typeof record[tagName] === 'number')) {
    return String(record[tagName]);
  }
  for (const value of Object.values(record)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = findFirstTagText(item, tagName);
        if (found !== undefined) return found;
      }
    } else if (typeof value === 'object' && value !== null) {
      const found = findFirstTagText(value, tagName);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function parseCmpakTags(xml: string): { retn?: string; bal?: string; desc?: string } {
  try {
    const parsed = xmlParser.parse(xml);
    return {
      retn: findFirstTagText(parsed, 'RETN'),
      bal: findFirstTagText(parsed, 'BAL'),
      desc: findFirstTagText(parsed, 'DESC'),
    };
  } catch {
    return {};
  }
}

/** Same as Java BossServiceDaily.formatCellNumberStart3 */
export function formatMsisdnForBalanceQuery(msisdn: string): string {
  let cellNumber = msisdn.trim();
  if (cellNumber.startsWith('03')) {
    cellNumber = cellNumber.substring(1);
  } else if (cellNumber.startsWith('+92')) {
    cellNumber = cellNumber.substring(3);
  } else if (cellNumber.startsWith('0092')) {
    cellNumber = cellNumber.substring(4);
  } else if (cellNumber.startsWith('92')) {
    cellNumber = cellNumber.substring(2);
  }
  return cellNumber;
}

/** Same as Java BossServiceDaily.formatCellNumberStart92 */
export function formatMsisdnForDeduct(msisdn: string): string {
  let cellNumber = msisdn.trim();
  if (cellNumber.startsWith('3')) {
    cellNumber = `92${cellNumber}`;
  } else if (cellNumber.startsWith('03')) {
    cellNumber = cellNumber.substring(1);
    cellNumber = `92${cellNumber}`;
  } else if (cellNumber.startsWith('+92')) {
    cellNumber = cellNumber.substring(1);
  } else if (cellNumber.startsWith('0092')) {
    cellNumber = cellNumber.substring(2);
  }
  return cellNumber;
}

export interface BalanceQueryResult {
  retn: string;
  balance: number;
  description: string;
  httpStatus?: number;
}

export interface DeductBalanceResult {
  retn: string;
  description: string;
  httpStatus?: number;
}

function buildBalanceQueryEnvelope(dn: string): string {
  const { username, password, subType } = config.zongCharging;
  return `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cmp="http://www.cmpak.org/">
   <soapenv:Header/>
   <soapenv:Body>
      <cmp:ospQueryBalanceByDnSoap>
         <userName>${escapeXml(username)}</userName>
         <passWord>${escapeXml(password)}</passWord>
         <DN>${escapeXml(dn)}</DN>
         <SUBTYPE>${escapeXml(subType)}</SUBTYPE>
      </cmp:ospQueryBalanceByDnSoap>
   </soapenv:Body>
</soapenv:Envelope>`;
}

function buildDeductBalanceEnvelope(dn: string, amount: number, service: string): string {
  const { username, password, subType } = config.zongCharging;
  return `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cmp="http://www.cmpak.org/">
   <soapenv:Header/>
   <soapenv:Body>
      <cmp:ospDeductBalanceSoap>
         <userName>${escapeXml(username)}</userName>
         <passWord>${escapeXml(password)}</passWord>
         <DN>${escapeXml(dn)}</DN>
         <AMT>${amount}</AMT>
         <SERVICE>${escapeXml(service)}</SERVICE>
         <SUBTYPE>${escapeXml(subType)}</SUBTYPE>
      </cmp:ospDeductBalanceSoap>
   </soapenv:Body>
</soapenv:Envelope>`;
}

export class ZongChargingBossClient {
  public static async balanceQuery(msisdn: string): Promise<BalanceQueryResult> {
    const endpointUrl = config.zongCharging.endpointUrl;
    const timeoutMs = config.zongCharging.timeoutMs;
    const dn = formatMsisdnForBalanceQuery(msisdn);
    const xml = buildBalanceQueryEnvelope(dn);

    const response = await postXmlDirect(endpointUrl, xml, timeoutMs);
    if (!response.body || response.body === 'null') {
      return { retn: '-3', balance: -1, description: 'Balance Query SOAP Response is null', httpStatus: response.statusCode };
    }

    const { retn, bal, desc } = parseCmpakTags(response.body);
    if (!retn || retn.trim() === '') {
      return {
        retn: '-3',
        balance: -1,
        description: 'Balance Query responseCode is null',
        httpStatus: response.statusCode,
      };
    }

    const balance = bal != null && bal !== '' ? Number.parseInt(bal, 10) : -1;
    return {
      retn,
      balance: Number.isNaN(balance) ? -1 : balance,
      description: desc ?? '',
      httpStatus: response.statusCode,
    };
  }

  public static async deductBalance(msisdn: string): Promise<DeductBalanceResult> {
    const { endpointUrl, timeoutMs, chargeAmount, serviceName } = config.zongCharging;
    if (chargeAmount <= 0) {
      return { retn: '9876', description: 'Invalid charge amount' };
    }

    const dn = formatMsisdnForDeduct(msisdn);
    const xml = buildDeductBalanceEnvelope(dn, chargeAmount, serviceName);

    const response = await postXmlDirect(endpointUrl, xml, timeoutMs);
    if (!response.body || response.body === 'null') {
      return {
        retn: '-2',
        description: 'Deduct Balance SOAP Response is null',
        httpStatus: response.statusCode,
      };
    }

    const { retn, desc } = parseCmpakTags(response.body);
    if (!retn || retn.trim() === '') {
      return {
        retn: '-2',
        description: 'deductBalanceResponse responseCode is null',
        httpStatus: response.statusCode,
      };
    }

    return {
      retn,
      description: desc ?? '',
      httpStatus: response.statusCode,
    };
  }
}