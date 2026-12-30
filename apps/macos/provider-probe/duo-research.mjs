// Server only. The Live page never receives Duo credentials or chooses a destination.
import {createHash,randomUUID} from 'node:crypto';

const url = 'http://127.0.0.1:3000/api/duo/runtime-research';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const publicationConfirmation = 'publish-verified-research';
export const reportDigest = markdown => createHash('sha256').update(markdown,'utf8').digest('hex');

export function createDuoResearchPublisher({env = process.env, fetchImpl = fetch} = {}) {
  const lifecycle = env.CUBIQO_NATIVE_DUO_RESEARCH_LIFECYCLE_TEST_ENABLED === 'true';
  if (env.CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED !== 'true') {
    if (lifecycle) throw new Error('Lifecycle requires the isolated Duo research mode.');
    return;
  }
  const projectID = env.CUBIQO_DUO_TEST_PROJECT_ID;
  const taskID = env.CUBIQO_DUO_TEST_TASK_ID;
  const token = env.CUBIQO_DUO_TEST_ACCESS_TOKEN;
  if (env.NODE_ENV === 'production' || env.CUBIQO_LIVE_RESEARCH_ENABLED !== 'true' ||
      env.CUBIQO_NATIVE_DUO_TEST_ENABLED !== 'true' || !uuid.test(projectID) ||
      !uuid.test(taskID) || projectID.toLowerCase() === taskID.toLowerCase() ||
      typeof token !== 'string' || !/^[a-zA-Z0-9._~-]{1,8192}$/.test(token) ||
      /^(?:sk-|sb_secret_|sb_publishable_)/.test(token)) {
    throw new Error('Duo research publishing requires an isolated test project, task and user token.');
  }

  const runID = lifecycle ? randomUUID() : undefined;
  let admissionAttempted = false, admitted = false, abandonAttempted = false;
  async function call(payload,signal) {
    const deadline = AbortSignal.any([...(signal ? [signal] : []),AbortSignal.timeout(15000)]);
    deadline.throwIfAborted();
    const response = await fetchImpl(url,{method:'POST',redirect:'error',signal:deadline,
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({projectID,taskID,...payload})});
    if (response.status !== 200) throw Error();
    const result = await response.json();
    deadline.throwIfAborted();
    return result;
  }
  const publish = async ({markdown,sha256,signal}) => {
    if (typeof markdown !== 'string' || !markdown.trim() || Buffer.byteLength(markdown) > 64*1024 ||
        reportDigest(markdown) !== sha256) throw new Error('Report does not match its verified preview.');
    try {
      if (lifecycle && (!admitted || abandonAttempted)) throw Error();
      const result = await call({confirm:publicationConfirmation,markdown,sha256,
        ...(lifecycle ? {action:'complete',runID} : {})},signal);
      if (result?.status !== 'verified' || result.artifactVerified !== true || result.sha256 !== sha256 ||
          (lifecycle && result.taskStatus !== 'completed')) throw Error();
      return {status:'verified',artifactVerified:true};
    } catch { throw new Error('Duo publication unverified.'); }
  };
  if (lifecycle) {
    publish.admit = async ({signal}) => {
      if (admissionAttempted) throw new Error('Duo admission already attempted.');
      admissionAttempted = true;
      const result = await call({action:'admit',runID,confirm:'start-local-research'},signal);
      if (result?.status !== 'running') throw new Error('Duo admission unverified.');
      admitted = true;
    };
    publish.abandon = async () => {
      if (!admissionAttempted || abandonAttempted) return;
      abandonAttempted = true;
      const result = await call({action:'abandon',runID,confirm:'stop-local-research'});
      if (!['failed','completed'].includes(result?.status)) throw new Error('Duo stop unverified.');
    };
  }
  return publish;
}
