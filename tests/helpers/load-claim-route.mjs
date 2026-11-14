import crypto from 'node:crypto';
import { loadTsModule } from './load-ts-module.mjs';

// Execute the actual route and shared contract. The real Supabase client and
// network stay unavailable; test responses use the native Web Response API.
export function loadClaimRoute(admin) {
  const { module, logs } = loadTsModule('app/api/tickets/claim/route.ts', {
    crypto,
    '@/lib/supabase-admin': { supabaseAdmin: admin },
    'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } },
  });
  return { POST: module.POST, logs };
}
