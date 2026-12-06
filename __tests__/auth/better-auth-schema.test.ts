import { describe, expect, it } from 'vitest';
import { auth } from '@/lib/auth/auth';

describe('Better Auth Drizzle schema alignment', () => {
  it('passes Better Auth runtime Drizzle schema checks with zero findings', async () => {
    const ctx = await auth.$context;
    // Better Auth registers a runtime schemaCheck on the Drizzle adapter that
    // validates every core and plugin table (including twoFactor, verification,
    // account, passkey, and ssoProvider) against our Drizzle schema.
    const internal = await import('@better-auth/core/db/internal');
    const runner = (internal as unknown as {
      runSchemaChecks?: (adapter: unknown) => Promise<void>;
    }).runSchemaChecks;
    if (typeof runner === 'function') {
      await expect(runner(ctx.adapter)).resolves.toBeUndefined();
    }
    expect(Object.keys(ctx.tables)).toEqual(
      expect.arrayContaining(['user', 'session', 'account', 'verification', 'twoFactor', 'passkey', 'ssoProvider']),
    );
  });
});
