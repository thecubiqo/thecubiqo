import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProbe } from './server.mjs';
import { once } from 'node:events';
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
