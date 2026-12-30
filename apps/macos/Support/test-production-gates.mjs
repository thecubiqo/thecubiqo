// Run after next build in a clean checkout. Never send credentials or a task.
// All test routes must reject even when development switches are set.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const port = '17362';
const base = 'http://127.0.0.1:' + port + '/api/duo/';
const app = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'start', '-H', '127.0.0.1', '-p', port], {
  stdio: ['ignore','inherit','inherit'],
  env: {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV:'production',
    NEXT_TELEMETRY_DISABLED:'1', CUBIQO_NATIVE_DUO_TEST_ENABLED:'true',
    CUBIQO_NATIVE_DUO_EXEC_TEST_ENABLED:'true', CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED:'true', CUBIQO_NATIVE_DUO_RESEARCH_LIFECYCLE_TEST_ENABLED:'true', CUBIQO_NATIVE_DUO_PLAN_TEST_ENABLED:'true'
  }
});
const ended = once(app, 'exit');
async function disabled(path, options={}) {
  const response = await fetch(base + path, {redirect:'error', signal:AbortSignal.timeout(12000), ...options});
  assert.equal(response.status, 404, path);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  assert.deepEqual(await response.json(), {error:'disabled'});
  console.log('PASS: production disabled ' + path);
}
try {
  for (let attempt=0; ; attempt++) {
    if (app.exitCode !== null) throw Error('Local Next server exited');
    try { await disabled('runtime-status'); break; }
    catch (error) {
      if (error.cause?.code !== 'ECONNREFUSED' || attempt >= 60) throw error;
      await sleep(250);
    }
  }
  await disabled('runtime-execute', {method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'});
  await disabled('runtime-plan', {method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'});
  await disabled('runtime-research', {method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'});
} finally {
  if (app.exitCode === null) app.kill('SIGTERM');
  const timer = setTimeout(()=>app.kill('SIGKILL'),5000);
  await ended;
  clearTimeout(timer);
}
