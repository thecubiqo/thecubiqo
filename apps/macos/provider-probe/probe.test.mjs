import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProbe } from './server.mjs';
import { once } from 'node:events';
import { createDuoStatusReader } from './duo-status.mjs';
const port=18765, base='http://127.0.0.1:'+port;
const offer='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n';
test('key required; strict origin, bounded body, provider request contract, one attempt', async()=>{
  assert.throws(()=>createProbe(),/scoped test project key/);
  let calls=0;
  const server=createProbe({port,key:'synthetic-key-not-a-credential',fetchImpl:async(url,options)=>{
    calls++; assert.equal(url,'https://api.openai.com/v1/live/sessions');
    assert.equal(options.headers.Authorization,'Bearer synthetic-key-not-a-credential');
    assert.equal(options.redirect,'error');
    const data=JSON.parse(options.body);assert.equal(data.session.model,'gpt-live-1.2');
    assert.equal(data.session.delegation.type,'client');assert.deepEqual(data.transport,{type:'webrtc',sdp:offer});
    return new Response(JSON.stringify({session:{id:'fake'},transport:{sdp:'v=0\r\n'}}),{status:201});
  }});
  server.listen(port,'127.0.0.1');await once(server,'listening');
  try{
    const html=await(await fetch(base)).text();assert(!html.includes('synthetic-key'));
    const nonce=html.match(/name="probe-nonce" content="([^"]+)"/)[1];
    const post=(data,origin=base,token=nonce)=>fetch(base+'/session',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,'X-Probe-Nonce':token},body:JSON.stringify(data)});
    assert.equal((await post({sdp:offer},'https://example.invalid')).status,403);
    assert.equal((await post({sdp:offer},base,'x'.repeat(48))).status,403);
    assert.equal((await post({sdp:'bad'})).status,400);
    assert.equal((await post({sdp:offer,model:'other'})).status,400);
    assert.equal((await post({sdp:offer+'X'.repeat(65536)})).status,413);
    assert.equal(calls,0);
    const good=await post({sdp:offer});assert.equal(good.status,200);assert.deepEqual(await good.json(),{sdp:'v=0\r\n'});
    assert.equal((await post({sdp:offer})).status,409);assert.equal(calls,1);
  }finally{server.closeAllConnections();server.close();}
});
test('provider rejection sanitized; no repeat after rejection',async()=>{
  const port=18766, base='http://127.0.0.1:'+port;
  let calls=0;const server=createProbe({port,key:'synthetic',fetchImpl:async()=>{calls++;return new Response('private upstream diagnostic',{status:403});}});
  server.listen(port,'127.0.0.1');await once(server,'listening');
  try{
    const nonce=(await(await fetch(base)).text()).match(/name="probe-nonce" content="([^"]+)"/)[1];
    const post=()=>fetch(base+'/session',{method:'POST',headers:{'Content-Type':'application/json',Origin:base,'X-Probe-Nonce':nonce},body:JSON.stringify({sdp:offer})});
    const response=await post();assert.equal(response.status,502);assert.deepEqual(await response.json(),{error:'provider_rejected',providerStatus:403});
    assert.equal((await post()).status,409);assert.equal(calls,1);
  }finally{server.closeAllConnections();server.close();}
});

test('Duo status reader is fixture by default, fixed loopback and minimal in configured mode', async()=>{
  assert.deepEqual(await createDuoStatusReader().read(),{source:'fixture',total:4,completed:1,active:1,waiting:1,failed:0,other:1});
  assert.throws(()=>createDuoStatusReader({projectID:'wrong',accessToken:'test'}));
  let calls=0;
  const reader=createDuoStatusReader({projectID:'12345678-1234-1234-1234-123456789abc',accessToken:'fake-test-token',fetchImpl:async(url,o)=>{
    calls++;assert.equal(url,'http://127.0.0.1:3000/api/duo/runtime-status?project_id=12345678-1234-1234-1234-123456789abc');
    assert.equal(o.headers.Authorization,'Bearer fake-test-token');assert.equal(o.redirect,'error');
    return Response.json({source:'duo',total:5,completed:1,active:2,waiting:1,failed:0,other:1,privateTitle:'do not forward'});
  }});
  assert.deepEqual(await reader.read(),{source:'duo',total:5,completed:1,active:2,waiting:1,failed:0,other:1});assert.equal(calls,1);
  const bad=createDuoStatusReader({projectID:'12345678-1234-1234-1234-123456789abc',accessToken:'fake',fetchImpl:async()=>Response.json({source:'duo',total:99,completed:0,active:0,waiting:0,failed:0,other:0})});
  await assert.rejects(bad.read(),/Invalid Duo status/);
});
test('delegation lookup only after accepted session; strict input; dedupe; errors are sanitized',async()=>{
  const port=18767, base='http://127.0.0.1:'+port;
  let reads=0;
  const server=createProbe({port,key:'synthetic',fetchImpl:async()=>Response.json({transport:{sdp:'v=0\r\n'}},{status:201}),duo:{mode:'fixture',read:async()=>{reads++;if(reads===2)throw Error('private diagnostic');return {source:'fixture',total:1,completed:0,active:1,waiting:0,failed:0,other:0};}}});
  server.listen(port,'127.0.0.1');await once(server,'listening');
  try {
    const nonce=(await(await fetch(base)).text()).match(/name="probe-nonce" content="([^"]+)"/)[1];
    const post=(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:base,'X-Probe-Nonce':nonce},body:JSON.stringify(body)});
    assert.equal((await post('/duo-status',{delegationId:'d1'})).status,409);
    assert.equal((await post('/session',{sdp:offer})).status,200);
    assert.equal((await post('/duo-status',{delegationId:'d1',projectID:'external'})).status,400);
    assert.equal((await post('/duo-status',{delegationId:'d1'})).status,200);
    assert.equal((await post('/duo-status',{delegationId:'d1'})).status,409);
    const rejected=await post('/duo-status',{delegationId:'d2'});assert.equal(rejected.status,502);assert.deepEqual(await rejected.json(),{error:'duo_status_unavailable'});
    assert.equal((await post('/duo-status',{delegationId:'d2'})).status,409);assert.equal(reads,2);
  }finally{server.closeAllConnections();server.close();}
});

test('actual endpoint query helper scopes both project and tasks and rejects partial results',async()=>{
  const {readRuntimeStatus}=await import('../../../src/lib/duo/runtime-status-query.mjs');
  const calls=[];
  function fake({project={id:'p'},tasks=[{status:'completed'},{status:'running'},{status:'waiting_user'},{status:'blocked'},{status:'pending'}],count=tasks.length,projectError=null,taskError=null}={}){
    return {from(table){const q={select(...a){calls.push([table,'select',...a]);return q;},eq(...a){calls.push([table,'eq',...a]);return q;},
      maybeSingle:async()=>({data:project,error:projectError}),limit:async(n)=>{calls.push([table,'limit',n]);return {data:tasks,count,error:taskError};}};return q;}};
  }
  const result=await readRuntimeStatus(fake(),'u','p');
  assert.deepEqual(result,{body:{source:'duo',total:5,completed:1,active:1,waiting:1,failed:1,other:1},status:200});
  assert.deepEqual(calls,[
    ['duo_projects','select','id'],['duo_projects','eq','id','p'],['duo_projects','eq','user_id','u'],
    ['duo_tasks','select','status',{count:'exact'}],['duo_tasks','eq','project_id','p'],['duo_tasks','eq','user_id','u'],['duo_tasks','limit',1001]]);
  calls.length=0;
  assert.equal((await readRuntimeStatus(fake({project:null}),'u','p')).status,404);assert(!calls.some(c=>c[0]==='duo_tasks'));
  assert.equal((await readRuntimeStatus(fake({count:99}),'u','p')).status,502);
  assert.equal((await readRuntimeStatus(fake({taskError:{message:'secret'}}),'u','p')).status,502);
});

test('browser transport event flow gates delegation, suppresses duplicate and drops result after local stop', async()=>{
  const {runInNewContext}=await import('node:vm');
  const {readFile}=await import('node:fs/promises');
  const code=await readFile(new URL('./client.js',import.meta.url),'utf8');
  let channel, pc, lookups=0, trackStops=0, resolvePending, abortSignal, images=[],draws=0;
  const delayed=new Map();let clock=0;
  const timer=(fn,ms)=>{const id=++clock;delayed.set(id,{fn,ms});return id;};
  const takeDelay=async(ms)=>{const row=[...delayed].find(([,t])=>t.ms===ms);assert(row);delayed.delete(row[0]);return row[1].fn();};
  const track={stop(){trackStops++;}};
  const stream={getTracks:()=>[track]};
  const elements=Object.fromEntries(['start','stop','status','change','evidence','card','audio'].map(id=>[id,{textContent:'',disabled:false}]));
  elements.card.getContext=()=>({fillRect(){},fillText(){},drawImage(){draws++;}});elements.card.captureStream=()=>stream;
  elements.audio.pause=()=>{};elements.audio.play=async()=>{};
  class FakePC {
    constructor(){pc=this;this.iceGatheringState='complete';this.connectionState='connected';}
    addTrack(){}
    createDataChannel(){channel={readyState:'open',sent:[],send(v){this.sent.push(JSON.parse(v));},close(){this.readyState='closed';}};return channel;}
    async createOffer(){return {type:'offer',sdp:offer};}
    async setLocalDescription(v){this.localDescription=v;}
    async setRemoteDescription(v){this.remoteDescription=v;}
    close(){this.connectionState='closed';}
  }
  const ctx={document:{getElementById:id=>elements[id],querySelector:()=>({content:'nonce'})},
    window:{addEventListener(){}},Image:class{ constructor(){images.push(this);} },navigator:{mediaDevices:{getUserMedia:async()=>stream}},RTCPeerConnection:FakePC,
    AbortController,crypto:{randomUUID:()=> 'result-'+lookups},setTimeout:timer,clearTimeout:id=>delayed.delete(id),fetch:async(path,options)=>{
      if(path==='/session')return {ok:true,json:async()=>({sdp:'v=0\r\n'})};
      lookups++;abortSignal=options.signal;
      if(lookups===2)return new Promise(resolve=>{resolvePending=resolve;});
      return {ok:true,json:async()=>({source:'fixture',total:1,completed:0,active:1,waiting:0,failed:0,other:0})};
    }};
  runInNewContext(code,ctx);
  await elements.start.onclick(); assert.equal(pc.remoteDescription.type,'answer');
  const push=event=>channel.onmessage({data:JSON.stringify(event)});
  const delegation=id=>({type:'session.delegation.created',delegation:{id,target:'client'}});
  push(delegation('early'));assert.equal(lookups,0);assert.equal(ctx.window.cubiqoAcceptNativeFrame('AAAA'),false);
  push({type:'session.started'});assert.equal(ctx.window.cubiqoAcceptNativeFrame('AAAA'),true);images[0].onload();assert.equal(draws,1);
  assert.equal(ctx.window.cubiqoAcceptNativeFrame('BBBB'),true);ctx.window.cubiqoEndNativeFrames();images[1].onload();assert.equal(draws,1);
  push(delegation('d1'));push(delegation('d1'));
  await takeDelay(1500);assert.equal(lookups,1);assert.equal(channel.sent.length,1);
  assert.match(channel.sent[0].content,/Simulated Duo fixture/);
  assert.equal(channel.sent[0].delegation_id,'d1');
  push({type:'session.commentary.appended',client_event_id:'result-1'});
  assert.match(elements.evidence.textContent,/acknowledged results: 1/);
  push(delegation('d2'));const pending=takeDelay(1500);
  assert.equal(lookups,2);elements.stop.onclick();assert.equal(abortSignal.aborted,true);
  assert.equal(ctx.window.cubiqoAcceptNativeFrame('CCCC'),false);
  resolvePending({ok:true,json:async()=>({source:'duo',total:1,completed:1,active:0,waiting:0,failed:0,other:0})});
  await pending;assert.equal(channel.sent.length,1);assert.equal(trackStops,2);assert.equal(pc.connectionState,'closed');
});

test('native fixture policy rejects external, arbitrary, resume and unverified outcome',async()=>{
  const {eligibleFixture,validFixtureOutput,fixtureTitle,fixtureDescription,fixtureProjectTitle,fixtureProjectGoal}=await import('../../../src/lib/duo/native-fixture-policy.mjs');
  const project={id:'p',user_id:'u',title:fixtureProjectTitle,goal:fixtureProjectGoal,status:'active',metadata:{native_runtime_fixture:true}};
  const task={id:'t',project_id:'p',user_id:'u',title:fixtureTitle,description:fixtureDescription,status:'ready',risk_level:'low',approval_required:false,connector_platform:null,metadata:{native_runtime_fixture:true}};
  const scope={project,task,userID:'u',projectID:'p',taskID:'t'};
  assert(eligibleFixture(scope));
  for (const patch of [{connector_platform:'gmail'},{status:'draft'},{approval_required:true},{user_id:'another'},{description:'arbitrary action'},{risk_level:'high'},{metadata:{}},{selected_route:'computer_use'}]) assert.equal(eligibleFixture({...scope,task:{...task,...patch}}),false);
  assert.equal(eligibleFixture({...scope,project:{...project,goal:'other'}}),false);
  const valid={artifactType:'deliverable',toolSteps:0,evidence:{route:'api'},artifactContent:'Cubiqo fixture one.\nCubiqo fixture two.'};
  assert(validFixtureOutput(valid)); assert(!validFixtureOutput({...valid,artifactType:'handoff'})); assert(!validFixtureOutput({...valid,toolSteps:1})); assert(!validFixtureOutput({...valid,artifactContent:'success'}));
});
test('fixture dispatch requires accepted Live session, configured local mode, explicit confirmation and only one attempt',async()=>{
  const port=18768,base='http://127.0.0.1:'+port;let executions=0;
  const server=createProbe({port,key:'fake',fetchImpl:async()=>Response.json({transport:{sdp:'v=0\r\n'}},{status:201}),
    duo:{mode:'local-duo',read:async()=>({source:'duo'}),execute:async()=>{executions++;return {status:'verified',artifactVerified:true};}}});
  server.listen(port,'127.0.0.1');await once(server,'listening');
  try{
    const html=await(await fetch(base)).text();assert(html.includes('data-mode="enabled"'));const nonce=html.match(/name="probe-nonce" content="([^"]+)"/)[1];
    const post=(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:base,'X-Probe-Nonce':nonce},body:JSON.stringify(body)});
    const confirm={confirm:'run-one-internal-fixture'};
    assert.equal((await post('/duo-execute',confirm)).status,409);
    assert.equal((await post('/session',{sdp:offer})).status,200);
    assert.equal((await post('/duo-execute',{...confirm,taskId:'arbitrary'})).status,400);
    assert.deepEqual(await(await post('/duo-execute',confirm)).json(),{status:'verified',artifactVerified:true});
    assert.equal((await post('/duo-execute',confirm)).status,409);
    assert.equal(executions,1);
  }finally{server.closeAllConnections();server.close();}
});
