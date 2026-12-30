import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runNativeApprovedPlan} from '../../../src/lib/duo/native-approved-plan.mjs';
import {createDuoStatusReader} from './duo-status.mjs';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const projectID=id(1),userID=id(2),taskID=id(3),nextID=id(4);
const marker={native_runtime_plan_test:true};
function fixture(){
  const task=(id,dependencies,status)=>({id,user_id:userID,project_id:projectID,trace_id:id,title:'Prepare report',description:'Draft an internal research summary',metadata:{...marker},risk_level:'low',
    approval_required:false,connector_platform:null,dependencies,status,route_preference:['api'],attempts:0});
  const rows={duo_projects:[{id:projectID,user_id:userID,status:'active',metadata:{...marker},updated_at:'2026-01-01',api_cost_gbp:0,budget_gate_gbp:0.15}],
    duo_tasks:[task(taskID,[],'ready'),task(nextID,[taskID],'pending')],duo_task_edges:[{project_id:projectID,from_task_id:taskID,to_task_id:nextID,edge_type:'blocks'}],
    duo_approvals:[],agent_job_queue:[],duo_artifacts:[]};
  let calls=[];
  const db={from(table){
    const filters=[];let patch,cols,head,limit=Infinity;
    function read(){
      const matches=rows[table].filter(x=>filters.every(f=>f(x))).slice(0,limit);
      if(patch)for(const m of matches)Object.assign(m,structuredClone(patch));
      if(head)return{count:matches.length,error:null};
      const result=matches.map(x=>Object.fromEntries(cols.split(',').map(k=>[k,x[k]])));
      return {data:structuredClone(result),error:null};
    }
    return{select(c,opts){cols=c;head=opts?.head;return this},update(p){patch=p;return this},
      eq(k,v){filters.push(x=>x[k]===v);return this},is(k,v){filters.push(x=>(k==='metadata->>native_runtime_plan_run'?(x.metadata.native_runtime_plan_run??null):x[k])===v);return this},
      limit(n){limit=n;return this},maybeSingle(){const r=read();return Promise.resolve({data:r.data?.[0]??null,error:null})},
      then(y,n){return Promise.resolve(read()).then(y,n)}};
  }};
  const services={env:{NODE_ENV:'development',CUBIQO_NATIVE_DUO_TEST_ENABLED:'true',CUBIQO_NATIVE_DUO_PLAN_TEST_ENABLED:'true',CUBIQO_DUO_TEST_PROJECT_ID:projectID,ANTHROPIC_API_KEY:'fake'},
    supabaseUrl:'http://localhost:54321',requireApiUser:async req=>req.headers.get('authorization')==='Bearer test'?{user:{id:userID},supabase:db}:{error:new Response(null,{status:401})},
    executeTask:async(_auth,id)=>{
      calls.push(id);const t=rows.duo_tasks.find(x=>x.id===id);
      const a={id:t.id,task_id:t.id,trace_id:t.trace_id,user_id:userID,project_id:projectID,artifact_type:'deliverable',content:'Verified fixture result',metadata:{route:'api'}};
      rows.duo_artifacts.push(a);t.status='completed';t.evidence={artifactId:a.id,costGbp:.02};t.attempts=1;rows.duo_projects[0].api_cost_gbp+=.02;
      if(id===taskID)rows.duo_tasks[1].status='ready';
      return {status:'completed',taskId:id};
    }};
  return {rows,calls,services,post:(body={projectID,confirm:'run-approved-test-plan'},token='test',signal)=>runNativeApprovedPlan(new Request('http://localhost/api/duo/runtime-plan',
    {method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body),signal}),services)};
}
test('approved internal dependency graph autonomously executes and verifies each artifact once',async()=>{
  const h=fixture(),response=await h.post();assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{status:'verified',artifactVerified:true,completed:2});
  assert.deepEqual(h.calls,[taskID,nextID]);
  assert.equal(h.rows.duo_projects[0].api_cost_gbp,.04);
  assert.equal((await h.post()).status,409);assert.equal(h.calls.length,2);
});
test('refuses unapproved, external, invalid graph, exhausted budget, concurrent worker, or missing key',async()=>{
  for(const change of [
    h=>h.rows.duo_projects[0].status='planning',h=>h.rows.duo_tasks[0].connector_platform='gmail',
    h=>h.rows.duo_tasks[0].title='Send email',h=>h.rows.duo_tasks[0].approval_required=true,
    h=>h.rows.duo_tasks[0].risk_level='high',h=>h.rows.duo_tasks[1].dependencies=[],
    h=>h.rows.duo_projects[0].api_cost_gbp=.12,h=>h.rows.agent_job_queue.push({id:id(9),project_id:projectID,status:'running',state:'running'}),
    h=>delete h.services.env.ANTHROPIC_API_KEY,h=>h.services.supabaseUrl='https://remote.example.com',
    h=>h.services.env.NODE_ENV='production'
  ]){const h=fixture();change(h);assert.notEqual((await h.post()).status,200);assert.equal(h.calls.length,0);}
  const h=fixture();assert.equal((await h.post(undefined,'wrong')).status,401);
  assert.equal((await h.post({projectID,confirm:'other'})).status,400);assert.equal(h.calls.length,0);
});
test('unknown worker result halts without retries or additional task dispatch',async()=>{
 const h=fixture();h.services.executeTask=async(_auth,id)=>{h.calls.push(id);return {status:'waiting_approval',taskId:id}};
 assert.equal((await h.post()).status,502);assert.equal((await h.post()).status,409);assert.deepEqual(h.calls,[taskID]);
});
test('missing artifact and stop are never reported as verified',async()=>{
 const h=fixture();const original=h.services.executeTask;h.services.executeTask=async(...args)=>{const out=await original(...args);h.rows.duo_artifacts.length=0;return out;};
 assert.equal((await h.post()).status,502);assert.deepEqual(h.calls,[taskID]);
 const stopped=fixture();assert.equal((await stopped.post(undefined,'test',AbortSignal.abort())).status,409);assert.equal(stopped.calls.length,0);
});
test('local adapter calls only fixed plan endpoint and returns bounded verified count',async()=>{
 const reader=createDuoStatusReader({projectID,accessToken:'test',planEnabled:true,fetchImpl:async(url,options)=>{
  assert.equal(url,'http://127.0.0.1:3000/api/duo/runtime-plan');assert.deepEqual(JSON.parse(options.body),{confirm:'run-approved-test-plan',projectID});
  return Response.json({status:'verified',artifactVerified:true,completed:2});}});
 assert.equal(reader.planEnabled,true);assert.deepEqual(await reader.execute(),{status:'verified',artifactVerified:true,completed:2});
});
