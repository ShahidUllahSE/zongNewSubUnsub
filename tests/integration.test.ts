import http from 'http';
import { createApp } from '../src/app';
import { config } from '../src/config/env';
import { prisma, connectDatabase, disconnectDatabase } from '../src/db/prisma';
import { LegacySubscriberStatus } from '../src/constants/legacySubscriber';
import { ChargeProcessDailyStatus } from '../src/constants/chargeProcessDaily';
import { findLegacySubscriber, toSubscriberDbMsisdn } from '../src/utils/msisdn';
import { assertSubscriberTestWritesAllowed } from '../src/config/dbSafety';

const TEST_PORT = 8099;
const MOCK_BOSS_PORT = 8097;

const TEST_MSISDN = '923001234567';
const LOW_BAL_MSISDN = '923001111111';
const LEGACY_SUB_MSISDN = '923002222222';
const DEFAULT_BUNDLE_MSISDN = '923003333333';
const BOSS_FAULT_MSISDN = '923004444444';

interface RecordedBossRequest {
  soapAction: string;
  body: string;
}

const recordedBossRequests: RecordedBossRequest[] = [];

function startMockBossServer(): Promise<http.Server> {
  return new Promise((resolve) => {
    const mockServer = http.createServer((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const soapAction = String(req.headers['soapaction'] || '');
        recordedBossRequests.push({ soapAction, body });

        res.setHeader('Content-Type', 'text/xml; charset=utf-8');

        // CMPAK balance query (Java ospQueryBalanceByDnSoap)
        if (body.includes('ospQueryBalanceByDnSoap')) {
          const lowBalDn = '3001111111';
          const balance =
            body.includes(`<DN>${lowBalDn}</DN>`) || body.includes(`<DN>${LOW_BAL_MSISDN}</DN>`)
              ? '100'
              : '100000';
          res.statusCode = 200;
          res.end(`<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">
  <soapenv:Body>
    <ospQueryBalanceByDnSoapResponse>
      <RETN>0000</RETN>
      <BAL>${balance}</BAL>
      <DESC>OK</DESC>
    </ospQueryBalanceByDnSoapResponse>
  </soapenv:Body>
</soapenv:Envelope>`);
          return;
        }

        // CMPAK deduct (Java ospDeductBalanceSoap)
        if (body.includes('ospDeductBalanceSoap')) {
          res.statusCode = 200;
          res.end(`<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">
  <soapenv:Body>
    <ospDeductBalanceSoapResponse>
      <RETN>0000</RETN>
      <DESC>success</DESC>
    </ospDeductBalanceSoapResponse>
  </soapenv:Body>
</soapenv:Envelope>`);
          return;
        }

        // Simulate SOAP Fault
        if (body.includes(`<tem:MSISDN>${BOSS_FAULT_MSISDN}</tem:MSISDN>`)) {
          res.statusCode = 500;
          res.end(`<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">
  <soapenv:Body>
    <soapenv:Fault>
      <faultcode>soapenv:Server</faultcode>
      <faultstring>Simulated BOSS Internal Error</faultstring>
    </soapenv:Fault>
  </soapenv:Body>
</soapenv:Envelope>`);
          return;
        }

        // Simulate Already Subscribed on BOSS (Code 2)
        if (body.includes(`<tem:MSISDN>${LEGACY_SUB_MSISDN}</tem:MSISDN>`) && soapAction.includes('ospSubBundle')) {
          res.statusCode = 200;
          res.end(`<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tem="http://tempuri.org/">
  <soapenv:Body>
    <tem:ospSubBundleResponse>
      <tem:ospSubBundleResult>
        <tem:Code>2</tem:Code>
        <tem:Description>Already Subscribed</tem:Description>
      </tem:ospSubBundleResult>
    </tem:ospSubBundleResponse>
  </soapenv:Body>
</soapenv:Envelope>`);
          return;
        }

        // Default Success (Code 0)
        const resultTag = soapAction.includes('ospUnSubBundle')
          ? 'ospUnSubBundleResponse'
          : 'ospSubBundleResponse';
        const innerTag = soapAction.includes('ospUnSubBundle')
          ? 'ospUnSubBundleResult'
          : 'ospSubBundleResult';

        res.statusCode = 200;
        res.end(`<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tem="http://tempuri.org/">
  <soapenv:Body>
    <tem:${resultTag}>
      <tem:${innerTag}>0</tem:${innerTag}>
    </tem:${resultTag}>
  </soapenv:Body>
</soapenv:Envelope>`);
      });
    });

    mockServer.listen(MOCK_BOSS_PORT, '127.0.0.1', () => resolve(mockServer));
  });
}

function sendHttpRequest(
  options: http.RequestOptions,
  body?: string
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode || 0,
          headers: res.headers,
          body: data,
        });
      });
    });

    req.on('error', (err) => reject(err));

    if (body) {
      req.write(body);
    }
    req.end();
  });
}

function postReverseSoap(xml: string) {
  return sendHttpRequest(
    {
      hostname: '127.0.0.1',
      port: TEST_PORT,
      path: '/api/zong',
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        SOAPAction: '"http://www.example.org/secp/subunsub"',
        'Content-Length': Buffer.byteLength(xml),
      },
    },
    xml
  );
}

async function runTests() {
  console.log('--- Starting Zong Reverse Flow + BOSS SOAP Integration Tests ---');
  await connectDatabase();

  const mockBossBase = `http://127.0.0.1:${MOCK_BOSS_PORT}`;
  config.zongBoss.enabled = true;
  config.zongBoss.endpointUrl = `${mockBossBase}/mockSoapServiceSOAP`;
  config.zongBoss.subscribeEndpointUrl = `${mockBossBase}/mockSoapServiceSOAP`;
  config.zongBoss.unsubscribeEndpointUrl = `${mockBossBase}/mockSoapServiceSOAP`;
  config.zongBoss.username = 'mock_user';
  config.zongBoss.password = 'mock_pass';
  config.zongBoss.vendorId = '999999';
  config.zongBoss.defaultBundleId = '95006464';
  config.zongBoss.sourceType = '';
  config.zongCharging.enabled = true;
  config.zongCharging.endpointUrl = `${mockBossBase}/cmpak`;
  config.zongCharging.chargeAmount = 500;
  config.zongCharging.chargeMinBalance = 598;
  config.zongCharging.serviceName = 'Mosafir Daily Prepaid';
  config.zongCharging.subType = 'P';

  const mockBossServer = await startMockBossServer();
  const app = createApp();
  const server = app.listen(TEST_PORT, '127.0.0.1');

  const testNumbers = [
    TEST_MSISDN,
    LOW_BAL_MSISDN,
    LEGACY_SUB_MSISDN,
    DEFAULT_BUNDLE_MSISDN,
    BOSS_FAULT_MSISDN,
  ];
  const testNumbersDb = [
    ...new Set(testNumbers.flatMap((n) => [n, toSubscriberDbMsisdn(n)])),
  ];

  try {
    await prisma.reverseFlowLog.deleteMany({ where: { msisdn: { in: testNumbers } } });
    assertSubscriberTestWritesAllowed('integration test deleteMany on subscribers');
    await prisma.chargeProcessDaily.deleteMany({ where: { msisdn: { in: testNumbersDb } } });
    await prisma.subscriber.deleteMany({ where: { msisdn: { in: testNumbersDb } } });
    console.log('[Test Setup] Cleaned test MSISDN rows only (when explicitly allowed).');

    // 1. WSDL Endpoint
    console.log('\n[1] Testing GET /api/zong?wsdl ...');
    const wsdlRes = await sendHttpRequest({
      hostname: '127.0.0.1',
      port: TEST_PORT,
      path: '/api/zong?wsdl',
      method: 'GET',
    });
    if (
      wsdlRes.statusCode === 200 &&
      wsdlRes.body.includes('<wsdl:definitions') &&
      wsdlRes.body.includes('targetNamespace="http://www.example.org/secp/"')
    ) {
      console.log('  ✔ PASS: WSDL served successfully');
    } else {
      throw new Error(`WSDL test failed: Status ${wsdlRes.statusCode}`);
    }

    // 2. Subscription Success (Code 0) + Verify BOSS ospSubBundle XML (NO OTP)
    console.log('\n[2] Testing Subscription Success (Code 0) + BOSS ospSubBundle XML ...');
    const subXml = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:secp="http://www.example.org/secp/">
  <soapenv:Header/>
  <soapenv:Body>
    <secp:subunsub>
      <Msisdn>${TEST_MSISDN}</Msisdn>
      <IdChannel>18</IdChannel>
      <IdChannelOption>1</IdChannelOption>
      <IdService>1</IdService>
      <IdBundle>95006464</IdBundle>
      <Timestamp>20261204160000</Timestamp>
    </secp:subunsub>
  </soapenv:Body>
</soapenv:Envelope>`;

    const subRes = await postReverseSoap(subXml);
    if (!subRes.body.includes('<Code>0</Code>') || !subRes.body.includes('<Description>success</Description>')) {
      throw new Error(`Subscription test failed: ${subRes.body}`);
    }

    const subBossTail = recordedBossRequests.slice(-3);
    if (
      subBossTail[0]?.soapAction !== '"http://tempuri.org/ospSubBundle"' ||
      !subBossTail[1]?.body.includes('ospQueryBalanceByDnSoap') ||
      !subBossTail[2]?.body.includes('ospDeductBalanceSoap')
    ) {
      throw new Error('Expected ospSubBundle, then balance query, then deduct after subscribe success');
    }
    const lastBossSub = subBossTail[0];
    if (lastBossSub.body.includes('<tem:OTP>')) {
      throw new Error('SECURITY/SPEC ERROR: <tem:OTP> must NOT be sent for CRM/MZA channels!');
    }
    if (
      !lastBossSub.body.includes('<tem:sourceType></tem:sourceType>') ||
      !lastBossSub.body.includes('<tem:BundleID>95006464</tem:BundleID>') ||
      !lastBossSub.body.includes(`<tem:MSISDN>${TEST_MSISDN}</tem:MSISDN>`)
    ) {
      throw new Error(`Unexpected ospSubBundle payload: ${lastBossSub.body}`);
    }
    console.log('  ✔ PASS: Subscription ospSubBundle then post-subscribe query+deduct without OTP');

    const subDb = await findLegacySubscriber(TEST_MSISDN);
    if (!subDb || subDb.status !== LegacySubscriberStatus.ACTIVE) {
      throw new Error(`Expected status=1 (active) in DB, got ${subDb?.status}`);
    }
    console.log('  ✔ PASS: Database subscriber status is 1 (active)');

    const chargeRow = await prisma.chargeProcessDaily.findFirst({
      where: { msisdn: toSubscriberDbMsisdn(TEST_MSISDN) },
      orderBy: { id: 'desc' },
    });
    if (!chargeRow || chargeRow.status !== ChargeProcessDailyStatus.SUCCESS) {
      throw new Error(
        `Expected charge_process_daily status=100 for ${TEST_MSISDN}, got ${chargeRow?.status}`
      );
    }
    console.log('  ✔ PASS: charge_process_daily audit row saved (status=100)');

    // 3. Duplicate Subscription (Code 2) — must NOT hit BOSS again
    console.log('\n[3] Testing Already Subscribed (Code 2) ...');
    const bossCountBeforeDupSub = recordedBossRequests.length;
    const dupSubRes = await postReverseSoap(subXml);
    if (!dupSubRes.body.includes('<Code>2</Code>') || !dupSubRes.body.includes('<Description>Already Subscribed</Description>')) {
      throw new Error(`Duplicate sub test failed: ${dupSubRes.body}`);
    }
    if (recordedBossRequests.length !== bossCountBeforeDupSub) {
      throw new Error('Duplicate subscription should NOT call BOSS again when already ACTIVE locally');
    }
    console.log('  ✔ PASS: Duplicate subscription returned Code 2 without redundant BOSS call');

    // 4. Low balance: still subscribe (Code 0), skip deduct after query
    console.log('\n[4] Testing low balance: subscribe succeeds, deduct skipped ...');
    const lowBalRes = await postReverseSoap(subXml.replace(TEST_MSISDN, LOW_BAL_MSISDN));
    if (!lowBalRes.body.includes('<Code>0</Code>') || !lowBalRes.body.includes('<Description>success</Description>')) {
      throw new Error(`Low balance subscribe test failed: ${lowBalRes.body}`);
    }
    const lowBalBoss = recordedBossRequests.filter(
      (r) => r.body.includes(LOW_BAL_MSISDN) || r.body.includes('3001111111')
    );
    if (!lowBalBoss.some((r) => r.soapAction.includes('ospSubBundle'))) {
      throw new Error('Low balance flow should still call ospSubBundle');
    }
    if (!lowBalBoss.some((r) => r.body.includes('ospQueryBalanceByDnSoap'))) {
      throw new Error('Low balance flow should call ospQueryBalanceByDnSoap after sub');
    }
    if (lowBalBoss.some((r) => r.body.includes('ospDeductBalanceSoap'))) {
      throw new Error('Low balance must not call ospDeductBalanceSoap');
    }
    const lowBalDb = await findLegacySubscriber(LOW_BAL_MSISDN);
    if (!lowBalDb || lowBalDb.status !== LegacySubscriberStatus.ACTIVE) {
      throw new Error('Low balance subscriber should be status=1 after subscribe');
    }
    console.log('  ✔ PASS: Low balance still subscribed (Code 0); deduct skipped');

    // 5. Legacy Already Subscribed from BOSS (Code 2) -> Syncs DB ACTIVE
    console.log('\n[5] Testing BOSS Already Subscribed (Code 2) DB sync ...');
    const legacyRes = await postReverseSoap(subXml.replace(TEST_MSISDN, LEGACY_SUB_MSISDN));
    if (!legacyRes.body.includes('<Code>2</Code>')) {
      throw new Error(`Legacy already subscribed test failed: ${legacyRes.body}`);
    }
    const legacyDb = await findLegacySubscriber(LEGACY_SUB_MSISDN);
    if (!legacyDb || legacyDb.status !== LegacySubscriberStatus.ACTIVE) {
      throw new Error('BOSS already-subscribed user should sync as status=1 in DB');
    }
    console.log('  ✔ PASS: BOSS Already Subscribed returned Code 2 and synced local DB to status=1');

    // 6. Optional IdBundle omitted -> Fallback to defaultBundleId
    console.log('\n[6] Testing optional <IdBundle> fallback to defaultBundleId ...');
    const noBundleXml = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:secp="http://www.example.org/secp/">
  <soapenv:Header/>
  <soapenv:Body>
    <secp:subunsub>
      <Msisdn>${DEFAULT_BUNDLE_MSISDN}</Msisdn>
      <IdChannel>19</IdChannel>
      <IdChannelOption>1</IdChannelOption>
      <IdService>1</IdService>
      <Timestamp>20261204160200</Timestamp>
    </secp:subunsub>
  </soapenv:Body>
</soapenv:Envelope>`;
    const noBundleRes = await postReverseSoap(noBundleXml);
    const bossFallbackReq = recordedBossRequests[recordedBossRequests.length - 1];
    if (!noBundleRes.body.includes('<Code>0</Code>') || !bossFallbackReq.body.includes('<tem:BundleID>95006464</tem:BundleID>')) {
      throw new Error(`Default bundle fallback failed: ${noBundleRes.body}`);
    }
    console.log('  ✔ PASS: Omitted <IdBundle> fell back to defaultBundleId (95006464)');

    // 7. Un-Subscription Success (Code 0) + Verify BOSS ospUnSubBundle XML
    console.log('\n[7] Testing Un-Subscription Success (Code 0) + BOSS ospUnSubBundle XML ...');
    const unsubXml = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:secp="http://www.example.org/secp/">
  <soapenv:Header/>
  <soapenv:Body>
    <secp:subunsub>
      <Msisdn>${TEST_MSISDN}</Msisdn>
      <IdChannel>19</IdChannel>
      <IdChannelOption>2</IdChannelOption>
      <IdService>1</IdService>
      <IdBundle>95006464</IdBundle>
      <Timestamp>20261204160500</Timestamp>
    </secp:subunsub>
  </soapenv:Body>
</soapenv:Envelope>`;

    const unsubRes = await postReverseSoap(unsubXml);
    if (!unsubRes.body.includes('<Code>0</Code>') || !unsubRes.body.includes('<Description>success</Description>')) {
      throw new Error(`Un-subscription test failed: ${unsubRes.body}`);
    }
    const lastBossUnsub = recordedBossRequests[recordedBossRequests.length - 1];
    if (lastBossUnsub.soapAction !== '"http://tempuri.org/ospUnSubBundle"') {
      throw new Error(`Expected SOAPAction ospUnSubBundle, got ${lastBossUnsub.soapAction}`);
    }
    if (
      lastBossUnsub.body.includes('SUBFLAG') ||
      lastBossUnsub.body.includes('<tem:Date>') ||
      lastBossUnsub.body.includes('<tem:OTP>') ||
      lastBossUnsub.body.includes('SysID')
    ) {
      throw new Error(`Unexpected extra fields in ospUnSubBundle payload: ${lastBossUnsub.body}`);
    }
    const unsubDb = await findLegacySubscriber(TEST_MSISDN);
    if (!unsubDb || unsubDb.status !== LegacySubscriberStatus.INACTIVE) {
      throw new Error(`Expected status=0 in DB, got ${unsubDb?.status}`);
    }
    console.log('  ✔ PASS: Un-Subscription returned Code 0, sent exact ospUnSubBundle XML, and updated DB to status=0');

    // 8. Duplicate Un-Subscription (Code 3)
    console.log('\n[8] Testing Already Unsubscribed (Code 3) ...');
    const dupUnsubRes = await postReverseSoap(unsubXml);
    if (!dupUnsubRes.body.includes('<Code>3</Code>') || !dupUnsubRes.body.includes('<Description>Already Unsubscribed</Description>')) {
      throw new Error(`Duplicate unsub test failed: ${dupUnsubRes.body}`);
    }
    console.log('  ✔ PASS: Duplicate unsubscription returned Code 3');

    // 9. Missing Parameters (Code -1)
    console.log('\n[9] Testing Missing Parameters (Code -1) ...');
    const missingRes = await postReverseSoap(`<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:secp="http://www.example.org/secp/">
  <soapenv:Body>
    <secp:subunsub>
      <Msisdn>${TEST_MSISDN}</Msisdn>
      <IdChannel>18</IdChannel>
      <IdService>1</IdService>
      <Timestamp>20261204161000</Timestamp>
    </secp:subunsub>
  </soapenv:Body>
</soapenv:Envelope>`);
    if (!missingRes.body.includes('<Code>-1</Code>')) {
      throw new Error(`Missing parameter test failed: ${missingRes.body}`);
    }
    console.log('  ✔ PASS: Missing parameter returned Code -1');

    // 10. Invalid IdService (Code -2)
    console.log('\n[10] Testing Invalid IdService (Code -2) ...');
    const invalidServiceRes = await postReverseSoap(subXml.replace('<IdService>1</IdService>', '<IdService>999</IdService>'));
    if (!invalidServiceRes.body.includes('<Code>-2</Code>')) {
      throw new Error(`Invalid IdService test failed: ${invalidServiceRes.body}`);
    }
    console.log('  ✔ PASS: Invalid IdService returned Code -2');

    // 11. Invalid Parameters (Code -3)
    console.log('\n[11] Testing Invalid Parameters (Code -3) ...');
    const invalidParamRes = await postReverseSoap(subXml.replace(TEST_MSISDN, '03001234567'));
    if (!invalidParamRes.body.includes('<Code>-3</Code>')) {
      throw new Error(`Invalid param test failed: ${invalidParamRes.body}`);
    }
    console.log('  ✔ PASS: Invalid MSISDN returned Code -3');

    // 12. BOSS SOAP Fault -> Internal Error (Code 1)
    console.log('\n[12] Testing BOSS SOAP Fault -> Internal Error (Code 1) ...');
    const faultRes = await postReverseSoap(subXml.replace(TEST_MSISDN, BOSS_FAULT_MSISDN));
    if (!faultRes.body.includes('<Code>1</Code>') || !faultRes.body.includes('<Description>Internal error</Description>')) {
      throw new Error(`BOSS Fault test failed: ${faultRes.body}`);
    }
    console.log('  ✔ PASS: BOSS Fault safely mapped to Code 1 (Internal error)');

    // 13. Audit Logs Verification
    console.log('\n[13] Verifying Audit Logs in reverse_flow_logs_new_requirement ...');
    await new Promise((r) => setTimeout(r, 400));
    const logs = await prisma.reverseFlowLog.findMany({
      where: { msisdn: { in: testNumbers } },
    });
    if (logs.length < 9) {
      throw new Error(`Expected at least 9 audit logs, got ${logs.length}`);
    }
    console.log(`  ✔ PASS: Verified ${logs.length} logged transactions in database`);

    console.log('\n==============================================================');
    console.log('🎉 ALL REVERSE FLOW + ZONG BOSS INTEGRATION TESTS PASSED! 🎉');
    console.log('==============================================================\n');
  } finally {
    server.close();
    mockBossServer.close();
    await disconnectDatabase();
  }
}

runTests().catch((err) => {
  console.error('\n❌ Test Suite Failed:', err);
  process.exit(1);
});
