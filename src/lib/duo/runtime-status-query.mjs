// Shared read-only query used by the authenticated test endpoint.
export async function readRuntimeStatus(supabase, userID, id) {
  const reply = (body, status=200) => ({body,status});
  const { data:project,error:projectError } = await supabase.from('duo_projects')
    .select('id').eq('id',id).eq('user_id',userID).maybeSingle();
  if (projectError) return reply({ error:'status_unavailable' }, 502);
  if (!project) return reply({ error:'project_not_found' }, 404);
  const { data:tasks,error,count } = await supabase.from('duo_tasks')
    .select('status',{count:'exact'}).eq('project_id',id).eq('user_id',userID).limit(1001);
  if (error || !Array.isArray(tasks) || tasks.length > 1000 || count !== tasks.length) return reply({ error:'status_unavailable' }, 502);
  const counts = { source:'duo', total:tasks.length, completed:0, active:0, waiting:0, failed:0, other:0 };
  for (const task of tasks) {
    switch(task.status) {
      case 'completed': counts.completed++; break;
      case 'ready': case 'running': counts.active++; break;
      case 'waiting_user': case 'waiting_approval': case 'draft': counts.waiting++; break;
      case 'failed': case 'blocked': counts.failed++; break;
      default: counts.other++;
    }
  }
  return reply(counts);
}
