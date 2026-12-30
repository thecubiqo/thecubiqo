"""Offline browser → real Node broker → local WebRTC peer. No keys or devices.

Use Node 22+, Python 3.10+ and Chromium with H.264 support.
Install with python -m pip install playwright && python -m playwright install chromium.
Run python webrtc-loopback.py [provider-probe-directory].
CHROMIUM_PATH may point to an existing Chromium executable.
"""

import json
import os
import select
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from zipfile import ZipFile

from playwright.sync_api import sync_playwright

# Only the external provider and Duo calls are simulated. The Node broker
# exchanges SDP with the local answering peer through ephemeral pipes.
BROKER = """
import { createInterface } from 'node:readline';
import { createProbe } from './server.mjs';
const port = Number(process.argv[1]);
const lines = createInterface({input:process.stdin});
globalThis.fetch = async () => { throw Error('No external fetch allowed'); };
let research, publishResearch;
if (process.argv[2]) {
  const {createResearchBroker} = await import('./research-task.mjs');
  const {runResearch} = await import('./research.mjs');
  research = await createResearchBroker({runDirectory:process.argv[2],worker:params =>
    runResearch(params,{env:{CUBIQO_RESEARCH_TEST_KEY:'fake-only'},fetchImpl:async(url,opts) => {
      if (url !== 'https://api.openai.com/v1/responses' || JSON.parse(opts.body).input !== 'urban trees')
        throw Error('Unexpected research command');
      await new Promise(done => setTimeout(done,1850)); // keep the conversation open while polling
      const links = ['https://example.org/a','https://example.org/b'];
      const text = 'Test finding. [1] and [2]';
      return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:40,total_tokens:140},output:[
        {type:'web_search_call',status:'completed',action:{type:'search',sources:links.map(url => ({type:'url',url}))}},
        {type:'message',status:'completed',role:'assistant',content:[{type:'output_text',text,
          annotations:links.map((url,i) => ({type:'url_citation',title:'Source '+i,url,
            start_index:i ? text.indexOf('[2]') : text.indexOf('[1]'),
            end_index:(i ? text.indexOf('[2]') : text.indexOf('[1]'))+3}))}]}
      ]});
    }})
  });
  if (process.argv[3] === 'publish') {
    const {createDuoResearchPublisher} = await import('./duo-research.mjs');
    const {createHash} = await import('node:crypto');
    const env = {
      CUBIQO_LIVE_RESEARCH_ENABLED:'true',CUBIQO_NATIVE_DUO_TEST_ENABLED:'true',
      CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED:'true',CUBIQO_DUO_TEST_ACCESS_TOKEN:'fake-user-token',
      CUBIQO_DUO_TEST_PROJECT_ID:'00000000-1111-4222-8333-444444444444',
      CUBIQO_DUO_TEST_TASK_ID:'00000000-1111-4222-8333-555555555555'
    };
    let publishes=0;
    publishResearch = createDuoResearchPublisher({env,fetchImpl:async(url,opts)=>{
      const {taskId} = await research.status();
      const {markdown} = await research.readArtifact({taskId});
      const sha256 = createHash('sha256').update(markdown).digest('hex');
      const body = JSON.parse(opts.body);
      if (++publishes !== 1 || url !== 'http://127.0.0.1:3000/api/duo/runtime-research' ||
          opts.method !== 'POST' || opts.redirect !== 'error' || opts.headers.Authorization !== 'Bearer fake-user-token' ||
          body.projectID !== env.CUBIQO_DUO_TEST_PROJECT_ID || body.taskID !== env.CUBIQO_DUO_TEST_TASK_ID ||
          body.confirm !== 'publish-verified-research' || body.markdown !== markdown || body.sha256 !== sha256)
        throw Error('Unexpected Duo publication');
      return Response.json({status:'verified',artifactVerified:true,sha256});
    }});
  }
}
const server = createProbe({
  port, key:'local-fake-key', research, publishResearch,
  duo:{
    mode:'local-duo',
    read:async () => ({source:'fixture',total:2,completed:1,active:1,waiting:0,failed:0,other:0}),
    execute:async () => ({status:'verified',artifactVerified:true})
  },
  fetchImpl:async (url, options) => {
    const {session,transport} = JSON.parse(options.body);
    if (url !== 'https://api.openai.com/v1/live/sessions' || options.method !== 'POST' ||
        session.model !== 'gpt-live-1.2' || session.delegation.type !== 'client' ||
        transport.type !== 'webrtc') throw Error('Unexpected Live request');
    const answer = new Promise(resolve => lines.once('line', resolve));
    process.stdout.write(JSON.stringify(transport.sdp) + '\\n');
    return Response.json({session:{id:'live_test'},transport:{type:'webrtc',sdp:JSON.parse(await answer)}},
                         {status:201});
  }
});
server.listen(port,'127.0.0.1',() => console.log('ready'));
"""

# A second real peer in the browser, with no STUN/TURN server. The return
# audio uses a second Chromium test track. Decode video to check actual pixels.
ANSWER = """
async ({sdp, forceH264}) => {
  const remote = window.remote = new RTCPeerConnection({iceServers: []});
  const output = document.createElement('video');
  output.muted = true;
  const pixel = document.createElement('canvas').getContext('2d', {willReadFrequently:true});
  window.color = () => {
    if (output.readyState < 2) return 'none';
    pixel.drawImage(output,0,0);
    const [r,g,b] = pixel.getImageData(8,8,1,1).data;
    return g>150 && r<80 ? 'green' : r>100 && g<90 && b<100 ? 'red' : 'other';
  };
  remote.ontrack = e => {
    if (e.track.kind === 'video') {
      output.srcObject = new MediaStream([e.track]);
      output.play();
    }
  };
  window.replies = [];
  remote.ondatachannel = e => {
    const channel = window.channel = e.channel;
    window.emitEvent = event => channel.send(JSON.stringify(event));
    channel.onmessage = ({data}) => {
      const msg = JSON.parse(data);
      replies.push(msg);
      if (msg.type === 'session.commentary.append')
        emitEvent({type:'session.commentary.appended',client_event_id:msg.event_id});
      if (msg.type === 'session.close')
        emitEvent({type:'session.closed',usage:{seconds:4}});
    };
  };
  await remote.setRemoteDescription({type:'offer',sdp});
  if (forceH264) {
    const codecs = RTCRtpReceiver.getCapabilities('video').codecs.filter(c => c.mimeType === 'video/H264');
    if (!codecs.length || !sdp.includes(' H264/90000')) throw Error('Test requires Chromium with H.264');
    const receiver = remote.getTransceivers().find(t => t.receiver.track.kind === 'video');
    receiver.setCodecPreferences(codecs);
  }
  const stream = await navigator.mediaDevices.getUserMedia({audio:true,video:false});
  remote.addTrack(stream.getAudioTracks()[0],stream);
  await remote.setLocalDescription(await remote.createAnswer());
  if (remote.iceGatheringState !== 'complete') await new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(Error('answer ICE timeout')),8000);
    remote.onicegatheringstatechange = () => {
      if (remote.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); }
    };
  });
  return remote.localDescription.sdp;
}
"""


def read_line(process):
    if not select.select([process.stdout], [], [], 12)[0]:
        raise TimeoutError("No reply from local broker")
    line = process.stdout.readline()
    if not line:
        raise RuntimeError("Local broker stopped unexpectedly")
    return line.strip()


def run(browser, root, force_h264=False, research_dir="", publish=False):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    # Separate process per codec preserves the production one-attempt rule.
    with subprocess.Popen(
        ["node", "--input-type=module", "-e", BROKER, str(port), research_dir,
         "publish" if publish else "local"], cwd=root,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env={"PATH": os.environ["PATH"]},
    ) as process:
        try:
            assert read_line(process) == "ready"
            page = browser.new_page(service_workers="block", permissions=["microphone"])
            try:
                exercise(page, process, origin, force_h264, bool(research_dir), publish)
                if research_dir:
                    files = list(Path(research_dir).glob("*.docx"))
                    assert len(files) == 1
                    with ZipFile(files[0]) as document:
                        assert b"urban trees" in document.read("word/document.xml")
            finally:
                page.close()
        finally:
            process.terminate()


def exercise(page, process, origin, force_h264, research, publish):
    page.set_default_timeout(12_000)
    errors, calls = [], []
    page.on("pageerror", lambda err: errors.append(str(err)))

    def restrict(route):
        if route.request.url.startswith(origin + "/"):
            return route.continue_()
        errors.append("Unexpected non-loopback request")
        return route.abort()

    def record(response):
        if response.request.method == "POST":
            calls.append((response.url.removeprefix(origin), response.status))

    page.route("**/*", restrict)
    page.on("response", record)
    assert page.goto(origin).status == 200
    evaluate = page.evaluate

    # The broker CSP forbids eval(), including Playwright's wait_for_function.
    # Poll via DevTools without bypassing or weakening the page's policy.
    def wait(expression):
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            if evaluate(expression):
                return
            page.wait_for_timeout(50)
        raise TimeoutError(f"{expression}: {page.inner_text('#status')}")

    nonce = page.locator('meta[name=probe-nonce]').get_attribute("content")

    def reject(token, status, error):
        for path, body in [
            ("/duo-status", {"delegationId": "denied"}),
            ("/duo-execute", {"confirm": "run-one-internal-fixture"}),
        ]:
            response = page.request.post(origin + path, data=body, max_redirects=0, headers={
                "Origin": origin, "X-Probe-Nonce": nonce, "X-Probe-Session": token,
            })
            assert response.status == status and response.json()["error"] == error

    reject("0" * 48, 409, "session_inactive")
    evaluate("""() => {
        const c = document.createElement('canvas');
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#00ff00';
        ctx.fillRect(0,0,c.width,c.height);
        window.frameJPEG = c.toDataURL('image/jpeg').split(',')[1];
    }""")
    assert evaluate("cubiqoLiveState() === 'idle' && !cubiqoAcceptNativeFrame(frameJPEG)")
    # Keep the Playwright event loop running until it has forwarded the offer.
    with page.expect_request(origin + "/session"):
        page.click("#start")
    deadline = time.monotonic() + 12
    while not select.select([process.stdout], [], [], 0)[0]:
        if time.monotonic() >= deadline or evaluate("cubiqoLiveState() === 'failed'"):
            raise TimeoutError(page.inner_text("#status"))
        page.wait_for_timeout(25)
    offer = json.loads(read_line(process))
    answer = evaluate(ANSWER, {"sdp": offer, "forceH264": force_h264})
    print(json.dumps(answer), file=process.stdin, flush=True)
    wait("window.channel?.readyState === 'open' || cubiqoLiveState() === 'failed'")
    assert evaluate("cubiqoLiveState() === 'connecting' && !cubiqoAcceptNativeFrame(frameJPEG)"), page.inner_text("#status")
    evaluate("emitEvent({type:'session.started'})")
    if research:
        assert "m=video" not in offer
        wait("cubiqoLiveState() === 'active'")
        assert evaluate("cubiqoLiveLimitSeconds() === 300 && !cubiqoLiveCanShare()")
        evaluate("""() => {
            const fragment = (id,delta,start_ms,end_ms) =>
                emitEvent({type:'session.input_transcript.delta',event_id:id,delta,start_ms,end_ms});
            emitEvent({type:'session.output_transcript.delta',event_id:'ignore',delta:'Research stocks.',
                       start_ms:1,end_ms:100});
            fragment('first','Cubiqo, research urban',200,1200);
            const event = {type:'session.delegation.created',delegation:{id:'job_1',target:'client'},
                           offset_ms:2100};
            emitEvent(event);
            emitEvent(event);
            fragment('last',' trees and prepare a document.',1200,2000);
        }""")
        wait("replies.length >= 1")
        assert evaluate("replies[0].content.includes('running') && !document.querySelector('#mute').disabled")
        page.click("#mute")
        assert evaluate("!mic.getAudioTracks()[0].enabled")
        page.click("#mute")
        wait("!document.querySelector('#read').hidden")
        wait("replies.at(-1).content.includes('2 sources')")
        assert "140 total" in page.inner_text("#research-usage")
        assert not page.is_visible("#publish") and not page.is_visible("#word")
        assert evaluate("replies.every(r => r.delegation_id === 'job_1' && r.type === 'session.commentary.append')")
        page.click("#read")
        wait("document.querySelector('#report').textContent.includes('# urban trees')")
        page.click("#word")
        wait("document.querySelector('#word-status').textContent.includes('Verified a Word copy')")
        assert page.is_disabled("#word")
        assert page.is_visible("#publish") == publish
        if publish:
            # Programmatic clicks and another model delegation cannot publish.
            evaluate("""() => {
                document.querySelector('#publish').click();
                emitEvent({type:'session.delegation.created',offset_ms:5000,
                           delegation:{id:'job_2',target:'client'}});
            }""")
            assert not page.is_disabled("#publish")
            assert not any(path == "/research/publish" for path,_ in calls)
            page.click("#publish")
            wait("document.querySelector('#publication-status').textContent.includes('Duo verified')")
            wait("replies.at(-1).content.includes('Duo verified')")
            assert page.is_disabled("#publish")
            assert evaluate("!JSON.stringify(replies).includes('urban trees')")
        assert calls.count(("/research/publish", 200)) == int(publish)
        assert calls.count(("/research/word", 200)) == 1
        with page.expect_response(origin + "/stop") as response:
            page.click("#stop")
        assert response.value.status == 200
        wait("pc.connectionState === 'closed'")
        assert calls.count(("/research/start", 200)) == 1
        assert calls.count(("/research/status", 200)) >= 1
        assert calls.count(("/research/artifact", 200)) == 1
        assert all(status == 200 and not path.startswith("/duo") for path,status in calls), calls
        assert not errors, errors
        print("PASS: audio-only research, late transcript, one task, Word export and STOP,",
              "simulated Duo publication verified" if publish else "Duo disabled")
        return
    wait("cubiqoLiveCanShare()")
    token = evaluate("sessionToken")
    reject("0" * 48, 403, "session_mismatch")
    wait("""async () => {
        const stats = [...(await remote.getStats()).values()];
        return ['audio','video'].every(kind => stats.some(row => row.type === 'inbound-rtp' &&
            row.kind === kind && row.packetsReceived > 0));
    }""")
    wait("color() === 'red'")
    wait("""() => {
        const line = document.querySelector('#transport').textContent;
        return /mic sent [1-9]/.test(line) && /video sent [1-9]/.test(line) && /audio received [1-9]/.test(line);
    }""")
    codec = evaluate("""async () => {
        const stats = await remote.getStats();
        const row = [...stats.values()].find(r => r.type === 'inbound-rtp' && r.kind === 'video');
        return stats.get(row.codecId).mimeType;
    }""")
    if force_h264:
        assert codec == "video/H264", codec
    print("PASS:", codec, page.inner_text("#transport"))
    page.click("#mute")
    assert evaluate("!mic.getAudioTracks()[0].enabled")
    page.click("#mute")
    assert evaluate("mic.getAudioTracks()[0].enabled")
    assert evaluate("cubiqoAcceptNativeFrame(frameJPEG)")
    wait("color() === 'green'")
    wait("color() === 'red'")
    print("PASS: microphone mute, native frame gating, decoded JPEG and stale-frame fallback")
    evaluate("""() => {
        const msg = {type:'session.delegation.created',delegation:{id:'lookup-1',target:'client'}};
        emitEvent(msg);
        emitEvent(msg);
    }""")
    wait("document.querySelector('#evidence').textContent.includes('acknowledged results: 1')")
    assert evaluate("""replies.length === 1 && replies[0].delegation_id === 'lookup-1' &&
        replies[0].content.includes('Simulated Duo fixture: total 2, completed 1, active 1')""")
    assert calls == [("/session", 200), ("/duo-status", 200)], calls
    page.click("#execute")
    wait("document.querySelector('#execution-status').textContent.includes('Duo verified')")
    assert page.is_disabled("#execute")
    print("PASS: one duplicate-suppressed delegation, acknowledged commentary, manual fixture execution")
    # Measure only the synchronous local click handler. This excludes network
    # closure, broker acknowledgement and the OS device indicator.
    evaluate("""() => {
        const stop = document.querySelector('#stop');
        stop.addEventListener('click', () => { window.beforeStop = performance.now() }, {capture:true});
        stop.addEventListener('click', () => {
            window.stopMillis = performance.now() - window.beforeStop;
            window.localEnded = [mic, stream].every(s => s.getTracks().every(t => t.readyState === 'ended'));
        });
    }""")
    with page.expect_response(origin + "/stop") as response:
        page.click("#stop")
    # Keepalive fetches need not expose their bodies to DevTools. Verify the
    # server status here and test the saved session token again below.
    assert response.value.status == 200
    assert evaluate("window.localEnded === true")
    print(f"PASS: tracks ended synchronously in {evaluate('window.stopMillis'):.2f} ms")
    assert evaluate("""cubiqoLiveState() === 'stopped' && !cubiqoAcceptNativeFrame(frameJPEG) &&
        [mic,stream].every(s=>s.getTracks().every(t=>t.readyState==='ended')) &&
        document.querySelector('#audio').srcObject === null""")
    evaluate("cubiqoStop()")
    wait("pc.connectionState === 'closed' && document.querySelector('#finalization').textContent.includes('confirmed session closure')")
    assert evaluate("replies.filter(r=>r.type === 'session.close').length === 1")
    reject(token, 409, "session_inactive")
    assert calls == [(path, 200) for path in ("/session", "/duo-status", "/duo-execute", "/stop")], calls
    assert not errors, errors
    print("PASS: four broker HTTP 200s, inactive/mismatched session denied, STOP closed and revoked")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("This test requires Python assertions enabled.")
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
                  "--allow-loopback-in-peer-connection",
                  "--disable-background-networking", "--mute-audio"],
        )
        try:
            print("Testing Chromium", chromium.version, "with real broker, fake media and local peers")
            run(chromium, target, force_h264=False)
            run(chromium, target, force_h264=True)
            for publish in (False, True):
                with tempfile.TemporaryDirectory() as directory:
                    run(chromium, target, research_dir=directory, publish=publish)
        finally:
            chromium.close()
