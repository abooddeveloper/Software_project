// AquaCo mock biller: SOAP-style XML over HTTP (port 4002), slow (2-4 s) with its own error codes.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const PORT = Number(process.env.PORT ?? 4002);
const MIN_DELAY_MS = Number(process.env.MIN_DELAY_MS ?? 2000);
const MAX_DELAY_MS = Number(process.env.MAX_DELAY_MS ?? 4000);
const SLOW_DELAY_MS = Number(process.env.SLOW_DELAY_MS ?? 15000);
const MODES = new Set(['normal', 'refuse', 'slow', 'down']);

/**
 * Error codes:
 *  E100 account not found, E101 account closed, E205 amount mismatch,
 *  E301 payment refused by AquaCo, E404 transaction not found, E900 malformed request.
 */
const ACCOUNTS = new Map([
  ['123456', { amount: '120.00', name: 'Sara Mahmoud', closed: false }],
  ['234567', { amount: '89.90', name: 'Karim Nabil', closed: false }],
  ['999999', { amount: '0.00', name: 'Closed Account', closed: true }],
]);

let mode = process.env.MODE && MODES.has(process.env.MODE) ? process.env.MODE : 'normal';
const transactions = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const escapeXml = (value) =>
  String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const tag = (xml, name) => {
  const match = new RegExp(`<(?:\\w+:)?${name}>([^<]*)</(?:\\w+:)?${name}>`).exec(xml);
  return match ? match[1].trim() : undefined;
};

function envelope(operation, fields) {
  const inner = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `<${key}>${escapeXml(value)}</${key}>`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${operation}>${inner}</${operation}></soap:Body></soap:Envelope>`;
}

function sendXml(res, status, body) {
  res.writeHead(status, { 'content-type': 'text/xml; charset=utf-8' });
  res.end(body);
}

async function readText(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function inquiry(xml) {
  const acctNo = tag(xml, 'AcctNo');
  const account = ACCOUNTS.get(acctNo ?? '');
  if (!account) return envelope('BillInquiryResponse', { ResultCode: 'E100', ResultDesc: 'Account not found', AcctNo: acctNo });
  if (account.closed) return envelope('BillInquiryResponse', { ResultCode: 'E101', ResultDesc: 'Account closed', AcctNo: acctNo });
  return envelope('BillInquiryResponse', {
    ResultCode: '000',
    ResultDesc: 'OK',
    AcctNo: acctNo,
    Amt: account.amount,
    BillNo: `WB-${acctNo}-202612`,
    CustName: account.name,
  });
}

function payment(xml) {
  const txnRef = tag(xml, 'TxnRef');
  if (!txnRef) return envelope('PaymentResponse', { ResultCode: 'E900', ResultDesc: 'Malformed request' });
  const previous = transactions.get(txnRef);
  if (previous) return previous;

  const acctNo = tag(xml, 'AcctNo') ?? '';
  const amt = tag(xml, 'Amt');
  const account = ACCOUNTS.get(acctNo);
  let fields;
  if (mode === 'refuse') fields = { ResultCode: 'E301', ResultDesc: 'Payment refused' };
  else if (!account) fields = { ResultCode: 'E100', ResultDesc: 'Account not found' };
  else if (account.closed) fields = { ResultCode: 'E101', ResultDesc: 'Account closed' };
  else if (amt !== account.amount) fields = { ResultCode: 'E205', ResultDesc: 'Amount mismatch' };
  else fields = { ResultCode: '000', ResultDesc: 'OK', ConfNo: `AQ${randomUUID().slice(0, 8).toUpperCase()}` };

  const response = envelope('PaymentResponse', { ...fields, TxnRef: txnRef });
  transactions.set(txnRef, response);
  return response;
}

function status(xml) {
  const txnRef = tag(xml, 'TxnRef') ?? '';
  const stored = transactions.get(txnRef);
  if (!stored) return envelope('TxnStatusResponse', { ResultCode: 'E404', ResultDesc: 'Transaction not found', TxnRef: txnRef });
  return stored.replace(/PaymentResponse>/g, 'TxnStatusResponse>');
}

async function handle(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ status: 'ok', mode }));
  }
  if (req.method === 'POST' && url.pathname === '/__admin/mode') {
    let body;
    try {
      body = JSON.parse(await readText(req));
    } catch {
      body = undefined;
    }
    res.writeHead(body && MODES.has(body.mode) ? 200 : 400, { 'content-type': 'application/json' });
    if (!body || !MODES.has(body.mode)) return res.end(JSON.stringify({ error: 'INVALID_MODE' }));
    mode = body.mode;
    console.log(`[aquaco] mode set to ${mode}`);
    return res.end(JSON.stringify({ mode }));
  }

  if (mode === 'down') return sendXml(res, 503, envelope('Fault', { faultcode: 'Server', faultstring: 'Service unavailable' }));
  if (req.method !== 'POST' || url.pathname !== '/soap') {
    return sendXml(res, 404, envelope('Fault', { faultcode: 'Client', faultstring: 'Unknown endpoint' }));
  }

  const xml = await readText(req);
  await sleep(mode === 'slow' ? SLOW_DELAY_MS : MIN_DELAY_MS + Math.random() * Math.max(0, MAX_DELAY_MS - MIN_DELAY_MS));

  if (/<(?:\w+:)?BillInquiryRequest[ >]/.test(xml)) return sendXml(res, 200, inquiry(xml));
  if (/<(?:\w+:)?PaymentRequest[ >]/.test(xml)) return sendXml(res, 200, payment(xml));
  if (/<(?:\w+:)?TxnStatusRequest[ >]/.test(xml)) return sendXml(res, 200, status(xml));
  return sendXml(res, 200, envelope('Fault', { ResultCode: 'E900', ResultDesc: 'Malformed request' }));
}

createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error('[aquaco] request failed', error);
    if (!res.headersSent) sendXml(res, 500, envelope('Fault', { faultcode: 'Server', faultstring: 'Internal error' }));
  });
}).listen(PORT, () => console.log(`[aquaco] listening on ${PORT} (mode=${mode})`));
