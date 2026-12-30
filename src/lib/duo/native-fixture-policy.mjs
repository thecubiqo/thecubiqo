// P0 test-only fixture contract. No model-supplied target/text/operation.
export const fixtureTitle='CUBIQO NATIVE FIXTURE NOTE';
export const fixtureDescription='Write exactly two lines: Cubiqo fixture one. Cubiqo fixture two.';
export const fixtureProjectTitle='CUBIQO NATIVE RUNTIME FIXTURE';
export const fixtureProjectGoal='Create one synthetic internal note.';
export function eligibleFixture({project,task,userID,projectID,taskID}) {
  return Boolean(project && task &&
    project.id===projectID && project.user_id===userID && project.title===fixtureProjectTitle &&
    project.goal===fixtureProjectGoal && (project.description==null || project.description==='') && project.metadata?.native_runtime_fixture===true &&
    ['active','working','running'].includes(project.status) &&
    task.id===taskID && task.project_id===projectID && task.user_id===userID &&
    task.title===fixtureTitle && task.description===fixtureDescription && task.metadata?.native_runtime_fixture===true &&
    task.status==='ready' && task.risk_level==='low' && task.approval_required===false &&
    task.connector_platform==null && (task.selected_route==null || task.selected_route==='api') &&
    (task.assigned_route==null || task.assigned_route==='api'));
}
export function validFixtureOutput(outcome) {
  if(!outcome || outcome.artifactType!=='deliverable' || outcome.toolSteps!==0 ||
      outcome.evidence?.route!=='api' || typeof outcome.artifactContent!=='string') return false;
  const normalized=outcome.artifactContent.trim().split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  return normalized.length===2 && normalized[0]==='Cubiqo fixture one.' && normalized[1]==='Cubiqo fixture two.';
}
