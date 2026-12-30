import test from 'node:test';
import assert from 'node:assert/strict';
import { runNativeFixture } from '../../../src/lib/duo/native-fixture-execution.mjs';
import {
  fixtureTitle, fixtureDescription, fixtureProjectTitle, fixtureProjectGoal,
  isIsolatedTestDatabase, validFixtureOutput
} from '../../../src/lib/duo/native-fixture-policy.mjs';

const projectID = '00000000-0000-4100-8100-000000000001';
const taskID = '00000000-0000-4100-8100-000000000002';
const artifactID = '00000000-0000-4100-8100-000000000003';
const trace = '00000000-0000-4100-8100-000000000004';
const valid = {confirm:'run-one-internal-fixture', projectID};
const output = {
  artifactContent:'Cubiqo fixture one.\nCubiqo fixture two.',artifactType:'deliverable',
  evidence:{route:'api'},toolSteps:0,costGbp:0.001
};

// Exercise the same request handler used by Next, with a mutable query double.
// Every condition in an update is applied when the update runs. A pair of
// concurrent callers must compete for one persistent claim.
function harness() {
  const flag = {native_runtime_fixture:true};
  const project = {
    id:projectID,user_id:'u',title:fixtureProjectTitle,goal:fixtureProjectGoal,
    status:'working',metadata:{...flag},api_cost_gbp:0,budget_gate_gbp:0.10,updated_at:'start'
  };
  const task = {
    id:taskID,project_id:projectID,trace_id:trace,user_id:'u',title:fixtureTitle,
    description:fixtureDescription,status:'ready',risk_level:'low',approval_required:false,
    connector_platform:null,metadata:{...flag},updated_at:'start',dependencies:[]
  };
  const tables = {
    duo_projects:[project],duo_tasks:[task],duo_task_edges:[],duo_artifacts:[],
    agent_job_queue:[],duo_approvals:[]
  };
  const state = {tables,project,task,calls:0,charges:0,authCalls:0,audit:[]};
  const db = {from(name) {
    const predicates = [];
    let op, patch, columns, opts;
    const matches = row => predicates.every(fn=>fn(row));
    const query = {
      select(fields,options){columns=fields;opts=options;return query;},
      eq(k,v){predicates.push(row=>row[k]===v);return query;},
      is(k,v){predicates.push(row=>k.includes('->>') ? (row.metadata?.[k.split('->>')[1]]??null)===v : row[k]===v);return query;},
      contains(k,v){predicates.push(row=>Object.entries(v).every(([key,val])=>row[k]?.[key]===val));return query;},
      update(values){op='update';patch=values;return query;},
      insert(values){op='insert';patch=values;return query;},
      order(){return query;},limit(){return query;},
      then(resolve,reject){return execute(false).then(resolve,reject);},
      single(){return execute(true);},maybeSingle(){return execute(true);}
    };
    async function execute(one) {
      if (state.before) state.before({name,op,patch,columns});
      let rows=tables[name].filter(matches);
      if(op==='update') rows.forEach(row=>Object.assign(row,patch));
      if(op==='insert') {
        const row={...patch,id:artifactID};
        tables[name].push(row);
        rows=[row];
      }
      if(state.after) state.after({name,op,patch,columns});
      if(opts?.head) return {error:null,count:rows.length};
      if(one && rows.length>1)return {error:'multiple'};
      const data=rows.map(row=>structuredClone(!columns||columns==='*'?row:
        Object.fromEntries(columns.split(',').map(k=>[k,row[k]]))));
      return {data:one?data[0]??null:data,error:null};
    }
    return query;
  }};
  const services = {
    env:{NODE_ENV:'development',CUBIQO_NATIVE_DUO_TEST_ENABLED:'true',CUBIQO_NATIVE_DUO_EXEC_TEST_ENABLED:'true',
      CUBIQO_DUO_TEST_PROJECT_ID:projectID,CUBIQO_DUO_TEST_TASK_ID:taskID,ANTHROPIC_API_KEY:'synthetic'},
    supabaseUrl:'http://127.0.0.1:54321',
    requireApiUser:async()=>{state.authCalls++;return {user:{id:'u'},supabase:db};},
    checkBudgetGate:async()=>({allowed:true,current:0,limit:0.10}),
    performExecution:async(auth,request,route)=>{
      state.calls++;assert.equal(route,'api');assert.equal(request.connector_platform,null);
      assert.equal(request.id,taskID);assert.equal(request.project_id,projectID);assert.equal(request.description,fixtureDescription);
      assert.throws(()=>auth.supabase.from('user_connectors'));
      const p=await auth.supabase.from('duo_projects').select('*').eq('id',projectID).maybeSingle();
      assert.deepEqual(p.data,{title:fixtureProjectTitle,goal:fixtureProjectGoal});
      return output;
    },
    addProjectCost:async(_,args)=>{state.charges++;project.api_cost_gbp+=args.amountGbp;},
    writeTimeline:async()=>{state.audit.push('timeline');},
    writeToolCall:async()=>{state.audit.push('tool');}
  };
  const run=(body=valid,signal)=>runNativeFixture(new Request('http://127.0.0.1:3000/api/duo/runtime-execute',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal
  }),services);
  return Object.assign(state,{services,run});
}

test('development and explicit database scope gates run before authentication or provider access',async()=>{
  for(const url of ['http://localhost:54321','http://127.0.0.1:54321','http://[::1]:54321']) assert(isIsolatedTestDatabase(url));
  assert(isIsolatedTestDatabase('https://test.invalid/','https://test.invalid'));
  for(const [url,pin] of [[null],['https://test.invalid'],['https://other.invalid','https://test.invalid'],
      ['http://a.invalid','http://a.invalid'],['https://x@y.invalid','https://y.invalid'],['https://y.invalid/path','https://y.invalid']]) {
    assert(!isIsolatedTestDatabase(url,pin));
  }
  for(const mutate of [h=>h.services.env.NODE_ENV='production',h=>h.services.env.CUBIQO_NATIVE_DUO_EXEC_TEST_ENABLED='false',
      h=>h.services.env.ANTHROPIC_API_KEY='',h=>h.services.supabaseUrl='https://unexpected.invalid']) {
    const h=harness();mutate(h);assert(!(await h.run()).ok);assert.equal(h.authCalls,0);assert.equal(h.calls,0);
  }
});

test('unauthorized, mismatched project, arbitrary text, cancelled and foreign tasks never execute',async()=>{
  const denied=harness();denied.services.requireApiUser=async()=>({error:new Response(null,{status:401})});
  assert.equal((await denied.run()).status,401);
  const h=harness();
  for(const data of [{confirm:valid.confirm},{...valid,projectID:taskID},{...valid,command:'other'},{...valid,confirm:false}]) {
    assert.equal((await h.run(data)).status,400);
  }
  assert.equal((await h.run(valid,AbortSignal.abort())).status,409);
  h.task.user_id='other';assert.equal((await h.run()).status,409);assert.equal(h.calls,0);assert.equal(h.task.status,'ready');
});

test('scope and budget changes before claim fail closed',async()=>{
  for (const mutate of [h=>h.task.dependencies=['missing'],h=>h.tables.duo_task_edges.push({to_task_id:taskID}),
    h=>h.tables.agent_job_queue.push({task_id:taskID}),h=>h.tables.duo_approvals.push({task_id:taskID}),
    h=>h.tables.duo_artifacts.push({task_id:taskID}),h=>h.task.metadata.native_runtime_attempt='consumed',
    h=>h.project.api_cost_gbp=null,h=>h.project.budget_gate_gbp=0.03,
    h=>h.services.checkBudgetGate=async()=>({allowed:true,current:0,limit:5}),
    h=>h.services.checkBudgetGate=async()=>{h.task.updated_at='changed';return {allowed:true,current:0,limit:0.10};}]) {
    const h=harness();mutate(h);assert.equal((await h.run()).status,409);assert.equal(h.calls,0);assert.equal(h.task.status,'ready');
  }
});

test('two parallel requests produce only one executor call, ledger update, verified artifact and completion',async()=>{
  const h=harness();const responses=await Promise.all([h.run(),h.run()]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  assert.deepEqual(await responses.find(r=>r.ok).json(),{status:'verified',artifactVerified:true});
  assert.equal(h.calls,1);assert.equal(h.charges,1);assert.deepEqual(h.audit,['tool','timeline']);
  assert.equal(h.tables.duo_artifacts.length,1);assert.equal(h.task.status,'completed');assert.equal(h.task.evidence.artifactId,artifactID);
  assert.equal((await h.run()).status,409);assert.equal(h.calls,1);
});

test('post-claim scope loss and declined accounting or mismatched readback never return a false success',async()=>{
  assert(!validFixtureOutput({...output,artifactContent:'Cubiqo fixture one.\n\nCubiqo fixture two.'}));
  for (const mutate of [
    h=>h.after=q=>{if(q.patch?.status==='running')h.project.status='paused';},
    h=>h.services.performExecution=async()=>({...output,evidence:{route:'api',finalizedFromDraft:true}}),
    h=>h.services.addProjectCost=async()=>{},
    h=>h.after=q=>{if(q.op==='insert')h.tables.duo_artifacts[0].content='mismatch';},
    h=>h.after=q=>{if(q.patch?.status==='completed')h.task.evidence={};},
    h=>h.services.performExecution=async()=>{h.task.metadata.native_runtime_attempt='other';throw Error('private provider message');},
    h=>h.services.writeTimeline=async()=>{throw Error('private audit message');}
  ]) {
    const h=harness();mutate(h);const response=await h.run();
    assert.equal(response.status,502);assert.deepEqual(await response.json(),{status:'unknown',artifactVerified:false});
    if(h.task.metadata.native_runtime_attempt==='other')assert.equal(h.task.status,'running');
    if(h.audit.length)assert.equal(h.task.status,'completed');
    assert((await h.run()).status===409);
  }
});

test('ambiguous committed update survives transport error and manual status reset cannot replay',async()=>{
  const h=harness();h.after=q=>{if(q.patch?.status==='completed')throw Error('timeout');};
  assert.equal((await h.run()).status,502);assert.equal(h.task.status,'completed');assert.equal(h.calls,1);
  h.task.status='ready';h.tables.duo_artifacts.length=0;
  assert.equal((await h.run()).status,409);assert.equal(h.calls,1);
});
