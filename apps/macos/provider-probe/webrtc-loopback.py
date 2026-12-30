"""Offline Chromium WebRTC smoke test. No API keys, real microphone or desktop.

Install with python -m pip install playwright && python -m playwright install chromium
Run python webrtc-loopback.py [directory-containing-client.js-and-index.html].
CHROMIUM_PATH may point to an existing Chromium executable.
"""

import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

ORIGIN = "http://127.0.0.1:32198"
TOKEN = "a" * 48
NONCE = "loopback-only"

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


def run(browser, root, force_h264):
    html = (root / "index.html").read_text().replace("PROBE_NONCE", NONCE)
    html = html.replace("DUO_MODE", "Local fixture").replace("EXECUTION_MODE", "enabled")
    page = browser.new_page(service_workers="block", permissions=["microphone"])
    page.set_default_timeout(12_000)
    errors, calls = [], []
    page.on("pageerror", lambda err: errors.append(str(err)))

    def intercept(route):
        request = route.request
        path = request.url.removeprefix(ORIGIN)
        if request.method == "GET" and path == "/":
            return route.fulfill(content_type="text/html", body=html)
        if request.method == "GET" and path == "/client.js":
            return route.fulfill(content_type="application/javascript", path=root / "client.js")
        if request.method != "POST" or path not in ("/session", "/duo-status", "/duo-execute", "/stop"):
            errors.append("Unexpected HTTP request")
            return route.abort()
        calls.append(path)
        assert request.headers["x-probe-nonce"] == NONCE
        body = request.post_data_json
        if path == "/session":
            assert "x-probe-session" not in request.headers
            sdp = page.evaluate(ANSWER, {"sdp": body["sdp"], "forceH264": force_h264})
            return route.fulfill(json={"sdp": sdp, "sessionToken": TOKEN})
        assert request.headers["x-probe-session"] == TOKEN
        if path == "/duo-status":
            assert body == {"delegationId": "lookup-1"}
            return route.fulfill(json=dict(source="fixture", total=2, completed=1, active=1,
                                           waiting=0, failed=0, other=0))
        if path == "/duo-execute":
            assert body == {"confirm": "run-one-internal-fixture"}
            return route.fulfill(json={"status": "verified", "artifactVerified": True})
        assert body == {}
        return route.fulfill(json={"ok": True})

    page.route("**/*", intercept)
    page.goto(ORIGIN)
    evaluate, wait = page.evaluate, page.wait_for_function
    evaluate("""() => {
        const c = document.createElement('canvas');
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#00ff00';
        ctx.fillRect(0,0,c.width,c.height);
        window.frameJPEG = c.toDataURL('image/jpeg').split(',')[1];
    }""")
    assert evaluate("cubiqoLiveState() === 'idle' && !cubiqoAcceptNativeFrame(frameJPEG)")
    page.click("#start")
    wait("window.channel?.readyState === 'open' || cubiqoLiveState() === 'failed'")
    assert evaluate("cubiqoLiveState() === 'connecting' && !cubiqoAcceptNativeFrame(frameJPEG)"), page.inner_text("#status")
    evaluate("emitEvent({type:'session.started'})")
    wait("cubiqoLiveCanShare()")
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
    assert calls == ["/session", "/duo-status"]
    page.click("#execute")
    wait("document.querySelector('#execution-status').textContent.includes('Duo verified')")
    assert page.is_disabled("#execute")
    print("PASS: one duplicate-suppressed delegation, acknowledged commentary, manual fixture execution")
    with page.expect_request(ORIGIN + "/stop"):
        page.click("#stop")
    assert evaluate("""cubiqoLiveState() === 'stopped' && !cubiqoAcceptNativeFrame(frameJPEG) &&
        [mic,stream].every(s=>s.getTracks().every(t=>t.readyState==='ended')) &&
        document.querySelector('#audio').srcObject === null""")
    evaluate("cubiqoStop()")
    wait("pc.connectionState === 'closed' && document.querySelector('#finalization').textContent.includes('confirmed session closure')")
    assert evaluate("replies.filter(r=>r.type === 'session.close').length === 1")
    assert calls == ["/session", "/duo-status", "/duo-execute", "/stop"]
    assert not errors, errors
    print("PASS: STOP ended local tracks, closed once with confirmation and requested session revocation")
    page.close()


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
            print("Testing Chromium", chromium.version, "with synthetic media and simulated endpoints")
            run(chromium, target, force_h264=False)
            run(chromium, target, force_h264=True)
        finally:
            chromium.close()
