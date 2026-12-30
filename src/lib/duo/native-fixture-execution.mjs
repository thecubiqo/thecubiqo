import { randomUUID } from 'node:crypto';
import {
  eligibleFixture, fixtureTitle, fixtureDescription, fixtureProjectTitle,
  fixtureProjectGoal, isIsolatedTestDatabase, validFixtureOutput
} from './native-fixture-policy.mjs';

const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply = (body, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store' }
});
const unknown = () => reply({ status:'unknown', artifactVerified:false }, 502);
const reject = (error, code = 409) => reply({error}, code);
const estimate = 0.05;
const iso = () => new Date().toISOString();

// The shared executor normally re-reads project context and prior drafts while
// generating deliverables. Limit those reads to the fixed approved context,
// including when a project or draft changes during a request.
function fixtureExecutorAuth(auth, projectID, taskID) {
  return {user: {id:auth.user.id}, supabase: {
    from(table) {
      if (table === 'duo_projects') return {
        select: () => auth.supabase.from(table).select('title,goal')
          .eq('user_id', auth.user.id).eq('id', projectID)
          .eq('title', fixtureProjectTitle).eq('goal', fixtureProjectGoal)
      };
      if (table === 'duo_artifacts') return {
        select: () => auth.supabase.from(table).select('id')
          .eq('user_id', auth.user.id).eq('project_id', projectID).eq('task_id', taskID)
      };
      throw new Error('Unexpected fixture executor table');
    }
  }};
}

function amount(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && /^[0-9]+(?:[.][0-9]+)?$/.test(value)) return Number(value);
  return NaN;
}

// Pure HTTP boundary used directly by the Next POST route. Tests supply
// in-memory dependencies here, never a production credential or database.
export async function runNativeFixture(request, services) {
  const {env, supabaseUrl, requireApiUser, checkBudgetGate, addProjectCost,
    performExecution, writeTimeline, writeToolCall} = services;
  if (env.NODE_ENV !== 'development' || env.CUBIQO_NATIVE_DUO_TEST_ENABLED !== 'true' ||
      env.CUBIQO_NATIVE_DUO_EXEC_TEST_ENABLED !== 'true') return reject('disabled', 404);
  if (!isIsolatedTestDatabase(supabaseUrl, env.CUBIQO_DUO_TEST_SUPABASE_ORIGIN)) {
    return reject('test_database_unconfigured', 503);
  }
  const projectID = env.CUBIQO_DUO_TEST_PROJECT_ID, taskID = env.CUBIQO_DUO_TEST_TASK_ID;
  if (!id.test(projectID) || !id.test(taskID)) return reject('test_scope_unconfigured', 503);
  if (!env.ANTHROPIC_API_KEY?.trim()) return reject('test_executor_unconfigured', 503);
  if (request.method !== 'POST' || !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) {
    return reject('invalid_request', 400);
  }

  let auth;
  try { auth = await requireApiUser(request); } catch { return reject('authentication_unavailable', 503); }
  if (auth?.error) return auth.error;
  if (!auth?.supabase || !auth.user?.id) return reject('unauthorized', 401);
  const body = await request.json().catch(() => null);
  if (!body || Object.keys(body).length !== 2 || body.projectID !== projectID ||
      body.confirm !== 'run-one-internal-fixture') return reject('explicit_confirmation_required', 400);

  const userID = auth.user.id, db = auth.supabase;
  const project = () => db.from('duo_projects').select('*').eq('id',projectID).eq('user_id',userID).maybeSingle();
  const owned = q => q.eq('id',taskID).eq('project_id',projectID).eq('user_id',userID);
  const readTask = () => owned(db.from('duo_tasks').select('*')).maybeSingle();
  const attempt = randomUUID();
  const marker = { native_runtime_fixture:true, native_runtime_attempt:attempt };
  const claimed = q => owned(q).eq('status','running').contains('metadata',marker);
  const head = {count:'exact',head:true};
  let attemptingClaim = false;
  let committed = false;
  let scope;
  try {
    const [p,t,all,...related] = await Promise.all([
      project(), readTask(),
      db.from('duo_tasks').select('id',head).eq('project_id',projectID),
      db.from('duo_task_edges').select('from_task_id',head).eq('to_task_id',taskID),
      db.from('duo_task_edges').select('to_task_id',head).eq('from_task_id',taskID),
      ...['agent_job_queue','duo_approvals','duo_artifacts'].map(table =>
        db.from(table).select('id',head).eq('task_id',taskID))
    ]);
    const target = {userID, projectID, taskID};
    if (p.error || t.error || all.error || all.count !== 1 || related.some(r => r.error || r.count !== 0) ||
        !eligibleFixture({...target,project:p.data,task:t.data}) || !id.test(t.data.trace_id) ||
        !p.data.updated_at || !t.data.updated_at) return reject('fixture_scope_rejected');

    const cost = amount(p.data.api_cost_gbp), limit = amount(p.data.budget_gate_gbp);
    if (!Number.isFinite(limit) || limit < estimate || limit > 0.10 ||
        !Number.isFinite(cost) || cost < 0 || cost + estimate > limit) return reject('test_budget_rejected');
    scope = {projectId:projectID,taskId:taskID,traceId:t.data.trace_id};
    const budget = await checkBudgetGate(auth,{...scope, projectedCostGbp:estimate});
    if (budget?.allowed !== true || budget.current !== cost || budget.limit !== limit) return reject('budget_blocked');
    if (request.signal.aborted) return reject('stopped');

    // The conditional update is the sole admission point. The persistent marker
    // survives any status reset. Only the same attempt may finish this task.
    attemptingClaim = true;
    const claim = await owned(db.from('duo_tasks').update({
      status:'running', updated_at:iso(), metadata:{...t.data.metadata,...marker}
    })).eq('status','ready').eq('updated_at', t.data.updated_at).eq('trace_id',scope.traceId)
      .eq('title',fixtureTitle).eq('description',fixtureDescription).eq('risk_level','low')
      .eq('approval_required',false).is('connector_platform',null)
      .contains('metadata',{native_runtime_fixture:true}).is('metadata->>native_runtime_attempt',null)
      .select('*').maybeSingle();
    if (claim.error) return unknown();
    if (!claim.data) return reject('fixture_already_claimed_or_changed');
    const current = async () => {
      const [owner, row] = await Promise.all([project(), readTask()]);
      const task = row?.data;
      if (row.error || owner.error || task?.status !== 'running' || task.trace_id !== scope.traceId ||
          task.metadata?.native_runtime_attempt !== attempt || task.updated_at !== claim.data.updated_at) {
        throw new Error('Lost fixture claim');
      }
      const metadata = {...task.metadata};
      delete metadata.native_runtime_attempt;
      if (!eligibleFixture({...target,project:owner.data,task:{...task,status:'ready',metadata}}) ||
          amount(owner.data.budget_gate_gbp) !== limit) throw new Error('Changed fixture');
      return owner.data;
    };
    const authorized = await current();
    if (request.signal.aborted || authorized.updated_at !== p.data.updated_at ||
        amount(authorized.api_cost_gbp) !== cost) throw new Error('Admission withdrawn');

    const outcome = await performExecution(fixtureExecutorAuth(auth, projectID, taskID), {
      id:taskID, project_id:projectID, title:fixtureTitle, description:fixtureDescription,
      risk_level:'low', connector_platform:null
    },'api');
    const actual = outcome?.costGbp;
    if (!Number.isFinite(actual) || actual <= 0) throw new Error('Unverified executor usage');
    await addProjectCost(auth,{...scope,amountGbp:actual,reason:'native internal fixture test'});
    const accounted = await current();
    if (!validFixtureOutput(outcome) || cost + actual > limit || !Number.isFinite(amount(accounted.api_cost_gbp)) ||
        Math.abs(amount(accounted.api_cost_gbp) - (cost + actual)) > 1e-8) throw new Error('Execution unverified');

    const saved = await db.from('duo_artifacts').insert({
      user_id:userID, project_id:projectID, task_id:taskID, trace_id:scope.traceId,
      artifact_type:'deliverable', title:'Native synthetic fixture result',
      content:outcome.artifactContent, metadata:{...marker,stage:'execution'}
    }).select('id').single();
    const artifactId = saved.data?.id;
    if (saved.error || !id.test(artifactId)) throw new Error('Artifact write unverified');
    const artifact = await db.from('duo_artifacts').select('id,content').eq('id',artifactId)
      .eq('user_id',userID).eq('project_id',projectID).eq('task_id',taskID)
      .eq('trace_id',scope.traceId).eq('artifact_type','deliverable').contains('metadata',marker).maybeSingle();
    if (artifact.error || artifact.data?.id !== artifactId || artifact.data.content !== outcome.artifactContent) {
      throw new Error('Artifact readback unverified');
    }

    const finished = iso();
    const update = await claimed(db.from('duo_tasks').update({
      status:'completed', completed_at:finished, updated_at:finished, result:'Native synthetic artifact verified',
      evidence:{artifactId,...marker,toolSteps:0}
    })).eq('trace_id',scope.traceId).eq('updated_at',claim.data.updated_at).select('id').maybeSingle();
    if (update.error || update.data?.id !== taskID) throw new Error('Completion write unverified');
    const verified = await readTask();
    if (verified.error || verified.data?.status !== 'completed' || verified.data.evidence?.artifactId !== artifactId ||
        verified.data.evidence?.native_runtime_attempt !== attempt) return unknown();
    committed = true;
    await writeToolCall(auth,{...scope,toolName:'native_internal_fixture',route:'api',status:'completed',
      output:{verified:true,artifactId},apiCostGbp:actual});
    await writeTimeline(auth,{...scope,eventType:'task_completed',message:'Native synthetic fixture artifact verified'});
    return reply({status:'verified',artifactVerified:true});
  } catch {
    if (!attemptingClaim) return reject('fixture_preflight_unavailable',503);
    // A transient transport error can conceal a committed write. Never overwrite
    // a completed task or another worker's claim. No automatic restart or retry.
    if (!committed) {
      try {
        await claimed(db.from('duo_tasks').update({
          status:'failed', last_error:'Native fixture requires manual reconciliation', updated_at:iso()
        }));
      } catch { /* A failed cleanup also yields unknown. */ }
    }
    return unknown();
  }
}
