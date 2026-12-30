// CI-only real HTTP/Auth/PostgREST test. Never accepts a remote URL.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
