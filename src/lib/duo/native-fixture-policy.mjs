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
    !Object.hasOwn(task.metadata,'native_runtime_attempt') &&
    (task.dependencies == null || (Array.isArray(task.dependencies) && task.dependencies.length===0)) &&
    task.connector_platform==null && (task.selected_route==null || task.selected_route==='api') &&
    (task.assigned_route==null || task.assigned_route==='api'));
}
export function validFixtureOutput(outcome) {
  if(!outcome || outcome.artifactType!=='deliverable' || outcome.toolSteps!==0 ||
      outcome.evidence?.route!=='api' || outcome.evidence?.finalizedFromDraft===true || typeof outcome.artifactContent!=='string') return false;
  return /^Cubiqo fixture one\.\r?\nCubiqo fixture two\.(?:\r?\n)?$/.test(outcome.artifactContent);
}

// Enabling a development route must never implicitly select the default remote
// database. Use the same resolved URL as requireApiUser's cached admin client.
export function isIsolatedTestDatabase(url, pinnedOrigin) {
  const parse = value => {
    if (typeof value !== 'string' || !value.trim()) return null;
    const u = new URL(value);
    if (!['http:', 'https:'].includes(u.protocol) || u.pathname !== '/' ||
        u.username || u.password || u.search || u.hash) return null;
    return u;
  };
  try {
    const target = parse(url);
    if (!target) return false;
    const local = ['127.0.0.1', '[::1]', 'localhost'].includes(target.hostname);
    if (!pinnedOrigin) return local;
    const pinned = parse(pinnedOrigin);
    return (local || target.protocol === 'https:') && pinned?.origin === target.origin;
  } catch {
    return false;
  }
}
