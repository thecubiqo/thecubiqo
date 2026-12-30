import { NextRequest, NextResponse } from 'next/server';
import { requireApiUser } from '../../_lib/supabase-admin';
import { checkBudgetGate, addProjectCost } from '@/next/lib/agent/budget-gate';
import { performExecution } from '@/next/lib/agent/executor';
import { writeTimeline, writeToolCall } from '@/next/lib/agent/common';
import { eligibleFixture, validFixtureOutput, fixtureTitle, fixtureDescription } from '@/next/lib/duo/native-fixture-policy.mjs';

export const runtime='nodejs';
export const maxDuration=60;
const headers={'Cache-Control':'no-store'};
const reply=(body:object,status=200)=>NextResponse.json(body,{status,headers});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Explicitly configured local test database only. One internal synthetic task.
 * Reuses Duo's real budget/executor/artifact components; no connector, external
 * API tool, generic task execution or automatic dependent execution. */
export async function POST(request:NextRequest) {
  if(process.env.NODE_ENV!=='development'||process.env.CUBIQO_NATIVE_DUO_TEST_ENABLED!=='true'||process.env.CUBIQO_NATIVE_DUO_EXEC_TEST_ENABLED!=='true') return reply({error:'disabled'},404);
  if(!process.env.ANTHROPIC_API_KEY?.trim()) return reply({error:'test_executor_unconfigured'},503);
  const projectID=process.env.CUBIQO_DUO_TEST_PROJECT_ID||'',taskID=process.env.CUBIQO_DUO_TEST_TASK_ID||'';
  if(!uuid.test(projectID)||!uuid.test(taskID)) return reply({error:'test_scope_unconfigured'},503);
  const auth=await requireApiUser(request);
  if('error' in auth) return auth.error;
  const body=await request.json().catch(()=>null);
  if(!body||Object.keys(body).length!==1||body.confirm!=='run-one-internal-fixture') return reply({error:'explicit_confirmation_required'},400);
  const userID=auth.user.id,db=auth.supabase;
  const [p,t,all,edgesIn,edgesOut,jobs,approvals,artifacts]=await Promise.all([
    db.from('duo_projects').select('*').eq('id',projectID).eq('user_id',userID).maybeSingle(),
    db.from('duo_tasks').select('id,user_id,project_id,title,description,metadata,status,risk_level,approval_required,connector_platform,selected_route,assigned_route,trace_id').eq('id',taskID).eq('project_id',projectID).eq('user_id',userID).maybeSingle(),
    db.from('duo_tasks').select('id',{count:'exact'}).eq('project_id',projectID).eq('user_id',userID).limit(2),
    db.from('duo_task_edges').select('from_task_id',{count:'exact',head:true}).eq('to_task_id',taskID),
    db.from('duo_task_edges').select('to_task_id',{count:'exact',head:true}).eq('from_task_id',taskID),
    db.from('agent_job_queue').select('id',{count:'exact',head:true}).eq('task_id',taskID),
    db.from('duo_approvals').select('id',{count:'exact',head:true}).eq('task_id',taskID),
    db.from('duo_artifacts').select('id',{count:'exact',head:true}).eq('task_id',taskID),
  ]);
  if([p,t,all,edgesIn,edgesOut,jobs,approvals,artifacts].some(r=>r.error)||all.count!==1||edgesIn.count!==0||edgesOut.count!==0||jobs.count!==0||approvals.count!==0||artifacts.count!==0||
     !eligibleFixture({project:p.data,task:t.data,userID,projectID,taskID})) return reply({error:'fixture_scope_rejected'},409);
  const maxBudget=Number(p.data.budget_gate_gbp),cost=Number(p.data.api_cost_gbp);
  if(!Number.isFinite(maxBudget)||maxBudget<0.05||maxBudget>0.10||!Number.isFinite(cost)||cost<0||cost+0.05>maxBudget)return reply({error:'test_budget_rejected'},409);
  const traceId=t.data.trace_id;
  if(typeof traceId!=='string'||!uuid.test(traceId)) return reply({error:'fixture_scope_rejected'},409);
  const budget=await checkBudgetGate(auth,{projectId:projectID,taskId:taskID,traceId,projectedCostGbp:0.05});
  if(!budget.allowed)return reply({error:'budget_blocked'},409);
  const now=new Date().toISOString();
  const claim=await db.from('duo_tasks').update({status:'running',updated_at:now})
    .eq('id',taskID).eq('project_id',projectID).eq('user_id',userID).eq('status','ready')
    .eq('title',fixtureTitle).eq('description',fixtureDescription).eq('risk_level','low').eq('approval_required',false)
    .is('connector_platform',null).contains('metadata',{native_runtime_fixture:true}).select('id').maybeSingle();
  if(claim.error||claim.data?.id!==taskID)return reply({error:'fixture_already_claimed_or_changed'},409);
  try {
    // Pass only immutable synthetic text and a connector-free task; never
    // dispatch a model-selected task, arbitrary payload or generic worker route.
    const outcome=await performExecution(auth,{id:taskID,project_id:projectID,title:fixtureTitle,description:fixtureDescription,risk_level:'low',connector_platform:null},'api');
    if(outcome.costGbp>0)await addProjectCost(auth,{projectId:projectID,taskId:taskID,traceId,amountGbp:outcome.costGbp,reason:'native internal fixture test'});
    if(!validFixtureOutput(outcome))throw new Error('fixture_output_unverified');
    const saved=await db.from('duo_artifacts').insert({user_id:userID,project_id:projectID,task_id:taskID,trace_id:traceId,artifact_type:'deliverable',title:'Native synthetic fixture result',content:outcome.artifactContent,metadata:{native_runtime_fixture:true,stage:'execution'}}).select('id').single();
    if(saved.error||!saved.data?.id)throw new Error('artifact_write_unverified');
    const verified=await db.from('duo_artifacts').select('id,content').eq('id',saved.data.id).eq('user_id',userID).eq('project_id',projectID).eq('task_id',taskID).maybeSingle();
    if(verified.error||verified.data?.content!==outcome.artifactContent)throw new Error('artifact_readback_unverified');
    const updated=await db.from('duo_tasks').update({status:'completed',completed_at:new Date().toISOString(),updated_at:new Date().toISOString(),result:'Native synthetic artifact verified',evidence:{artifactId:saved.data.id,native_runtime_fixture:true,toolSteps:0}}).eq('id',taskID).eq('project_id',projectID).eq('user_id',userID).eq('status','running').select('id,status').maybeSingle();
    if(updated.error||updated.data?.status!=='completed')throw new Error('completion_unverified');
    await writeToolCall(auth,{projectId:projectID,taskId:taskID,traceId,toolName:'native_internal_fixture',route:'api',status:'completed',output:{verified:true,artifactId:saved.data.id},apiCostGbp:outcome.costGbp});
    await writeTimeline(auth,{projectId:projectID,taskId:taskID,traceId,eventType:'task_completed',message:'Native synthetic fixture artifact verified'});
    return reply({status:'verified',artifactVerified:true});
  } catch {
    // No blind retry; ambiguous results require inspecting the test board.
    await db.from('duo_tasks').update({status:'failed',last_error:'Native fixture outcome not independently verified',updated_at:new Date().toISOString()}).eq('id',taskID).eq('project_id',projectID).eq('user_id',userID).eq('status','running');
    return reply({status:'unknown',artifactVerified:false},502);
  }
}
