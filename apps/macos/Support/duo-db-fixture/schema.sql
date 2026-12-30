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
