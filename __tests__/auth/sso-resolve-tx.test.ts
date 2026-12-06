import { describe, expect, it } from 'vitest';
import { emailHasOpenInvite, type OpenInviteDb } from '@/lib/auth/open-invite';
import {
  createAuthTransactionAwareDb,
  getActiveAuthTransaction,
} from '@/lib/auth/tx-context';

/**
 * Simulates a PostgreSQL pool configured with `DATABASE_POOL_MAX=1`.
 * While a transaction is checked out, any query issued against the outer pool
 * fails immediately (simulating a single-connection pool stall/deadlock),
 * whereas queries executed through the transaction handle succeed.
 */
function createSingleConnectionPoolDb(options: { inviteMatchesOnTableIndex?: number } = {}) {
  let activeConnections = 0;
  let outerPoolQueries = 0;
  let txQueries = 0;

  const makeTx = () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            const idx = txQueries;
            txQueries += 1;
            if (options.inviteMatchesOnTableIndex === idx) {
              return [{ id: 'invite-row-1' }];
            }
            return [];
          },
        }),
      }),
    }),
    insert: () => ({
      values: async () => [],
    }),
  });

  const baseDb = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            outerPoolQueries += 1;
            if (activeConnections >= 1) {
              throw new Error(
                'POOL_EXHAUSTED: DATABASE_POOL_MAX=1 connection is already held by an open transaction.',
              );
            }
            return [];
          },
        }),
      }),
    }),
    transaction: async <T>(cb: (tx: ReturnType<typeof makeTx>) => Promise<T>): Promise<T> => {
      if (activeConnections >= 1) {
        throw new Error('POOL_EXHAUSTED: cannot start nested outer connection.');
      }
      activeConnections += 1;
      try {
        return await cb(makeTx());
      } finally {
        activeConnections -= 1;
      }
    },
  };

  return {
    baseDb,
    stats: () => ({ activeConnections, outerPoolQueries, txQueries }),
  };
}

describe('SSO resolveUser transactional invite check under DATABASE_POOL_MAX=1', () => {
  it('reuses the active Drizzle transaction without acquiring a second pool connection', async () => {
    const { baseDb, stats } = createSingleConnectionPoolDb({ inviteMatchesOnTableIndex: 1 });
    const txAwareDb = createAuthTransactionAwareDb(baseDb);

    expect(getActiveAuthTransaction()).toBeUndefined();

    const hasInvite = await txAwareDb.transaction(async () => {
      const tx = getActiveAuthTransaction();
      expect(tx).toBeDefined();
      return emailHasOpenInvite('new.assessor@agency.gov.au', tx);
    });

    expect(hasInvite).toBe(true);
    expect(getActiveAuthTransaction()).toBeUndefined();
    expect(stats()).toEqual({
      activeConnections: 0,
      outerPoolQueries: 0,
      txQueries: 2, // tenantInvitations (miss) -> engagementInvitations (hit, short-circuits)
    });
  });

  it('completes all three invitation lookups sequentially inside the transaction when no invite exists', async () => {
    const { baseDb, stats } = createSingleConnectionPoolDb();
    const txAwareDb = createAuthTransactionAwareDb(baseDb);

    const hasInvite = await txAwareDb.transaction(async () => {
      const tx = getActiveAuthTransaction();
      expect(tx).toBeDefined();
      return emailHasOpenInvite('uninvited@agency.gov.au', tx);
    });

    expect(hasInvite).toBe(false);
    expect(stats()).toEqual({
      activeConnections: 0,
      outerPoolQueries: 0,
      txQueries: 3,
    });
  });

  it('would exhaust a DATABASE_POOL_MAX=1 pool if an invite check queried the outer pool during a transaction', async () => {
    const { baseDb } = createSingleConnectionPoolDb();
    const txAwareDb = createAuthTransactionAwareDb(baseDb);

    await expect(
      txAwareDb.transaction(async () => {
        // Passing the outer pool explicitly demonstrates the deadlock condition
        // that `getActiveAuthTransaction()` prevents.
        return emailHasOpenInvite(
          'blocked@agency.gov.au',
          baseDb as unknown as OpenInviteDb,
        );
      }),
    ).rejects.toThrow(/POOL_EXHAUSTED/);
  });
});
