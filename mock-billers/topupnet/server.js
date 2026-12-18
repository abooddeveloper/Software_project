// TopUpNet mock biller: asynchronous REST JSON (port 4003). Accepts a top-up at once,
// then POSTs a signed result callback to CALLBACK_URL a few seconds later.
import { createServer } from 'node:http';
import { createHmac, randomUUID } from 'node:crypto';

const PORT = Number(process.env.PORT ?? 4003);
const CALLBACK_URL = process.env.CALLBACK_URL ?? 'http://localhost:3000/api/v1/biller-callbacks/topupnet';
const CALLBACK_SECRET = process.env.TOPUPNET_CALLBACK_SECRET ?? 'dev-topupnet-callback-secret';
const CALLBACK_DELAY_MS = Number(process.env.CALLBACK_DELAY_MS ?? 3000);
const SLOW_DELAY_MS = Number(process.env.SLOW_DELAY_MS ?? 12000);
let duplicateCallbacks = process.env.DUPLICATE_CALLBACKS === 'true';
const MODES = new Set(['normal', 'refuse', 'slow', 'down']);

let mode = process.env.MODE && MODES.has(process.env.MODE) ? process.env.MODE : 'normal';
/** reference -> { transactionId, status: 'pending'|'success'|'failed', errorCode?, errorMessage? } */
const topups = new Map();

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

async function sendCallback(reference) {
  const topup = topups.get(reference);
  const body = JSON.stringify({
    reference,
    transactionId: topup.transactionId,
    status: topup.status,
    errorCode: topup.errorCode,
    errorMessage: topup.errorMessage,
    timestamp: new Date().toISOString(),
  });
  const signature = createHmac('sha256', CALLBACK_SECRET).update(body).digest('hex');
  try {
    const response = await fetch(CALLBACK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-topupnet-signature': signature },
      body,
    });
    console.log(`[topupnet] callback for ${reference} (${topup.status}) -> HTTP ${response.status}`);
  } catch (error) {
    console.error(`[topupnet] callback for ${reference} failed: ${error.message}`);
  }
}

function scheduleResult(reference, refuse, msisdn) {
  setTimeout(async () => {
    const topup = topups.get(reference);
    if (refuse) Object.assign(topup, { status: 'failed', errorCode: 'TN_REFUSED', errorMessage: 'Top-up refused by operator' });
    else if (msisdn.endsWith('0000')) Object.assign(topup, { status: 'failed', errorCode: 'TN_INVALID_MSISDN', errorMessage: 'Mobile number is not active' });
    else topup.status = 'success';
    await sendCallback(reference);
    if (duplicateCallbacks) await sendCallback(reference);
  }, CALLBACK_DELAY_MS);
}

async function handle(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;

  if (req.method === 'GET' && path === '/health') return send(res, 200, { status: 'ok', mode, duplicateCallbacks });
  if (req.method === 'POST' && path === '/__admin/mode') {
    const body = await readJson(req);
    if (!body || !MODES.has(body.mode)) return send(res, 400, { error: 'INVALID_MODE' });
    mode = body.mode;
    if (typeof body.duplicateCallbacks === 'boolean') duplicateCallbacks = body.duplicateCallbacks;
    console.log(`[topupnet] mode set to ${mode} (duplicateCallbacks=${duplicateCallbacks})`);
    return send(res, 200, { mode, duplicateCallbacks });
  }

  if (mode === 'down') return send(res, 503, { error: 'SERVICE_UNAVAILABLE' });
  if (mode === 'slow') await sleep(SLOW_DELAY_MS);

  if (req.method === 'POST' && path === '/v1/topups') {
    const body = await readJson(req);
    if (!body || typeof body.reference !== 'string' || !body.reference || typeof body.msisdn !== 'string') {
      return send(res, 400, { status: 'rejected', errorCode: 'TN_BAD_REQUEST', errorMessage: 'reference and msisdn are required' });
    }
    const existing = topups.get(body.reference);
    if (existing) return send(res, 202, { status: 'accepted', transactionId: existing.transactionId, reference: body.reference });
    const topup = { transactionId: `TN-${randomUUID().slice(0, 8).toUpperCase()}`, status: 'pending' };
    topups.set(body.reference, topup);
    scheduleResult(body.reference, mode === 'refuse', body.msisdn);
    return send(res, 202, { status: 'accepted', transactionId: topup.transactionId, reference: body.reference });
  }

  const match = /^\/v1\/topups\/([^/]+)$/.exec(path);
  if (req.method === 'GET' && match) {
    const reference = decodeURIComponent(match[1]);
    const topup = topups.get(reference);
    if (!topup) return send(res, 404, { error: 'TN_NOT_FOUND' });
    return send(res, 200, { reference, ...topup });
  }

  return send(res, 404, { error: 'NOT_FOUND' });
}

createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error('[topupnet] request failed', error);
    if (!res.headersSent) send(res, 500, { error: 'INTERNAL_ERROR' });
  });
}).listen(PORT, () => console.log(`[topupnet] listening on ${PORT} (mode=${mode})`));
