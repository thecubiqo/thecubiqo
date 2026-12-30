// Opt-in development-only coordinator for an already user-approved, dedicated
// plan. It reuses the existing Duo worker, never creates/approves a plan,
// never auto-resumes an external action, and never retries ambiguous work.
import { randomUUID } from 'node:crypto';
import { isIsolatedTestDatabase } from './native-fixture-policy.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_TASKS=3, MAX_BUDGET=0.25, ESTIMATE=0.05;
const ACTIVE=['active','working','running'];
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const deny=(error,status=409)=>reply({error},status);
const unknown=()=>reply({status:'unknown',artifactVerified:false},502);
const amount=x=>typeof x==='number'||(typeof x==='string'&&/^\d+(\.\d+)?$/.test(x))?Number(x):NaN;
const actions=/\b(send|submit|publish|checkout|payment|pay|deploy|delete|post|push|purchase|book|transfer|execute|install|download|upload|email|message)\b/i;
const safeTask=t=>Boolean(uuid.test(t.id)&&uuid.test(t.trace_id)&&t.metadata?.native_runtime_plan_test===true&&
  !t.metadata.native_runtime_fixture&&!t.metadata.native_runtime_research&&
  typeof t.title==='string'&&t.title.length>0&&t.title.length<=160&&typeof t.description==='string'&&
  t.description.length<=1000&&!actions.test(t.title+' '+t.description)&&t.risk_level==='low'&&
  t.approval_required===false&&t.connector_platform==null&&
  [t.preferred_route,t.assigned_route,t.selected_route].every(v=>v==null||v==='api')&&
  (t.route_preference==null||(Array.isArray(t.route_preference)&&t.route_preference.every(v=>v==='api')))&&
  Array.isArray(t.dependencies??[])&&(t.dependencies??[]).every(v=>uuid.test(v))&&
  ['ready','pending','completed'].includes(t.status));
function planGraph(tasks,edges) {
  const ids=new Set(tasks.map(t=>t.id));
  const deps=new Map(tasks.map(t=>[t.id,new Set()]));
  if(ids.size!==tasks.length)return;
  for(const e of edges){
    if(e.edge_type!=='blocks'||!ids.has(e.from_task_id)||!ids.has(e.to_task_id)||e.from_task_id===e.to_task_id||deps.get(e.to_task_id).has(e.from_task_id))return;
    deps.get(e.to_task_id).add(e.from_task_id);
  }
  for(const t of tasks){
    const stated=t.dependencies??[];
    if(new Set(stated).size!==stated.length||stated.length!==deps.get(t.id).size||stated.some(id=>!deps.get(t.id).has(id)))return;
  }
  const done=new Set();
  while(done.size<ids.size){
    const next=tasks.find(t=>!done.has(t.id)&&[...deps.get(t.id)].every(d=>done.has(d)));
    if(!next)return;
    done.add(next.id);
  }
  return deps;
}
export async function runNativeApprovedPlan(request,{env,supabaseUrl,requireApiUser,executeTask}) {
  if(env.NODE_ENV!=='development'||env.CUBIQO_NATIVE_DUO_TEST_ENABLED!=='true'||env.CUBIQO_NATIVE_DUO_PLAN_TEST_ENABLED!=='true')return deny('disabled',404);
  const projectID=env.CUBIQO_DUO_TEST_PROJECT_ID;
  if(!uuid.test(projectID)||!isIsolatedTestDatabase(supabaseUrl)||!env.ANTHROPIC_API_KEY?.trim())return deny('test_plan_unconfigured',503);
  if(request.method!=='POST'||!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))return deny('invalid_request',400);
  if(Number(request.headers.get('content-length'))>1024)return deny('invalid_request',400);
  let auth,body;
  try{
    auth=await requireApiUser(request);
    if(auth?.error)return auth.error;
    if(!auth?.user?.id||!auth.supabase)return deny('unauthorized',401);
    let total=0;const chunks=[];for await(const chunk of request.body??[]){total+=chunk.byteLength;if(total>1024)return deny('invalid_request',400);chunks.push(chunk);}
    body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  }catch{return deny('invalid_request',400);}
  if(!body||Object.keys(body).length!==2||body.projectID!==projectID||body.confirm!=='run-approved-test-plan')return deny('explicit_confirmation_required',400);
  const db=auth.supabase,userID=auth.user.id,runID=randomUUID();
  const project=()=>db.from('duo_projects').select('id,user_id,status,metadata,updated_at,api_cost_gbp,budget_gate_gbp').eq('id',projectID).eq('user_id',userID).maybeSingle();
  const read=async()=>{
    const [p,ts,es,aps,jobs]=await Promise.all([
      project(),
      db.from('duo_tasks').select('id,user_id,trace_id,title,description,status,metadata,risk_level,approval_required,connector_platform,dependencies,preferred_route,route_preference,assigned_route,selected_route,attempts,evidence').eq('project_id',projectID).limit(MAX_TASKS+1),
      db.from('duo_task_edges').select('from_task_id,to_task_id,edge_type').eq('project_id',projectID).limit(12),
      db.from('duo_approvals').select('id',{count:'exact',head:true}).eq('project_id',projectID),
      db.from('agent_job_queue').select('id,state,status').eq('project_id',projectID).limit(12)
    ]);
    if([p,ts,es,aps,jobs].some(r=>r.error))throw Error('scope_unavailable');
    const plan=p.data,tasks=ts.data,edges=es.data;
    if(!plan||!Array.isArray(tasks)||!Array.isArray(edges))throw Error('scope_unavailable');
    return {plan,tasks,edges,approvals:aps.count,jobs:jobs.data};
  };
  function eligible({plan,tasks,edges,approvals,jobs},claimed=false){
    const cost=amount(plan.api_cost_gbp),cap=amount(plan.budget_gate_gbp);
    if(!ACTIVE.includes(plan.status)||plan.metadata?.native_runtime_plan_test!==true||
        (claimed?plan.metadata.native_runtime_plan_run!==runID:Object.hasOwn(plan.metadata,'native_runtime_plan_run'))||
        !plan.updated_at||!Number.isFinite(cost)||cost<0||!Number.isFinite(cap)||cap<ESTIMATE||cap>MAX_BUDGET||
        approvals!==0||!Array.isArray(jobs)||jobs.length>=12||jobs.some(j=>!['queued','completed','done'].includes(j.status??j.state)||!['queued','completed','done'].includes(j.state??j.status))||tasks.length<1||tasks.length>MAX_TASKS||tasks.some(t=>t.user_id!==userID||!safeTask(t)))return;
    return planGraph(tasks,edges);
  }
  let claimed=false,attempts=0,completed=0;
  try{
    const initial=await read();
    const graph=eligible(initial);
    if(!graph||initial.tasks.some(t=>t.status==='completed'||Number(t.attempts??0)!==0))return deny('plan_scope_rejected');
    const cap=amount(initial.plan.budget_gate_gbp);
    if(amount(initial.plan.api_cost_gbp)+ESTIMATE>cap)return deny('budget_blocked');
    if(request.signal.aborted)return deny('stopped');
    // Permanent compare-and-set run marker; no retries even on lost response.
    const admission=await db.from('duo_projects').update({metadata:{...initial.plan.metadata,native_runtime_plan_run:runID},updated_at:new Date().toISOString()})
      .eq('id',projectID).eq('user_id',userID).eq('updated_at',initial.plan.updated_at).is('metadata->>native_runtime_plan_run',null)
      .select('id').maybeSingle();
    if(admission.error)return unknown();
    if(!admission.data)return deny('plan_already_claimed');
    claimed=true;
    const original=new Map(initial.tasks.map(t=>[t.id,JSON.stringify([t.title,t.description,t.trace_id,t.dependencies??[]])]));
    while(attempts<initial.tasks.length){
      if(request.signal.aborted)return unknown();
      const snapshot=await read(), deps=eligible(snapshot,true);
      if(!deps||snapshot.tasks.length!==initial.tasks.length||snapshot.tasks.some(t=>original.get(t.id)!==JSON.stringify([t.title,t.description,t.trace_id,t.dependencies??[]])))return unknown();
      if(amount(snapshot.plan.api_cost_gbp)+ESTIMATE>cap||amount(snapshot.plan.budget_gate_gbp)!==cap)return reply({status:'budget_blocked',completed,artifactVerified:false},409);
      const done=new Set(snapshot.tasks.filter(t=>t.status==='completed').map(t=>t.id));
      if(done.size!==completed)return unknown();
      const next=snapshot.tasks.filter(t=>t.status==='ready'&&Number(t.attempts??0)===0&&[...deps.get(t.id)].every(x=>done.has(x))).sort((a,b)=>a.id.localeCompare(b.id))[0];
      if(!next)return reply({status:'paused',completed,artifactVerified:false},409);
      attempts++;
      const result=await executeTask(auth,next.id);
      if(request.signal.aborted||result?.status!=='completed'||result.taskId!==next.id)return unknown();
      const [task,artifact,p]=await Promise.all([
        db.from('duo_tasks').select('status,evidence,trace_id').eq('project_id',projectID).eq('user_id',userID).eq('id',next.id).maybeSingle(),
        db.from('duo_artifacts').select('id,task_id,trace_id,artifact_type,content,metadata').eq('project_id',projectID).eq('user_id',userID).eq('task_id',next.id).maybeSingle(),
        project()
      ]);
      const a=artifact.data,t=task.data,persisted=p.data;
      if([task,artifact,p].some(r=>r.error)||t?.status!=='completed'||!a||t.evidence?.artifactId!==a.id||
          t.trace_id!==next.trace_id||a.trace_id!==next.trace_id||a.task_id!==next.id||
          !['research','deliverable'].includes(a.artifact_type)||typeof a.content!=='string'||!a.content.trim()||
          !['api','research'].includes(a.metadata?.route)||(a.artifact_type==='research'&&(!Number.isSafeInteger(a.metadata.webSources)||a.metadata.webSources<1))||!Number.isFinite(amount(t.evidence?.costGbp))||amount(t.evidence.costGbp)<=0||persisted?.metadata?.native_runtime_plan_run!==runID||
          !Number.isFinite(amount(persisted.api_cost_gbp))||amount(persisted.api_cost_gbp)>cap||Math.abs(amount(persisted.api_cost_gbp)-amount(snapshot.plan.api_cost_gbp)-amount(t.evidence.costGbp))>1e-8)return unknown();
      completed++;
    }
    return reply({status:'verified',artifactVerified:true,completed});
  }catch{return claimed?unknown():deny('plan_preflight_unavailable',503);}
}
