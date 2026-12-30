'use strict';
const $ = id => document.getElementById(id);
let pc, events, mic, stream, timer, generation=0, stopped=false, count=0, delegations=0, acks=0, card=0, liveReady=false, nativeFrameEpoch=0;
const sent=new Set(), seen=new Set(), pending=new Set();
const abort = new AbortController();
const ctx=$('card').getContext('2d');
function paint() {
  ctx.fillStyle=card%2?'#204e7e':'#862b39'; ctx.fillRect(0,0,640,360);
  ctx.fillStyle='white'; ctx.font='bold 44px sans-serif';
  ctx.fillText(card%2?'BLUE / CUBIQO 27':'RED / CUBIQO 14',32,180);
}
paint();
// The native panel can feed only the dedicated synthetic-window JPEG canvas.
// Reject frames before provider start, after stop, or after native share ends.
window.cubiqoAcceptNativeFrame=encoded=>{
  if(stopped||!liveReady||typeof encoded!=='string'||encoded.length>350000||!/^[A-Za-z0-9+/=]+$/.test(encoded))return false;
  const epoch=++nativeFrameEpoch;
  const picture=new Image();
  picture.onload=()=>{if(!stopped&&liveReady&&epoch===nativeFrameEpoch)ctx.drawImage(picture,0,0,$('card').width,$('card').height);};
  picture.src='data:image/jpeg;base64,'+encoded;
  return true;
};
window.cubiqoEndNativeFrames=()=>{nativeFrameEpoch++;if(!stopped)paint();};
function stop(message='Stopped locally') {
  generation++; stopped=true;liveReady=false;nativeFrameEpoch++; abort.abort(); clearTimeout(timer); for(const t of pending)clearTimeout(t); pending.clear();
  events?.close(); pc?.close(); [mic,stream].forEach(s=>s?.getTracks().forEach(t=>t.stop()));
  $('audio').pause(); $('audio').srcObject=null; $('start').disabled=true; $('stop').disabled=true; $('change').disabled=true;
  $('status').textContent=message;
  if(execButton)execButton.disabled=true;
}
$('stop').onclick=()=>stop();
const execButton=$('execute');
const executionStatus=$('execution-status');
if(execButton&&execButton.dataset.mode==='enabled'){
  execButton.hidden=false;
  execButton.onclick=async()=>{
    if(stopped||!liveReady)return;
    execButton.disabled=true;
    executionStatus.textContent='One internal test task admitted; disconnect cannot cancel an already admitted server run.';
    try{
      const r=await fetch('/duo-execute',{method:'POST',headers:{'Content-Type':'application/json','X-Probe-Nonce':document.querySelector('meta[name=probe-nonce]').content},body:JSON.stringify({confirm:'run-one-internal-fixture'}),signal:abort.signal});
      if(stopped)return;
      const result=await r.json();
      executionStatus.textContent=r.ok&&result.status==='verified'&&result.artifactVerified===true?'Duo test artifact independently verified. Ask Live for current status.':'Execution unverified; inspect test board before any further attempt.';
    }catch{if(!stopped)executionStatus.textContent='Execution unverified; inspect test board. No automatic retry.';}
  };
}
$('change').onclick=()=>{card++;paint()};
window.addEventListener('pagehide',()=>stop());
function report(){ $('evidence').textContent='Events: '+count+'; delegations: '+delegations+'; acknowledged results: '+acks; }
function waitIce(connection) {
  return new Promise((resolve,reject)=>{
    if(connection.iceGatheringState==='complete')return resolve();
    const timeout=setTimeout(()=>{connection.removeEventListener('icegatheringstatechange', listener);reject(new Error('ICE timeout'));},8000);
    function listener(){if(connection.iceGatheringState==='complete'){clearTimeout(timeout);connection.removeEventListener('icegatheringstatechange',listener);resolve();}}
    connection.addEventListener('icegatheringstatechange',listener);
  });
}
$('start').onclick=async()=>{
  const g=++generation; $('start').disabled=true; $('stop').disabled=false;
  $('status').textContent='Requesting microphone permission'; timer=setTimeout(()=>stop('Local 60-second test limit reached'),60000);
  try {
    const localMic=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
    if(stopped||g!==generation){localMic.getTracks().forEach(t=>t.stop());return;}
    mic=localMic; stream=$('card').captureStream(5); pc=new RTCPeerConnection();
    mic.getTracks().forEach(t=>pc.addTrack(t,mic)); stream.getTracks().forEach(t=>pc.addTrack(t,stream));
    pc.ontrack=e=>{$('audio').srcObject=e.streams[0]||new MediaStream([e.track]);$('audio').play().catch(()=>{});};
    pc.onconnectionstatechange=()=>{if(pc.connectionState==='failed'||pc.connectionState==='disconnected')stop('Connection interrupted');};
    events=pc.createDataChannel('oai-events');
    let ready=false;
    events.onmessage=({data})=>{
      if(stopped||g!==generation)return;
      let event;try{event=JSON.parse(data)}catch{return;} count++;
      if(event.type==='session.started'){ready=true;liveReady=true;$('status').textContent='Provider session started — now speak a synthetic test phrase';$('change').disabled=false;if(execButton&&execButton.dataset.mode==='enabled')execButton.disabled=false;}
      if(ready&&event.type==='session.delegation.created'&&event.delegation?.target==='client'&&typeof event.delegation.id==='string'&&!seen.has(event.delegation.id)&&seen.size<20){
        seen.add(event.delegation.id);delegations++;
        const task=setTimeout(async()=>{pending.delete(task);if(stopped||g!==generation||events.readyState!=='open')return;
          let content='Duo status unavailable. No desktop or external action was performed.';
          try {
            const r=await fetch('/duo-status',{method:'POST',headers:{'Content-Type':'application/json','X-Probe-Nonce':document.querySelector('meta[name=probe-nonce]').content},body:JSON.stringify({delegationId:event.delegation.id}),signal:abort.signal});
            if(r.ok){const d=await r.json();const keys=['total','completed','active','waiting','failed','other'];
              if(['duo','fixture'].includes(d.source)&&keys.every(k=>Number.isSafeInteger(d[k])&&d[k]>=0&&d[k]<=1000)&&d.total===keys.slice(1).reduce((s,k)=>s+d[k],0)){
                content=(d.source==='duo'?'Authorized local Duo test project':'Simulated Duo fixture')+': '+keys.map(k=>k+' '+d[k]).join(', ')+'. Read only; no desktop or external action was performed.';
              }
            }
          }catch{}
          if(stopped||g!==generation||events.readyState!=='open')return;
          const id=crypto.randomUUID();sent.add(id);
          events.send(JSON.stringify({type:'session.commentary.append',event_id:id,delegation_id:event.delegation.id,content}));
        },1500);pending.add(task);
      }
      if(event.type==='session.commentary.appended'&&sent.delete(event.client_event_id))acks++;
      if(event.type==='error')stop('Provider reported an error');
      report();
    };
    await pc.setLocalDescription(await pc.createOffer()); await waitIce(pc);
    if(stopped||g!==generation)return;
    $('status').textContent='Exchanging offer with provider';
    const result=await fetch('/session',{method:'POST',headers:{'Content-Type':'application/json','X-Probe-Nonce':document.querySelector('meta[name=probe-nonce]').content},body:JSON.stringify({sdp:pc.localDescription.sdp}),signal:abort.signal});
    if(stopped||g!==generation)return;
    const answer=await result.json();if(!result.ok){stop('Session request failed: '+(answer.providerStatus||answer.error||result.status));return;}
    await pc.setRemoteDescription({type:'answer',sdp:answer.sdp});
  } catch { if(!stopped&&g===generation)stop('Setup or permission failed; no automatic retry'); }
};
