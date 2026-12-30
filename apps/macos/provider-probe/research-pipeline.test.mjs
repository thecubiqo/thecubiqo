import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp, readFile, readdir, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createProbe} from './server.mjs';
import {createResearchBroker} from './research-task.mjs';
import {runResearch} from './research.mjs';
// Actual broker, manager, research adapter and disk. Simulated upstream only.
const offer='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
const urls=['https://example.org/first','https://example.net/second'];
const markers=urls.map(u=>'([Reference]('+u+'))');
const text='Synthetic evidence A. '+markers[0]+'\n\nSynthetic evidence B. '+markers[1];
const result={status:'completed',output:[
 {type:'web_search_call',status:'completed',action:{type:'search',sources:urls.map(url=>({type:'url',url}))}},
 {type:'message',status:'completed',role:'assistant',content:[{type:'output_text',text,
 annotations:urls.map((url,i)=>({type:'url_citation',url,title:'Example '+i,start_index:text.indexOf(markers[i]),end_index:text.indexOf(markers[i])+markers[i].length}))}]}
]};
async function setup(t,port,fetchImpl) {
 const root=await mkdtemp(join(tmpdir(),'cubiqo-research-pipeline-'));
 const manager=await createResearchBroker({runDirectory:root,worker:args=>runResearch(args,{env:{CUBIQO_RESEARCH_TEST_KEY:'synthetic'},fetchImpl})});
 const server=createProbe({key:'synthetic',port,research:manager,fetchImpl:async(url,init)=>{
 assert.equal(url,'https://api.openai.com/v1/live/sessions');
 assert.equal(JSON.parse(init.body).session.delegation.type,'client');
 return Response.json({transport:{sdp:offer}},{status:201});}});
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await manager.close();await rm(root,{recursive:true,force:true});});
 server.listen(port,'127.0.0.1');await once(server,'listening');
 const base='http://127.0.0.1:'+port;
 const nonce=(await(await fetch(base)).text()).match(/name="probe-nonce" content="([^"]+)"/)[1];
 let token='';
 const request=(p,body)=>fetch(base+p,{method:'POST',headers:{Origin:base,'Content-Type':'application/json','X-Probe-Nonce':nonce,'X-Probe-Session':token},body:JSON.stringify(body)});
 assert.equal((await request('/research/start',{query:'Public research topic',delegationId:'d1'})).status,409);
 const start=await request('/session',{sdp:offer});assert.equal(start.status,200);token=(await start.json()).sessionToken;
 return {request,root,manager};
}
test('session runs research and returns one verified document',async t=>{
 let calls=0;
 const {request,root}=await setup(t,18794,async(url,init)=>{
 calls++;assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(JSON.parse(init.body).input,'Public research topic');
 await sleep(75);return Response.json(result);});
 assert.equal((await request('/research/start',{query:'Public research topic',delegationId:'voice-1'})).status,200);
 assert.equal((await request('/research/start',{query:'Public research topic',delegationId:'voice-1'})).status,409);
 let snapshot;
 for(let i=0;i<100;i++){const status=await request('/research/status',{});assert.equal(status.status,200);snapshot=await status.json();if(snapshot.status==='completed')break;await sleep(20);}
 assert.equal(snapshot.status,'completed');assert.equal(snapshot.artifactVerified,true);assert.equal(snapshot.sourceCount,2);
 const response=await request('/research/artifact',{});assert.equal(response.status,200);
 const {markdown}=await response.json();assert.ok(markdown.includes('Synthetic evidence A'));assert.ok(markdown.includes(urls[1]));
 const files=(await readdir(root)).filter(s=>s.endsWith('.md'));assert.equal(files.length,1);
 assert.equal(await readFile(join(root,files[0]),'utf8'),markdown);
 assert.equal((await stat(join(root,files[0]))).mode&0o777,0o600);assert.equal(calls,1);
 assert.equal((await request('/stop',{})).status,200);assert.equal((await request('/research/artifact',{})).status,409);
});
test('STOP interrupts pending research and prevents late publication',async t=>{
 let resolveFetch;
 const {request,root,manager}=await setup(t,18795,()=>new Promise(r=>resolveFetch=r));
 assert.equal((await request('/research/start',{query:'Public research topic',delegationId:'voice-stop'})).status,200);
 for(let i=0;i<100&&!resolveFetch;i++)await sleep(10);
 assert.ok(resolveFetch);assert.equal((await request('/stop',{})).status,200);resolveFetch(Response.json(result));
 let status;
 for(let i=0;i<100;i++){status=await manager.status();if(status.status==='interrupted')break;await sleep(10);}
 assert.equal(status.status,'interrupted');await sleep(30);
 assert.equal((await readdir(root)).filter(s=>s.endsWith('.md')).length,0);assert.equal((await request('/research/status',{})).status,409);
});
