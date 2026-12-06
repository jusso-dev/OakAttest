import { redirect } from 'next/navigation';
import { and, eq, isNull } from 'drizzle-orm';
import { getSession } from '@/lib/auth/session';
import { resolveActiveTenant, listAccessibleTenants } from '@/lib/auth/active-tenant';
import { AppShell } from '@/components/AppShell';
import { CommandPalette } from '@/components/CommandPalette';
import { db } from '@/lib/db/client';
import { engagements } from '@/db/schema/engagements';
import { engagementMembers, tenants } from '@/db/schema/tenants';
import { users } from '@/db/schema/auth';
import { rolesForUser } from '@/lib/rbac/require';
import { isPlatformAdmin } from '@/lib/auth/platform';
import { partnersForUser } from '@/lib/auth/partner';
import { unreadNotificationCount } from '@/lib/notifications';
import { isMfaRequiredForRoles, shouldRequireMfaEnrollment } from '@/lib/auth/mfa-policy';
import { shouldTrustIdpMfa } from '@/lib/auth/sso-policy';
import { sessions } from '@/db/schema/auth';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect('/signin');

  const [profile] = await db
    .select({
      accepted: users.dataHandlingAcceptedAt,
      twoFactorEnabled: users.twoFactorEnabled,
      mfaEnforcedAt: users.mfaEnforcedAt,
      mfaEnrolledAt: users.mfaEnrolledAt,
      timeZone: users.timeZone,
    })
    .from(users)
    .where(eq(users.id, session.user.id))
    .limit(1);
  if (!profile?.accepted) redirect('/terms');

  const tenant = await resolveActiveTenant(session.user.id);
  if (!tenant) redirect('/onboarding');

  const [tenantSecurity] = await db
    .select({ securityPolicy: tenants.securityPolicy })
    .from(tenants)
    .where(eq(tenants.id, tenant.tenantId))
    .limit(1);

  const engagementList =
    tenant.access === 'tenant'
      ? await db
          .select({
            id: engagements.id,
            name: engagements.name,
            reference: engagements.reference,
            classification: engagements.classification,
          })
          .from(engagements)
          .where(
            and(eq(engagements.tenantId, tenant.tenantId), isNull(engagements.deletedAt)),
          )
          .limit(100)
      : await db
          .select({
            id: engagements.id,
            name: engagements.name,
            reference: engagements.reference,
            classification: engagements.classification,
          })
          .from(engagementMembers)
          .innerJoin(engagements, eq(engagements.id, engagementMembers.engagementId))
          .where(
            and(
              eq(engagementMembers.tenantId, tenant.tenantId),
              eq(engagementMembers.userId, session.user.id),
              isNull(engagementMembers.deletedAt),
              isNull(engagements.deletedAt),
            ),
          )
          .limit(100);

  const paletteItems = [
    {
      id: 'dashboard',
      label: 'Dashboard',
      description: 'All engagements',
      href: '/dashboard',
    },
    {
      id: 'profile-settings',
      label: 'Profile settings',
      description: 'Timezone and account preferences',
      href: '/settings/profile',
    },
    ...(tenant.access === 'tenant'
      ? [
          {
            id: 'audit',
            label: 'Audit log',
            description: 'Append-only tenant activity',
            href: '/admin/audit',
          },
          {
            id: 'admin',
            label: 'Tenant admin',
            description: 'Members, branding, deployment settings',
            href: '/admin',
          },
          {
            id: 'admin-branding',
            label: 'Branding',
            description: 'Tenant brand customisation',
            href: '/admin/branding',
          },
          {
            id: 'admin-ip',
            label: 'IP allowlist',
            description: 'Restrict assessor access to known IPs',
            href: '/admin/ip-allowlist',
          },
          {
            id: 'admin-sso',
            label: 'Enterprise SSO',
            description: 'SAML 2.0 and OIDC identity providers',
            href: '/admin/sso',
          },
          {
            id: 'admin-subscription',
            label: 'Subscription',
            description: 'Recorded plan and usage',
            href: '/admin/subscription',
          },
          {
            id: 'partner',
            label: 'MSP console',
            description: 'Client tenants and plans',
            href: '/partner',
          },
          {
            id: 'new-engagement',
            label: 'New engagement',
            description: 'Start a new IRAP assessment',
            href: '/engagements/new',
          },
        ]
      : []),
    ...engagementList.map((e) => ({
      id: e.id,
      label: e.name,
      description: `${e.reference ?? 'engagement'} · ${e.classification.replace('_', ':')}`,
      href: `/engagements/${e.id}/overview`,
    })),
  ];

  const roles = await rolesForUser({
    userId: session.user.id,
    tenantId: tenant.tenantId,
    engagementId: tenant.access === 'engagement' ? engagementList[0]?.id : undefined,
  });
  const [sessionRow] = await db
    .select({
      authMethod: sessions.authMethod,
      ssoProviderId: sessions.ssoProviderId,
    })
    .from(sessions)
    .where(eq(sessions.id, session.session.id))
    .limit(1);

  const securityPolicy = tenantSecurity?.securityPolicy ?? null;
  const idpMfaTrusted = await shouldTrustIdpMfa({
    authMethod: sessionRow?.authMethod,
    ssoProviderId: sessionRow?.ssoProviderId,
    tenantTrustIdpMfa: securityPolicy?.trustIdpMfa,
  });
  if (
    !idpMfaTrusted &&
    isMfaRequiredForRoles(roles, securityPolicy) &&
    !profile.mfaEnrolledAt &&
    !profile.twoFactorEnabled &&
    !profile.mfaEnforcedAt
  ) {
    await db
      .update(users)
      .set({ mfaEnforcedAt: new Date(), updatedAt: new Date() })
      .where(eq(users.id, session.user.id));
  }
  if (
    shouldRequireMfaEnrollment({
      roles,
      policy: securityPolicy,
      enrolledAt: profile.mfaEnrolledAt,
      twoFactorEnabled: profile.twoFactorEnabled,
      enforcedAt: profile.mfaEnforcedAt,
      idpMfaTrusted,
    })
  ) {
    redirect('/mfa?next=/dashboard');
  }
  const userRole = formatRole(roles[0] ?? 'read_only_observer');

  const [platformAdmin, myPartners, accessibleTenants, unreadCount] = await Promise.all([
    isPlatformAdmin(session.user.id),
    partnersForUser(session.user.id),
    listAccessibleTenants(session.user.id),
    unreadNotificationCount(session.user.id),
  ]);

  // "Acting in" applies when the active tenant is managed (MSP/platform) rather
  // than a direct membership.
  const activeEntry = accessibleTenants.find((t) => t.id === tenant.tenantId);
  const actingAs =
    activeEntry && !activeEntry.direct
      ? { tenantName: tenant.tenantName, exitHref: platformAdmin ? '/owner' : '/partner' }
      : null;

  return (
    <AppShell
      tenantName={tenant.tenantName}
      userName={session.user.name ?? session.user.email}
      userRole={userRole}
      userTimeZone={profile.timeZone}
      canUseTenantAdmin={tenant.access === 'tenant' || platformAdmin}
      isPlatformAdmin={platformAdmin}
      isPartnerMember={myPartners.length > 0}
      tenants={accessibleTenants}
      activeTenantId={tenant.tenantId}
      actingAs={actingAs}
      unreadCount={unreadCount}
      burlEngagements={engagementList.map((engagement) => ({
        id: engagement.id,
        name: engagement.name,
        reference: engagement.reference,
        classification: engagement.classification,
      }))}
    >
      {children}
      <CommandPalette items={paletteItems} />
    </AppShell>
  );
}

function formatRole(role: string) {
  return role
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
