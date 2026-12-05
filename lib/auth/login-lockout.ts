import { and, count, eq, gte } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { loginAttempts } from '@/db/schema/auth';

export const LOCKOUT_MAX_ATTEMPTS = 5;
export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

export function normalizeLoginIdentifier(email: string): string {
  return email.trim().toLowerCase();
}

export async function isLoginLockedOut(
  identifier: string,
  now: Date = new Date(),
): Promise<{ locked: boolean; failedCount: number; retryAfterSeconds: number }> {
  const normalized = normalizeLoginIdentifier(identifier);
  if (!normalized) return { locked: false, failedCount: 0, retryAfterSeconds: 0 };

  const since = new Date(now.getTime() - LOCKOUT_WINDOW_MS);
  const [row] = await db
    .select({ total: count() })
    .from(loginAttempts)
    .where(
      and(
        eq(loginAttempts.identifier, normalized),
        eq(loginAttempts.succeeded, false),
        gte(loginAttempts.occurredAt, since),
      ),
    );

  const failedCount = Number(row?.total ?? 0);
  if (failedCount >= LOCKOUT_MAX_ATTEMPTS) {
    return {
      locked: true,
      failedCount,
      retryAfterSeconds: Math.ceil(LOCKOUT_WINDOW_MS / 1000),
    };
  }
  return { locked: false, failedCount, retryAfterSeconds: 0 };
}

export async function recordLoginAttempt(input: {
  identifier: string;
  ipAddress?: string | null;
  succeeded: boolean;
}): Promise<void> {
  const normalized = normalizeLoginIdentifier(input.identifier);
  if (!normalized) return;
  await db.insert(loginAttempts).values({
    identifier: normalized,
    ipAddress: input.ipAddress ?? null,
    succeeded: input.succeeded,
  });
}
