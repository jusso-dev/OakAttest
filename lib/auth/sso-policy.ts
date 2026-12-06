import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { ssoProviders } from '@/db/schema/auth';
import { tenantMembers, tenants } from '@/db/schema/tenants';
import { auditLog } from '@/db/schema/audit';
import {
  emailMatchesAllowedDomains,
  extractEmailDomain,
  extractGroupsFromClaims,
  isBreakGlassEmail,
  isGlobalSsoOnlyEnforced,
  loadEnvBootstrapSsoProvider,
  normalizeDomain,
  resolveSsoTenantRole,
  type SsoDefaultRole,
  type SsoGroupRoleMapping,
  type SsoProtocol,
} from '@/lib/auth/sso-config';

export type ResolvedSsoProvider = {
  source: 'env' | 'db';
  id: string;
  providerId: string;
  tenantId: string | null;
  tenantSlug?: string;
  displayName: string;
  protocol: SsoProtocol;
  domain: string;
  allowedDomains: string[];
  domainVerified: boolean;
  enabled: boolean;
  enforceSso: boolean;
  jitProvisioning: boolean;
  defaultRole: SsoDefaultRole;
  groupClaim: string;
  groupRoleMapping: SsoGroupRoleMapping;
  trustIdpMfa: boolean;
};

function mapDbRow(row: typeof ssoProviders.$inferSelect): ResolvedSsoProvider {
  const allowedDomains =
    Array.isArray(row.allowedDomains) && row.allowedDomains.length > 0
      ? row.allowedDomains.map(normalizeDomain)
      : [normalizeDomain(row.domain)];

  const rawDefaultRole = row.defaultRole;
  const defaultRole: SsoDefaultRole =
    rawDefaultRole === 'tenant_owner' || rawDefaultRole === 'assessor_admin'
      ? rawDefaultRole
      : 'none';

  return {
    source: 'db',
    id: row.id,
    providerId: row.providerId,
    tenantId: row.tenantId,
    displayName: row.displayName,
    protocol: row.protocol === 'oidc' ? 'oidc' : 'saml',
    domain: normalizeDomain(row.domain),
    allowedDomains,
    domainVerified: row.domainVerified,
    enabled: row.enabled,
    enforceSso: row.enforceSso,
    jitProvisioning: row.jitProvisioning,
    defaultRole,
    groupClaim: row.groupClaim || 'groups',
    groupRoleMapping: (row.groupRoleMapping ?? {}) as SsoGroupRoleMapping,
    trustIdpMfa: row.trustIdpMfa,
  };
}

function getEnvResolvedProvider(): ResolvedSsoProvider | null {
  try {
    const env = loadEnvBootstrapSsoProvider();
    if (!env) return null;
    return {
      source: 'env',
      id: `env:${env.providerId}`,
      providerId: env.providerId,
      tenantId: null,
      tenantSlug: env.tenantSlug,
      displayName: env.displayName,
      protocol: env.protocol,
      domain: env.domain,
      allowedDomains: env.allowedDomains,
      domainVerified: true,
      enabled: true,
      enforceSso: env.enforceSso,
      jitProvisioning: env.jitProvisioning,
      defaultRole: env.defaultRole,
      groupClaim: env.groupClaim,
      groupRoleMapping: env.groupRoleMapping,
      trustIdpMfa: env.trustIdpMfa,
    };
  } catch {
    return null;
  }
}

export async function findSsoProviderById(
  providerId: string,
): Promise<ResolvedSsoProvider | null> {
  const env = getEnvResolvedProvider();
  if (env && env.providerId === providerId) {
    return resolveEnvTenantId(env);
  }
  const [row] = await db
    .select()
    .from(ssoProviders)
    .where(eq(ssoProviders.providerId, providerId))
    .limit(1);
  return row ? mapDbRow(row) : null;
}

export async function findActiveSsoProviderByDomain(
  domainOrEmail: string,
): Promise<ResolvedSsoProvider | null> {
  const domain = domainOrEmail.includes('@')
    ? extractEmailDomain(domainOrEmail)
    : normalizeDomain(domainOrEmail);
  if (!domain) return null;

  const env = getEnvResolvedProvider();
  if (env && env.allowedDomains.includes(domain)) {
    return resolveEnvTenantId(env);
  }

  const rows = await db
    .select()
    .from(ssoProviders)
    .where(and(eq(ssoProviders.enabled, true), eq(ssoProviders.domainVerified, true)));

  const match = rows.find((row) => {
    const mapped = mapDbRow(row);
    return mapped.allowedDomains.includes(domain);
  });
  return match ? mapDbRow(match) : null;
}

async function resolveEnvTenantId(
  provider: ResolvedSsoProvider,
): Promise<ResolvedSsoProvider> {
  if (provider.tenantId || !provider.tenantSlug) return provider;
  const [tenant] = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(and(eq(tenants.slug, provider.tenantSlug), isNull(tenants.deletedAt)))
    .limit(1);
  return { ...provider, tenantId: tenant?.id ?? null };
}

export async function checkPasswordAuthPolicy(email: string | null | undefined): Promise<{
  blocked: boolean;
  breakGlass: boolean;
  reason?: string;
  providerId?: string;
  displayName?: string;
}> {
  if (isBreakGlassEmail(email)) {
    return { blocked: false, breakGlass: true };
  }
  if (isGlobalSsoOnlyEnforced()) {
    return {
      blocked: true,
      breakGlass: false,
      reason: 'This deployment requires enterprise single sign-on (SSO). Use "Sign in with SSO".',
    };
  }
  if (!email) return { blocked: false, breakGlass: false };

  const provider = await findActiveSsoProviderByDomain(email);
  if (provider?.enforceSso) {
    return {
      blocked: true,
      breakGlass: false,
      providerId: provider.providerId,
      displayName: provider.displayName,
      reason: `${provider.displayName} requires single sign-on (SSO) for this email domain.`,
    };
  }
  return { blocked: false, breakGlass: false };
}

export async function shouldTrustIdpMfa(input: {
  authMethod?: string | null;
  ssoProviderId?: string | null;
  tenantTrustIdpMfa?: boolean | null;
}): Promise<boolean> {
  if (input.authMethod !== 'sso_saml' && input.authMethod !== 'sso_oidc') {
    return false;
  }
  if (input.tenantTrustIdpMfa) return true;
  if (!input.ssoProviderId) return false;
  const provider = await findSsoProviderById(input.ssoProviderId);
  return Boolean(provider?.enabled && provider.trustIdpMfa);
}

/**
 * Idempotently syncs a signed-in SSO user's tenant membership and writes an
 * append-only audit trail entry for the SSO authentication event.
 */
export async function syncSsoUserProvisioning(input: {
  userId: string;
  email: string;
  providerId: string;
  protocol: SsoProtocol;
  issuer: string;
  claims: Record<string, unknown>;
}): Promise<void> {
  const provider = await findSsoProviderById(input.providerId);
  if (!provider || !provider.enabled) return;

  if (!emailMatchesAllowedDomains(input.email, provider.allowedDomains)) {
    return;
  }

  let tenantId = provider.tenantId;
  // For single-tenant customer deployments using env-bootstrapped SSO without
  // an explicit tenant slug, attach to the sole active tenant if one exists.
  if (!tenantId && provider.source === 'env') {
    const activeTenants = await db
      .select({ id: tenants.id })
      .from(tenants)
      .where(isNull(tenants.deletedAt))
      .limit(2);
    if (activeTenants.length === 1) {
      tenantId = activeTenants[0].id;
    }
  }

  const groups = extractGroupsFromClaims(input.claims, provider.groupClaim);
  const mappedRole = resolveSsoTenantRole({
    groups,
    groupRoleMapping: provider.groupRoleMapping,
    defaultRole: provider.defaultRole,
  });

  if (tenantId) {
    const [existingMembership] = await db
      .select({
        id: tenantMembers.id,
        role: tenantMembers.role,
        deletedAt: tenantMembers.deletedAt,
      })
      .from(tenantMembers)
      .where(
        and(
          eq(tenantMembers.tenantId, tenantId),
          eq(tenantMembers.userId, input.userId),
        ),
      )
      .limit(1);

    if (!existingMembership && provider.jitProvisioning && mappedRole) {
      await db.insert(tenantMembers).values({
        tenantId,
        userId: input.userId,
        role: mappedRole,
        joinedAt: new Date(),
      });
      await db.insert(auditLog).values({
        tenantId,
        actorType: 'system',
        actorUserId: input.userId,
        action: 'auth.sso.jit_provision',
        resourceType: 'tenant_member',
        resourceId: input.userId,
        afterJson: {
          providerId: provider.providerId,
          protocol: input.protocol,
          role: mappedRole,
          matchedGroupsCount: groups.length,
        } as never,
      });
    } else if (
      existingMembership &&
      !existingMembership.deletedAt &&
      mappedRole &&
      Object.keys(provider.groupRoleMapping).length > 0 &&
      existingMembership.role !== mappedRole
    ) {
      // Never auto-demote the sole tenant_owner via an IdP group claim mistake.
      let allowUpdate = true;
      if (existingMembership.role === 'tenant_owner' && mappedRole !== 'tenant_owner') {
        const owners = await db
          .select({ id: tenantMembers.id })
          .from(tenantMembers)
          .where(
            and(
              eq(tenantMembers.tenantId, tenantId),
              eq(tenantMembers.role, 'tenant_owner'),
              isNull(tenantMembers.deletedAt),
            ),
          )
          .limit(2);
        if (owners.length <= 1) allowUpdate = false;
      }
      if (allowUpdate) {
        await db
          .update(tenantMembers)
          .set({ role: mappedRole })
          .where(eq(tenantMembers.id, existingMembership.id));
        await db.insert(auditLog).values({
          tenantId,
          actorType: 'system',
          actorUserId: input.userId,
          action: 'auth.sso.role_sync',
          resourceType: 'tenant_member',
          resourceId: input.userId,
          beforeJson: { role: existingMembership.role } as never,
          afterJson: { role: mappedRole, providerId: provider.providerId } as never,
        });
      }
    }
  }

  await db.insert(auditLog).values({
    tenantId: tenantId ?? null,
    actorType: 'user',
    actorUserId: input.userId,
    action: 'auth.sso.sign_in',
    resourceType: 'sso_provider',
    resourceId: provider.providerId,
    afterJson: {
      providerId: provider.providerId,
      displayName: provider.displayName,
      protocol: input.protocol,
      issuer: input.issuer,
      email: input.email.toLowerCase(),
    } as never,
  });
}
