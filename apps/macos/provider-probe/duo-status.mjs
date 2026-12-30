// Fixed local test-only endpoint. No user/model-controlled URL or credentials.
const projectPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fields=['total','completed','active','waiting','failed','other'];
export function createDuoStatusReader({ projectID, accessToken, fetchImpl=fetch }={}) {
  if (!projectID && !accessToken) return {mode:'fixture',read:async()=>({source:'fixture',total:4,completed:1,active:1,waiting:1,failed:0,other:1})};
  if (!projectPattern.test(projectID||'') || !accessToken || /[\r\n]/.test(accessToken)) throw new Error('Duo local test needs a project UUID and test user token.');
  return {mode:'local-duo', read:async()=>{
    const u='http://127.0.0.1:3000/api/duo/runtime-status?project_id='+encodeURIComponent(projectID);
    const response=await fetchImpl(u,{headers:{Authorization:'Bearer '+accessToken},redirect:'error',signal:AbortSignal.timeout(5000)});
    if (!response.ok) throw new Error('Duo status unavailable');
    const result=await response.json();
    if (!result || result.source!=='duo' || fields.some(k=>!Number.isSafeInteger(result[k])||result[k]<0||result[k]>1000) ||
        result.total!==fields.slice(1).reduce((sum,k)=>sum+result[k],0)) throw new Error('Invalid Duo status');
    return Object.fromEntries([['source','duo'],...fields.map(k=>[k,result[k]])]);
  }};
}
