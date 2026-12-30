// A local, single-writer queue for bounded public research. No remote database,
// credentials or network calls live here. Only the explicitly injected worker runs.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const MAX_TASKS = 128, MAX_ATTEMPTS = 3, MAX_DOCUMENT = 64 * 1024;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const stages = [
  ['accepted', 'Accept the request', 5],
  ['searching', 'Search public sources', 20],
  ['validating', 'Check the references', 60],
  ['writing', 'Prepare the document', 80],
  ['verifying', 'Save and read back the document', 95],
];
const terminal = {
  completed: 'Local research document verified.',
  interrupted: 'Interrupted. Resuming starts a new attempt and may incur another charge.',
  failed: 'No verified document. The research attempt failed or timed out.',
  cancelled: 'Cancelled locally. Any provider charges already incurred may still apply.',
};
const reject = code => { throw Object.assign(new Error(code), {code}); };
const digest = data => createHash('sha256').update(data).digest('hex');
const privateEntry = stat => stat.uid === process.getuid() && (stat.mode & 0o077) === 0;
const artifact = task => task.taskId + '.md';
export const defaultResearchDirectory = () => process.env.CUBIQO_RESEARCH_RUN_DIR ||
  join(homedir(), 'Library', 'Application Support', 'Cubiqo', 'Research');

export function normalizeTopic(input) {
  if (typeof input !== 'string' || input.length > 512) return;
  const text = input.normalize('NFKC');
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\/<>]/u.test(text) ||
      /(?:\b(?:https?|ftp|file|data|javascript|mailto):|www\.|\b[\w-]+\.[a-z]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b)/i.test(text)) return;
  const query = text.trim().replace(/\s+/gu, ' ');
  const length = [...query].length;
  if (length >= 3 && length <= 180 && /\p{L}/u.test(query)) return query;
}

async function readPrivate(path, max) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !privateEntry(stat) || stat.nlink !== 1 || stat.size > max) reject('unsafe_file');
    const buffer = Buffer.alloc(stat.size + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const {bytesRead} = await file.read(buffer, bytes, buffer.length - bytes);
      if (!bytesRead) break;
      bytes += bytesRead;
    }
    if (bytes !== stat.size) reject('unsafe_file');
    return buffer.subarray(0, bytes);
  } finally { await file.close(); }
}

async function publish(root, name, data, allowed = () => true) {
  const tmp = join(root, '.' + randomUUID() + '.tmp');
  const file = await open(tmp, 'wx', 0o600);
  try {
    try { await file.writeFile(data); await file.sync(); } finally { await file.close(); }
    if (!allowed()) reject('interrupted');
    await rename(tmp, join(root, name));
    const directory = await open(root, 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  } finally { await unlink(tmp).catch(() => {}); }
}

// A process may hold this directory for its entire lifetime. Publish a fully
// written owner record by hard link. Serialize contenders reclaiming a dead PID
// with a per-generation claim. Ambiguous or malformed locks fail closed.
async function lockDirectory(root) {
  const lock = join(root, '.writer');
  const token = randomUUID(), owner = JSON.stringify({pid: process.pid, token});
  const candidate = '.' + token + '.owner';
  const tmp = join(root, candidate);
  await publish(root, candidate, owner);
  try {
    try { await link(tmp, lock); }
    catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let prior;
      try { prior = JSON.parse(await readPrivate(lock, 512)); }
      catch { reject('directory_busy'); }
      if (!Number.isSafeInteger(prior?.pid) || prior.pid <= 0 || !UUID.test(prior.token)) reject('directory_busy');
      try { process.kill(prior.pid, 0); reject('directory_busy'); }
      catch (error) { if (error.code !== 'ESRCH') reject('directory_busy'); }
      const claim = lock + '.' + prior.token;
      try { await link(tmp, claim); } catch { reject('directory_busy'); }
      try {
        if (JSON.parse(await readPrivate(lock, 512)).token !== prior.token) reject('directory_busy');
        await rename(tmp, lock);
      } finally { await unlink(claim); }
    }
  } finally { await unlink(tmp).catch(() => {}); }
  return async () => {
    if ((await readPrivate(lock, 512)).toString() === owner) await unlink(lock);
  };
}

function validateOutput(output) {
  const {markdown, sources} = output ?? {};
  if (typeof markdown !== 'string' || !markdown.startsWith('# ') || !markdown.endsWith('\n') ||
      markdown.includes('\0') || Buffer.byteLength(markdown) > MAX_DOCUMENT ||
      !Array.isArray(sources) || sources.length < 2 || sources.length > 12) reject('invalid_document');
  const unique = new Set();
  for (const source of sources) {
    const url = source?.url;
    if (typeof url !== 'string' || url.length > 2048 || !markdown.includes('](<' + url + '>)')) reject('invalid_document');
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) reject('invalid_document');
    parsed.hash = '';
    unique.add(parsed.href);
  }
  if (unique.size !== sources.length) reject('invalid_document');
  return {sha256: digest(markdown), sourceCount: unique.size};
}

function validTask(t) {
  return t && typeof t.taskId === 'string' && UUID.test(t.taskId) &&
    typeof t.key === 'string' && /^[a-f0-9]{64}$/.test(t.key) &&
    typeof t.query === 'string' && normalizeTopic(t.query) === t.query &&
    Number.isInteger(t.attempt) && t.attempt >= 1 && t.attempt <= MAX_ATTEMPTS &&
    (t.status === 'running' || Object.hasOwn(terminal, t.status)) &&
    Number.isInteger(t.stage) && t.stage >= 0 && t.stage < stages.length &&
    (t.sha256 === null ? t.status !== 'completed' && t.sourceCount === 0 :
      typeof t.sha256 === 'string' && /^[a-f0-9]{64}$/.test(t.sha256) && t.stage === stages.length - 1 &&
      Number.isInteger(t.sourceCount) && t.sourceCount >= 2 && t.sourceCount <= 12);
}

function snapshot(t) {
  if (!t) return {taskId:null, status:'idle', progress:0, message:'No local research task.',
    artifactVerified:false, canResume:false, steps:[], result:null, sourceCount:0};
  const completed = t.status === 'completed';
  return {
    taskId:t.taskId, status:t.status, attempt:t.attempt,
    progress:completed ? 100 : stages[t.stage][2],
    message:terminal[t.status] ?? stages[t.stage][1],
    artifactVerified:completed, canResume:t.status === 'interrupted' && t.attempt < MAX_ATTEMPTS,
    result:completed ? 'Verified local research document with ' + t.sourceCount + ' linked sources.' : null,
    sourceCount:completed ? t.sourceCount : 0,
    steps:stages.map(([id, label], index) => ({id, label, status:completed || index < t.stage ?
      'completed' : index === t.stage ? t.status : 'pending'})),
  };
}

export async function createResearchBroker({runDirectory = defaultResearchDirectory(), worker, timeoutMs = 120000} = {}) {
  if (typeof worker !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000 ||
      typeof runDirectory !== 'string' || !isAbsolute(runDirectory)) reject('invalid_configuration');
  await mkdir(runDirectory, {recursive:true, mode:0o700});
  const info = await lstat(runDirectory);
  if (!info.isDirectory() || !privateEntry(info)) reject('unsafe_directory');
  const root = await realpath(runDirectory);
  const unlock = await lockDirectory(root);
  let tasks = [], current, closing = false, tail = Promise.resolve();
  const serial = fn => {
    const next = tail.then(fn);
    tail = next.catch(() => {});
    return next;
  };
  const operation = fn => closing ? Promise.reject(new Error('broker_closed')) : serial(fn);
  const find = id => tasks.find(t => t.taskId === id) ?? reject('unknown_task');
  async function save(task, allowed) {
    const next = [...tasks.filter(t => t.taskId !== task.taskId), task];
    await publish(root, 'tasks.json', JSON.stringify({version:1, tasks:next}), allowed);
    tasks = next;
    return task;
  }
  async function verifiedRead(task) {
    if (!task.sha256) return;
    try {
      const bytes = await readPrivate(join(root, artifact(task)), MAX_DOCUMENT);
      if (digest(bytes) === task.sha256) return bytes.toString('utf8');
    } catch { /* A missing or unsafe artifact can never be marked verified. */ }
  }
  async function checked(task) {
    if (task?.status === 'completed' && !(await verifiedRead(task))) {
      return save({...task, status:'failed', sha256:null, sourceCount:0});
    }
    return task;
  }
  try {
    let ledger;
    try { ledger = await readPrivate(join(root, 'tasks.json'), 512 * 1024); }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
    if (ledger) {
      const state = JSON.parse(ledger);
      if (state.version !== 1 || !Array.isArray(state.tasks) || state.tasks.length > MAX_TASKS ||
          !state.tasks.every(validTask) || new Set(state.tasks.map(t => t.taskId)).size !== state.tasks.length ||
          new Set(state.tasks.map(t => t.key)).size !== state.tasks.length ||
          state.tasks.filter(t => t.status === 'running').length > 1) reject('invalid_ledger');
      tasks = state.tasks;
      const lost = tasks.find(t => t.status === 'running');
      // Recover a committed document only when it matches the pre-write digest.
      // Otherwise require explicit resume. Never issue a network call on startup.
      if (lost) await save(await verifiedRead(lost) ? {...lost, status:'completed'} :
        {...lost, status:'interrupted', sha256:null, sourceCount:0});
    }
  } catch (err) { await unlock(); throw err; }

  async function terminalize(run, state) {
    if (run !== current) return;
    clearTimeout(run.timer);
    run.detach();
    run.controller.abort();
    current = undefined;
    return save({...find(run.id), status:state, sha256:null, sourceCount:0});
  }

  async function launch(task, session) {
    const started = await save({...task, status:'running', stage:0, sha256:null, sourceCount:0});
    if (session?.aborted || closing) return snapshot(await save({...started,status:'interrupted'}));
    const run = current = {id:task.taskId, controller:new AbortController()};
    const interrupt = () => {
      run.controller.abort();
      void serial(() => terminalize(run, 'interrupted')).catch(() => {});
    };
    run.detach = () => session?.removeEventListener('abort', interrupt);
    session?.addEventListener('abort', interrupt, {once:true});
    const signal = run.controller.signal;
    const isCurrent = () => current === run && !signal.aborted;
    const onProgress = phase => serial(async () => {
      if (!isCurrent()) return;
      const index = stages.findIndex(([id]) => id === phase);
      const row = find(run.id);
      if (index > row.stage && index < stages.length - 1) await save({...row, stage:index});
    });
    const fail = () => serial(() => terminalize(run, 'failed')).catch(() => {});
    run.timer = setTimeout(() => { run.controller.abort(); void fail(); }, timeoutMs);
    run.timer.unref();
    // Never await worker latency on the command queue. A late response or
    // progress callback can only affect the exact attempt that issued it.
    Promise.resolve().then(() => isCurrent() && worker({goal:started.query, signal, onProgress})).then(output =>
      serial(async () => {
        if (!isCurrent()) return;
        const manifest = validateOutput(output);
        const row = await save({...find(run.id), stage:stages.length-1, ...manifest});
        if (!isCurrent()) return;
        try {
          await publish(root, artifact(row), output.markdown, isCurrent);
          if (!(await verifiedRead(row))) reject('invalid_document');
          await save({...row, status:'completed'}, isCurrent);
          if (!isCurrent()) reject('interrupted');
        } catch (err) {
          await unlink(join(root, artifact(row))).catch(() => {});
          throw err;
        }
        clearTimeout(run.timer);
        run.detach();
        current = undefined;
      })
    ).catch(fail);
    return snapshot(started);
  }

  function stop(taskId, state) {
    if (current && current.id === taskId) current.controller.abort();
    return operation(async () => {
      const row = find(taskId);
      if (current?.id === taskId) return snapshot(await terminalize(current, state));
      if (row.status === 'interrupted' && state === 'cancelled') return snapshot(await save({...row, status:state}));
      return snapshot(await checked(row));
    });
  }
  let closePromise;
  return {
    start: ({query, delegationId, signal} = {}) => operation(async () => {
      const topic = normalizeTopic(query);
      if (signal !== undefined && !(signal instanceof AbortSignal)) reject('invalid_request');
      if (!topic || typeof delegationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(delegationId)) reject('invalid_request');
      const key = digest(delegationId);
      const prior = tasks.find(t => t.key === key);
      if (prior) {
        if (prior.query !== topic) reject('request_conflict');
        return snapshot(await checked(prior));
      }
      if (current) reject('task_active');
      if (tasks.length >= MAX_TASKS) reject('capacity_reached');
      return launch({taskId:randomUUID(), key, query:topic, attempt:1}, signal);
    }),
    status: ({taskId} = {}) => operation(async () =>
      snapshot(await checked(taskId === undefined ? (current ? find(current.id) : tasks.at(-1)) : find(taskId)))),
    interrupt: ({taskId} = {}) => stop(taskId, 'interrupted'),
    cancel: ({taskId} = {}) => stop(taskId, 'cancelled'),
    resume: ({taskId} = {}) => operation(async () => {
      const row = find(taskId);
      if (!snapshot(row).canResume) reject('cannot_resume');
      if (current) reject('task_active');
      return launch({...row, attempt:row.attempt+1});
    }),
    readArtifact: ({taskId} = {}) => operation(async () => {
      const row = find(taskId);
      const markdown = row.status === 'completed' && await verifiedRead(row);
      if (!markdown) reject('artifact_unavailable');
      return {markdown};
    }),
    close() {
      if (closePromise) return closePromise;
      closing = true;
      current?.controller.abort();
      closePromise = serial(async () => {
        try { if (current) await terminalize(current, 'interrupted'); }
        finally { await unlock(); }
      });
      return closePromise;
    },
  };
}
