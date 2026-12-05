#!/usr/bin/env node
/**
 * Call Zong BOSS ospSubBundle using config.json (same URL/creds as the app).
 * Usage: node scripts/boss-smoke-test.cjs 923189350109 [bundleId]
 */
const fs = require('fs');
const http = require('http');
const path = require('path');

const msisdn = process.argv[2] || '923189350109';
const bundleId = process.argv[3] || '95006464';

const configPath = path.join(process.cwd(), 'config.json');
const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const boss = cfg.zongBoss || {};
const url = boss.subscribeEndpointUrl;
if (!url) {
  console.error('config.json: missing zongBoss.subscribeEndpointUrl');
  process.exit(1);
}

function txId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}${p(d.getMonth() + 1)}${d.getFullYear()}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}01`;
}

const transactionId = txId();
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tem="http://tempuri.org/">
  <soapenv:Body>
    <tem:ospSubBundle>
      <tem:Password>${boss.password}</tem:Password>
      <tem:Username>${boss.username}</tem:Username>
      <tem:BundleID>${bundleId}</tem:BundleID>
      <tem:TransactionID>${transactionId}</tem:TransactionID>
      <tem:MSISDN>${msisdn}</tem:MSISDN>
      <tem:vendorId>${boss.vendorId}</tem:vendorId>
      <tem:sourceType>${boss.sourceType ?? ''}</tem:sourceType>
    </tem:ospSubBundle>
  </soapenv:Body>
</soapenv:Envelope>`;

const u = new URL(url);
const req = http.request(
  {
    hostname: u.hostname,
    port: u.port || 80,
    path: u.pathname + u.search,
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      SOAPAction: '"http://tempuri.org/ospSubBundle"',
      'Content-Length': Buffer.byteLength(xml),
    },
  },
  (res) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (c) => (body += c));
    res.on('end', () => {
      console.log('URL:', url);
      console.log('HTTP:', res.statusCode);
      console.log('TransactionID:', transactionId);
      const retn = body.match(/<(?:[A-Za-z0-9_]+:)?retn\b[^>]*>\s*([^<]+?)\s*<\//i);
      const desc = body.match(/<(?:[A-Za-z0-9_]+:)?desc\b[^>]*>\s*([^<]+?)\s*<\//i);
      if (retn) console.log('retn:', retn[1].trim());
      if (desc) console.log('desc:', desc[1].trim());
      if (body.toLowerCase().includes('fault')) console.log('(contains SOAP Fault)');
      console.log('--- body ---');
      console.log(body.slice(0, 4000));
    });
  }
);
req.on('error', (e) => console.error('request error:', e.message));
req.write(xml);
req.end();