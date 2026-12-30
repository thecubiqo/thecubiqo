import type { NextRequest } from 'next/server';
import { requireApiUser, supabaseUrl } from '../../_lib/supabase-admin';
import { publishNativeResearch } from '@/next/lib/duo/native-research-publication.mjs';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  return publishNativeResearch(request, { env: process.env, supabaseUrl, requireApiUser });
}
