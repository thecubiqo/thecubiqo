import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createResearchBroker, normalizeTopic } from './research-task.mjs';

const request = {query:'Public rail plans', delegationId:'request-1'};
const md = '# Rail\n\nLocal test. [1](<https://example.org/a>) [2](<https://example.org/b>)\n';
const valid = {markdown:md, sources:[{url:'https://example.org/a'}, {url:'https://example.org/b'}]};
const success = async () => valid;
const moduleURL = new URL('research-task.mjs', import.meta.url).href;
const cli = fileURLToPath(new URL('research-cli.mjs', import.meta.url));

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'cubiqo-research-'));
  const runDirectory = join(root, 'tasks');
  const open = async (worker = success, options = {}) => {
    const broker = await createResearchBroker({runDirectory, worker, ...options});
    managers.push(broker);
    return broker;
  };
  const managers = [];
  t.after(async () => {
    for (const manager of managers) await manager.close();
    await rm(root, {recursive:true, force:true});
  });
  return {open, runDirectory, root};
}

async function finished(broker) {
  for (let i=0; i<200; i++) {
    const state = await broker.status();
    if (state.status !== 'running') return state;
    await wait(10);
  }
  assert.fail('Local task did not settle');
}

test('topics normalize Unicode and spaces, reject paths, URLs, control text and over-limit requests', () => {
  assert.equal(normalizeTopic('  New   York   transit '), 'New York transit');
  assert.equal(normalizeTopic('気候変動'), '気候変動');
  for (const value of [null, {}, 'ab', '  ', 'a'.repeat(181), 'https://example.org', '../private',
    '/Users/person/notes','C:\\file', 'read www.example.org', 'abc\nxyz', 'abc\u202eX', 'abc／xyz']) {
    assert.equal(normalizeTopic(value), undefined);
  }
});

test('one writer, monotonic steps, durable duplicate suppression, no query in returned status', async t => {
  const {open,runDirectory} = await setup(t);
  let calls = 0, advance;
  const gate = Promise.withResolvers();
  const worker = async ({goal,onProgress}) => {
    assert.equal(goal, request.query);
    calls++;
    advance = onProgress;
    await gate.promise;
    return valid;
  };
  const broker = await open(worker);
  assert.equal((await broker.status()).status,'idle');
  await assert.rejects(open(worker), {code:'directory_busy'});
  await assert.rejects(broker.start({...request,query:'embedded https://example.org'}), {code:'invalid_request'});
  const [first,duplicate] = await Promise.all([broker.start(request),broker.start(request)]);
  assert.deepEqual(first,duplicate);
  assert.equal(calls,1);
  await assert.rejects(broker.start({...request,query:'Different goal'}), {code:'request_conflict'});
  await assert.rejects(broker.start({...request,delegationId:'different'}), {code:'task_active'});
  await advance('searching');
  assert.equal((await broker.status()).progress,20);
  await advance('validating');
  await advance('searching');
  const state = await broker.status();
  assert.equal(state.progress,60);
  assert.equal(state.steps[2].status,'running');
  assert.equal(state.artifactVerified,false);
  assert.equal(JSON.stringify(state).includes(request.query),false);
  gate.resolve();
  const result = await finished(broker);
  assert.equal(result.status,'completed');
  assert.equal(result.sourceCount,2);
  assert.equal(result.progress,100);
  assert.ok(result.steps.every(s=>s.status==='completed'));
  assert.deepEqual(await broker.readArtifact(result),{markdown:md});
  await broker.close();
  const next = await open(worker);
  assert.deepEqual(await next.start(request),result);
  assert.equal(calls,1);
  for (const entry of [runDirectory,join(runDirectory,'tasks.json'),join(runDirectory,first.taskId+'.md')]) {
    assert.equal((await stat(entry)).mode & 0o077,0);
  }
});

test('cancel aborts transport, ignores stale progress and does not publish late output', async t => {
  const {open,runDirectory} = await setup(t);
  const gate = Promise.withResolvers();
  let context;
  const broker = await open(async input => { context = input; return gate.promise; });
  const task = await broker.start(request);
  await assert.rejects(broker.cancel({taskId:'../other'}), {code:'unknown_task'});
  assert.equal(context.signal.aborted,false);
  const cancelled = await broker.cancel(task);
  assert.equal(context.signal.aborted,true);
  assert.equal(cancelled.status,'cancelled');
  await assert.rejects(broker.resume(task), {code:'cannot_resume'});
  await context.onProgress('writing');
  gate.resolve(valid);
  await wait(20);
  assert.deepEqual(await broker.status(task),cancelled);
  assert.equal((await readdir(runDirectory)).some(f=>f.endsWith('.md')),false);
});

test('STOP and shutdown interrupt without automatic retry, old attempts cannot finalize a resumed run', async t => {
  const {open} = await setup(t);
  const gate = Promise.withResolvers();
  const worker = async () => gate.promise;
  const broker = await open(worker);
  const task = await broker.start(request);
  const stopped = await broker.interrupt(task);
  assert.equal(stopped.canResume,true);
  assert.equal(stopped.status,'interrupted');
  assert.equal((await broker.resume(task)).attempt,2);
  await broker.close();
  let attempts = 0;
  const next = await open(async () => { attempts++; return new Promise(()=>{}); });
  assert.equal((await next.status()).status,'interrupted');
  assert.equal(attempts,0);
  assert.equal((await next.resume(task)).attempt,3);
  gate.resolve(valid);
  await wait(20);
  assert.equal((await next.status()).status,'running');
  assert.equal((await next.interrupt(task)).canResume,false);
  await assert.rejects(next.resume(task), {code:'cannot_resume'});
  assert.equal(attempts,1);
});

test('unclean child exit releases stale ownership and requires explicit resume', async t => {
  const {open,runDirectory} = await setup(t);
  const child = spawnSync(process.execPath, ['--input-type=module','-e',`
    import {createResearchBroker} from ${JSON.stringify(moduleURL)};
    const broker = await createResearchBroker({runDirectory:process.argv[1],worker:async()=>new Promise(()=>{})});
    await broker.start(${JSON.stringify(request)});
    process.exit(0);
  `,runDirectory],{encoding:'utf8',timeout:5000});
  assert.equal(child.status,0,child.stderr);
  let calls = 0;
  const broker = await open(async () => { calls++;return valid; });
  const pending = await broker.status();
  assert.equal(pending.status,'interrupted');
  assert.equal(calls,0);
  assert.deepEqual(await broker.start(request),pending);
  await broker.resume(pending);
  assert.equal((await finished(broker)).status,'completed');
  assert.equal(calls,1);
});

test('restart recognizes already committed bytes, rejects a modified or missing document', async t => {
  const {open,runDirectory} = await setup(t);
  const broker = await open();
  const task = await broker.start(request);
  await finished(broker);
  await broker.close();
  const path = join(runDirectory, 'tasks.json');
  const ledger = JSON.parse(await readFile(path));
  ledger.tasks[0].status = 'running'; // crash between document rename and completion receipt
  await writeFile(path, JSON.stringify(ledger));
  const restored = await open();
  assert.equal((await restored.status()).artifactVerified,true);
  const file = join(runDirectory,task.taskId+'.md');
  await writeFile(file,md+'tampering');
  await assert.rejects(restored.readArtifact(task),{code:'artifact_unavailable'});
  const failed = await restored.status();
  assert.equal(failed.status,'failed');
  assert.equal(failed.artifactVerified,false);
  assert.equal(failed.result,null);
  assert.equal(failed.sourceCount,0);
});

test('symlinks, over-broad permissions and malformed state fail closed', async t => {
  const {root,runDirectory,open} = await setup(t);
  const broker = await open();
  const task = await broker.start(request);
  await finished(broker);
  const doc = join(runDirectory,task.taskId+'.md');
  const target = join(root,'outside');
  await rename(doc,target);
  await symlink(target,doc);
  await assert.rejects(broker.readArtifact(task),{code:'artifact_unavailable'});
  await broker.close();
  await chmod(runDirectory,0o755);
  await assert.rejects(open(),{code:'unsafe_directory'});
  await chmod(runDirectory,0o700);
  const pointer = join(root,'pointer');
  await symlink(runDirectory,pointer);
  await assert.rejects(open(success,{runDirectory:pointer}),{code:'unsafe_directory'});
  await writeFile(join(runDirectory,'tasks.json'),JSON.stringify({version:1,tasks:[{taskId:'../outside'}]}));
  await assert.rejects(open(),{code:'invalid_ledger'});
  assert.equal(await readFile(target,'utf8'),md);
});

test('timeouts, uncited sources, oversized reports and worker failures never produce verification', async t => {
  const {open,runDirectory} = await setup(t);
  const cases = [
    async () => ({...valid, sources:valid.sources.slice(0,1)}),
    async () => ({...valid, markdown:'# Missing references\n'}),
    async () => ({...valid, markdown:md+'x'.repeat(65536)+'\n'}),
    async () => { throw Error('private data never surfaced'); },
    async () => new Promise(()=>{}),
  ];
  for (const [i,worker] of cases.entries()) {
    const broker = await open(worker,{timeoutMs:40});
    await broker.start({...request,delegationId:'failure-'+i});
    const failed = await finished(broker);
    assert.equal(failed.status,'failed');
    assert.equal(failed.artifactVerified,false);
    assert.equal(JSON.stringify(failed).includes('private data'),false);
    await broker.close();
  }
  assert.equal((await readdir(runDirectory)).some(f=>f.endsWith('.md')),false);
});

test('offline CLI interrupts, resumes, and reads the exact verified file without Live or provider keys', async t => {
  const {runDirectory} = await setup(t);
  const env = {CUBIQO_RESEARCH_RUN_DIR:runDirectory};
  const run = (...args) => spawnSync(process.execPath,[cli,...args], {env,encoding:'utf8',timeout:10000});
  assert.equal(run('start',request.query).status,2);
  const child = spawn(process.execPath,[cli,'--demo','start',request.query],{env});
  let output = '', stopped = false;
  child.stdout.on('data', bytes => {
    output += bytes;
    if (!stopped && output.includes('running')) { stopped = true;child.kill('SIGINT'); }
  });
  assert.equal(await new Promise(resolve => child.once('exit',resolve)),130);
  const id = output.match(/Task ([0-9a-f-]+)/)?.[1];
  assert.ok(id);
  const resumed = run('--demo','resume',id);
  assert.equal(resumed.status,0,resumed.stderr);
  assert.ok(resumed.stdout.includes('completed 100%'));
  const file = join(runDirectory,'Demo',id+'.md');
  assert.ok(resumed.stdout.includes(file));
  assert.equal(run('--demo','show',id).stdout.endsWith(await readFile(file,'utf8')),true);
});

test('session STOP prevents dispatch across admission and interrupts later publication', async t => {
  const {open, runDirectory} = await setup(t);
  let calls = 0, signal;
  const gate = Promise.withResolvers();
  const broker = await open(async context => { calls++; signal = context.signal; return gate.promise; });
  const first = new AbortController();
  const pending = broker.start({...request, signal:first.signal});
  first.abort();
  assert.equal((await pending).status,'interrupted');
  assert.equal(calls,0);
  const second = new AbortController();
  const accepted = await broker.start({...request, signal:second.signal,delegationId:'second'});
  assert.equal(calls,1);
  gate.resolve(valid);
  second.abort();
  assert.equal(signal.aborted,true);
  assert.equal((await broker.status(accepted)).status,'interrupted');
  assert.equal((await readdir(runDirectory)).some(f=>f.endsWith('.md')),false);
});
