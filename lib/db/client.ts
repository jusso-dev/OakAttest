import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '@/db/schema';

const url = process.env.DATABASE_URL;
if (!url && process.env.NODE_ENV !== 'test') {
  console.warn('[db] DATABASE_URL not set; queries will fail at runtime.');
}

const globalForDb = globalThis as unknown as {
  __oakattest_pg_client__?: ReturnType<typeof postgres>;
};

// One connection for the app role (oakattest_app). Migrations run as a
// separate admin role via drizzle-kit, not from this client.
const queryClient =
  globalForDb.__oakattest_pg_client__ ??
  postgres(url ?? '', {
    max: 10,
    idle_timeout: 30,
    connect_timeout: 15,
    prepare: false,
  });

if (process.env.NODE_ENV !== 'production') {
  globalForDb.__oakattest_pg_client__ = queryClient;
}

export const db = drizzle(queryClient, { schema });
export type DB = typeof db;
export { schema };
