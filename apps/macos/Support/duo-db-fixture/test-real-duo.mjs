// CI-only real HTTP/Auth/PostgREST test. Never accepts a remote URL.
import assert from 'node:assert/strict';
import { readFile, mkdtemp, readdir, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProbe } from '../../provider-probe/server.mjs';
import { createResearchBroker } from '../../provider-probe/research-task.mjs';
import { createDuoResearchPublisher } from '../../provider-probe/duo-research.mjs';
import { runResearch } from '../../provider-probe/research.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';

const require = createRequire(import.meta.url);
const statusPath = process.argv[2];
if (process.env.CI !== 'true' || !statusPath || process.argv.length !== 3)
  throw Error('Only run with an independently created disposable local CI stack.');
const config = JSON.parse(await readFile(statusPath,'utf8'));
const url = config.API_URL ?? config.api?.url;
const anon = config.ANON_KEY ?? config.auth?.anon_key;
const service = config.SERVICE_ROLE_KEY ?? config.auth?.service_role_key;
assert.ok(typeof url === 'string' && typeof anon === 'string' && typeof service === 'string' && anon !== service,
  'Disposable stack omitted local auth configuration');
const target = new URL(url);
assert.ok(target.protocol === 'http:' && ['127.0.0.1','localhost'].includes(target.hostname) &&
  target.port === '54321' && target.pathname === '/' && !target.username && !target.password &&
  !target.search && !target.hash, 'Remote database refused');
const authOptions = {persistSession:false,autoRefreshToken:false,detectSessionInUrl:false};
const admin = createClient(url,service,{auth:authOptions});
const project = randomUUID(), task = randomUUID(), trace = randomUUID();
const metadata = {native_runtime_research:true};
function result(r,label) {
  if (r.error) throw Error(label + ' failed (' + (r.error.code || r.error.status || 'unknown') + ')');
  return r.data;
}
async function user() {
  const email = 'runtime-ci-' + randomUUID() + '@example.com';
  const password = randomBytes(24).toString('hex');
  const {user} = result(await admin.auth.admin.createUser({email,password,email_confirm:true}),'Create test user');
  const client = createClient(url,anon,{auth:authOptions});
  const {session} = result(await client.auth.signInWithPassword({email,password}),'Authenticate test user');
  assert.equal(session.user.id,user.id);
  return {id:user.id,token:session.access_token,client};
}
const owner = await user(), other = await user();
result(await admin.from('duo_projects').insert({id:project,user_id:owner.id,title:'CUBIQO LOCAL RESEARCH',
  status:'working',metadata}),'Seed project');
const baseTask = {id:task,project_id:project,user_id:owner.id,trace_id:trace,title:'IMPORT RESEARCH REPORT',
  status:'ready',risk_level:'low',approval_required:false,metadata};
result(await admin.from('duo_tasks').insert(baseTask),'Seed task');

const port = '17364';
const app = spawn(process.execPath,[require.resolve('next/dist/bin/next'),'dev','-H','127.0.0.1','-p',port],{
  // Whitelist only required settings. Do not inherit deployment credentials.
  env:{PATH:process.env.PATH,HOME:process.env.HOME,CI:'true',NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',
    NEXT_PUBLIC_SUPABASE_URL:url,NEXT_PUBLIC_SUPABASE_ANON_KEY:anon,SUPABASE_SERVICE_ROLE_KEY:service,
    CUBIQO_NATIVE_DUO_TEST_ENABLED:'true',CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED:'true',
    CUBIQO_DUO_TEST_PROJECT_ID:project,CUBIQO_DUO_TEST_TASK_ID:task},
  stdio:['ignore','ignore','ignore']
});
const ended=once(app,'exit');
const base='http://127.0.0.1:'+port+'/api/duo/';
const markdown=topic=>'# Research report\n\n'+topic+' [1](<https://example.org/a>) and [2](<https://example.org/b>).\n\n## Sources\n\n- [1](<https://example.org/a>) Alpha\n- [2](<https://example.org/b>) Beta\n';
const payload=content=>({confirm:'publish-verified-research',projectID:project,taskID:task,markdown:content,
  sha256:createHash('sha256').update(content).digest('hex')});
const a=payload(markdown('Synthetic report A')),b=payload(markdown('Synthetic report B'));
async function post(body, token) {
  return fetch(base+'runtime-research',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
}
async function assertEmpty() {
  const rows=result(await admin.from('duo_artifacts').select('id').eq('project_id',project),'Check no artifacts');
  assert.equal(rows.length,0);
}
try {
  let ready=false;
  for(let n=0;n<90;n++){
    if(app.exitCode!==null)throw Error('Next dev exited before readiness');
    try{
      const response=await fetch(base+'runtime-status?project_id='+project,{headers:{Authorization:'Bearer '+owner.token},
        redirect:'error',signal:AbortSignal.timeout(10000)});
      if(response.status===200){
        const counts=await response.json();
        assert.equal(counts.source,'duo');assert.equal(counts.total,1);ready=true;break;
      }
    }catch{}
    await sleep(500);
  }
  assert.ok(ready,'Local Next/Supabase status route never became ready');
  console.log('PASS: Next API + real Supabase Auth and PostgREST status');
  assert.equal((await post(a)).status,401);
  assert.equal((await post(a,other.token)).status,409);
  assert.equal((await post({...a,taskID:randomUUID()},owner.token)).status,400);
  assert.equal((await post({...a,sha256:'0'.repeat(64)},owner.token)).status,400);
  await assertEmpty();
  console.log('PASS: real unauthenticated, cross-user, wrong-scope and digest denials');
  result(await admin.from('agent_job_queue').insert({task_id:task}),'Add fixture queue row');
  assert.equal((await post(a,owner.token)).status,409);
  await assertEmpty();
  result(await admin.from('agent_job_queue').delete().eq('task_id',task),'Remove fixture queue row');
  console.log('PASS: actual queue presence prevents publication');
  const choices=[a,b];
  const race=await Promise.all(choices.map(x=>post(x,owner.token)));
  const statuses=race.map(x=>x.status);
  assert.deepEqual([...statuses].sort(),[200,409]);
  const winner=choices[statuses.indexOf(200)];
  const receipt=await race[statuses.indexOf(200)].json();
  assert.deepEqual(receipt,{status:'verified',artifactVerified:true,sha256:winner.sha256});
  assert.equal((await post(winner,owner.token)).status,200);
  assert.equal((await post(choices[statuses.indexOf(409)],owner.token)).status,409);
  const rows=result(await admin.from('duo_artifacts').select('*').eq('project_id',project),'Read artifact from DB');
  assert.equal(rows.length,1);assert.equal(rows[0].id,task);
  assert.equal(rows[0].content,winner.markdown);assert.equal(rows[0].metadata.sha256,winner.sha256);
  assert.equal(rows[0].user_id,owner.id);assert.equal(rows[0].trace_id,trace);
  const savedTask=result(await admin.from('duo_tasks').select('status').eq('id',task).single(),'Read task');
  const savedProject=result(await admin.from('duo_projects').select('api_cost_gbp').eq('id',project).single(),'Read project');
  assert.equal(savedTask.status,'ready');assert.equal(Number(savedProject.api_cost_gbp),0);
  console.log('PASS: real database competing reports, one immutable row, exact receipt, idempotent replay and no task/cost mutation');
  const clientRead=await owner.client.from('duo_artifacts').select('id').eq('project_id',project);
  assert.ok(clientRead.error || clientRead.data.length===0,'Direct client can see test artifact');
  console.log('PASS: fixture blocks direct client artifact access');
} finally {
  if(app.exitCode===null)app.kill('SIGTERM');
  const timer=setTimeout(()=>app.kill('SIGKILL'),5000);
  await ended;clearTimeout(timer);
}

// A second fresh project/task and Next server exercise the entire broker path
// through real Duo SQL, including actual verified Markdown and automatic Word.
// Both OpenAI endpoints are intentionally simulated; no provider key or spend.
const pipelineProject=randomUUID(), pipelineTask=randomUUID(), pipelineTrace=randomUUID();
result(await admin.from('duo_projects').insert({id:pipelineProject,user_id:owner.id,title:'CUBIQO LOCAL RESEARCH',
  status:'working',metadata}),'Seed pipeline project');
result(await admin.from('duo_tasks').insert({...baseTask,id:pipelineTask,project_id:pipelineProject,trace_id:pipelineTrace}),'Seed pipeline task');
const pipelineBase='http://127.0.0.1:3000/api/duo/';
const pipelineApp=spawn(process.execPath,[require.resolve('next/dist/bin/next'),'dev','-H','127.0.0.1','-p','3000'],{
  env:{PATH:process.env.PATH,HOME:process.env.HOME,CI:'true',NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',
    NEXT_PUBLIC_SUPABASE_URL:url,NEXT_PUBLIC_SUPABASE_ANON_KEY:anon,SUPABASE_SERVICE_ROLE_KEY:service,
    CUBIQO_NATIVE_DUO_TEST_ENABLED:'true',CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED:'true',CUBIQO_NATIVE_DUO_RESEARCH_LIFECYCLE_TEST_ENABLED:'true',
    CUBIQO_DUO_TEST_PROJECT_ID:pipelineProject,CUBIQO_DUO_TEST_TASK_ID:pipelineTask},
  stdio:['ignore','ignore','ignore']
});
const pipelineEnd=once(pipelineApp,'exit');
const runDirectory=await mkdtemp(join(tmpdir(),'cubiqo-real-db-pipeline-'));
let manager, probe;
try {
  let ready=false;
  for(let n=0;n<90;n++){
    if(pipelineApp.exitCode!==null)throw Error('Pipeline Next dev exited');
    try {
      const response=await fetch(pipelineBase+'runtime-status?project_id='+pipelineProject,{headers:{Authorization:'Bearer '+owner.token},
        redirect:'error',signal:AbortSignal.timeout(10000)});
      if(response.status===200) {assert.equal((await response.json()).total,1);ready=true;break;}
    } catch {}
    await sleep(500);
  }
  assert.ok(ready,'Pipeline Next server not ready');
  const sources=['https://example.org/a','https://example.org/b'];
  const markers=sources.map(u=>'([Reference]('+u+'))');
  const text='Synthetic evidence A. '+markers[0]+'\n\nSynthetic evidence B. '+markers[1];
  const response={status:'completed',output:[
    {type:'web_search_call',status:'completed',action:{type:'search',sources:sources.map(url=>({type:'url',url}))}},
    {type:'message',status:'completed',role:'assistant',content:[{type:'output_text',text,
      annotations:sources.map((url,i)=>({type:'url_citation',url,title:'Example '+i,start_index:text.indexOf(markers[i]),
        end_index:text.indexOf(markers[i])+markers[i].length}))}]}]};
  let runCalls=0;
  manager=await createResearchBroker({runDirectory,autoWord:true,worker:args=>runResearch(args,{
    env:{CUBIQO_RESEARCH_TEST_KEY:'synthetic'},fetchImpl:async (endpoint,options)=>{
      assert.equal(endpoint,'https://api.openai.com/v1/responses');
      assert.equal(JSON.parse(options.body).input,'Public research topic');
      runCalls++;
      const admitted=result(await admin.from('duo_tasks').select('status,metadata').eq('id',pipelineTask).single(),'Check admission before provider');
      assert.equal(admitted.status,'running');assert.ok(admitted.metadata.native_research_lifecycle.run);
      await sleep(75);return Response.json(response);
    }
  })});
  const publisher=createDuoResearchPublisher({env:{NODE_ENV:'development',CUBIQO_LIVE_RESEARCH_ENABLED:'true',
    CUBIQO_NATIVE_DUO_TEST_ENABLED:'true',CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED:'true',CUBIQO_NATIVE_DUO_RESEARCH_LIFECYCLE_TEST_ENABLED:'true',
    CUBIQO_DUO_TEST_PROJECT_ID:pipelineProject,CUBIQO_DUO_TEST_TASK_ID:pipelineTask,
    CUBIQO_DUO_TEST_ACCESS_TOKEN:owner.token}});
  const offer='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
  const probePort=18798;
  probe=createProbe({key:'synthetic',port:probePort,research:manager,publishResearch:publisher,
    fetchImpl:async(endpoint,options)=>{
      assert.equal(endpoint,'https://api.openai.com/v1/live/sessions');
      assert.equal(JSON.parse(options.body).session.delegation.type,'client');
      return Response.json({transport:{sdp:offer}},{status:201});
    }});
  probe.listen(probePort,'127.0.0.1');await once(probe,'listening');
  const origin='http://127.0.0.1:'+probePort;
  const nonce=(await(await fetch(origin)).text()).match(/name="probe-nonce" content="([^"]+)"/)[1];
  let sessionToken='';
  const request=(route,body={})=>fetch(origin+route,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{Origin:origin,'Content-Type':'application/json','X-Probe-Nonce':nonce,'X-Probe-Session':sessionToken},
    body:JSON.stringify(body)});
  const wrongRun=randomUUID();
  const lifecycleCall=(body,token)=>fetch(pipelineBase+'runtime-research',{method:'POST',headers:{
    Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({projectID:pipelineProject,taskID:pipelineTask,...body})});
  assert.equal((await lifecycleCall({action:'admit',runID:wrongRun,confirm:'start-local-research'},other.token)).status,409);
  const connected=await request('/session',{sdp:offer});
  assert.equal(connected.status,200);sessionToken=(await connected.json()).sessionToken;
  assert.equal((await request('/research/start',{query:'Public research topic',delegationId:'voice-ci-test'})).status,200);
  assert.equal((await request('/research/start',{query:'Public research topic',delegationId:'voice-ci-test'})).status,409);
  let complete;
  for(let n=0;n<100;n++){
    const status=await request('/research/status');assert.equal(status.status,200);complete=await status.json();
    if(complete.status!=='running')break;await sleep(50);
  }
  assert.equal(complete.status,'completed');assert.equal(complete.artifactVerified,true);
  assert.equal(complete.wordVerified,true);assert.ok(complete.wordBytes>0);assert.equal(runCalls,1);
  const files=await readdir(runDirectory);
  const docs=files.filter(n=>n.endsWith('.docx'));assert.equal(docs.length,1);
  const copy=await readFile(join(runDirectory,docs[0]));assert.equal(copy.length,complete.wordBytes);
  assert.equal(copy.subarray(0,4).toString('hex'),'504b0304');
  assert.equal((await stat(join(runDirectory,docs[0]))).mode&0o777,0o600);
  const admitted=result(await admin.from('duo_tasks').select('status,metadata').eq('id',pipelineTask).single(),'Read running task');
  assert.equal(admitted.status,'running');
  assert.equal((await lifecycleCall({action:'admit',runID:wrongRun,confirm:'start-local-research'},owner.token)).status,409);
  assert.equal((await lifecycleCall({action:'abandon',runID:wrongRun,confirm:'stop-local-research'},owner.token)).status,409);
  const preview=await(await request('/research/artifact')).json();
  assert.equal((await request('/research/publish',{ticket:'0'.repeat(48),confirm:'publish-verified-research'})).status,400);
  const publication=await request('/research/publish',{ticket:preview.publicationTicket,confirm:'publish-verified-research'});
  assert.equal(publication.status,200);assert.deepEqual(await publication.json(),{status:'verified',artifactVerified:true});
  const rows=result(await admin.from('duo_artifacts').select('*').eq('project_id',pipelineProject),'Read actual pipeline artifact');
  assert.equal(rows.length,1);assert.equal(rows[0].id,pipelineTask);assert.equal(rows[0].content,preview.markdown);
  assert.equal(rows[0].metadata.sha256,createHash('sha256').update(preview.markdown).digest('hex'));
  assert.equal(rows[0].metadata.run,admitted.metadata.native_research_lifecycle.run);
  const settled=result(await admin.from('duo_tasks').select('status').eq('id',pipelineTask).single(),'Read completed task');
  assert.equal(settled.status,'completed');
  const replay=await lifecycleCall({action:'complete',runID:rows[0].metadata.run,confirm:'publish-verified-research',
    markdown:preview.markdown,sha256:rows[0].metadata.sha256},owner.token);
  assert.equal(replay.status,200);
  assert.equal((await lifecycleCall({action:'abandon',runID:rows[0].metadata.run,confirm:'stop-local-research'},owner.token)).status,200);
  assert.equal((await request('/research/publish',{ticket:preview.publicationTicket,confirm:'publish-verified-research'})).status,409);
  assert.equal((await request('/stop')).status,200);
  assert.equal((await request('/research/status')).status,409);
  console.log('PASS: simulated Live delegation + research adapter, automatic private Word, actual broker publication to real authenticated Next/Supabase, atomic running-to-completed task and artifact, independent readback and duplicate/STOP fences');
} finally {
  if(probe){probe.closeAllConnections();await new Promise(resolve=>probe.close(resolve));}
  if(manager)await manager.close();
  await rm(runDirectory,{recursive:true,force:true});
  if(pipelineApp.exitCode===null)pipelineApp.kill('SIGTERM');
  const timer=setTimeout(()=>pipelineApp.kill('SIGKILL'),5000);
  await pipelineEnd;clearTimeout(timer);
}

const abandonedProject=randomUUID(), abandonedTask=randomUUID(), abandonedRun=randomUUID();
result(await admin.from('duo_projects').insert({id:abandonedProject,user_id:owner.id,title:'CUBIQO LOCAL RESEARCH',
  status:'working',metadata}),'Seed abandoned project');
result(await admin.from('duo_tasks').insert({...baseTask,id:abandonedTask,project_id:abandonedProject,trace_id:randomUUID()}),'Seed abandoned task');
const rpcArgs={p_user:owner.id,p_project:abandonedProject,p_task:abandonedTask,p_run:abandonedRun,
  p_action:'admit',p_markdown:null,p_sha:null,p_count:null};
assert.ok((await owner.client.rpc('native_research_lifecycle',rpcArgs)).error,'Remote authenticated user must not call privileged RPC directly');
assert.equal(result(await admin.rpc('native_research_lifecycle',rpcArgs),'Admit abandoned task').status,'running');
assert.equal(result(await admin.rpc('native_research_lifecycle',{...rpcArgs,p_action:'abandon'}),'Abandon task').status,'failed');
assert.equal(result(await admin.rpc('native_research_lifecycle',{...rpcArgs,p_action:'complete',
  p_markdown:a.markdown,p_sha:a.sha256,p_count:2}),'Deny late completion').status,'rejected');
assert.equal(result(await admin.from('duo_artifacts').select('id').eq('task_id',abandonedTask),'Inspect abandoned artifacts').length,0);
console.log('PASS: service-only lifecycle RPC; failed task cannot publish late');

// Real database readback and claim with a simulated existing worker. The
// actual worker/model path still requires credentials and full app schema.
const {runNativeApprovedPlan}=await import('../../../../src/lib/duo/native-approved-plan.mjs');
const planID=randomUUID(), firstID=randomUUID(), secondID=randomUUID();
const planMarker={native_runtime_plan_test:true};
result(await admin.from('duo_projects').insert({id:planID,user_id:owner.id,title:'Approved internal plan fixture',
  status:'active',metadata:planMarker,budget_gate_gbp:.15}),'Seed approved plan');
const planTask=(id,deps,status)=>({id,project_id:planID,user_id:owner.id,trace_id:randomUUID(),title:'Prepare internal note',
  description:'Draft an internal analysis',status,risk_level:'low',metadata:planMarker,approval_required:false,dependencies:deps,route_preference:['api']});
result(await admin.from('duo_tasks').insert([planTask(firstID,[],'ready'),planTask(secondID,[firstID],'pending')]),'Seed plan tasks');
result(await admin.from('duo_task_edges').insert({project_id:planID,from_task_id:firstID,to_task_id:secondID,edge_type:'blocks'}),'Seed plan dependency');
const calls=[];
const planServices={env:{NODE_ENV:'development',CUBIQO_NATIVE_DUO_TEST_ENABLED:'true',CUBIQO_NATIVE_DUO_PLAN_TEST_ENABLED:'true',
  CUBIQO_DUO_TEST_PROJECT_ID:planID,ANTHROPIC_API_KEY:'synthetic'},supabaseUrl:url,
  requireApiUser:async request=>{
    const token=request.headers.get('authorization')?.replace(/^Bearer /,'');
    const user=await admin.auth.getUser(token);
    return user.error||!user.data.user?{error:new Response(null,{status:401})}:{user:user.data.user,supabase:admin};
  },
  executeTask:async(_auth,id)=>{
    calls.push(id);
    const t=result(await admin.from('duo_tasks').select('trace_id').eq('id',id).single(),'Read plan task');
    const artifactID=randomUUID();
    result(await admin.from('duo_artifacts').insert({id:artifactID,user_id:owner.id,project_id:planID,task_id:id,trace_id:t.trace_id,
      artifact_type:'deliverable',title:'Fixture note',content:'Synthetic verified output',metadata:{route:'api'}}),'Write plan artifact');
    result(await admin.from('duo_tasks').update({status:'completed',attempts:1,evidence:{artifactId:artifactID,costGbp:.02}}).eq('id',id),'Complete fixture plan task');
    result(await admin.from('duo_projects').update({api_cost_gbp:calls.length*.02}).eq('id',planID),'Record fixture plan cost');
    if(id===firstID)result(await admin.from('duo_tasks').update({status:'ready'}).eq('id',secondID),'Unblock fixture task');
    return {status:'completed',taskId:id};
  }};
const planPost=(token=owner.token)=>runNativeApprovedPlan(new Request('http://127.0.0.1/api/duo/runtime-plan',{method:'POST',
  headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({projectID:planID,confirm:'run-approved-test-plan'})}),planServices);
assert.equal((await planPost(other.token)).status,503); // owner row is absent, fails closed before dispatch
const planResponse=await planPost();assert.equal(planResponse.status,200);
assert.deepEqual(await planResponse.json(),{status:'verified',artifactVerified:true,completed:2});
assert.deepEqual(calls,[firstID,secondID]);
assert.equal((await planPost()).status,409);
const planArtifacts=result(await admin.from('duo_artifacts').select('id').eq('project_id',planID),'Read plan artifacts');
assert.equal(planArtifacts.length,2);
console.log('PASS: approved plan coordinator real database claim, dependency order, exact artifacts and cost readback; worker simulated');
