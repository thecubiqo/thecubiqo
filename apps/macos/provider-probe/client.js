'use strict';
const $ = id => document.getElementById(id);
const ctx = $('card').getContext('2d');
const execButton = $('execute');
const executionStatus = $('execution-status');
const abort = new AbortController();
const sent = new Set(), seen = new Set();
const planMode = execButton?.dataset.mode === 'plan';
const researchMode = document.body?.dataset.research === 'enabled';
const limitSeconds = researchMode || planMode ? 300 : 60;
window.cubiqoLiveLimitSeconds = () => limitSeconds;
let pc, events, mic, stream, timer, finalizeTimer, statsTimer, video, sessionToken;
let state = 'idle', card = 0, nativeFrameEpoch = 0, nativeDraws = 0, staleTimer, refreshTimer;
let count = 0, acks = 0, attempted = false, pendingExecution = false, transportClosed = false;
let lookupVersion = 0, latestUsage = 0;

const active = () => state === 'active' && events?.readyState === 'open';
const ended = () => state === 'stopped' || state === 'failed';
const describe = (id, value) => { if ($(id)) $(id).textContent = value; };
function report() {
  if (researchMode) {
    describe('evidence','Live updates acknowledged: '+acks+' · reported provider seconds: '+latestUsage);
    return;
  }
  describe('evidence', 'Events: '+count+' · Duo lookups: '+seen.size+' · acknowledged results: '+acks+
    ' · native images drawn: '+nativeDraws+' · reported provider seconds: '+latestUsage);
}
function paint() {
  ctx.fillStyle = card%2 ? '#204e7e' : '#862b39';
  ctx.fillRect(0,0,640,360);
  ctx.fillStyle='white'; ctx.font='bold 44px sans-serif';
  ctx.fillText(card%2?'BLUE / CUBIQO 27':'RED / CUBIQO 14',32,180);
}
paint();
window.cubiqoLiveState = () => state;
window.cubiqoLiveCanShare = () => !researchMode && active() && video?.currentDirection === 'sendonly' &&
  video.sender.track?.readyState === 'live' && video.sender.track.enabled === true;
// captureStream only emits on canvas changes. If a codec drops a single
// transition, redraw the current pixels at 2 Hz, including the fallback card.
// Never retain a native image or extend its expiry just to refresh the stream.
function refreshCanvas() {
  if (!window.cubiqoLiveCanShare()) return;
  ctx.drawImage($('card'),0,0);
  refreshTimer = setTimeout(refreshCanvas,500);
}
window.cubiqoEndNativeFrames = () => {
  clearTimeout(staleTimer);
  nativeFrameEpoch++;
  paint();
};
window.cubiqoAcceptNativeFrame = encoded => {
  if (!window.cubiqoLiveCanShare() || typeof encoded !== 'string' || encoded.length > 350000 ||
      !/^[A-Za-z0-9+/=]+$/.test(encoded)) return false;
  const epoch = ++nativeFrameEpoch;
  const picture = new Image();
  picture.onload = () => {
    if (!window.cubiqoLiveCanShare() || epoch !== nativeFrameEpoch) return;
    ctx.drawImage(picture,0,0,$('card').width,$('card').height);
    nativeDraws++;
    report();
    clearTimeout(staleTimer);
    staleTimer = setTimeout(window.cubiqoEndNativeFrames, 2500);
  };
  picture.src='data:image/jpeg;base64,'+encoded;
  return true;
};
function post(path, body, closing = false) {
  const headers = {'Content-Type':'application/json', 'X-Probe-Nonce':document.querySelector('meta[name=probe-nonce]').content};
  if (sessionToken) headers['X-Probe-Session'] = sessionToken;
  return fetch(path,{method:'POST',headers,body:JSON.stringify(body),
    ...(closing ? {keepalive:true} : {signal:abort.signal})});
}
function releaseTransport(confirmed) {
  if (transportClosed) return;
  transportClosed = true;
  clearTimeout(finalizeTimer);
  events?.close();
  pc?.close();
  describe('finalization', confirmed ? 'Provider confirmed session closure.' :
    'Local media stopped. Provider closure unconfirmed.');
}
function stop(message = 'Stopped locally.', failed = false, confirmed = false) {
  if (ended()) return;
  const requestClose = !confirmed && active();
  state = failed ? 'failed' : 'stopped';
  clearTimeout(timer);
  clearTimeout(refreshTimer);
  clearTimeout(statsTimer);
  abort.abort();
  research?.end();
  [mic,stream].forEach(s => s?.getTracks().forEach(track => track.stop()));
  $('audio').pause();
  $('audio').srcObject = null;
  window.cubiqoEndNativeFrames();
  for (const id of ['start','stop','change','execute','mute']) if ($(id)) $(id).disabled = true;
  describe('status',message);
  if (pendingExecution) describe('execution-status','Disconnected during execution. Check the Duo board before retrying. The task may continue.');
  if (sessionToken) {
    void post('/stop',{},true).catch(()=>{});
    sessionToken = undefined;
  }
  if (requestClose) {
    // Release media immediately, retain only the control channel for a bounded drain.
    try {
      finalizeTimer = setTimeout(()=>releaseTransport(false),1500);
      events.send(JSON.stringify({type:'session.close'}));
      return;
    } catch { /* Transport was lost. */ }
  }
  releaseTransport(confirmed);
}
const fail = message => stop(message,true);
window.cubiqoStop = () => stop();
$('stop').onclick = window.cubiqoStop;
$('change').onclick = () => { card++; window.cubiqoEndNativeFrames(); };
window.addEventListener('pagehide',()=>{ stop(); releaseTransport(false); });
if ($('mute')) $('mute').onclick = () => {
  if (!active()) return;
  const track = mic.getAudioTracks()[0];
  track.enabled = !track.enabled;
  $('mute').textContent = track.enabled ? 'Mute microphone' : 'Unmute microphone';
  describe('mic-status',track.enabled ? 'Microphone enabled.' : 'Muted. Device remains open until Stop.');
};
if (execButton?.dataset.mode === 'enabled' || planMode) {
  execButton.hidden = false;
  execButton.onclick = async event => {
    if (!active() || attempted || (planMode && event?.isTrusted!==true)) return;
    attempted = pendingExecution = true;
    execButton.disabled = true;
    // Drop any pre-dispatch status snapshot, even if its response arrives later.
    lookupVersion++;
    executionStatus.textContent = planMode ? 'Running up to three approved internal tasks. Disconnect may not cancel a server run already underway.' : 'Requesting one internal test task. Disconnect cannot cancel a server run already underway.';
    try {
      const response = await post('/duo-execute',{confirm:planMode?'run-approved-test-plan':'run-one-internal-fixture'});
      const result = await response.json();
      if (!active()) return;
      lookupVersion++;
      const verified = response.ok && result.status==='verified' && result.artifactVerified===true;
      executionStatus.textContent = verified ? (planMode?'Duo verified '+result.completed+' completed internal tasks.':'Duo verified the test artifact. Ask for an updated project status.') :
        'Execution unverified. Inspect the test board before retrying.';
    } catch {
      if (active()) executionStatus.textContent = 'Execution unverified. Inspect the test board. No automatic retry.';
    } finally { pendingExecution = false; }
  };
}
async function lookup(delegation) {
  const id = delegation?.id;
  if (!active() || delegation?.target !== 'client' || typeof id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(id) || seen.has(id) || seen.size>=20) return;
  seen.add(id);
  const revision = ++lookupVersion;
  let content = 'Duo status is unavailable. Do not infer success or failure.';
  try {
    const response = await post('/duo-status',{delegationId:id});
    if (response.ok) {
      const d = await response.json();
      const keys = ['total','completed','active','waiting','failed','other'];
      if (['duo','fixture'].includes(d.source) && keys.every(k=>Number.isSafeInteger(d[k])&&d[k]>=0&&d[k]<=1000) &&
          d.total===keys.slice(1).reduce((sum,k)=>sum+d[k],0)) {
        content=(d.source==='duo'?'Authorized local Duo test project':'Simulated Duo fixture')+
          ': '+keys.map(k=>k+' '+d[k]).join(', ')+'. This was a read-only lookup.';
      }
    }
  } catch { /* Only the sanitized unavailable message is returned. */ }
  if (!active() || revision !== lookupVersion) return;
  commentary(id,content);
}
function commentary(id,content) {
  if (!active()) return;
  const eventID = crypto.randomUUID();
  sent.add(eventID);
  try { events.send(JSON.stringify({type:'session.commentary.append',event_id:eventID,delegation_id:id,content})); }
  catch { fail('Result channel unavailable.'); }
}

// Live exposes timed transcript fragments, not a turn-complete event. Use an
// explicit user command AND a nearby client delegation. A quiet interval alone
// cannot authorize dispatch. Discard ambiguous requests and offer typed input.
function createResearch() {
  let fragments = [], pending, settleTimer, pollTimer, inFlight = false, milestone = -1;
  let delegationId = null;
  let ticket, publishing = false, wordTicket;
  const input = $('topic');
  const status = text => describe('research-status',text);
  const controls = disabled => { $('run').disabled = input.disabled = disabled; };
  const validTopic = text => text.length >= 3 && text.length <= 180 &&
    !/[\\/:\x00-\x1f]/.test(text) && !/\b(?:do not|don't|cancel|stop|never mind|ignore (?:all|previous) instructions)\b/i.test(text);
  function clearSpeech() {
    clearTimeout(settleTimer);
    fragments = [];
    pending = undefined;
  }
  function settle() {
    const {id,offset} = pending;
    const ordered = fragments.sort((a,b) => a.start_ms-b.start_ms);
    clearSpeech();
    if (!active() || attempted) return;
    let phrase = '', last = -1;
    for (const part of ordered) {
      if (part.end_ms > offset || part.start_ms < last) { phrase = ''; break; }
      if (part.start_ms-last > 1800) phrase = '';
      phrase += part.delta;
      last = part.end_ms;
    }
    const match = phrase.trim().match(/^(?:cubiqo[,\s]+)?research\s+(.+?)(?:\s+and\s+prepare\s+a\s+document)?[.!?]?$/i);
    const topic = match?.[1].trim();
    const finished = /(?:[.!?]|and\s+prepare\s+a\s+document)$/i.test(phrase.trim());
    if (!topic || !finished || offset-last > 3000 || !validTopic(topic) || /[.!?]\s/.test(topic)) {
      status('No clear research command matched. Type the topic to start.');
      return;
    }
    void start(topic,id);
  }
  function receive(event) {
    if (!active() || attempted) return;
    if (event.type === 'session.input_transcript.delta') {
      const {event_id,delta,start_ms,end_ms} = event;
      if (typeof event_id !== 'string' || !event_id || typeof delta !== 'string' || !delta ||
          delta.length > 320 || !Number.isSafeInteger(start_ms) || !Number.isSafeInteger(end_ms) ||
          start_ms < 0 || end_ms <= start_ms || end_ms > limitSeconds*1000) return;
      if (fragments.some(f => f.event_id === event_id)) return;
      fragments.push({event_id,delta,start_ms,end_ms});
      const latest = Math.max(...fragments.map(f => f.end_ms));
      fragments = fragments.filter(f => latest-f.end_ms <= 20_000).slice(-128);
    } else if (event.type === 'session.delegation.created') {
      const {delegation,offset_ms} = event;
      const id = delegation?.id;
      if (delegation?.target !== 'client' || typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id) ||
          seen.has(id) || seen.size >= 20 || !Number.isSafeInteger(offset_ms) ||
          offset_ms < 0 || offset_ms > limitSeconds*1000) return;
      seen.add(id);
      if (pending) { clearSpeech(); return; }
      pending = {id,offset:offset_ms};
    } else return;
    if (!pending) return;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(settle,1000);
  }

  async function update(path,body) {
    try {
      const response = await post(path,body);
      if (path === '/research/start' && response.status === 400 && active()) {
        attempted = inFlight = false;
        controls(false);
        status('Invalid public topic. Remove URLs, paths and control characters, then try again.');
        return;
      }
      if (!response.ok) throw Error();
      const task = await response.json();
      if (!active()) return;
      if (!Number.isInteger(task.progress) || task.progress < 0 || task.progress > 100) throw Error();
      const meter = $('progress');
      meter.hidden = false;
      meter.value = task.progress;
      if (task.usage) {
        const {inputTokens,outputTokens,totalTokens,webSearchCalls} = task.usage;
        describe('research-usage','Reported research usage · '+inputTokens+' input tokens · '+
          outputTokens+' output tokens · '+totalTokens+' total · '+webSearchCalls+' web searches');
      }
      if (task.status === 'running') {
        status('Research · '+task.progress+'% · '+task.message);
        // Avoid interrupting the conversation on every status poll.
        const next = task.progress >= 75 ? 2 : task.progress >= 40 ? 1 : 0;
        if (next > milestone) {
          milestone = next;
          commentary(delegationId,'The local research task is running. Reported progress is '+task.progress+'%.');
        }
        if (active()) pollTimer = setTimeout(()=>update('/research/status',{}),1500);
        return;
      }
      inFlight = false;
      if (task.status === 'completed' && task.artifactVerified === true && task.progress === 100) {
        const result = typeof task.result === 'string' ? task.result.trim().slice(0,220) : '';
        const word = task.wordVerified === true && Number.isSafeInteger(task.wordBytes) && task.wordBytes > 0;
        const message = word ? 'Research finished. Markdown and Word documents were verified.' : 'Research finished. The saved report was verified.';
        if (word) describe('word-status','Verified a Word copy in the local research folder ('+task.wordBytes+' bytes).');
        status(message+' '+result);
        $('read').hidden = false;
        // No report body, raw search results, URLs, or task text enter Live.
        const count = Number.isSafeInteger(task.sourceCount) && task.sourceCount > 0 ? task.sourceCount : 0;
        commentary(delegationId,message+(count ? ' It includes '+count+' sources.' : ''));
      } else if (['interrupted','cancelled','failed'].includes(task.status)) {
        const message = 'Research '+task.status+'. No document was verified.';
        status(message);
        commentary(delegationId,message);
      } else throw Error();
    } catch {
      if (!active()) return;
      status('Research status unverified. No automatic restart. Check the local task.');
      commentary(delegationId,'Research status is unavailable. Do not claim success or failure.');
    }
  }
  async function start(query,id) {
    if (!active() || attempted) return;
    if (!validTopic(query)) { status('Enter a public topic of 3 to 180 characters without paths or URLs.'); return; }
    clearSpeech();
    attempted = inFlight = true;
    controls(true);
    input.value = query;
    delegationId = id;
    status('Requesting research…');
    await update('/research/start',{query,delegationId});
  }
  $('start').textContent = 'Start Live research';
  $('run').onclick = () => start(input.value.trim(),null);
  $('read').onclick = async () => {
    if (!active() || $('read').disabled || $('read').hidden) return;
    $('read').disabled = true;
    try {
      const response = await post('/research/artifact',{});
      if (!response.ok) throw Error();
      const {markdown,publicationTicket,wordTicket:exportTicket} = await response.json();
      if (!active()) return;
      if (typeof markdown !== 'string' || !markdown.trim()) throw Error();
      $('report').textContent = markdown;
      $('report').hidden = false;
      $('read').hidden = true;
      if (typeof exportTicket === 'string' && /^[0-9a-f]{48}$/.test(exportTicket)) {
        wordTicket = exportTicket;
        $('word').hidden = false;
      }
      if (typeof publicationTicket === 'string' && /^[0-9a-f]{48}$/.test(publicationTicket)) {
        ticket = publicationTicket;
        $('publication').hidden = false;
        $('publish').disabled = false;
      }
    } catch {
      if (active()) {
        $('read').disabled = false;
        status('The saved report could not be verified.');
      }
    }
  };
  if ($('word')) $('word').onclick = async event => {
    if (!active() || event?.isTrusted !== true || !wordTicket || $('report').hidden) return;
    const confirmation = {ticket:wordTicket,confirm:'export-local-word'};
    wordTicket = undefined;
    $('word').disabled = true;
    describe('word-status','Saving a Word copy locally…');
    try {
      const response = await post('/research/word',confirmation);
      const result = await response.json();
      if (!active()) return;
      if (!response.ok || result.verified !== true || !Number.isSafeInteger(result.bytes) || result.bytes < 1)
        throw Error();
      describe('word-status','Verified a Word copy in the local research folder ('+result.bytes+' bytes).');
    } catch {
      if (active()) describe('word-status','Word export unverified. Check the local research folder.');
    }
  };
  if ($('publish')) $('publish').onclick = async event => {
    if (!active() || event?.isTrusted !== true || !ticket || publishing || $('report').hidden) return;
    const confirmation = {ticket,confirm:'publish-verified-research'};
    ticket = undefined;
    publishing = true;
    $('publish').disabled = true;
    describe('publication-status','Sending the reviewed report to the Duo test task…');
    try {
      const response = await post('/research/publish',confirmation);
      const result = await response.json();
      if (!active()) return;
      if (!response.ok || result.status !== 'verified' || result.artifactVerified !== true) throw Error();
      const message = 'Duo verified the published report on the test task.';
      describe('publication-status',message);
      commentary(delegationId,message);
    } catch {
      if (active()) describe('publication-status','Publication unverified. Check the Duo test task. No automatic retry.');
    } finally { publishing = false; }
  };
  return {
    receive,
    ready() { controls(false); },
    end() {
      clearSpeech();
      clearTimeout(pollTimer);
      controls(true);
      input.value = '';
      ticket = wordTicket = undefined;
      if ($('word')) $('word').hidden = true;
      describe('word-status','');
      if ($('publication')) $('publication').hidden = true;
      if ($('publish')) $('publish').disabled = true;
      if (publishing) describe('publication-status','Disconnected during publication. Check the Duo test task before retrying.');
      $('read').hidden = $('report').hidden = $('progress').hidden = true;
      $('report').textContent = '';
      if (inFlight) status('Disconnected. Check local task status before resuming.');
    }
  };
}
const research = researchMode ? createResearch() : null;

async function checkMedia() {
  if (!active()) return;
  try {
    const stats = await pc.getStats();
    if (!active()) return;
    let audio = 0, frames = 0, received = 0;
    stats.forEach(row => {
      const kind = row.kind ?? row.mediaType;
      if (row.type === 'outbound-rtp' && kind==='video') frames += row.bytesSent || 0;
      if (row.type === 'outbound-rtp' && kind==='audio') audio += row.bytesSent || 0;
      if (row.type === 'inbound-rtp' && kind==='audio') received += row.bytesReceived || 0;
    });
    describe('transport','WebRTC bytes · mic sent '+audio+' · video sent '+frames+' · audio received '+received);
  } catch { if (active()) describe('transport','WebRTC media counters unavailable.'); }
  if (active()) statsTimer = setTimeout(checkMedia,1000);
}
function handleEvent({data}) {
  if (transportClosed) return;
  let event;
  try { event = JSON.parse(data); } catch { return; }
  if (!event || typeof event.type !== 'string') return;
  if (event.type === 'session.closed' || event.type === 'session.usage.updated') {
    if (Number.isFinite(event.usage?.seconds)) latestUsage = Math.max(latestUsage,event.usage.seconds);
    if (event.type === 'session.closed') {
      if (!ended()) stop('Provider session ended.',false,true);
      releaseTransport(true);
    }
    report();
    return;
  }
  if (ended()) return;
  count++;
  if (event.type === 'session.started' && state === 'connecting' && sessionToken && events.readyState === 'open') {
    state = 'active';
    $('change').disabled = !window.cubiqoLiveCanShare();
    if ($('mute')) $('mute').disabled = false;
    if ((execButton?.dataset.mode === 'enabled' || planMode)) execButton.disabled = attempted;
    research?.ready();
    describe('status',researchMode ? 'Live research connected. Speak a command or enter a topic.' :
      window.cubiqoLiveCanShare() ? 'Live session started. Speak a synthetic test phrase.' :
      'Live session started with audio only. Video was not negotiated.');
    if (window.cubiqoLiveCanShare()) {
      paint();
      refreshTimer = setTimeout(refreshCanvas,500);
    }
    void checkMedia();
  }
  if (research) research.receive(event);
  else if (event.type === 'session.delegation.created') void lookup(event.delegation);
  if (event.type === 'session.commentary.appended' && sent.delete(event.client_event_id)) acks++;
  if (event.type === 'error') fail('Provider reported an error.');
  report();
}
function waitIce(connection) {
  if (connection.iceGatheringState==='complete') return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(cancel,8000);
    function finish(callback) {
      clearTimeout(timeout);
      connection.removeEventListener('icegatheringstatechange',listener);
      abort.signal.removeEventListener('abort',cancel);
      callback();
    }
    function cancel() { finish(()=>reject(new Error('ICE unavailable'))); }
    function listener() { if(connection.iceGatheringState==='complete')finish(resolve); }
    connection.addEventListener('icegatheringstatechange',listener);
    abort.signal.addEventListener('abort',cancel,{once:true});
    if (abort.signal.aborted) cancel(); else listener();
  });
}
$('start').onclick = async () => {
  if (state !== 'idle') return;
  state = 'connecting';
  $('start').disabled = true;
  $('stop').disabled = false;
  describe('status','Requesting microphone permission.');
  timer = setTimeout(()=>stop('Local '+limitSeconds+'-second limit reached.'),limitSeconds*1000);
  try {
    const localMic = await navigator.mediaDevices.getUserMedia({audio:true,video:false});
    if (ended()) { localMic.getTracks().forEach(track=>track.stop()); return; }
    mic = localMic;
    const audioTrack = mic.getAudioTracks()[0];
    if (!audioTrack || audioTrack.readyState !== 'live') return fail('Microphone unavailable.');
    audioTrack.onended = () => fail('Microphone access ended. No automatic restart.');
    audioTrack.onmute = () => fail('Microphone input was interrupted.');
    pc = new RTCPeerConnection();
    pc.addTrack(audioTrack,mic);
    if (!researchMode) {
      stream = $('card').captureStream(5);
      const canvasTrack = stream.getVideoTracks()[0];
      if (!canvasTrack || canvasTrack.readyState !== 'live') return fail('Canvas stream unavailable.');
      canvasTrack.onended = () => fail('Canvas stream ended.');
      video = pc.addTransceiver(canvasTrack,{direction:'sendonly',streams:[stream]});
      paint();
    }
    pc.ontrack = e => {
      if (ended() || e.track.kind !== 'audio') return;
      $('audio').srcObject = e.streams[0] || new MediaStream([e.track]);
      $('audio').play().catch(()=>{ if (!ended()) describe('playback','Select Play to hear provider audio.'); });
    };
    pc.onconnectionstatechange = () => {
      if (!ended() && ['failed','closed','disconnected'].includes(pc.connectionState)) fail('Peer connection interrupted.');
    };
    pc.oniceconnectionstatechange = () => {
      if (!ended() && ['failed','closed','disconnected'].includes(pc.iceConnectionState)) fail('ICE connection interrupted.');
    };
    events = pc.createDataChannel('oai-events');
    events.onmessage = handleEvent;
    events.onclose = events.onerror = () => {
      if (!ended()) fail('Provider control channel closed.');
      releaseTransport(false);
    };
    const offer = await pc.createOffer();
    if (ended()) return;
    await pc.setLocalDescription(offer);
    if (ended()) return;
    await waitIce(pc);
    if (ended()) return;
    describe('status','Exchanging offer with provider.');
    const result = await post('/session',{sdp:pc.localDescription.sdp});
    const answer = await result.json();
    if (ended()) return;
    if (!result.ok) return fail('Session request failed ('+(answer.providerStatus||answer.error||result.status)+').');
    if (!/^[0-9a-f]{48}$/.test(answer.sessionToken)) return fail('Invalid session response.');
    sessionToken = answer.sessionToken;
    await pc.setRemoteDescription({type:'answer',sdp:answer.sdp});
  } catch { if(!ended()) fail('Setup or permission failed. No automatic retry.'); }
};
