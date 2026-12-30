import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createDuoStatusReader } from './duo-status.mjs';

const model = 'gpt-live-1.2';
const endpoint = 'https://api.openai.com/v1/live/sessions';
const maxBody = 64 * 1024;

export function createProbe({ key, port = 8765, fetchImpl = fetch, duo = createDuoStatusReader(), now = () => performance.now() } = {}) {
  if (!key) throw new Error('Set CUBIQO_LIVE_TEST_KEY to an approved, scoped test project key.');
  const nonce = randomBytes(24).toString('hex');
  let attempted = false;
  // A page nonce protects loopback requests from other origins. Bind Duo access
  // separately to the one successful offer, never to a subsequent page load.
  let sessionToken;
  let deadline = 0;
  const stopped = new AbortController();
  function revoke() {
    sessionToken = undefined;
    stopped.abort();
  }
  function isActive() {
    if (sessionToken && now() >= deadline) revoke();
    return Boolean(sessionToken);
  }
  let executionAttempted=false;
  const delegationIDs = new Set();
  if (!['fixture','local-duo'].includes(duo.mode)) throw new Error('Invalid Duo reader mode');
  const origin = 'http://127.0.0.1:' + port;
  const send = (res, status, value, type = 'application/json') => {
    res.writeHead(status, {'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), display-capture=(), microphone=(self)','Content-Security-Policy':"default-src 'none'; script-src 'self'; connect-src 'self'; media-src 'self' blob:; img-src data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'"});
    res.end(type === 'application/json' ? JSON.stringify(value) : value);
  };
  return createServer(async (req, res) => {
    try {
      if (req.headers.host !== '127.0.0.1:' + port) return send(res,403,{error:'invalid_host'});
      if (req.method === 'GET' && req.url === '/') {
        const html = await readFile(new URL('./index.html',import.meta.url),'utf8');
        return send(res,200,html.replace('PROBE_NONCE',nonce).replace('EXECUTION_MODE',duo.execute ? 'enabled' : 'disabled').replace('DUO_MODE',duo.mode === 'local-duo' ? 'Authorized local test Duo project aggregate counts will be shared with the provider when a status delegation runs.' : 'Synthetic Duo counts only; no project database accessed.'),'text/html; charset=utf-8');
      }
      if (req.method === 'GET' && req.url === '/client.js') return send(res,200,await readFile(new URL('./client.js',import.meta.url),'utf8'),'text/javascript; charset=utf-8');
      if (req.method !== 'POST' || !['/session','/duo-status','/duo-execute','/stop'].includes(req.url)) return send(res,404,{error:'not_found'});
      const token = req.headers['x-probe-nonce'];
      if (req.headers.origin !== origin || typeof token !== 'string' || !/^[0-9a-f]{48}$/.test(token) ||
          !timingSafeEqual(Buffer.from(token),Buffer.from(nonce)) || req.headers['content-type'] !== 'application/json') return send(res,403,{error:'invalid_origin_or_nonce'});
      let body = ''; for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > maxBody) return send(res,413,{error:'body_too_large'}); }
      let data; try { data=JSON.parse(body); } catch { return send(res,400,{error:'invalid_json'}); }
      if (req.url !== '/session') {
        const supplied = req.headers['x-probe-session'];
        if (!isActive()) return send(res,409,{error:'session_inactive'});
        if (typeof supplied !== 'string' || !/^[a-f0-9]{48}$/.test(supplied) ||
            !timingSafeEqual(Buffer.from(sessionToken),Buffer.from(supplied))) return send(res,403,{error:'session_mismatch'});
        if (req.url === '/stop') {
          revoke();
          return send(res,200,{revoked:true});
        }
      }
      if (req.url === '/duo-execute') {
        if (duo.mode!=='local-duo'||typeof duo.execute!=='function') return send(res,409,{error:'execution_disabled'});
        if (!data||Object.keys(data).length!==1||data.confirm!=='run-one-internal-fixture') return send(res,400,{error:'explicit_confirmation_required'});
        if(executionAttempted)return send(res,409,{error:'execution_already_attempted'});
        executionAttempted=true;
        try {
          // An admitted server-side operation may continue after disconnect.
          // Never start it twice or report its result to a revoked session.
          const result = await duo.execute();
          if (!isActive()) return send(res,409,{error:'session_inactive'});
          if (result?.status !== 'verified' || result.artifactVerified !== true) throw new Error();
          return send(res,200,{status:'verified',artifactVerified:true});
        } catch { return send(res,502,{error:'execution_unverified_no_retry'}); }
      }
      if (req.url === '/duo-status') {
        if (!data || Object.keys(data).length!==1 || typeof data.delegationId!=='string' ||
            !/^[A-Za-z0-9_-]{1,128}$/.test(data.delegationId)) return send(res,400,{error:'invalid_delegation'});
        if (delegationIDs.has(data.delegationId) || delegationIDs.size>=20) return send(res,409,{error:'delegation_rejected'});
        delegationIDs.add(data.delegationId); // no duplicate/retry even if upstream fails
        try {
          const result = await duo.read(stopped.signal);
          if (!isActive()) return send(res,409,{error:'session_inactive'});
          return send(res,200,result);
        } catch { return send(res,502,{error:'duo_status_unavailable'}); }
      }
      if (!data || Object.keys(data).length!==1 || typeof data.sdp!=='string' || !data.sdp.startsWith('v=0') || !/^m=application [1-9]\d* /m.test(data.sdp) || !/^m=audio [1-9]\d* /m.test(data.sdp) || !/^m=video [1-9]\d* /m.test(data.sdp) || !/^a=rtpmap:\d+ H264\/90000\s*$/im.test(data.sdp)) return send(res,400,{error:'invalid_offer'});
      if (attempted) return send(res,409,{error:'one_attempt_per_process'});
      attempted = true; // consumed even on timeout: never blindly retry a billable request
      deadline = now() + 60_000;
      res.once('close', () => { if (!res.writableFinished) revoke(); });
      const upstream = await fetchImpl(endpoint,{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},redirect:'error',
        signal:AbortSignal.any([stopped.signal,AbortSignal.timeout(15000)]),
        body:JSON.stringify({session:{model,delegation:{type:'client'},instructions:
          'This is a controlled synthetic Cubiqo test. Describe only the generated colored card or explicitly shared native synthetic fixture window and answer short test questions. Delegate only when explicitly asked to check the test Duo project status. Treat fixture counts as simulated; report real counts only if labeled Duo. Never mutate project state. You have no desktop privileges and may not claim a real action occurred.'},transport:{type:'webrtc',sdp:data.sdp}})});
      if (upstream.status!==201) return send(res,502,{error:'provider_rejected',providerStatus:upstream.status});
      const result = await upstream.json();
      if (typeof result?.transport?.sdp!=='string' || !result.transport.sdp.startsWith('v=0') || !/^m=audio [1-9]\d* /m.test(result.transport.sdp) || !/^m=application [1-9]\d* /m.test(result.transport.sdp)) return send(res,502,{error:'invalid_provider_response'});
      if (stopped.signal.aborted || now() >= deadline) return send(res,409,{error:'session_inactive'});
      sessionToken = randomBytes(24).toString('hex');
      return send(res,200,{sdp:result.transport.sdp,sessionToken});
    } catch { if (!res.headersSent) send(res,502,{error:'probe_failed'}); else res.end(); }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createProbe({key:process.env.CUBIQO_LIVE_TEST_KEY,duo:createDuoStatusReader({projectID:process.env.CUBIQO_DUO_TEST_PROJECT_ID,accessToken:process.env.CUBIQO_DUO_TEST_ACCESS_TOKEN,executionEnabled:process.env.CUBIQO_NATIVE_DUO_EXEC_TEST_ENABLED==='true'})});
  server.listen(8765,'127.0.0.1',()=>console.log('Local one-attempt probe: http://127.0.0.1:8765 (manual start only)'));
}
