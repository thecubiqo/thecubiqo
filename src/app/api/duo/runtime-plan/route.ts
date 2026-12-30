import type { NextRequest } from 'next/server';
import { requireApiUser, supabaseUrl } from '../../_lib/supabase-admin';
import { executeTask } from '@/next/lib/agent/worker';
import { runNativeApprovedPlan } from '@/next/lib/duo/native-approved-plan.mjs';

export const runtime = 'nodejs';
export const maxDuration = 120;

export async function POST(request: NextRequest) {
  return runNativeApprovedPlan(request, {env:process.env,supabaseUrl,requireApiUser,executeTask});
}
