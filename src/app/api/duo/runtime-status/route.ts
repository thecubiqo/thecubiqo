import { NextRequest, NextResponse } from 'next/server';
import { isIsolatedTestDatabase } from '@/next/lib/duo/native-fixture-policy.mjs';
import { requireApiUser, supabaseUrl } from '../../_lib/supabase-admin';
import { readRuntimeStatus } from '../../../../lib/duo/runtime-status-query.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply = (data: object, status = 200) => NextResponse.json(data, { status, headers });

/** Branch-only P0: read only aggregate task statuses for one authenticated
 * test user's chosen project. Disabled by default; no task writes, titles,
 * artifacts, project goals, external actions or model-supplied authorization. */
export async function GET(request: NextRequest) {
  if (process.env.NODE_ENV !== 'development' || process.env.CUBIQO_NATIVE_DUO_TEST_ENABLED !== 'true' ||
      !isIsolatedTestDatabase(supabaseUrl, process.env.CUBIQO_DUO_TEST_SUPABASE_ORIGIN)) return reply({ error:'disabled' }, 404);
  const auth = await requireApiUser(request);
  if ('error' in auth) return auth.error;
  const id = request.nextUrl.searchParams.get('project_id') || '';
  if (!uuid.test(id) || id !== process.env.CUBIQO_DUO_TEST_PROJECT_ID || request.nextUrl.searchParams.getAll('project_id').length !== 1) return reply({ error:'invalid_project' }, 400);
  const result = await readRuntimeStatus(auth.supabase, auth.user.id, id);
  return reply(result.body, result.status);
}
