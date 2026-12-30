import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {publishNativeResearch} from '../../../src/lib/duo/native-research-publication.mjs';
import {runResearch} from './research.mjs';
import {createDuoResearchPublisher} from './duo-research.mjs';

const projectID = '00000000-0000-4100-8100-000000000001';
const taskID = '00000000-0000-4100-8100-000000000002';
const trace = '00000000-0000-4100-8100-000000000003';
const urls = ['https://example.org/one','https://docs.example.org/two'];
const document = '# Local test\n\nFinding A. [1](<' + urls[0] + '>)\n\nFinding B. [2](<' + urls[1] +
  '>)\n\n## Sources\n\n- [1](<' + urls[0] + '>) First\n- [2](<' + urls[1] + '>) Second\n';
const payload = (markdown = document) => ({
  projectID,taskID,confirm:'publish-verified-research',markdown,
  sha256:createHash('sha256').update(markdown).digest('hex')
});

// Deliberately support no updates, remote provider, queue or accounting methods.
// A unique artifact primary key is the only write primitive.
function fixture() {
  const marked = () => ({native_runtime_research:true});
  const project = {id:projectID,title:'CUBIQO LOCAL RESEARCH',user_id:'user',status:'working',metadata:marked()};
  const task = {id:taskID,user_id:'user',title:'IMPORT RESEARCH REPORT',project_id:projectID,trace_id:trace,
    status:'ready',metadata:marked(),risk_level:'low',approval_required:false,dependencies:[],connector_platform:null};
  const rows = {duo_projects:[project],duo_tasks:[task],duo_task_edges:[],agent_job_queue:[],duo_approvals:[],duo_artifacts:[]};
  const state = {rows,project,task,authCalls:0,reads:0,inserts:0};
  const db = {from(table) {
    const filters = {};
    let head,columns;
    const read = async () => {
      state.reads++;
      if (state.readError === table) return {error:{message:'redacted'}};
      const matches = rows[table].filter(row=>Object.entries(filters).every(([k,v])=>row[k]===v));
      if (head) return {count:matches.length,error:null};
      if (matches.length>1) return {error:{message:'too many rows'}};
      const data = matches.length ? Object.fromEntries(columns.split(',').map(k=>[k,matches[0][k]])) : null;
      return {data:structuredClone(data),error:null};
    };
    return {
      select(fields,options){head=options?.head;columns=fields;return this;},
      eq(field,value){filters[field]=value;return this;},
      maybeSingle:read,
      then(yes,no){return read().then(yes,no);},
      async insert(record) {
        assert.equal(table,'duo_artifacts');
        if (state.insertError) return {error:{code:state.insertError}};
        if (rows.duo_artifacts.some(row=>row.id===record.id)) return {error:{code:'23505'}};
        state.inserts++;
        rows.duo_artifacts.push(structuredClone(record));
        state.afterInsert?.(rows.duo_artifacts[0]);
        return {error:null};
      }
    };
  }};
  const env = {NODE_ENV:'development',CUBIQO_NATIVE_DUO_TEST_ENABLED:'true',
    CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED:'true',CUBIQO_DUO_TEST_PROJECT_ID:projectID,CUBIQO_DUO_TEST_TASK_ID:taskID};
  const services = {env,supabaseUrl:'http://127.0.0.1:54321',requireApiUser:async req=>{
    state.authCalls++;
    if(req.headers.get('authorization')!=='Bearer test')return {error:new Response(null,{status:401})};
    return {user:{id:'user'},supabase:db};
  }};
  const post=(data=payload(),{type='application/json',authorization='Bearer test',signal}={}) =>
    publishNativeResearch(new Request('http://127.0.0.1:3000/api/duo/runtime-research',{
      method:'POST',headers:{authorization,'content-type':type},body:typeof data==='string'?data:JSON.stringify(data),signal
    }),services);
  return Object.assign(state,{env,services,post});
}

test('the real worker with stubbed provider produces an accepted, digest-bound Duo artifact',async()=>{
  const text = 'Finding A. [1]\n\nFinding B. [2]';
  const report = await runResearch({goal:'Local test'},{
    env:{CUBIQO_RESEARCH_TEST_KEY:'synthetic'},
    fetchImpl:async()=>Response.json({status:'completed',output:[
      {type:'web_search_call',status:'completed',action:{type:'search',sources:urls.map(url=>({type:'url',url}))}},
      {type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,
        annotations:urls.map((url,i)=>{
          const start_index = text.indexOf('['+(i+1)+']');
          return {type:'url_citation',title:i?'Second':'First',url,start_index,end_index:start_index+3};
        })}]}
    ]})
  });
  assert.equal(report.markdown,document);
  const h=fixture(), data=payload(report.markdown);
  const before=structuredClone(h.rows);
  const response=await h.post(data);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),{status:'verified',artifactVerified:true,sha256:data.sha256});
  assert.deepEqual(h.rows.duo_artifacts,[{id:taskID,user_id:'user',project_id:projectID,task_id:taskID,
    trace_id:trace,artifact_type:'research',title:'Local research report',mime_type:'text/markdown',content:document,
    metadata:{native_runtime_research:true,sha256:data.sha256,sourceCount:2,accounting:'local'}}]);
  assert.deepEqual({...h.rows,duo_artifacts:[]},before);
});

test('disabled, mismatched database and invalid JWT are blocked before any DB access',async()=>{
  for(const mutate of [h=>h.env.NODE_ENV='production',h=>h.env.CUBIQO_NATIVE_DUO_TEST_ENABLED='false',
    h=>delete h.env.CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED,h=>h.env.CUBIQO_DUO_TEST_TASK_ID='',h=>h.env.CUBIQO_DUO_TEST_TASK_ID=projectID,
    h=>h.services.supabaseUrl='https://unapproved.example.org']){
    const h=fixture();mutate(h);
    assert(!(await h.post()).ok);assert.equal(h.authCalls,0);assert.equal(h.reads,0);assert.equal(h.inserts,0);
  }
  const h=fixture();
  assert.equal((await h.post(payload(),{authorization:''})).status,401);
  assert.equal(h.reads,0);
});

test('strict payload and research Markdown checks reject malformed, unrelated and unsafe input',async()=>{
  const h=fixture();
  for(const data of ['{','x'.repeat(140000),{...payload(),confirm:'yes'},{...payload(),taskID:projectID},
    {...payload(),projectID:taskID},{...payload(),goal:'anything'},{...payload(),sha256:'0'.repeat(64)},
    ...['',document+'\n',document.replace('First','x'.repeat(65536)),document.replace('First','<img>'),
      document.replace('A.','[other](javascript:demo)'),document.replace('A.','A.\n\nUncited'),
      document.replace('A.','A.\n\n'),document.replace('A.','A.\u0000'),document.replace('[1]','[2]'),
      document.replaceAll(urls[0],urls[1]),document.replace(urls[0],'https://unlisted.example.org/'),
      document.replace('First','First\n- [3](<https://example.org/>) Third'),
      document.split('\n\n## Sources')[0],document.replace('Local test','<svg>'),
      ...['http://example.org/','https://127.0.0.1/','https://[::1]/','https://internal.local/','https://a:b@example.org/']
        .map(url=>document.replaceAll(urls[0],url))].map(payload)]) {
    assert.equal((await h.post(data)).status,400);
  }
  assert.equal((await h.post(payload(),{type:'text/plain'})).status,400);
  assert.equal(h.reads,0);assert.equal(h.inserts,0);
});

test('a generic task, changed owner, approval, job, connector or related task cannot be used',async()=>{
  for(const mutate of [
    h=>h.task.user_id='other',h=>h.project.user_id='other',h=>h.project.status='paused',
    h=>h.task.status='draft',h=>h.task.project_id=taskID,h=>h.task.title='Generic',h=>h.project.title='Other',
    h=>h.task.metadata={},h=>h.project.metadata={},h=>h.task.metadata.native_runtime_fixture=true,
    h=>h.task.risk_level='medium',h=>h.task.approval_required=true,h=>h.task.dependencies=[taskID],
    h=>h.task.connector_platform='connector',h=>h.task.selected_route='browser',h=>h.task.trace_id=null,
    h=>h.rows.duo_tasks.push({id:projectID,project_id:projectID}),h=>h.rows.duo_task_edges.push({to_task_id:taskID}),
    h=>h.rows.duo_task_edges.push({from_task_id:taskID}),h=>h.rows.agent_job_queue.push({task_id:taskID}),
    h=>h.rows.duo_approvals.push({task_id:taskID})]){
    const h=fixture();mutate(h);
    assert.equal((await h.post()).status,409);assert.equal(h.inserts,0);
  }
});

test('concurrent identical receipts are idempotent and a different document cannot overwrite',async()=>{
  const h=fixture();
  const responses=await Promise.all([h.post(),h.post(),h.post()]);
  assert.deepEqual(responses.map(r=>r.status),[200,200,200]);
  assert.equal((await h.post()).status,200);
  assert.equal((await h.post(payload(document.replace('Finding A','Correction')))).status,409);
  assert.equal(h.inserts,1);assert.equal(h.rows.duo_artifacts[0].content,document);
  const race=fixture();
  const results=await Promise.all([race.post(),race.post(payload(document.replace('Finding B','Another')))]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);assert.equal(race.inserts,1);
});

test('committed write followed by lost response is recoverable with exact same bytes',async()=>{
  const h=fixture();h.afterInsert=()=>{throw Error('synthetic lost connection');};
  const first=await h.post();assert.equal(first.status,502);
  assert.deepEqual(await first.json(),{status:'unknown',artifactVerified:false});
  assert.equal((await h.post()).status,200);assert.equal(h.inserts,1);
});

test('failure, cancellation and changed readback never yield false success',async()=>{
  for(const mutate of [h=>h.readError='duo_approvals',h=>h.insertError='23505',h=>h.insertError='XX00',
    h=>h.afterInsert=row=>row.content='changed',h=>h.afterInsert=row=>row.metadata.sha256='forged',
    h=>h.afterInsert=row=>row.storage_path='unexpected',h=>h.afterInsert=row=>row.user_id='other',
    h=>h.afterInsert=()=>h.project.status='paused']){
    const h=fixture();mutate(h);assert(!(await h.post()).ok);
  }
  const h=fixture();assert(!(await h.post(payload(),{signal:AbortSignal.abort()})).ok);assert.equal(h.inserts,0);
});

test('the local authenticated publisher matches the real receiver and checks its receipt',async()=>{
  const h=fixture();
  const publish=createDuoResearchPublisher({
    env:{...h.env,CUBIQO_LIVE_RESEARCH_ENABLED:'true',CUBIQO_DUO_TEST_ACCESS_TOKEN:'test'},
    fetchImpl:(url,init)=>{
      assert.equal(url,'http://127.0.0.1:3000/api/duo/runtime-research');
      return publishNativeResearch(new Request(url,init),h.services);
    }
  });
  const data=payload(document.replace('Finding A','Public data: approved report'));
  const signal=new AbortController().signal;
  assert.deepEqual(await publish({...data,signal}),{status:'verified',artifactVerified:true});
  assert.equal(h.rows.duo_artifacts[0].content,data.markdown);
  await assert.rejects(publish({...payload(),signal}),/unverified/);
  assert.equal(h.inserts,1);
});

test('lifecycle API requires independent enable, exact scope and confirmation before RPC',async()=>{
  const h=fixture(), runID='00000000-0000-4100-8100-000000000004';
  const admission={projectID,taskID,runID,action:'admit',confirm:'start-local-research'};
  assert.equal((await h.post(admission)).status,404);
  h.env.CUBIQO_NATIVE_DUO_RESEARCH_LIFECYCLE_TEST_ENABLED='true';
  for(const malformed of [{...admission,runID:'x'},{...admission,confirm:'wrong'},{...admission,taskID:projectID},
    {...admission,action:['admit']},{...admission,topic:'unapproved'}]) {
    assert.equal((await h.post(malformed)).status,400);
  }
  assert.equal((await h.post(admission,{authorization:'Bearer wrong'})).status,401);
  assert.equal((await h.post(admission)).status,502); // fixture intentionally lacks the real RPC
  assert.equal(h.inserts,0);
  assert.equal(h.task.status,'ready');
  h.services.supabaseUrl='https://pinned.example.org';
  h.env.CUBIQO_DUO_TEST_SUPABASE_ORIGIN='https://pinned.example.org';
  assert.equal((await h.post(admission)).status,503);
});
