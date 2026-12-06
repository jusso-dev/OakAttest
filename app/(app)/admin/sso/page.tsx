import { eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { db } from '@/lib/db/client';
import { ssoProviders } from '@/db/schema/auth';
import { requirePageSession } from '@/lib/auth/session';
import { isPlatformAdmin } from '@/lib/auth/platform';
import { resolveActiveTenant } from '@/lib/auth/active-tenant';
import { requirePermission, PermissionDeniedError } from '@/lib/rbac/require';
import { ACTIONS } from '@/lib/rbac/matrix';
import {
  buildSamlServiceProviderUrls,
  daysUntilCertificateExpiry,
  dnsVerificationRecordForDomain,
  isGlobalSsoOnlyEnforced,
  loadEnvBootstrapSsoProvider,
  maskSecretValue,
} from '@/lib/auth/sso-config';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { SsoProvidersPanel, type SsoProviderSummary } from '@/components/admin/SsoProvidersPanel';

export const metadata = { title: 'Enterprise SSO · OakAttest' };

export default async function AdminSsoPage() {
  const session = await requirePageSession();
  const tenant = await resolveActiveTenant(session.user.id);
  if (!tenant) redirect('/onboarding');

  try {
    await requirePermission(ACTIONS.tenantManageSso, {
      userId: session.user.id,
      tenantId: tenant.tenantId,
    });
  } catch (err) {
    if (err instanceof PermissionDeniedError) redirect('/dashboard');
    throw err;
  }

  const baseUrl = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000';
  const [rows, platformAdmin] = await Promise.all([
    db.select().from(ssoProviders).where(eq(ssoProviders.tenantId, tenant.tenantId)),
    isPlatformAdmin(session.user.id),
  ]);

  const providers: SsoProviderSummary[] = rows.map((row) => {
    let oidcClientId: string | null = null;
    let oidcDiscoveryEndpoint: string | null = null;
    let oidcHasSecret = false;
    let samlEntryPoint: string | null = null;

    if (row.oidcConfig) {
      try {
        const parsed = JSON.parse(row.oidcConfig) as {
          clientId?: string;
          discoveryEndpoint?: string;
          clientSecret?: string;
        };
        oidcClientId = parsed.clientId ?? null;
        oidcDiscoveryEndpoint = parsed.discoveryEndpoint ?? null;
        oidcHasSecret = Boolean(parsed.clientSecret);
      } catch {
        // Ignore malformed JSON.
      }
    }
    if (row.samlConfig) {
      try {
        const parsed = JSON.parse(row.samlConfig) as { entryPoint?: string };
        samlEntryPoint = parsed.entryPoint ?? null;
      } catch {
        // Ignore malformed JSON.
      }
    }

    const allowedDomains =
      Array.isArray(row.allowedDomains) && row.allowedDomains.length > 0
        ? row.allowedDomains
        : [row.domain];

    return {
      id: row.id,
      providerId: row.providerId,
      displayName: row.displayName,
      protocol: row.protocol === 'oidc' ? 'oidc' : 'saml',
      issuer: row.issuer,
      domain: row.domain,
      allowedDomains,
      domainVerified: row.domainVerified,
      dnsVerificationRecords: allowedDomains.map((d) =>
        dnsVerificationRecordForDomain(tenant.tenantId, d),
      ),
      enabled: row.enabled,
      enforceSso: row.enforceSso,
      jitProvisioning: row.jitProvisioning,
      defaultRole:
        row.defaultRole === 'tenant_owner' || row.defaultRole === 'assessor_admin'
          ? row.defaultRole
          : 'none',
      groupClaim: row.groupClaim,
      groupRoleMapping: (row.groupRoleMapping ?? {}) as Record<
        string,
        'tenant_owner' | 'assessor_admin'
      >,
      trustIdpMfa: row.trustIdpMfa,
      certExpiresAt: row.certExpiresAt?.toISOString() ?? null,
      certDaysRemaining: daysUntilCertificateExpiry(row.certExpiresAt),
      samlEntryPoint,
      oidcClientId: maskSecretValue(oidcClientId) ?? oidcClientId,
      oidcDiscoveryEndpoint,
      oidcHasSecret,
      urls: buildSamlServiceProviderUrls(baseUrl, row.providerId),
    };
  });

  let envBootstrap: {
    providerId: string;
    displayName: string;
    protocol: 'saml' | 'oidc';
    allowedDomains: string[];
    enforceSso: boolean;
    urls: ReturnType<typeof buildSamlServiceProviderUrls>;
  } | null = null;

  try {
    const env = loadEnvBootstrapSsoProvider();
    if (env) {
      envBootstrap = {
        providerId: env.providerId,
        displayName: env.displayName,
        protocol: env.protocol,
        allowedDomains: env.allowedDomains,
        enforceSso: env.enforceSso,
        urls: buildSamlServiceProviderUrls(baseUrl, env.providerId),
      };
    }
  } catch {
    // Reported by preflight.
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header>
        <p className="text-xs uppercase text-slate-600">Tenant admin</p>
        <h1 className="mt-1 text-2xl font-semibold text-slate-900">
          Enterprise SSO (SAML 2.0 &amp; OIDC)
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Connect Microsoft Entra ID, AWS IAM Identity Center, Okta, or any SAML 2.0 / OIDC
          identity provider. Assertions must be signed with SHA-256+ and match an allowed domain.
        </p>
      </header>

      {isGlobalSsoOnlyEnforced() && (
        <div className="rounded-md border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-950">
          <strong>SSO-only deployment mode is active</strong> (<code>SSO_ENFORCE_ONLY=true</code>).
          Password and magic-link sign-in are disabled for non-break-glass users.
        </div>
      )}

      {envBootstrap && (
        <Card>
          <CardHeader>
            <CardTitle>Infrastructure-managed SSO provider</CardTitle>
            <CardDescription>
              Provisioned via deployment environment variables (Terraform / Bicep / Secrets Manager).
              Read-only here; update in your cloud deployment configuration.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-900">{envBootstrap.displayName}</span>
              <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium uppercase text-slate-700">
                {envBootstrap.protocol}
              </span>
              {envBootstrap.enforceSso && (
                <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-900">
                  SSO enforced
                </span>
              )}
            </div>
            <p className="text-xs text-slate-600">
              Allowed domains: <code>{envBootstrap.allowedDomains.join(', ')}</code>
            </p>
            {envBootstrap.protocol === 'saml' ? (
              <div className="space-y-1 rounded border border-[var(--field-border)] bg-[var(--panel-surface)] p-3 text-xs">
                <p>
                  <strong>SP Entity ID / Metadata:</strong>{' '}
                  <code className="break-all">{envBootstrap.urls.metadataUrl}</code>
                </p>
                <p>
                  <strong>ACS URL:</strong>{' '}
                  <code className="break-all">{envBootstrap.urls.acsUrl}</code>
                </p>
                <p>
                  <strong>SLO URL:</strong>{' '}
                  <code className="break-all">{envBootstrap.urls.sloUrl}</code>
                </p>
              </div>
            ) : (
              <div className="rounded border border-[var(--field-border)] bg-[var(--panel-surface)] p-3 text-xs">
                <p>
                  <strong>OIDC Redirect URI:</strong>{' '}
                  <code className="break-all">{envBootstrap.urls.oidcCallbackUrl}</code>
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <SsoProvidersPanel
        tenantId={tenant.tenantId}
        baseUrl={baseUrl}
        providers={providers}
        isPlatformAdmin={platformAdmin}
      />
    </div>
  );
}
