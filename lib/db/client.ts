import fs from 'node:fs';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '@/db/schema';

const url = process.env.DATABASE_URL;
if (!url && process.env.NODE_ENV !== 'test') {
  console.warn('[db] DATABASE_URL not set; queries will fail at runtime.');
}

function resolveSslOptions(connectionUrl: string | undefined): postgres.Options<Record<string, postgres.PostgresType>>['ssl'] {
  const mode = process.env.DATABASE_SSL?.trim().toLowerCase();
  const caPath = process.env.DATABASE_SSL_CA_PATH?.trim();
  const caPem = process.env.DATABASE_SSL_CA_PEM?.trim();

  let ca: string | undefined;
  if (caPem) {
    ca = caPem.replace(/\\n/g, '\n');
  } else if (caPath) {
    ca = fs.readFileSync(caPath, 'utf8');
  }

  if (mode === 'disable' || mode === 'false') return false;
  if (mode === 'verify-full' || mode === 'verify-ca') {
    return ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: true };
  }
  if (mode === 'require' || mode === 'true') {
    return ca ? { rejectUnauthorized: true, ca } : 'require';
  }
  if (mode === 'prefer') return 'prefer';

  if (connectionUrl) {
    try {
      const parsed = new URL(connectionUrl);
      const sslmode = parsed.searchParams.get('sslmode')?.toLowerCase();
      if (sslmode === 'verify-full' || sslmode === 'verify-ca') {
        return ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: true };
      }
      if (sslmode === 'require') {
        return ca ? { rejectUnauthorized: true, ca } : 'require';
      }
    } catch {
      // Fall through to default driver handling.
    }
  }
  return ca ? { rejectUnauthorized: true, ca } : undefined;
}

const poolMax = Math.max(
  1,
  Math.min(100, Number.parseInt(process.env.DATABASE_POOL_MAX ?? '10', 10) || 10),
);

const globalForDb = globalThis as unknown as {
  __oakattest_pg_client__?: ReturnType<typeof postgres>;
};

// One connection for the app role (oakattest_app). Migrations run as a
// separate admin role via drizzle-kit, not from this client.
const queryClient =
  globalForDb.__oakattest_pg_client__ ??
  postgres(url ?? '', {
    max: poolMax,
    idle_timeout: 30,
    connect_timeout: 15,
    prepare: false,
    ssl: resolveSslOptions(url),
    connection:
      process.env.NODE_ENV === 'production'
        ? {
            statement_timeout: Number.parseInt(
              process.env.DATABASE_STATEMENT_TIMEOUT_MS ?? '30000',
              10,
            ),
          }
        : undefined,
  });

if (process.env.NODE_ENV !== 'production') {
  globalForDb.__oakattest_pg_client__ = queryClient;
}

export const db = drizzle(queryClient, { schema });
export type DB = typeof db;
export { schema };
