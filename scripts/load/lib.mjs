// Shared helpers for the NFR load and resilience scripts (plain Node 22 fetch, no extra deps).
import { randomUUID } from 'node:crypto';

export const BASE_URL = process.env.BASE_URL ?? 'http://127.0.0.1:3000';
export const ELECTROCO_SERVICE = '5d0c6f0e-0002-4000-8000-000000000001';
export const AQUACO_SERVICE = '5d0c6f0e-0002-4000-8000-000000000002';

export async function api(path, { token, body, method = body ? 'POST' : 'GET' } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

/** Registers (or logs in) `count` customers with phones 0109XXXXXXX and tops each wallet up. */
export async function prepareCustomers({
  count,
  prefix = '01095',
  topUps = 2,
  topUpAmount = '5000.00',
  password = 'load-password-123',
  parallel = 8,
}) {
  const customers = [];
  let next = 0;
  async function worker() {
    while (next < count) {
      const i = next++;
      const phone = `${prefix}${String(i).padStart(11 - prefix.length, '0')}`;
      let login = await api('/api/v1/auth/login', { body: { phone, password } });
      if (login.status !== 200 && login.status !== 201) {
        const reg = await api('/api/v1/auth/register', {
          body: { name: `Load User ${i}`, phone, password },
        });
        if (reg.status >= 300)
          throw new Error(`register ${phone}: ${reg.status} ${JSON.stringify(reg.json)}`);
        login = await api('/api/v1/auth/login', { body: { phone, password } });
      }
      const token = login.json?.accessToken;
      if (!token) throw new Error(`login ${phone}: ${login.status} ${JSON.stringify(login.json)}`);
      for (let t = 0; t < topUps; t++) {
        const top = await api('/api/v1/wallet/topups', {
          token,
          body: {
            method: 'SIMULATED_CARD',
            amount: topUpAmount,
            idempotencyKey: randomUUID(),
            cardToken: 'tok_visa',
          },
        });
        if (top.status >= 300)
          throw new Error(`top-up ${phone}: ${top.status} ${JSON.stringify(top.json)}`);
      }
      customers.push({ phone, token });
    }
  }
  await Promise.all(Array.from({ length: parallel }, worker));
  return customers;
}

export function percentile(sorted, p) {
  if (sorted.length === 0) return NaN;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

export async function setBillerMode(url, mode) {
  const res = await fetch(`${url}/__admin/mode`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  if (!res.ok) throw new Error(`set mode ${mode} on ${url}: ${res.status}`);
}

/**
 * Open-model load generator: starts `rate` requests per second for `durationSec`, regardless of
 * how fast earlier ones finish (capped at `maxInFlight` to protect the client), and records
 * latency and status of every request.
 */
export async function runOpenLoad({ rate, durationSec, maxInFlight = 1000, makeRequest }) {
  const results = [];
  const total = Math.round(rate * durationSec);
  const intervalMs = 1000 / rate;
  const started = performance.now();
  let inFlight = 0;
  let dropped = 0;
  const pending = [];
  for (let i = 0; i < total; i++) {
    const due = started + i * intervalMs;
    const wait = due - performance.now();
    if (wait > 1) await new Promise((r) => setTimeout(r, wait));
    if (inFlight >= maxInFlight) {
      dropped++;
      continue;
    }
    inFlight++;
    const t0 = performance.now();
    pending.push(
      makeRequest(i)
        .then((r) =>
          results.push({
            ms: performance.now() - t0,
            status: r.status,
            ok: r.ok,
            tag: r.tag,
            body: r.body,
          }),
        )
        .catch((e) =>
          results.push({
            ms: performance.now() - t0,
            status: 0,
            ok: false,
            error: String(e?.cause?.code ?? e),
          }),
        )
        .finally(() => inFlight--),
    );
  }
  const sendWindowSec = (performance.now() - started) / 1000;
  await Promise.all(pending);
  const wallSec = (performance.now() - started) / 1000;
  return { results, dropped, sendWindowSec, wallSec, planned: total };
}

export function summarize(results, extra = {}) {
  const lat = results.map((r) => r.ms).sort((a, b) => a - b);
  const errors = results.filter((r) => !r.ok);
  const byStatus = {};
  for (const r of results) {
    const k = r.ok ? `${r.status}:${r.tag ?? 'ok'}` : `${r.status}:${r.tag ?? r.error ?? 'error'}`;
    byStatus[k] = (byStatus[k] ?? 0) + 1;
  }
  return {
    requests: results.length,
    errors: errors.length,
    errorRatePct: results.length ? +((errors.length / results.length) * 100).toFixed(3) : 0,
    p50Ms: Math.round(percentile(lat, 50)),
    p95Ms: Math.round(percentile(lat, 95)),
    p99Ms: Math.round(percentile(lat, 99)),
    maxMs: Math.round(lat[lat.length - 1] ?? NaN),
    byStatus,
    ...extra,
  };
}
