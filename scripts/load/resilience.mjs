// NFR-03: put AquaCo in `down` and then `slow` mode while paying ElectroCo, and report the share
// of ElectroCo payments that complete (status COMPLETED) within 2 s. AquaCo payments are sent in
// the same run so its failures and timeouts actually exercise the shared payment pipeline.
// Env: BASE_URL, AQUACO_URL, ELECTROCO_URL, RATE (ElectroCo payments/s, default 10),
// AQUA_RATE (default 5), DURATION (s per mode, default 30), USERS (default 60).
import { randomUUID } from 'node:crypto';
import {
  api,
  prepareCustomers,
  runOpenLoad,
  summarize,
  setBillerMode,
  ELECTROCO_SERVICE,
  AQUACO_SERVICE,
} from './lib.mjs';

const aquaUrl = process.env.AQUACO_URL ?? 'http://127.0.0.1:4002';
const electroUrl = process.env.ELECTROCO_URL ?? 'http://127.0.0.1:4001';
const rate = Number(process.env.RATE ?? 10);
const aquaRate = Number(process.env.AQUA_RATE ?? 5);
const durationSec = Number(process.env.DURATION ?? 30);
const users = Number(process.env.USERS ?? 60);

for (const url of [aquaUrl, electroUrl]) {
  const h = await fetch(`${url}/health`).catch(() => null);
  if (!h?.ok) throw new Error(`mock biller at ${url} is not up`);
}
await setBillerMode(electroUrl, 'normal');

const topUps = process.env.TOPUPS !== undefined ? Number(process.env.TOPUPS) : 2;
const electroCustomers = await prepareCustomers({
  count: users,
  prefix: process.env.PHONE_PREFIX ?? '01097',
  topUps,
});
const aquaCustomers = await prepareCustomers({
  count: Math.max(5, Math.ceil(users / 4)),
  prefix: process.env.AQUA_PHONE_PREFIX ?? '01098',
  topUps: 1,
});

const report = {};
try {
  for (const mode of ['down', 'slow']) {
    await setBillerMode(aquaUrl, mode);
    const aqua = runOpenLoad({
      rate: aquaRate,
      durationSec,
      makeRequest: async (i) => {
        const c = aquaCustomers[i % aquaCustomers.length];
        const r = await api('/api/v1/payments', {
          token: c.token,
          body: {
            serviceId: AQUACO_SERVICE,
            fields: { accountNumber: '123456' },
            amount: '120.00',
            idempotencyKey: randomUUID(),
          },
        });
        return { status: r.status, ok: true, tag: r.json?.status ?? r.json?.code };
      },
    });
    const electro = await runOpenLoad({
      rate,
      durationSec,
      makeRequest: async (i) => {
        const c = electroCustomers[i % electroCustomers.length];
        const r = await api('/api/v1/payments', {
          token: c.token,
          body: {
            serviceId: ELECTROCO_SERVICE,
            fields: { meterNumber: '12345' },
            amount: '350.00',
            idempotencyKey: randomUUID(),
          },
        });
        const tag = r.json?.status ?? r.json?.code;
        return {
          status: r.status,
          ok: (r.status === 201 || r.status === 200) && tag === 'COMPLETED',
          tag,
        };
      },
    });
    const aquaRun = await aqua;
    const completedWithin2s = electro.results.filter((r) => r.ok && r.ms <= 2000).length;
    report[mode] = {
      electroCo: summarize(electro.results, {
        completedWithin2s,
        completedWithin2sPct: +((completedWithin2s / electro.results.length) * 100).toFixed(2),
      }),
      aquaCo: summarize(aquaRun.results),
    };
  }
} finally {
  await setBillerMode(aquaUrl, 'normal');
}
console.log(JSON.stringify(report, null, 2));
