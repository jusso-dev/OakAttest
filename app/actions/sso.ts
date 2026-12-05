'use server';

import { z } from 'zod';
import { and, eq, ne } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import crypto from 'node:crypto';
import { db } from '@/lib/db/client';
import { ssoProviders } from '@/db/schema/auth';
import { auditLog } from '@/db/schema/audit';
import { requireSession } from '@/lib/auth/session';
import { requirePermission } from '@/lib/rbac/require';
import { ACTIONS } from '@/lib/rbac/matrix';
import {
  buildHardenedOidcConfig,
  buildHardenedSamlConfig,
  isValidDomain,
  parseDomainList,
  parseGroupRoleMappingText,
  validateProviderId,
} from '@/lib/auth/sso-config';
import { clientIpFromHeaders } from '@/lib/security/ip-allowlist';

const createOrUpdateSsoSchema = z.object({
  tenantId: z.string().uuid(),
  id: z.string().uuid().optional(),
  providerId: z
    .string()
    .trim()
    .toLowerCase()
    .refine(
      validateProviderId,
      'Provider ID must be 3–64 lowercase letters, numbers, dots, hyphens, or underscores.',
    ),
  displayName: z.string().trim().min(2).max(120),
  protocol: z.enum(['saml', 'oidc']),
  domainsText: z.string().trim().min(3, 'Enter at least one corporate domain (e.g. agency.gov.au).'),
  enabled: z.boolean().default(true),
  enforceSso: z.boolean().default(false),
  jitProvisioning: z.boolean().default(false),
  defaultRole: z.enum(['none', 'assessor_admin', 'tenant_owner']).default('none'),
  groupClaim: z.string().trim().min(1).max(200).default('groups'),
  groupRoleMappingText: z.string().max(10_000).default(''),
  trustIdpMfa: z.boolean().default(false),
  // SAML fields
  idpEntityId: z.string().trim().optional(),
  entryPoint: z.string().trim().optional(),
  cert: z.string().trim().optional(),
  idpMetadataXml: z.string().max(102_400).optional(),
  spEntityId: z.string().trim().optional(),
  // OIDC fields
  oidcIssuer: z.string().trim().optional(),
  oidcDiscoveryEndpoint: z.string().trim().optional(),
  oidcClientId: z.string().trim().optional(),
  oidcClientSecret: z.string().trim().optional(),
  oidcScopes: z.string().trim().optional(),
});

async function assertDomainsAvailable(
  allowedDomains: string[],
  excludeRowId?: string,
): Promise<void> {
  const existing = excludeRowId
    ? await db
        .select({
          id: ssoProviders.id,
          domain: ssoProviders.domain,
          allowedDomains: ssoProviders.allowedDomains,
        })
        .from(ssoProviders)
        .where(ne(ssoProviders.id, excludeRowId))
    : await db
        .select({
          id: ssoProviders.id,
          domain: ssoProviders.domain,
          allowedDomains: ssoProviders.allowedDomains,
        })
        .from(ssoProviders);

  const claimed = new Set<string>();
  for (const row of existing) {
    claimed.add(row.domain.toLowerCase());
    if (Array.isArray(row.allowedDomains)) {
      for (const d of row.allowedDomains) claimed.add(d.toLowerCase());
    }
  }
  const conflict = allowedDomains.find((d) => claimed.has(d.toLowerCase()));
  if (conflict) {
    throw new Error(`Domain "${conflict}" is already claimed by another SSO provider.`);
  }
}

export async function saveSsoProvider(input: z.infer<typeof createOrUpdateSsoSchema>) {
  const session = await requireSession();
  const data = createOrUpdateSsoSchema.parse(input);

  await requirePermission(ACTIONS.tenantManageSso, {
    userId: session.user.id,
    tenantId: data.tenantId,
  });

  const allowedDomains = parseDomainList(data.domainsText);
  if (allowedDomains.length === 0 || !allowedDomains.every(isValidDomain)) {
    throw new Error('Every allowed domain must be a valid DNS domain such as agency.gov.au.');
  }

  await assertDomainsAvailable(allowedDomains, data.id);

  const groupRoleMapping = parseGroupRoleMappingText(data.groupRoleMappingText);
  const baseUrl = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000';

  let issuer = '';
  let samlConfigJson: string | null = null;
  let oidcConfigJson: string | null = null;
  let certExpiresAt: Date | null = null;

  if (data.protocol === 'saml') {
    const built = buildHardenedSamlConfig({
      baseUrl,
      providerId: data.providerId,
      idpEntityId: data.idpEntityId,
      entryPoint: data.entryPoint,
      cert: data.cert,
      idpMetadataXml: data.idpMetadataXml,
      spEntityId: data.spEntityId,
      groupClaim: data.groupClaim,
    });
    issuer = built.issuer;
    samlConfigJson = JSON.stringify(built.samlConfig);
    certExpiresAt = built.certExpiresAt;
  } else {
    // Preserve existing OIDC clientSecret on edit when user leaves secret blank.
    let clientSecret = data.oidcClientSecret?.trim() || undefined;
    if (!clientSecret && data.id) {
      const [existing] = await db
        .select({ oidcConfig: ssoProviders.oidcConfig })
        .from(ssoProviders)
        .where(
          and(eq(ssoProviders.id, data.id), eq(ssoProviders.tenantId, data.tenantId)),
        )
        .limit(1);
      if (existing?.oidcConfig) {
        try {
          const parsed = JSON.parse(existing.oidcConfig) as { clientSecret?: string };
          clientSecret = parsed.clientSecret;
        } catch {
          // Ignore malformed existing JSON.
        }
      }
    }
    const scopes = data.oidcScopes
      ? data.oidcScopes
          .split(/[\s,]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const built = buildHardenedOidcConfig({
      issuer: data.oidcIssuer ?? '',
      discoveryEndpoint: data.oidcDiscoveryEndpoint,
      clientId: data.oidcClientId ?? '',
      clientSecret,
      scopes,
      groupClaim: data.groupClaim,
    });
    issuer = built.issuer;
    oidcConfigJson = JSON.stringify(built.oidcConfig);
  }

  const hdrs = await headers();
  const actorIp = clientIpFromHeaders(hdrs);
  const actorUserAgent = hdrs.get('user-agent');
  const now = new Date();
  const primaryDomain = allowedDomains[0];

  const auditPayload = {
    providerId: data.providerId,
    displayName: data.displayName,
    protocol: data.protocol,
    issuer,
    allowedDomains,
    enabled: data.enabled,
    enforceSso: data.enforceSso,
    jitProvisioning: data.jitProvisioning,
    defaultRole: data.defaultRole,
    trustIdpMfa: data.trustIdpMfa,
    certExpiresAt: certExpiresAt?.toISOString() ?? null,
    mappedGroupsCount: Object.keys(groupRoleMapping).length,
  };

  let recordId = data.id ?? crypto.randomUUID();

  await db.transaction(async (tx) => {
    if (data.id) {
      const [updated] = await tx
        .update(ssoProviders)
        .set({
          displayName: data.displayName,
          protocol: data.protocol,
          issuer,
          domain: primaryDomain,
          allowedDomains,
          enabled: data.enabled,
          enforceSso: data.enforceSso,
          jitProvisioning: data.jitProvisioning,
          defaultRole: data.defaultRole,
          groupClaim: data.groupClaim,
          groupRoleMapping,
          trustIdpMfa: data.trustIdpMfa,
          samlConfig: samlConfigJson,
          oidcConfig: oidcConfigJson,
          certExpiresAt,
          updatedAt: now,
        })
        .where(and(eq(ssoProviders.id, data.id), eq(ssoProviders.tenantId, data.tenantId)))
        .returning({ id: ssoProviders.id });
      if (!updated) throw new Error('SSO provider not found.');
      recordId = updated.id;
    } else {
      await tx.insert(ssoProviders).values({
        id: recordId,
        providerId: data.providerId,
        tenantId: data.tenantId,
        userId: session.user.id,
        displayName: data.displayName,
        protocol: data.protocol,
        issuer,
        domain: primaryDomain,
        allowedDomains,
        domainVerified: true,
        enabled: data.enabled,
        enforceSso: data.enforceSso,
        jitProvisioning: data.jitProvisioning,
        defaultRole: data.defaultRole,
        groupClaim: data.groupClaim,
        groupRoleMapping,
        trustIdpMfa: data.trustIdpMfa,
        samlConfig: samlConfigJson,
        oidcConfig: oidcConfigJson,
        certExpiresAt,
        createdAt: now,
        updatedAt: now,
      });
    }

    await tx.insert(auditLog).values({
      tenantId: data.tenantId,
      actorType: 'user',
      actorUserId: session.user.id,
      actorIp,
      actorUserAgent,
      action: data.id ? 'tenant.sso_provider.update' : 'tenant.sso_provider.create',
      resourceType: 'sso_provider',
      resourceId: recordId,
      afterJson: auditPayload as never,
    });
  });

  revalidatePath('/admin/sso');
  revalidatePath('/admin');
  return { id: recordId, providerId: data.providerId };
}

const toggleSchema = z.object({
  tenantId: z.string().uuid(),
  id: z.string().uuid(),
  enabled: z.boolean(),
});

export async function toggleSsoProvider(input: z.infer<typeof toggleSchema>) {
  const session = await requireSession();
  const data = toggleSchema.parse(input);
  await requirePermission(ACTIONS.tenantManageSso, {
    userId: session.user.id,
    tenantId: data.tenantId,
  });

  const hdrs = await headers();
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(ssoProviders)
      .set({ enabled: data.enabled, updatedAt: new Date() })
      .where(and(eq(ssoProviders.id, data.id), eq(ssoProviders.tenantId, data.tenantId)))
      .returning({ id: ssoProviders.id, providerId: ssoProviders.providerId });
    if (!updated) throw new Error('SSO provider not found.');
    await tx.insert(auditLog).values({
      tenantId: data.tenantId,
      actorType: 'user',
      actorUserId: session.user.id,
      actorIp: clientIpFromHeaders(hdrs),
      actorUserAgent: hdrs.get('user-agent'),
      action: data.enabled ? 'tenant.sso_provider.enable' : 'tenant.sso_provider.disable',
      resourceType: 'sso_provider',
      resourceId: updated.id,
      afterJson: { providerId: updated.providerId, enabled: data.enabled } as never,
    });
  });

  revalidatePath('/admin/sso');
  return { ok: true };
}

const deleteSchema = z.object({
  tenantId: z.string().uuid(),
  id: z.string().uuid(),
});

export async function deleteSsoProvider(input: z.infer<typeof deleteSchema>) {
  const session = await requireSession();
  const data = deleteSchema.parse(input);
  await requirePermission(ACTIONS.tenantManageSso, {
    userId: session.user.id,
    tenantId: data.tenantId,
  });

  const hdrs = await headers();
  await db.transaction(async (tx) => {
    const [removed] = await tx
      .delete(ssoProviders)
      .where(and(eq(ssoProviders.id, data.id), eq(ssoProviders.tenantId, data.tenantId)))
      .returning({ id: ssoProviders.id, providerId: ssoProviders.providerId, domain: ssoProviders.domain });
    if (!removed) throw new Error('SSO provider not found.');
    await tx.insert(auditLog).values({
      tenantId: data.tenantId,
      actorType: 'user',
      actorUserId: session.user.id,
      actorIp: clientIpFromHeaders(hdrs),
      actorUserAgent: hdrs.get('user-agent'),
      action: 'tenant.sso_provider.delete',
      resourceType: 'sso_provider',
      resourceId: removed.id,
      beforeJson: { providerId: removed.providerId, domain: removed.domain } as never,
    });
  });

  revalidatePath('/admin/sso');
  return { ok: true };
}
