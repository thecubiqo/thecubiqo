import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createContext,runInContext} from 'node:vm';
import {mkdtemp,readFile,rm,readdir,writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createProbe} from './server.mjs';
import {createResearchBroker} from './research-task.mjs';
import {createDuoResearchPublisher,publicationConfirmation,reportDigest} from './duo-research.mjs';

const source = await readFile(new URL('./client.js',import.meta.url),'utf8');
const running = {status:'running',progress:5,message:'Accept the request'};
const complete = {status:'completed',progress:100,artifactVerified:true,sourceCount:2,result:'Verified document.'};
const immediate = () => new Promise(done=>setImmediate(done));

function browser(snapshots=[running,complete]) {
  const timers = new Map(), requests = [], updates = [];
  const fields = Object.fromEntries(
    ['topic','progress','research-status','read','report','run','start','stop','card','audio','change','status',
     'publish','publication','publication-status','word','word-status','research-usage']
      .map(id=>[id,{hidden:true,value:'',textContent:''}]));
  fields.card.getContext = () => ({fillRect(){},fillText(){}});
  fields.audio.pause = () => {};
  const channel = {readyState:'open',send:v=>updates.push(JSON.parse(v)),close(){}};
  const ctx = createContext({
    document:{body:{dataset:{research:'enabled'}},getElementById:id=>fields[id],querySelector:()=>({content:'test'})},
    window:{addEventListener(){}},AbortController,channel,
    crypto:{randomUUID:()=>String(updates.length+1)},
    setTimeout:(fn,ms)=>{timers.set(fn,ms);return fn;},clearTimeout:fn=>timers.delete(fn),
    fetch:async (path,options)=>{
      requests.push({path,body:JSON.parse(options.body)});
      if (path==='/stop') return {ok:true};
      const data=await snapshots.shift();
      return {ok:Boolean(data),json:async()=>data};
    }
  });
  runInContext(source,ctx);
  runInContext("state='connecting'; events=channel; sessionToken='a'.repeat(48);",ctx);
  assert.equal(ctx.window.cubiqoLiveLimitSeconds(),300);
  const emit = value=>ctx.handleEvent({data:JSON.stringify(value)});
  emit({type:'session.started'});
  assert.equal(ctx.window.cubiqoLiveCanShare(),false);
  function input(delta,start_ms=100,end_ms=700,event_id='utterance') {
    emit({type:'session.input_transcript.delta',event_id,delta,start_ms,end_ms});
  }
  function delegate(offset_ms=900,id='client_1') {
    emit({type:'session.delegation.created',offset_ms,delegation:{id,target:'client'}});
  }
  async function tick(ms) {
    for (const [fn,delay] of [...timers]) if (ms===delay) {
      timers.delete(fn);
      await fn();
    }
    await immediate();
  }
  return {emit,input,delegate,tick,requests,updates,fields,stop:ctx.window.cubiqoStop};
}

test('voice requires timed user fragments plus a distinct matching client delegation',async()=>{
  const app=browser();
  app.input('Cubiqo, re',100,200,'first');
  app.delegate(); app.delegate();
  app.input('search summer heat and prepare a document.',200,800,'last');
  app.input('search summer heat and prepare a document.',200,800,'last');
  assert.equal(app.requests.length,0);
  await app.tick(1000);
  assert.deepEqual(app.requests,[{path:'/research/start',body:{query:'summer heat',delegationId:'client_1'}}]);
  assert.match(app.updates[0].content,/running/);
  app.delegate(2000,'new');
  await app.tick(1500);
  assert.equal(app.requests[1].path,'/research/status');
  assert.match(app.updates[1].content,/2 sources/);
  assert(app.updates.every(e=>e.type==='session.commentary.append' && e.delegation_id==='client_1'));
  assert.equal(app.fields.read.hidden,false);
  await app.tick(1500);
  assert.equal(app.requests.length,2);
});

test('no action for inferred, stale, assistant, malformed, uncompleted or ambiguous speech',async()=>{
  for (const attempt of [
    a=>a.delegate(),
    a=>a.input('Research tides.'),
    a=>{a.emit({type:'session.output_transcript.delta',event_id:'x',delta:'Research tides.',start_ms:100,end_ms:500});a.delegate();},
    a=>{a.input('Research tides.');a.delegate(7000);},
    a=>{a.input('Research tides.');a.delegate(200);},
    a=>{a.input('Research tides');a.delegate();},
    a=>{a.input('Do not research tides.');a.delegate();},
    a=>{a.input('Research tides. Then do something else.');a.delegate();},
    a=>{a.input('Research tides.');a.delegate();a.input('Cancel.',900,1000,'new');},
    a=>{a.input('Research /private/notes.');a.delegate();},
    a=>{a.input('Research tides.');a.delegate();a.stop();},
  ]) {
    const app=browser();
    attempt(app);
    await app.tick(1000);
    assert(!app.requests.some(r=>r.path==='/research/start'));
  }
});

test('typed requests use null delegation and never claim unverified completion',async()=>{
  const app=browser([{...complete,artifactVerified:false}]);
  app.fields.topic.value='urban trees';
  await app.fields.run.onclick();
  await app.fields.run.onclick();
  assert.equal(app.requests.length,1);
  assert.equal(app.requests[0].body.delegationId,null);
  assert.equal(app.updates[0].delegation_id,null);
  assert.match(app.updates[0].content,/unavailable/);
  assert.equal(app.fields.read.hidden,true);
});

test('STOP during an outstanding poll discards the result and clears local task text',async()=>{
  const response=Promise.withResolvers();
  const app=browser([running,response.promise]);
  app.input('Research forests.'); app.delegate();
  await app.tick(1000);
  const poll=app.tick(1500);
  app.stop(); response.resolve(complete);
  await poll;
  assert.deepEqual(app.updates.map(e=>e.type),['session.commentary.append','session.close']);
  assert.equal(app.fields.topic.value,'');
  assert.equal(app.fields.read.hidden,true);
});

test('research startup rejects missing credentials before acquiring disk state',async()=>{
  for (const key of ['CUBIQO_LIVE_TEST_KEY','CUBIQO_RESEARCH_TEST_KEY']) {
    const runDirectory=await mkdtemp(join(tmpdir(),'cubiqo-check-'));
    try {
      const result=spawnSync(process.execPath,['server.mjs'],{
        cwd:new URL('.',import.meta.url),encoding:'utf8',timeout:3000,
        env:{[key]:'do-not-echo',CUBIQO_LIVE_RESEARCH_ENABLED:'true',CUBIQO_RESEARCH_RUN_DIR:runDirectory}
      });
      assert.equal(result.status,1);
      assert.match(result.stderr,/both scoped/);
      assert(!result.stderr.includes('do-not-echo'));
      assert.deepEqual(await readdir(runDirectory),[]);
    } finally { await rm(runDirectory,{recursive:true,force:true}); }
  }
});

const offer='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
let nextPort=19790;
async function broker(research,exercise,publishResearch) {
  const port=nextPort++, base='http://127.0.0.1:'+port;
  let now=0;
  const server=createProbe({key:'synthetic',research,publishResearch,port,now:()=>now,fetchImpl:async(_,opts)=>{
    assert.match(JSON.parse(opts.body).session.instructions,/research/);
    return Response.json({transport:{sdp:offer}},{status:201});
  }});
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  try {
    const html=await (await fetch(base)).text();
    const nonce=html.match(/name="probe-nonce" content="([^"]+)"/)[1];
    assert.match(html,/data-research="enabled"/);
    let token='';
    const post=(path,data={},session=token)=>fetch(base+path,{method:'POST',headers:{
      'Content-Type':'application/json',Origin:base,'X-Probe-Nonce':nonce,'X-Probe-Session':session
    },body:JSON.stringify(data)});
    assert.equal((await post('/research/status')).status,409);
    assert.equal((await post('/research/publish')).status,409);
    assert.equal((await post('/session',{sdp:offer+'m=video 9 UDP/TLS/RTP/SAVPF 96\r\n'})).status,400);
    const accepted=await post('/session',{sdp:offer});
    assert.equal(accepted.status,200);
    token=(await accepted.json()).sessionToken;
    assert.equal((await post('/research/status',{},'f'.repeat(48))).status,403);
    assert.equal((await post('/research/publish',{},'f'.repeat(48))).status,403);
    assert.equal((await post('/duo-execute',{confirm:'run-one-internal-fixture'})).status,409);
    await exercise(post,ms=>{now=ms;});
  } finally { server.closeAllConnections();server.close(); }
}

test('research session binds one topic, hides paths, checks output and expires at five minutes',async()=>{
  const taskId='only-session-task';
  let reads=0,starts=0;
  const research={
    async start(){starts++;return {...running,taskId};},
    async status(args){assert.deepEqual(args,{taskId});return {...(reads++ ? complete : running),taskId,privatePath:'private'};},
    async readArtifact(args){assert.deepEqual(args,{taskId});return {markdown:'# Verified'};},
    async interrupt(){}
  };
  await broker(research,async(post,clock)=>{
    const goal={query:'urban trees',delegationId:'lookup-1'};
    for (const body of [{...goal,tool:'arbitrary'},{...goal,query:'/private/notes'},{...goal,query:'example.org'},[],{...goal,taskId}]){
      assert.equal((await post('/research/start',body)).status,400);
    }
    assert.equal((await post('/research/artifact')).status,409);
    assert.equal((await post('/research/start',goal)).status,200);
    assert.equal((await post('/research/start',goal)).status,409);
    assert.equal(starts,1);
    assert.equal((await post('/research/artifact',{path:'private'})).status,400);
    assert.equal((await post('/research/artifact')).status,409);
    clock(299999);
    const snapshot=await (await post('/research/status')).json();
    assert.equal(snapshot.artifactVerified,true);
    assert(!('taskId' in snapshot || 'privatePath' in snapshot));
    assert.deepEqual(await (await post('/research/artifact')).json(),{markdown:'# Verified'});
    assert.equal((await post('/research/publish')).status,409);
    clock(300000);
    assert.equal((await post('/research/status')).status,409);
  });
});

test('STOP during admission interrupts the exact durable attempt before a worker can start',async()=>{
  const root=await mkdtemp(join(tmpdir(),'cubiqo-interrupt-'));
  let runs=0;
  const manager=await createResearchBroker({runDirectory:root,worker:async()=>{runs++;throw Error();}});
  const entered=Promise.withResolvers(), release=Promise.withResolvers(), interrupted=Promise.withResolvers();
  const research={
    start:async args=>{entered.resolve();await release.promise;return manager.start(args);},
    interrupt:async args=>{try{return await manager.interrupt(args);}finally{interrupted.resolve();}}
  };
  try {
    await broker(research,async post=>{
      const admission=post('/research/start',{query:'forest cover',delegationId:null});
      await entered.promise;
      assert.equal((await post('/stop')).status,200);
      release.resolve();
      assert.equal((await admission).status,409);
      const status=await manager.status();
      assert.equal(status.status,'interrupted');
      assert.equal(runs,0);
      assert(!(await readdir(root)).some(file=>file.endsWith('.md')));
    });
  } finally {await manager.close(); await rm(root,{recursive:true,force:true});}
});

const destination = {
  CUBIQO_LIVE_RESEARCH_ENABLED:'true',
  CUBIQO_NATIVE_DUO_TEST_ENABLED:'true',
  CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED:'true',
  CUBIQO_DUO_TEST_PROJECT_ID:'97b89411-61ed-4568-8cd8-d7f621cdd131',
  CUBIQO_DUO_TEST_TASK_ID:'fdc22f66-9fa1-40d3-9bd3-69bbfc5f228a',
  CUBIQO_DUO_TEST_ACCESS_TOKEN:'opaque-user-test-only'
};
const markdown='# Research\n\nTrees · [1](<https://example.org/a>) [2](<https://example.org/b>)\n';
const sha256=reportDigest(markdown);
const approval=ticket=>({confirm:publicationConfirmation,ticket});
const goal={query:'tree cover',delegationId:'job_1'};
const usage={inputTokens:4,outputTokens:7,totalTokens:11,webSearchCalls:1};
const receipt={status:'verified',artifactVerified:true,sha256};

test('publication is opt-in, uses a fixed test route, and requires the exact UTF-8 digest in the receipt',async()=>{
  assert.equal(createDuoResearchPublisher({env:{}}),undefined);
  for (const overrides of [
    {NODE_ENV:'production'},{CUBIQO_NATIVE_DUO_TEST_ENABLED:'false'},{CUBIQO_LIVE_RESEARCH_ENABLED:undefined},
    {CUBIQO_DUO_TEST_PROJECT_ID:'invalid'},{CUBIQO_DUO_TEST_TASK_ID:undefined},
    {CUBIQO_DUO_TEST_ACCESS_TOKEN:'bad\nheader'},{CUBIQO_DUO_TEST_ACCESS_TOKEN:'sb_secret_test'}
  ]) assert.throws(()=>createDuoResearchPublisher({env:{...destination,...overrides}}),/isolated/);
  const signal=new AbortController().signal;
  let calls=0;
  const publish=createDuoResearchPublisher({env:destination,fetchImpl:async(url,options)=>{
    calls++;
    assert.equal(url,'http://127.0.0.1:3000/api/duo/runtime-research');
    assert.equal(options.method,'POST');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Bearer opaque-user-test-only');
    assert.deepEqual(JSON.parse(options.body),{projectID:destination.CUBIQO_DUO_TEST_PROJECT_ID,
      taskID:destination.CUBIQO_DUO_TEST_TASK_ID,confirm:publicationConfirmation,markdown,sha256});
    return Response.json({...receipt,private:'hidden'});
  }});
  await assert.rejects(publish({markdown:markdown+'extra',sha256,signal}));
  await assert.rejects(publish({markdown,sha256,signal:AbortSignal.abort()}));
  assert.deepEqual(await publish({markdown,sha256,signal}),{status:'verified',artifactVerified:true});
  assert.equal(calls,1);
  for(const fake of [{...receipt,sha256:'0'.repeat(64)},{...receipt,artifactVerified:false},{status:'ok'}]) {
    const bad=createDuoResearchPublisher({env:destination,fetchImpl:async()=>Response.json(fake)});
    await assert.rejects(bad({markdown,sha256,signal}),/unverified/);
  }
});

test('only a trusted click after preview publishes, and a lost acknowledgement cannot trigger another click',async()=>{
  const ticket='e'.repeat(48);
  const pending=Promise.withResolvers();
  const app=browser([{...complete,usage},{markdown,publicationTicket:ticket},pending.promise]);
  app.fields.topic.value=goal.query;
  await app.fields.run.onclick();
  assert.match(app.fields['research-usage'].textContent,/11 total/);
  assert(app.fields.publication.hidden);
  await app.fields.publish.onclick({isTrusted:true});
  await app.fields.read.onclick();
  assert.equal(app.fields.report.textContent,markdown);
  assert.equal(app.fields.publication.hidden,false);
  app.delegate();
  await app.fields.publish.onclick({isTrusted:false});
  assert.equal(app.requests.length,2);
  const sending=app.fields.publish.onclick({isTrusted:true});
  await app.fields.publish.onclick({isTrusted:true});
  assert.equal(app.requests.length,3);
  assert.deepEqual(app.requests[2],{path:'/research/publish',body:approval(ticket)});
  app.stop();
  pending.resolve(receipt);
  await sending;
  assert.match(app.fields['publication-status'].textContent,/Disconnected/);
  assert.equal(app.fields.report.textContent,'');
  assert.equal(app.fields.publication.hidden,true);
  assert(!app.updates.some(event=>event.content?.includes('published report')));
});

test('verified report binds separate Word and Duo approvals and one durable publish attempt',async()=>{
  const root=await mkdtemp(join(tmpdir(),'cubiqo-preview-'));
  let calls=0;
  const research=await createResearchBroker({runDirectory:root,worker:async()=>({
    markdown,sources:[{url:'https://example.org/a'},{url:'https://example.org/b'}]
  })});
  try {
    const enter=Promise.withResolvers(),release=Promise.withResolvers();
    const publish=createDuoResearchPublisher({env:destination,fetchImpl:async(_,options)=>{
      calls++;
      enter.resolve(JSON.parse(options.body));
      await release.promise;
      return Response.json(receipt);
    }});
    await broker(research,async post=>{
      assert.equal((await post('/research/start',goal)).status,200);
      assert.equal((await post('/research/publish',approval('a'.repeat(48)))).status,409);
      for(let i=0;i<40 && (await research.status()).status==='running';i++) await immediate();
      const preview=await (await post('/research/artifact')).json();
      assert.equal(preview.markdown,markdown);
      const approved=approval(preview.publicationTicket);
      assert.equal((await post('/research/publish',{...approved,taskID:'other'})).status,400);
      assert.equal((await post('/research/publish',{...approved,markdown:'# replacement'})).status,400);
      assert.equal((await post('/research/publish',approval(preview.wordTicket))).status,400);
      assert.equal((await post('/research/word',{confirm:'export-local-word',ticket:approved.ticket})).status,400);
      const file=await (await post('/research/word',{confirm:'export-local-word',ticket:preview.wordTicket})).json();
      assert(file.verified && file.bytes>0 && !('path' in file));
      assert.equal(calls,0);
      const request=post('/research/publish',approved);
      const body=await enter.promise;
      assert.equal(body.markdown,markdown);
      assert.equal(body.sha256,sha256);
      assert.equal((await post('/research/publish',approved)).status,409);
      release.resolve();
      assert.deepEqual(await (await request).json(),{status:'verified',artifactVerified:true});
      assert.equal(calls,1);
      const latest=await (await post('/research/artifact')).json();
      assert.deepEqual(latest,{markdown});
    },publish);
  } finally { await research.close(); await rm(root,{recursive:true,force:true}); }
});

test('file changes between preview and publish cannot send altered Markdown to Duo',async()=>{
  const root=await mkdtemp(join(tmpdir(),'cubiqo-preview-'));
  const research=await createResearchBroker({runDirectory:root,worker:async()=>({
    markdown,sources:[{url:'https://example.org/a'},{url:'https://example.org/b'}]
  })});
  let sends=0;
  try {
    await broker(research,async post=>{
      await post('/research/start',goal);
      for(let i=0;i<40 && (await research.status()).status==='running';i++) await immediate();
      const preview=await (await post('/research/artifact')).json();
      assert.equal(preview.markdown,markdown);
      const {taskId}=await research.status();
      await writeFile(join(root,taskId+'.md'),'changed locally');
      const result=await post('/research/publish',approval(preview.publicationTicket));
      assert.equal(result.status,502);
      assert.equal(sends,0);
    },async()=>{sends++;return receipt;});
  } finally { await research.close(); await rm(root,{recursive:true,force:true}); }
});

test('STOP during the approved disk check blocks the outbound Duo request',async()=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const task={...complete,taskId:'one'};
  const research={
    start:async()=>task,status:async()=>task,readArtifact:async()=>({markdown}),
    claimPublication:async({signal})=>{entered.resolve(signal);await release.promise;return {markdown};}
  };
  let sends=0;
  await broker(research,async post=>{
    await post('/research/start',goal);
    const preview=await (await post('/research/artifact')).json();
    const result=post('/research/publish',approval(preview.publicationTicket));
    const signal=await entered.promise;
    await post('/stop');
    assert(signal.aborted);
    release.resolve();
    assert.equal((await result).status,409);
    assert.equal(sends,0);
  },async()=>{sends++;return receipt;});
});

test('isolated lifecycle reserves before publication and binds completion/abandon to the same run',async()=>{
  const calls=[];
  const publish=createDuoResearchPublisher({env:{...destination,CUBIQO_NATIVE_DUO_RESEARCH_LIFECYCLE_TEST_ENABLED:'true'},
    fetchImpl:async(_url,options)=>{
      const request=JSON.parse(options.body);calls.push(request);
      if(request.action==='admit')return Response.json({status:'running'});
      if(request.action==='complete')return Response.json({...receipt,sha256:request.sha256,taskStatus:'completed'});
      return Response.json({status:'completed'});
    }});
  const signal=new AbortController().signal;
  await assert.rejects(publish({markdown,sha256,signal}),/unverified/);
  assert.equal(calls.length,0);
  await publish.admit({signal});
  await assert.rejects(publish.admit({signal}),/already attempted/);
  assert.deepEqual(await publish({markdown,sha256,signal}),{status:'verified',artifactVerified:true});
  await publish.abandon();await publish.abandon();
  assert.deepEqual(calls.map(x=>x.action),['admit','complete','abandon']);
  assert.equal(new Set(calls.map(x=>x.runID)).size,1);
  assert.equal(calls[0].markdown,undefined);
  await assert.rejects(publish({markdown,sha256,signal}),/unverified/);
});
