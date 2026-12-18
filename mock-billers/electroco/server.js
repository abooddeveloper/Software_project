// ElectroCo mock biller: synchronous REST JSON API v2 (port 4001).
// v2: renamed fields, amounts as integer piasters (1 EGP = 100 piasters) and signed requests:
// x-electroco-signature = hex HMAC-SHA256(`${x-electroco-timestamp}.${raw body}`, shared secret).
import { createServer } from 'node:http';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

const PORT = Number(process.env.PORT ?? 4001);
const SLOW_DELAY_MS = Number(process.env.SLOW_DELAY_MS ?? 12000);
const MODES = new Set(['normal', 'refuse', 'slow', 'down']);
const SIGNING_SECRET = process.env.ELECTROCO_SIGNING_SECRET || 'dev-electroco-signing-secret';
/** Requests whose timestamp is further than this from our clock are refused (replay protection). */
const MAX_CLOCK_SKEW_SECONDS = 300;

/** Test data: meter number -> open bill. */
const BILLS = new Map([
  ['12345', { amountPiasters: 35000, holderName: 'Ahmed Hassan' }], // 350.00 EGP
  ['67890', { amountPiasters: 120050, holderName: 'Mona Adel' }], // 1200.50 EGP
  ['11111', { amountPiasters: 7525, holderName: 'Omar Fathy' }], // 75.25 EGP
]);

let mode = process.env.MODE && MODES.has(process.env.MODE) ? process.env.MODE : 'normal';
/** txnRef -> stored result, so a repeated reference returns the same answer. */
const payments = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readRaw(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function parseJson(text) {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function readJson(req) {
  return parseJson(await readRaw(req));
}

function verifySignature(req, rawBody) {
  const timestamp = req.headers['x-electroco-timestamp'];
  const signature = req.headers['x-electroco-signature'];
  if (typeof timestamp !== 'string' || !/^\d+$/.test(timestamp)) return false;
  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature)) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_CLOCK_SKEW_SECONDS) return false;
  const expected = createHmac('sha256', SIGNING_SECRET).update(`${timestamp}.${rawBody}`).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

async function handle(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;

  if (req.method === 'GET' && path === '/health') return send(res, 200, { status: 'ok', mode });
  if (req.method === 'POST' && path === '/__admin/mode') {
    const body = await readJson(req);
    if (!body || !MODES.has(body.mode)) return send(res, 400, { error: 'INVALID_MODE' });
    mode = body.mode;
    console.log(`[electroco] mode set to ${mode}`);
    return send(res, 200, { mode });
  }

  if (mode === 'down') return send(res, 503, { error: 'SERVICE_UNAVAILABLE' });
  if (mode === 'slow') await sleep(SLOW_DELAY_MS);

  const rawBody = await readRaw(req);
  if (!verifySignature(req, rawBody)) {
    return send(res, 401, { error: 'INVALID_SIGNATURE', message: 'Missing or invalid request signature' });
  }

  let match = /^\/v2\/bills\/([^/]+)$/.exec(path);
  if (req.method === 'GET' && match) {
    const meterNo = decodeURIComponent(match[1]);
    const bill = BILLS.get(meterNo);
    if (!bill) return send(res, 404, { error: 'METER_NOT_FOUND', message: 'Unknown meter number' });
    return send(res, 200, {
      meterNo,
      billId: `EB-${meterNo}-202612`,
      dueAmountPiasters: bill.amountPiasters,
      holderName: bill.holderName,
    });
  }

  if (req.method === 'POST' && path === '/v2/payments') {
    const body = parseJson(rawBody);
    if (!body || typeof body.txnRef !== 'string' || !body.txnRef) {
      return send(res, 400, { state: 'REJECTED', rejectCode: 'INVALID_REQUEST', message: 'txnRef is required' });
    }
    if (!Number.isSafeInteger(body.amountPiasters)) {
      return send(res, 400, { txnRef: body.txnRef, state: 'REJECTED', rejectCode: 'INVALID_REQUEST', message: 'amountPiasters must be an integer' });
    }
    const previous = payments.get(body.txnRef);
    if (previous) return send(res, previous.httpStatus, previous.body);

    let result;
    const bill = BILLS.get(String(body.meterNo ?? ''));
    if (mode === 'refuse') {
      result = { httpStatus: 422, body: { state: 'REJECTED', rejectCode: 'PAYMENT_REJECTED', message: 'Payment rejected by ElectroCo' } };
    } else if (!bill) {
      result = { httpStatus: 422, body: { state: 'REJECTED', rejectCode: 'METER_NOT_FOUND', message: 'Unknown meter number' } };
    } else if (body.amountPiasters !== bill.amountPiasters) {
      result = { httpStatus: 422, body: { state: 'REJECTED', rejectCode: 'AMOUNT_MISMATCH', message: `Amount must be ${bill.amountPiasters} piasters` } };
    } else {
      result = { httpStatus: 200, body: { state: 'PAID', confirmationId: `ELC-${randomUUID().slice(0, 8).toUpperCase()}` } };
    }
    result.body = { txnRef: body.txnRef, ...result.body };
    payments.set(body.txnRef, result);
    return send(res, result.httpStatus, result.body);
  }

  match = /^\/v2\/payments\/([^/]+)$/.exec(path);
  if (req.method === 'GET' && match) {
    const stored = payments.get(decodeURIComponent(match[1]));
    if (!stored) return send(res, 404, { error: 'PAYMENT_NOT_FOUND' });
    return send(res, 200, stored.body);
  }

  return send(res, 404, { error: 'NOT_FOUND' });
}

createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error('[electroco] request failed', error);
    if (!res.headersSent) send(res, 500, { error: 'INTERNAL_ERROR' });
  });
}).listen(PORT, () => console.log(`[electroco] listening on ${PORT} (mode=${mode})`));
