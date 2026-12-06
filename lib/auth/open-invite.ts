import { and, gt, isNull, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { engagementInvitations } from '@/db/schema/invitations';
import { partnerInvitations } from '@/db/schema/partners';
import { tenantInvitations } from '@/db/schema/tenants';

export type OpenInviteDb = Pick<typeof db, 'select'>;

/**
 * Checks whether `email` currently holds an unexpired, unrevoked, unaccepted
 * tenant, engagement, or partner invitation.
 *
 * Accepts an optional Drizzle executor (`tx`) so callers already running inside
 * a database transaction (such as Better Auth's `resolveUser`) execute on that
 * exact transaction connection without acquiring a second pool connection.
 */
export async function emailHasOpenInvite(
  email: string,
  executor: OpenInviteDb = db,
): Promise<boolean> {
  const normalised = email.trim().toLowerCase();
  if (!normalised) return false;
  const now = new Date();

  const [tenantInvite] = await executor
    .select({ id: tenantInvitations.id })
    .from(tenantInvitations)
    .where(
      and(
        sql`lower(${tenantInvitations.email}) = ${normalised}`,
        isNull(tenantInvitations.acceptedAt),
        isNull(tenantInvitations.revokedAt),
        gt(tenantInvitations.expiresAt, now),
      ),
    )
    .limit(1);
  if (tenantInvite) return true;

  const [engagementInvite] = await executor
    .select({ id: engagementInvitations.id })
    .from(engagementInvitations)
    .where(
      and(
        sql`lower(${engagementInvitations.email}) = ${normalised}`,
        isNull(engagementInvitations.acceptedAt),
        isNull(engagementInvitations.revokedAt),
        gt(engagementInvitations.expiresAt, now),
      ),
    )
    .limit(1);
  if (engagementInvite) return true;

  const [partnerInvite] = await executor
    .select({ id: partnerInvitations.id })
    .from(partnerInvitations)
    .where(
      and(
        sql`lower(${partnerInvitations.email}) = ${normalised}`,
        isNull(partnerInvitations.acceptedAt),
        isNull(partnerInvitations.revokedAt),
        gt(partnerInvitations.expiresAt, now),
      ),
    )
    .limit(1);
  return Boolean(partnerInvite);
}
