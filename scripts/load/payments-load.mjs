// NFR-02 load test: POST /api/v1/payments (ElectroCo) at a fixed arrival rate.
// Env: BASE_URL, ELECTROCO_URL (optional health check), TOPUPS, PHONE_PREFIX, RATE (default 100), DURATION (s, default 60), USERS (default 300), MAX_IN_FLIGHT.
// Fraud limits (velocity 5/60 s, daily limit) must be raised in the TEST database first; see
// docs/architecture/nfr-results.md.
import { randomUUID } from 'node:crypto';
import { api, prepareCustomers, runOpenLoad, summarize, ELECTROCO_SERVICE } from './lib.mjs';

const rate = Number(process.env.RATE ?? 100);
const durationSec = Number(process.env.DURATION ?? 60);
const users = Number(process.env.USERS ?? 300);
const maxInFlight = Number(process.env.MAX_IN_FLIGHT ?? 1000);
const perUser = Math.ceil((rate * durationSec) / users);
const topUps =
  process.env.TOPUPS !== undefined
    ? Number(process.env.TOPUPS)
    : Math.max(1, Math.ceil((perUser * 352.5) / 5000));

if (process.env.ELECTROCO_URL) {
  const h = await fetch(`${process.env.ELECTROCO_URL}/health`).catch(() => null);
  if (!h?.ok) throw new Error(`ElectroCo mock at ${process.env.ELECTROCO_URL} is not up`);
}

console.log(`preparing ${users} customers (${topUps} x 5000 EGP top-up each)...`);
const t0 = performance.now();
const customers = await prepareCustomers({
  count: users,
  prefix: process.env.PHONE_PREFIX ?? '01095',
  topUps,
});
console.log(`prepared in ${((performance.now() - t0) / 1000).toFixed(1)} s`);

console.log(`running ${rate} payments/s for ${durationSec} s...`);
const run = await runOpenLoad({
  rate,
  durationSec,
  maxInFlight,
  makeRequest: async (i) => {
    const c = customers[i % customers.length];
    const r = await api('/api/v1/payments', {
      token: c.token,
      body: {
        serviceId: ELECTROCO_SERVICE,
        fields: { meterNumber: '12345' },
        amount: '350.00',
        idempotencyKey: randomUUID(),
      },
    });
    const ok = r.status === 201 || r.status === 200;
    const tag = r.json?.status ?? r.json?.code ?? r.json?.error;
    return { status: r.status, ok: ok && tag === 'COMPLETED', tag };
  },
});
const summary = summarize(run.results, {
  targetRate: rate,
  durationSec,
  planned: run.planned,
  droppedByClientCap: run.dropped,
  sendWindowSec: +run.sendWindowSec.toFixed(2),
  wallSec: +run.wallSec.toFixed(2),
  achievedThroughputPerSec: +(run.results.filter((r) => r.ok).length / run.wallSec).toFixed(1),
});
console.log(JSON.stringify(summary, null, 2));
