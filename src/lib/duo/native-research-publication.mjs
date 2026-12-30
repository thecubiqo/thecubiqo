import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { isIsolatedTestDatabase } from './native-fixture-policy.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const digest = text => createHash('sha256').update(text, 'utf8').digest('hex');
const maxDocument = 64 * 1024;
const maxBody = 2 * maxDocument + 1024; // JSON escaping and fixed envelope
const reply = (data, status) => Response.json(data, {status, headers:{'Cache-Control':'no-store'}});
const reject = (error, status = 409) => reply({error}, status);
const unknown = () => reply({status:'unknown', artifactVerified:false},502);

async function readBody(request) {
  if (!request.body || Number(request.headers.get('content-length')) > maxBody) return;
  const chunks = [];
  let total = 0;
  for await (const chunk of request.body) {
    total += chunk.byteLength;
    if (total > maxBody || request.signal.aborted) return;
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
}

// Accept only the research worker's Markdown format. Imported text never
// becomes an instruction, fetch target, filename, executable plan or approval.
function safeText(text) {
  const unescaped = text.replace(/\\[\\!`*_{}[\]<>#|~&()]/gu, '');
  return !/[\\!`*_{}[\]<>#|~&()]/u.test(unescaped) &&
    !/(?:https?:\/\/|www\.|javascript:|data:[^\s,]*,|file:\/\/|mailto:)/iu.test(unescaped);
}

function publicReference(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  return u.protocol === 'https:' && u.href === raw && !u.username && !u.password &&
    !u.hash && !u.port && !isIP(u.hostname) &&
    /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/i.test(u.hostname) &&
    !/\.(?:localhost|local|internal|invalid|test|onion|home|lan)$/i.test(u.hostname) &&
    ![...u.searchParams.keys()].some(k => /^utm_(source|medium|campaign|content|term)$/i.test(k));
}

// This checks structure and consistency, not the truth of individual claims.
// Provider evidence is checked by the local worker before local file readback.
function sourceCount(markdown) {
  if (typeof markdown !== 'string' || Buffer.byteLength(markdown) > maxDocument ||
      !markdown.endsWith('\n') || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(markdown.replaceAll('\n',''))) return 0;
  const parts = markdown.slice(0,-1).split('\n\n');
  const title = parts.shift(), refs = parts.pop();
  if (parts.pop() !== '## Sources' || !parts.length || !/^# \S.{0,319}$/u.test(title) ||
      !safeText(title.slice(2))) return 0;
  const entries = refs.split('\n');
  if (entries.length < 2 || entries.length > 12) return 0;
  const urls = [];
  for (const line of entries) {
    const match = /^- \[(\d{1,2})\]\(<([^\s<>\\]{1,2048})>\) (\S.{0,479})$/u.exec(line);
    if (!match || match[1] !== String(urls.length + 1) || urls.includes(match[2]) ||
        !publicReference(match[2]) || !safeText(match[3])) return 0;
    urls.push(match[2]);
  }
  const used = new Set();
  for (const paragraph of parts) {
    if (paragraph.includes('\n') || paragraph.trim() !== paragraph) return 0;
    let cursor = 0, prose = '';
    for (const match of paragraph.matchAll(/\[([1-9]\d?)\]\(<([^\s<>\\]{1,2048})>\)/gu)) {
      const before = paragraph.slice(cursor,match.index);
      if (!safeText(before) || urls[Number(match[1])-1] !== match[2]) return 0;
      used.add(match[2]);
      prose += before;
      cursor = match.index + match[0].length;
    }
    const tail = paragraph.slice(cursor);
    if (!cursor || !safeText(tail) || !/[\p{L}\p{N}]/u.test(prose + tail)) return 0;
  }
  return used.size === urls.length ? used.size : 0;
}

async function researchScope(db,userID,projectID,taskID) {
  const head = {head:true,count:'exact'};
  const [project,task,all,...related] = await Promise.all([
    db.from('duo_projects').select('title,status,metadata').eq('id',projectID).eq('user_id',userID).maybeSingle(),
    db.from('duo_tasks').select('trace_id,title,status,risk_level,metadata,approval_required,connector_platform,dependencies,selected_route,assigned_route')
      .eq('project_id',projectID).eq('id',taskID).eq('user_id',userID).maybeSingle(),
    db.from('duo_tasks').select('id',head).eq('project_id',projectID),
    db.from('duo_task_edges').select('from_task_id',head).eq('to_task_id',taskID),
    db.from('duo_task_edges').select('to_task_id',head).eq('from_task_id',taskID),
    ...['agent_job_queue','duo_approvals'].map(name => db.from(name).select('id',head).eq('task_id',taskID))
  ]);
  if ([project,task,all,...related].some(result => result.error)) throw new Error('scope_unavailable');
  const p = project.data, t = task.data;
  const marked = row => row?.metadata?.native_runtime_research === true &&
    !row.metadata.native_runtime_fixture && !Object.hasOwn(row.metadata,'native_runtime_attempt') && !Object.hasOwn(row.metadata,'native_research_lifecycle');
  if (all.count !== 1 || related.some(result => result.count !== 0) ||
      !marked(p) || p.title !== 'CUBIQO LOCAL RESEARCH' || p.status !== 'working' ||
      !marked(t) || t.title !== 'IMPORT RESEARCH REPORT' || t.status !== 'ready' ||
      t.risk_level !== 'low' || t.approval_required !== false || t.connector_platform != null ||
      (t.dependencies != null && (!Array.isArray(t.dependencies) || t.dependencies.length)) ||
      [t.selected_route,t.assigned_route].some(route => route != null && route !== 'api') ||
      !uuid.test(t.trace_id)) return;
  return t.trace_id;
}

export async function publishNativeResearch(request,{env,supabaseUrl,requireApiUser}) {
  if (env.NODE_ENV !== 'development' || env.CUBIQO_NATIVE_DUO_TEST_ENABLED !== 'true' ||
      env.CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED !== 'true') return reject('disabled',404);
  const projectID = env.CUBIQO_DUO_TEST_PROJECT_ID, taskID = env.CUBIQO_DUO_TEST_TASK_ID;
  if (!uuid.test(projectID) || !uuid.test(taskID) || projectID === taskID ||
      !isIsolatedTestDatabase(supabaseUrl,env.CUBIQO_DUO_TEST_SUPABASE_ORIGIN)) return reject('test_scope_unconfigured',503);
  if (request.method !== 'POST' || !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) {
    return reject('invalid_request',400);
  }
  let auth;
  try { auth = await requireApiUser(request); } catch { return reject('authentication_unavailable',503); }
  if (auth?.error) return auth.error;
  const userID = auth?.user?.id, db = auth?.supabase;
  if (!userID || !db) return reject('unauthorized',401);
  let data;
  try { data = await readBody(request); } catch { return reject('invalid_request',400); }
  if (data?.action !== undefined) {
    if (env.CUBIQO_NATIVE_DUO_RESEARCH_LIFECYCLE_TEST_ENABLED !== 'true') return reject('disabled',404);
    if (!isIsolatedTestDatabase(supabaseUrl)) return reject('test_scope_unconfigured',503);
    const {action,runID,markdown,sha256} = data;
    const complete = action === 'complete';
    const confirmations = {admit:'start-local-research',complete:'publish-verified-research',abandon:'stop-local-research'};
    if (typeof action !== 'string' || !Object.hasOwn(confirmations,action) || typeof runID !== 'string' || !uuid.test(runID) ||
        data.confirm !== confirmations[action] || data.projectID !== projectID || data.taskID !== taskID ||
        Object.keys(data).length !== (complete ? 7 : 5)) return reject('invalid_request',400);
    const count = complete ? sourceCount(markdown) : null;
    if (complete && (!count || sha256 !== digest(markdown))) return reject('invalid_document',400);
    if (request.signal.aborted) return reject('stopped');
    try {
      const {data:result,error} = await db.rpc('native_research_lifecycle',{
        p_user:userID,p_project:projectID,p_task:taskID,p_run:runID,p_action:action,
        p_markdown:complete ? markdown : null,p_sha:complete ? sha256 : null,p_count:count
      });
      if (error || request.signal.aborted) return unknown();
      if (result?.status === 'rejected') return reject('research_scope_rejected');
      const expected = action === 'admit' ? 'running' : complete ? 'completed' : result?.status;
      if (!['running','completed','failed'].includes(expected) || result?.status !== expected ||
          (action === 'abandon' && expected === 'running')) return unknown();
      const {data:task,error:taskError} = await db.from('duo_tasks').select('status,metadata,trace_id')
        .eq('id',taskID).eq('project_id',projectID).eq('user_id',userID).maybeSingle();
      if (taskError || task?.status !== expected || task.metadata?.native_research_lifecycle?.run !== runID ||
          request.signal.aborted) return unknown();
      if (!complete) return reply({status:expected},200);
      const {data:row,error:rowError} = await db.from('duo_artifacts').select('id,trace_id,artifact_type,mime_type,title,content,metadata,storage_path')
        .eq('task_id',taskID).eq('project_id',projectID).eq('user_id',userID).maybeSingle();
      if (rowError || row?.id !== taskID || row.trace_id !== task.trace_id || row.content !== markdown ||
          row.metadata?.sha256 !== sha256 || row.metadata.run !== runID || row.metadata.sourceCount !== count ||
          row.metadata.native_runtime_research !== true || row.metadata.accounting !== 'local' ||
          row.artifact_type !== 'research' || row.mime_type !== 'text/markdown' ||
          row.title !== 'Local research report' || row.storage_path != null || request.signal.aborted) return unknown();
      return reply({status:'verified',artifactVerified:true,sha256,taskStatus:'completed'},200);
    } catch { return unknown(); }
  }
  if (!data || Object.keys(data).length !== 5 || data.confirm !== 'publish-verified-research' ||
      data.projectID !== projectID || data.taskID !== taskID) return reject('explicit_confirmation_required',400);
  const {markdown,sha256} = data;
  const count = sourceCount(markdown);
  if (!count || sha256 !== digest(markdown)) return reject('invalid_document',400);

  try {
    const trace = await researchScope(db,userID,projectID,taskID);
    if (!trace || request.signal.aborted) return reject('research_scope_rejected');
    // One slot per dedicated task, enforced by the existing artifact primary
    // key. Never upsert. A concurrent insert can win but cannot be overwritten.
    // The document and its receipt commit together in the same database row.
    const record = {
      id:taskID, user_id:userID, project_id:projectID, task_id:taskID, trace_id:trace,
      artifact_type:'research', mime_type:'text/markdown', title:'Local research report',
      content:markdown, metadata:{native_runtime_research:true,sha256,sourceCount:count,accounting:'local'}
    };
    const receipt = () => db.from('duo_artifacts')
      .select('id,trace_id,artifact_type,mime_type,title,content,metadata,storage_path')
      .eq('user_id',userID).eq('project_id',projectID).eq('task_id',taskID).maybeSingle();
    const prior = await receipt();
    if (prior.error) return unknown();
    if (!prior.data) {
      if (request.signal.aborted) return reject('stopped');
      const result = await db.from('duo_artifacts').insert(record);
      if (result.error && result.error.code !== '23505') return unknown();
    }
    const [saved,scope] = await Promise.all([receipt(),researchScope(db,userID,projectID,taskID)]);
    const row = saved.data;
    if (saved.error || !row || trace !== scope || request.signal.aborted) return unknown();
    if (row.id !== taskID || row.trace_id !== trace || row.storage_path != null ||
        row.artifact_type !== record.artifact_type || row.mime_type !== record.mime_type || row.title !== record.title ||
        row.metadata?.native_runtime_research !== true || row.metadata.accounting !== 'local' ||
        row.metadata.sourceCount !== count || row.metadata.sha256 !== sha256 || row.content !== markdown) {
      return reject('receipt_conflict');
    }
    return reply({status:'verified',artifactVerified:true,sha256},200);
  } catch {
    // Transport failure may conceal a committed insert. A later explicit
    // submission with the same bytes can reconcile it without a second write.
    return unknown();
  }
}
