-- TEST ONLY. Subset of the Duo schema from phase_b_agentic_foundation/core.
-- Applied only to a new, disposable local Supabase CLI stack in CI.
-- Do not apply this to a hosted database or use it as a product migration.
create table public.duo_projects (
  id uuid primary key,
  user_id uuid not null references auth.users(id),
  title text not null,
  status text not null,
  metadata jsonb not null default '{}',
  api_cost_gbp numeric not null default 0,
  budget_gate_gbp numeric not null default 0.1
);
create table public.duo_tasks (
  id uuid primary key,
  project_id uuid not null references public.duo_projects(id),
  user_id uuid not null references auth.users(id),
  trace_id uuid not null,
  title text not null,
  status text not null,
  risk_level text not null,
  metadata jsonb not null default '{}',
  approval_required boolean not null default false,
  connector_platform text,
  dependencies uuid[] not null default '{}',
  selected_route text,
  assigned_route text
);
create table public.duo_task_edges (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.duo_projects(id),
  from_task_id uuid not null references public.duo_tasks(id),
  to_task_id uuid not null references public.duo_tasks(id)
);
create table public.agent_job_queue (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.duo_tasks(id)
);
create table public.duo_approvals (
  id uuid primary key default gen_random_uuid(),
  task_id uuid references public.duo_tasks(id)
);
create table public.duo_artifacts (
  id uuid primary key,
  user_id uuid not null references auth.users(id),
  project_id uuid not null references public.duo_projects(id),
  task_id uuid references public.duo_tasks(id),
  trace_id uuid not null,
  artifact_type text not null,
  mime_type text,
  title text not null,
  content text,
  storage_path text,
  metadata jsonb not null default '{}',
  created_at timestamptz default now()
);
-- No direct client policy is necessary for this fixture: only the authenticated
-- Next server's separately privileged service client reads or writes these rows.
alter table public.duo_projects enable row level security;
alter table public.duo_tasks enable row level security;
alter table public.duo_task_edges enable row level security;
alter table public.agent_job_queue enable row level security;
alter table public.duo_approvals enable row level security;
alter table public.duo_artifacts enable row level security;
revoke all on public.duo_projects,public.duo_tasks,public.duo_task_edges,public.agent_job_queue,public.duo_approvals,public.duo_artifacts from anon,authenticated;
grant select,insert,update,delete on public.duo_projects,public.duo_tasks,public.duo_task_edges,public.agent_job_queue,public.duo_approvals,public.duo_artifacts to service_role;

-- TEST ONLY, intentionally not installed in a product database. One dedicated
-- task, serialized with row locks. Artifact and completion share a transaction.
create function public.native_research_lifecycle(
  p_user uuid, p_project uuid, p_task uuid, p_run uuid, p_action text,
  p_markdown text default null, p_sha text default null, p_count integer default null
) returns jsonb language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  p public.duo_projects%rowtype;
  t public.duo_tasks%rowtype;
  a public.duo_artifacts%rowtype;
  marker jsonb;
begin
  select * into p from public.duo_projects where id=p_project and user_id=p_user for update;
  if not found then return jsonb_build_object('status','rejected'); end if;
  select * into t from public.duo_tasks where id=p_task and project_id=p_project and user_id=p_user for update;
  if not found then return jsonb_build_object('status','rejected'); end if;
  if p.title <> 'CUBIQO LOCAL RESEARCH' or p.status <> 'working'
     or p.metadata->'native_runtime_research' is distinct from 'true'::jsonb
     or p.metadata ? 'native_runtime_fixture' or p.metadata ? 'native_runtime_attempt'
     or t.title <> 'IMPORT RESEARCH REPORT' or t.risk_level <> 'low' or t.approval_required
     or t.metadata->'native_runtime_research' is distinct from 'true'::jsonb
     or t.metadata ? 'native_runtime_fixture' or t.metadata ? 'native_runtime_attempt'
     or t.connector_platform is not null or cardinality(t.dependencies) <> 0
     or coalesce(t.selected_route,'api') <> 'api' or coalesce(t.assigned_route,'api') <> 'api'
     or (select count(*) from public.duo_tasks where project_id=p_project) <> 1
     or exists(select 1 from public.duo_task_edges where from_task_id=p_task or to_task_id=p_task)
     or exists(select 1 from public.agent_job_queue where task_id=p_task)
     or exists(select 1 from public.duo_approvals where task_id=p_task) then
    return jsonb_build_object('status','rejected');
  end if;
  marker := t.metadata->'native_research_lifecycle';
  if (select count(*) from public.duo_artifacts where task_id=p_task) > 1 then return jsonb_build_object('status','rejected'); end if;
  select * into a from public.duo_artifacts where task_id=p_task;
  if p_action='admit' then
    if a.id is not null then return jsonb_build_object('status','rejected'); end if;
    if t.status='running' and marker->>'run' = p_run::text then
      return jsonb_build_object('status','running');
    end if;
    if t.status <> 'ready' or marker is not null then return jsonb_build_object('status','rejected'); end if;
    update public.duo_tasks set status='running',
      metadata=metadata || jsonb_build_object('native_research_lifecycle',jsonb_build_object('run',p_run::text))
      where id=p_task;
    return jsonb_build_object('status','running');
  end if;
  if marker->>'run' is distinct from p_run::text then return jsonb_build_object('status','rejected'); end if;
  if p_action='abandon' then
    if t.status='completed' then return jsonb_build_object('status','completed'); end if;
    if t.status='failed' and a.id is null then return jsonb_build_object('status','failed'); end if;
    if t.status <> 'running' or a.id is not null then return jsonb_build_object('status','rejected'); end if;
    update public.duo_tasks set status='failed' where id=p_task;
    return jsonb_build_object('status','failed');
  end if;
  if p_action <> 'complete' or p_markdown is null or octet_length(p_markdown)>65536
     or p_sha is null or p_sha !~ '^[a-f0-9]{64}$' or p_count is null or p_count not between 2 and 12 then
    return jsonb_build_object('status','rejected');
  end if;
  if t.status='completed' then
    if a.id=p_task and a.user_id=p_user and a.project_id=p_project and a.trace_id=t.trace_id
      and a.content=p_markdown and a.metadata->>'sha256'=p_sha
      and a.metadata->>'run'=p_run::text and a.metadata->>'sourceCount'=p_count::text
      and a.artifact_type='research' and a.mime_type='text/markdown' and a.title='Local research report'
      and a.storage_path is null then
      return jsonb_build_object('status','completed');
    end if;
    return jsonb_build_object('status','rejected');
  end if;
  if t.status<>'running' or a.id is not null then return jsonb_build_object('status','rejected'); end if;
  insert into public.duo_artifacts(id,user_id,project_id,task_id,trace_id,artifact_type,mime_type,title,content,metadata)
  values(p_task,p_user,p_project,p_task,t.trace_id,'research','text/markdown','Local research report',p_markdown,
    jsonb_build_object('native_runtime_research',true,'sha256',p_sha,'sourceCount',p_count,'accounting','local','run',p_run::text));
  update public.duo_tasks set status='completed' where id=p_task;
  return jsonb_build_object('status','completed');
end
$$;
revoke execute on function public.native_research_lifecycle(uuid,uuid,uuid,uuid,text,text,text,integer) from public,anon,authenticated;
grant execute on function public.native_research_lifecycle(uuid,uuid,uuid,uuid,text,text,text,integer) to service_role;

-- Additional minimal shape for the approved-plan coordinator test. This is
-- not the production schema/migration chain or an actual worker fixture.
alter table public.duo_projects add column updated_at timestamptz not null default now();
alter table public.duo_tasks add column description text default '', add column preferred_route text,
  add column route_preference text[], add column attempts integer not null default 0,
  add column evidence jsonb not null default '{}';
alter table public.duo_task_edges add column edge_type text not null default 'blocks';
alter table public.agent_job_queue add column project_id uuid references public.duo_projects(id),
  add column state text, add column status text;
alter table public.duo_approvals add column project_id uuid references public.duo_projects(id);
