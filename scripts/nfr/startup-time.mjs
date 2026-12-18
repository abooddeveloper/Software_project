// NFR-09: time from `node dist/server.js` spawn to the first HTTP 200 on /api/v1/health.
// Assumes migrations are already applied to DATABASE_URL. Usage: node scripts/nfr/startup-time.mjs [runs]
import { spawn } from 'node:child_process';

const port = process.env.PORT ?? '3199';
const runs = Number(process.argv[2] ?? 3);
const url = `http://127.0.0.1:${port}/api/v1/health`;

async function once() {
  const start = performance.now();
  const child = spawn(process.execPath, ['dist/server.js'], {
    env: { ...process.env, PORT: port },
    stdio: 'ignore',
  });
  try {
    for (;;) {
      if (performance.now() - start > 60_000) throw new Error('no 200 within 60 s');
      try {
        const res = await fetch(url);
        if (res.status === 200) return performance.now() - start;
      } catch {
        // not listening yet
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
}

const times = [];
for (let i = 0; i < runs; i++) times.push(await once());
console.log(
  JSON.stringify({ runs: times.map((t) => Math.round(t)), maxMs: Math.round(Math.max(...times)) }),
);
