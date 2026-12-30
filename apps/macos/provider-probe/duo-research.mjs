// Server only. The Live page never receives Duo credentials or chooses a destination.
import {createHash} from 'node:crypto';

const url = 'http://127.0.0.1:3000/api/duo/runtime-research';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const publicationConfirmation = 'publish-verified-research';
export const reportDigest = markdown => createHash('sha256').update(markdown,'utf8').digest('hex');

export function createDuoResearchPublisher({env = process.env, fetchImpl = fetch} = {}) {
  if (env.CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED !== 'true') return;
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

  return async ({markdown,sha256,signal}) => {
    if (typeof markdown !== 'string' || !markdown.trim() || Buffer.byteLength(markdown) > 64*1024 ||
        reportDigest(markdown) !== sha256) throw new Error('Report does not match its verified preview.');
    const deadline = AbortSignal.any([signal,AbortSignal.timeout(15000)]);
    try {
      deadline.throwIfAborted();
      const response = await fetchImpl(url,{
        method:'POST',redirect:'error',signal:deadline,
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({projectID,taskID,confirm:publicationConfirmation,markdown,sha256})
      });
      if (response.status !== 200) throw Error();
      const result = await response.json();
      deadline.throwIfAborted();
      if (result?.status !== 'verified' || result.artifactVerified !== true || result.sha256 !== sha256)
        throw Error();
      return {status:'verified',artifactVerified:true};
    } catch { throw new Error('Duo publication unverified.'); }
  };
}
