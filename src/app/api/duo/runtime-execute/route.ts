import type { NextRequest } from 'next/server';
import { requireApiUser, supabaseUrl } from '../../_lib/supabase-admin';
import { checkBudgetGate, addProjectCost } from '@/next/lib/agent/budget-gate';
import { performExecution } from '@/next/lib/agent/executor';
import { writeTimeline, writeToolCall } from '@/next/lib/agent/common';
import { runNativeFixture } from '@/next/lib/duo/native-fixture-execution.mjs';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  return runNativeFixture(request, {
    env: process.env, supabaseUrl, requireApiUser, checkBudgetGate, addProjectCost,
    performExecution, writeTimeline, writeToolCall
  });
}
