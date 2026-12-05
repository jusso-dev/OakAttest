import { sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { getActiveStorageProvider } from '@/lib/storage/s3';
import { isAirGappedMode, isGlobalSsoOnlyEnforced } from '@/lib/auth/sso-config';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await db.execute(sql`select 1`);
    return Response.json(
      {
        status: 'healthy',
        checks: { database: 'ok' },
        runtime: {
          storageProvider: getActiveStorageProvider(),
          ssoEnforced: isGlobalSsoOnlyEnforced(),
          airGapped: isAirGappedMode(),
        },
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return Response.json(
      { status: 'unhealthy', checks: { database: 'error' } },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
