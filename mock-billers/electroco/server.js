// ElectroCo mock biller: synchronous REST JSON API (port 4001).
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const PORT = Number(process.env.PORT ?? 4001);
const SLOW_DELAY_MS = Number(process.env.SLOW_DELAY_MS ?? 12000);
const MODES = new Set(['normal', 'refuse', 'slow', 'down']);

/** Test data: meter number -> open bill. */
const BILLS = new Map([
  ['12345', { amount: '350.00', customerName: 'Ahmed Hassan' }],
  ['67890', { amount: '1200.50', customerName: 'Mona Adel' }],
  ['11111', { amount: '75.25', customerName: 'Omar Fathy' }],
]);

let mode = process.env.MODE && MODES.has(process.env.MODE) ? process.env.MODE : 'normal';
/** paymentReference -> stored result, so a repeated reference returns the same answer. */
const payments = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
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

  let match = /^\/api\/bills\/([^/]+)$/.exec(path);
  if (req.method === 'GET' && match) {
    const meterNumber = decodeURIComponent(match[1]);
    const bill = BILLS.get(meterNumber);
    if (!bill) return send(res, 404, { error: 'METER_NOT_FOUND', message: 'Unknown meter number' });
    return send(res, 200, {
      meterNumber,
      billId: `EB-${meterNumber}-202612`,
      amountDue: bill.amount,
      customerName: bill.customerName,
      currency: 'EGP',
    });
  }

  if (req.method === 'POST' && path === '/api/payments') {
    const body = await readJson(req);
    if (!body || typeof body.paymentReference !== 'string' || !body.paymentReference) {
      return send(res, 400, { error: 'INVALID_REQUEST', message: 'paymentReference is required' });
    }
    const previous = payments.get(body.paymentReference);
    if (previous) return send(res, previous.httpStatus, previous.body);

    let result;
    const bill = BILLS.get(String(body.meterNumber ?? ''));
    if (mode === 'refuse') {
      result = { httpStatus: 422, body: { status: 'REJECTED', errorCode: 'PAYMENT_REJECTED', message: 'Payment rejected by ElectroCo' } };
    } else if (!bill) {
      result = { httpStatus: 422, body: { status: 'REJECTED', errorCode: 'METER_NOT_FOUND', message: 'Unknown meter number' } };
    } else if (String(body.amount) !== bill.amount) {
      result = { httpStatus: 422, body: { status: 'REJECTED', errorCode: 'AMOUNT_MISMATCH', message: `Amount must be ${bill.amount}` } };
    } else {
      result = { httpStatus: 200, body: { status: 'PAID', receiptNumber: `ELC-${randomUUID().slice(0, 8).toUpperCase()}` } };
    }
    result.body = { ...result.body, paymentReference: body.paymentReference };
    payments.set(body.paymentReference, result);
    return send(res, result.httpStatus, result.body);
  }

  match = /^\/api\/payments\/([^/]+)$/.exec(path);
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
