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

async function publish(root, name, data, allowed = () => true, exclusive = false) {
  const tmp = join(root, '.' + randomUUID() + '.tmp');
  const file = await open(tmp, 'wx', 0o600);
  try {
    try { await file.writeFile(data); await file.sync(); } finally { await file.close(); }
    if (!allowed()) reject('interrupted');
    if (exclusive) {
      // An export may already have been opened and edited by the user.
      await link(tmp, join(root, name));
      await unlink(tmp);
    } else await rename(tmp, join(root, name));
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

function cleanUsage(raw) {
  const {inputTokens, outputTokens, totalTokens, webSearchCalls} = raw ?? {};
  if (![inputTokens,outputTokens,totalTokens,webSearchCalls].every(n => Number.isSafeInteger(n) && n >= 0) ||
      inputTokens + outputTokens !== totalTokens || webSearchCalls > 3) return null;
  return {inputTokens,outputTokens,totalTokens,webSearchCalls};
}

function validTask(t) {
  return t && typeof t.taskId === 'string' && UUID.test(t.taskId) &&
    typeof t.key === 'string' && /^[a-f0-9]{64}$/.test(t.key) &&
    typeof t.query === 'string' && normalizeTopic(t.query) === t.query &&
    Number.isInteger(t.attempt) && t.attempt >= 1 && t.attempt <= MAX_ATTEMPTS &&
    (t.usageByAttempt === undefined || (Array.isArray(t.usageByAttempt) && t.usageByAttempt.length === t.attempt &&
      t.usageByAttempt.every(u => u === null || (cleanUsage(u) && Object.keys(u).length === 4)))) &&
    (t.publicationAttempted === undefined || (t.publicationAttempted === true && ['completed','failed'].includes(t.status))) &&
    typeof t.status === 'string' && (t.status === 'running' || Object.hasOwn(terminal, t.status)) &&
    Number.isInteger(t.stage) && t.stage >= 0 && t.stage < stages.length &&
    (t.sha256 === null ? t.status !== 'completed' && t.sourceCount === 0 :
      ['completed','running'].includes(t.status) && typeof t.sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(t.sha256) && t.stage === stages.length - 1 &&
      Number.isInteger(t.sourceCount) && t.sourceCount >= 2 && t.sourceCount <= 12);
}

function snapshot(t) {
  if (!t) return {taskId:null, status:'idle', progress:0, message:'No local research task.',
    artifactVerified:false, canResume:false, steps:[], result:null, sourceCount:0, usage:null, publicationAttempted:false};
  const completed = t.status === 'completed';
  return {
    taskId:t.taskId, status:t.status, attempt:t.attempt,
    usage:cleanUsage(t.usageByAttempt?.at(-1)), publicationAttempted:t.publicationAttempted === true,
    progress:completed ? 100 : stages[t.stage][2],
    message:terminal[t.status] ?? stages[t.stage][1],
    artifactVerified:completed, canResume:t.status === 'interrupted' && t.attempt < MAX_ATTEMPTS,
    result:completed ? 'Verified local research document with ' + t.sourceCount + ' linked sources.' : null,
    sourceCount:completed ? t.sourceCount : 0,
    steps:stages.map(([id, label], index) => ({id, label, status:completed || index < t.stage ?
      'completed' : index === t.stage ? t.status : 'pending'})),
  };
}

export async function createResearchBroker({runDirectory = defaultResearchDirectory(), worker, timeoutMs = 120000, autoWord = false} = {}) {
  if (typeof worker !== 'function' || typeof autoWord !== 'boolean' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000 ||
      typeof runDirectory !== 'string' || !isAbsolute(runDirectory)) reject('invalid_configuration');
  await mkdir(runDirectory, {recursive:true, mode:0o700});
  const info = await lstat(runDirectory);
  if (!info.isDirectory() || !privateEntry(info)) reject('unsafe_directory');
  const root = await realpath(runDirectory);
  const unlock = await lockDirectory(root);
  let tasks = [], current, closing = false, storageFault = false, tail = Promise.resolve();
  const pendingStops = new Map();
  const serial = fn => {
    const next = tail.then(fn);
    tail = next.catch(() => {});
    return next;
  };
  const operation = fn => closing ? Promise.reject(new Error('broker_closed')) :
    serial(() => storageFault ? reject('storage_unavailable') : fn());
  const find = id => tasks.find(t => t.taskId === id) ?? reject('unknown_task');
  async function save(task, allowed) {
    if (storageFault) reject('storage_unavailable');
    const next = [...tasks.filter(t => t.taskId !== task.taskId), task];
    try { await publish(root, 'tasks.json', JSON.stringify({version:1, tasks:next}), allowed); }
    catch (err) {
      // A failed fsync can leave an uncertain commit. Do not admit more work
      // from an old in-memory ledger until the directory is reopened.
      if (err.code !== 'interrupted') storageFault = true;
      throw err;
    }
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
  async function readCompleted(task) {
    const markdown = task.status === 'completed' && await verifiedRead(task);
    if (!markdown) reject('artifact_unavailable');
    return markdown;
  }
  async function wordBytes(markdown) {
    const {renderResearchDocx} = await import('./research-docx.mjs');
    return renderResearchDocx(markdown);
  }
  async function verifiedWord(task, markdown, bytes = undefined) {
    bytes ??= await wordBytes(markdown);
    const path = join(root,task.taskId + '.docx');
    const copy = await readPrivate(path,bytes.length).catch(() => reject('export_conflict'));
    if (!copy.equals(bytes)) reject('export_conflict');
    if (await readCompleted(task) !== markdown) reject('artifact_unavailable');
    return {path,bytes:bytes.length,sha256:digest(copy)};
  }
  async function writeWord(task, allowed) {
    const markdown = await readCompleted(task);
    const bytes = await wordBytes(markdown);
    if (!allowed()) reject('interrupted');
    try { await publish(root,task.taskId + '.docx',bytes,allowed,true); }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
    const result = await verifiedWord(task,markdown,bytes);
    if (!allowed()) reject('interrupted');
    return result;
  }
  async function liveSnapshot(task) {
    const result = snapshot(task);
    if (!autoWord || task?.status !== 'completed') return result;
    try {
      const {bytes} = await verifiedWord(task,await readCompleted(task));
      return {...result,wordVerified:true,wordBytes:bytes};
    } catch { return {...result,wordVerified:false}; }
  }
  function publicationGate(signal) {
    if (signal !== undefined && !(signal instanceof AbortSignal)) reject('invalid_request');
    const allowed = () => !closing && !signal?.aborted;
    if (!allowed()) reject('interrupted');
    return allowed;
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
    const usageByAttempt = [...(task.usageByAttempt ?? Array(task.attempt-1).fill(null)),null];
    const started = await save({...task, status:'running', stage:0, sha256:null, sourceCount:0, usageByAttempt});
    if (session?.aborted || closing || pendingStops.has(task.taskId)) {
      return snapshot(await save({...started,status:pendingStops.get(task.taskId)?.state ?? 'interrupted'}));
    }
    const run = current = {id:task.taskId, controller:new AbortController()};
    const interrupt = () => {
      run.controller.abort();
      void serial(() => terminalize(run, 'interrupted')).catch(() => {});
    };
    run.detach = () => session?.removeEventListener('abort', interrupt);
    session?.addEventListener('abort', interrupt, {once:true});
    const signal = run.controller.signal;
    const isCurrent = () => current === run && !signal.aborted;
    const onUsage = raw => {
      const usage = cleanUsage(raw);
      return serial(async () => {
        if (!isCurrent() || !usage) return;
        const row = find(run.id);
        if (row.usageByAttempt.at(-1)) return;
        await save({...row,usageByAttempt:[...row.usageByAttempt.slice(0,-1),usage]});
      });
    };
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
    Promise.resolve().then(() => isCurrent() && worker({goal:started.query, signal, onProgress, onUsage})).then(output =>
      serial(async () => {
        if (!isCurrent()) return;
        const manifest = validateOutput(output);
        const prior = find(run.id);
        const usage = prior.usageByAttempt.at(-1) ?? cleanUsage(output.usage);
        const row = await save({...prior, stage:stages.length-1, ...manifest,
          usageByAttempt:[...prior.usageByAttempt.slice(0,-1),usage]});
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
        // A requested research document automatically gets a private Word
        // copy. Markdown remains verified if Word cannot be rendered/saved.
        // No remote action happens here. Never overwrite an edited copy.
        if (autoWord && !closing && !session?.aborted) {
          await writeWord(find(run.id), () => !closing && !session?.aborted).catch(() => {});
        }
      })
    ).catch(fail);
    return snapshot(started);
  }

  function stop(taskId, state) {
    if (current && current.id === taskId) current.controller.abort();
    // A concurrent resume may still be awaiting its initial ledger write.
    // Fence it now, before its queued cancellation could run too late.
    const request = {state};
    pendingStops.set(taskId, request);
    return operation(async () => {
      const row = find(taskId);
      if (current?.id === taskId) return snapshot(await terminalize(current, state));
      if (row.status === 'interrupted' && state === 'cancelled') return snapshot(await save({...row, status:state}));
      return snapshot(await checked(row));
    }).finally(() => {
      if (pendingStops.get(taskId) === request) pendingStops.delete(taskId);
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
        return liveSnapshot(await checked(prior));
      }
      if (current) reject('task_active');
      if (tasks.length >= MAX_TASKS) reject('capacity_reached');
      return launch({taskId:randomUUID(), key, query:topic, attempt:1}, signal);
    }),
    status: ({taskId} = {}) => operation(async () =>
      liveSnapshot(await checked(taskId === undefined ? (current ? find(current.id) : tasks.at(-1)) : find(taskId)))),
    interrupt: ({taskId} = {}) => stop(taskId, 'interrupted'),
    cancel: ({taskId} = {}) => stop(taskId, 'cancelled'),
    resume: ({taskId,signal} = {}) => operation(async () => {
      if (signal !== undefined && !(signal instanceof AbortSignal)) reject('invalid_request');
      const row = find(taskId);
      if (!snapshot(row).canResume) reject('cannot_resume');
      if (current) reject('task_active');
      if (pendingStops.has(taskId) || signal?.aborted) return snapshot(row);
      return launch({...row, attempt:row.attempt+1}, signal);
    }),
    readArtifact: ({taskId} = {}) => operation(async () => ({markdown:await readCompleted(find(taskId))})),
    claimPublication: ({taskId,sha256,signal} = {}) => operation(async () => {
      const allowed = publicationGate(signal);
      const row = find(taskId);
      if (row.publicationAttempted) reject('publication_already_attempted');
      if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) reject('invalid_request');
      if (row.sha256 !== sha256) reject('artifact_unavailable');
      const markdown = await readCompleted(row);
      // Persist before releasing approved bytes to the remote adapter. A
      // lost reply after this point must never trigger an automatic retry.
      await save({...row,publicationAttempted:true}, allowed);
      if (await readCompleted(row) !== markdown) reject('artifact_unavailable');
      if (!allowed()) reject('interrupted');
      return {markdown};
    }),
    exportDocx: ({taskId,signal} = {}) => operation(async () => {
      const allowed = publicationGate(signal);
      const row = find(taskId);
      return writeWord(row,allowed);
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
