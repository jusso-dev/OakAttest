import { AsyncLocalStorage } from 'node:async_hooks';
import type { DB } from '@/lib/db/client';

export type AuthTransactionClient = Pick<DB, 'select' | 'insert'>;

const authTransactionStorage = new AsyncLocalStorage<AuthTransactionClient>();

/**
 * Returns the active Drizzle transaction opened by Better Auth's native
 * transaction adapter for the current async execution context, if any.
 */
export function getActiveAuthTransaction(): AuthTransactionClient | undefined {
  return authTransactionStorage.getStore();
}

/**
 * Wraps a Drizzle database instance for Better Auth's `drizzleAdapter` so
 * every native transaction started by Better Auth (including `@better-auth/sso`
 * `resolveUser`) exposes its Drizzle `tx` handle via AsyncLocalStorage.
 *
 * Application-table policy queries inside `resolveUser` (such as
 * `emailHasOpenInvite`) reuse that exact transaction connection instead of
 * checking out a second connection from the pool, preventing stalls/deadlocks
 * when `DATABASE_POOL_MAX=1`.
 */
export function createAuthTransactionAwareDb<
  T extends { transaction: (...args: never[]) => unknown },
>(baseDb: T): T {
  return new Proxy(baseDb, {
    get(target, prop) {
      if (prop === 'transaction') {
        return (callback: (tx: unknown) => Promise<unknown>, config?: unknown) =>
          (
            target.transaction as (
              cb: (tx: unknown) => Promise<unknown>,
              cfg?: unknown,
            ) => unknown
          )(
            (tx) => authTransactionStorage.run(tx as AuthTransactionClient, () => callback(tx)),
            config,
          );
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
