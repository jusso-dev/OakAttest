'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  deleteSsoProvider,
  saveSsoProvider,
  toggleSsoProvider,
  verifySsoProviderDomain,
} from '@/app/actions/sso';
import { SSO_PRESETS } from '@/lib/auth/sso-presets';

export type SsoProviderSummary = {
  id: string;
  providerId: string;
  displayName: string;
  protocol: 'saml' | 'oidc';
  issuer: string;
  domain: string;
  allowedDomains: string[];
  domainVerified: boolean;
  dnsVerificationRecords: Array<{ host: string; value: string }>;
  enabled: boolean;
  enforceSso: boolean;
  jitProvisioning: boolean;
  defaultRole: 'none' | 'assessor_admin' | 'tenant_owner';
  groupClaim: string;
  groupRoleMapping: Record<string, 'tenant_owner' | 'assessor_admin'>;
  trustIdpMfa: boolean;
  certExpiresAt: string | null;
  certDaysRemaining: number | null;
  samlEntryPoint: string | null;
  oidcClientId: string | null;
  oidcDiscoveryEndpoint: string | null;
  oidcHasSecret: boolean;
  urls: {
    entityId: string;
    acsUrl: string;
    sloUrl: string;
    metadataUrl: string;
    oidcCallbackUrl: string;
  };
};

export function SsoProvidersPanel({
  tenantId,
  baseUrl,
  providers,
  isPlatformAdmin = false,
}: {
  tenantId: string;
  baseUrl: string;
  providers: SsoProviderSummary[];
  isPlatformAdmin?: boolean;
}) {
  const router = useRouter();
  const [presetId, setPresetId] = useState<string>('entra-saml');
  const [protocol, setProtocol] = useState<'saml' | 'oidc'>('saml');
  const [providerId, setProviderId] = useState('entra-id');
  const [displayName, setDisplayName] = useState('Microsoft Entra ID');
  const [domainsText, setDomainsText] = useState('');
  const [enforceSso, setEnforceSso] = useState(false);
  const [jitProvisioning, setJitProvisioning] = useState(false);
  const [defaultRole, setDefaultRole] = useState<'none' | 'assessor_admin' | 'tenant_owner'>('none');
  const [groupClaim, setGroupClaim] = useState(
    'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups',
  );
  const [groupRoleMappingText, setGroupRoleMappingText] = useState('');
  const [trustIdpMfa, setTrustIdpMfa] = useState(false);

  // SAML fields
  const [idpMetadataXml, setIdpMetadataXml] = useState('');
  const [idpEntityId, setIdpEntityId] = useState('');
  const [entryPoint, setEntryPoint] = useState('');
  const [cert, setCert] = useState('');

  // OIDC fields
  const [oidcIssuer, setOidcIssuer] = useState('');
  const [oidcDiscoveryEndpoint, setOidcDiscoveryEndpoint] = useState('');
  const [oidcClientId, setOidcClientId] = useState('');
  const [oidcClientSecret, setOidcClientSecret] = useState('');
  const [oidcScopes, setOidcScopes] = useState('openid email profile');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedPreset = SSO_PRESETS.find((p) => p.id === presetId) ?? SSO_PRESETS[0];
  const origin = baseUrl.replace(/\/+$/, '');
  const safeId = encodeURIComponent(providerId.trim().toLowerCase() || 'enterprise-sso');
  const previewUrls = {
    entityId: `${origin}/api/auth/sso/saml2/sp/metadata?providerId=${safeId}`,
    acsUrl: `${origin}/api/auth/sso/saml2/sp/acs/${safeId}`,
    sloUrl: `${origin}/api/auth/sso/saml2/sp/slo/${safeId}`,
    oidcCallbackUrl: `${origin}/api/auth/sso/callback/${safeId}`,
  };

  function applyPreset(nextPresetId: string) {
    setPresetId(nextPresetId);
    const preset = SSO_PRESETS.find((p) => p.id === nextPresetId);
    if (!preset) return;
    setProtocol(preset.protocol);
    setGroupClaim(preset.groupClaim);
    if (nextPresetId === 'entra-saml') {
      setProviderId('entra-id');
      setDisplayName('Microsoft Entra ID');
    } else if (nextPresetId === 'entra-oidc') {
      setProviderId('entra-oidc');
      setDisplayName('Microsoft Entra ID (OIDC)');
    } else if (nextPresetId === 'aws-idc-saml') {
      setProviderId('aws-iam-identity-center');
      setDisplayName('AWS IAM Identity Center');
    } else if (nextPresetId === 'okta-saml') {
      setProviderId('okta-saml');
      setDisplayName('Okta');
    } else {
      setProviderId('enterprise-oidc');
      setDisplayName('Enterprise OIDC');
    }
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await saveSsoProvider({
        tenantId,
        providerId,
        displayName,
        protocol,
        domainsText,
        enabled: true,
        enforceSso,
        jitProvisioning,
        defaultRole,
        groupClaim,
        groupRoleMappingText,
        trustIdpMfa,
        idpMetadataXml: protocol === 'saml' ? idpMetadataXml : undefined,
        idpEntityId: protocol === 'saml' ? idpEntityId : undefined,
        entryPoint: protocol === 'saml' ? entryPoint : undefined,
        cert: protocol === 'saml' ? cert : undefined,
        oidcIssuer: protocol === 'oidc' ? oidcIssuer : undefined,
        oidcDiscoveryEndpoint: protocol === 'oidc' ? oidcDiscoveryEndpoint : undefined,
        oidcClientId: protocol === 'oidc' ? oidcClientId : undefined,
        oidcClientSecret: protocol === 'oidc' ? oidcClientSecret : undefined,
        oidcScopes: protocol === 'oidc' ? oidcScopes : undefined,
      });
      setNotice(`Saved SSO provider "${displayName}".`);
      setCert('');
      setIdpMetadataXml('');
      setOidcClientSecret('');
      router.refresh();
    } catch (err) {
      setError((err as Error).message || 'Unable to save SSO provider.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggle(id: string, enabled: boolean) {
    setError(null);
    setBusy(true);
    try {
      await toggleSsoProvider({ tenantId, id, enabled });
      router.refresh();
    } catch (err) {
      setError((err as Error).message || 'Unable to update provider state.');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify(id: string, method: 'dns' | 'platform_admin') {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await verifySsoProviderDomain({ tenantId, id, method });
      setNotice('Domain ownership verified. Enterprise SSO sign-in is now active for this provider.');
      router.refresh();
    } catch (err) {
      setError((err as Error).message || 'Domain verification failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string, name: string) {
    if (!window.confirm(`Remove SSO provider "${name}"? Users on its domain will no longer be able to sign in through it.`)) {
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await deleteSsoProvider({ tenantId, id });
      router.refresh();
    } catch (err) {
      setError((err as Error).message || 'Unable to delete provider.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Configured identity providers</CardTitle>
          <CardDescription>
            {providers.length === 0
              ? 'No tenant SSO providers registered yet.'
              : `${providers.length} provider(s) configured for this organisation.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {providers.map((p) => {
            const certDate = p.certExpiresAt ? new Date(p.certExpiresAt) : null;
            const daysLeft = p.certDaysRemaining;

            return (
              <div
                key={p.id}
                className="space-y-3 rounded-md border border-[var(--field-border)] bg-[var(--panel-surface)] p-4 text-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">{p.displayName}</span>
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium uppercase text-slate-700">
                        {p.protocol}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-xs font-medium ${
                          p.enabled
                            ? 'bg-emerald-100 text-emerald-900'
                            : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {p.enabled ? 'Active' : 'Disabled'}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-xs font-medium ${
                          p.domainVerified
                            ? 'bg-emerald-100 text-emerald-900'
                            : 'bg-amber-100 text-amber-950'
                        }`}
                      >
                        {p.domainVerified ? 'Domain verified' : 'Domain verification required'}
                      </span>
                      {p.enforceSso && (
                        <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-950">
                          SSO-only enforced
                        </span>
                      )}
                      {p.trustIdpMfa && (
                        <span className="rounded bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-900">
                          IdP MFA trusted
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      Provider ID: <code>{p.providerId}</code> · Domains:{' '}
                      <code>{p.allowedDomains.join(', ')}</code>
                    </p>
                    <p className="text-xs text-slate-600">
                      Issuer: <code className="break-all">{p.issuer}</code>
                    </p>
                    {certDate && daysLeft !== null && (
                      <p
                        className={`mt-1 text-xs font-medium ${
                          daysLeft <= 0
                            ? 'text-red-700'
                            : daysLeft <= 30
                              ? 'text-amber-700'
                              : 'text-emerald-800'
                        }`}
                      >
                        Signing certificate expires {certDate.toISOString().slice(0, 10)} (
                        {daysLeft <= 0 ? 'expired' : `${daysLeft} days remaining`})
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => handleToggle(p.id, !p.enabled)}
                    >
                      {p.enabled ? 'Disable' : 'Enable'}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => handleDelete(p.id, p.displayName)}
                    >
                      Delete
                    </Button>
                  </div>
                </div>

                <div className="space-y-1 rounded border border-[var(--field-border)] bg-white/60 p-3 text-xs text-slate-700">
                  {p.protocol === 'saml' ? (
                    <>
                      <p>
                        <strong>SP Entity ID / Metadata XML:</strong>{' '}
                        <a
                          href={p.urls.metadataUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="break-all text-[var(--oak-shield)] underline"
                        >
                          {p.urls.metadataUrl}
                        </a>
                      </p>
                      <p>
                        <strong>ACS URL (Reply URL):</strong>{' '}
                        <code className="break-all">{p.urls.acsUrl}</code>
                      </p>
                      <p>
                        <strong>Single Logout (SLO) URL:</strong>{' '}
                        <code className="break-all">{p.urls.sloUrl}</code>
                      </p>
                    </>
                  ) : (
                    <p>
                      <strong>OIDC Redirect URI:</strong>{' '}
                      <code className="break-all">{p.urls.oidcCallbackUrl}</code>
                    </p>
                  )}
                  <p>
                    <strong>Provisioning:</strong>{' '}
                    {p.jitProvisioning
                      ? `JIT enabled (default role: ${p.defaultRole}, mapped groups: ${Object.keys(p.groupRoleMapping).length})`
                      : 'Invite-only (existing/invited users)'}
                  </p>
                </div>

                {!p.domainVerified && (
                  <div className="space-y-2 rounded border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                    <p className="font-semibold">
                      Verify domain ownership before sign-in and account linking are enabled:
                    </p>
                    {p.dnsVerificationRecords.map((rec) => (
                      <p key={rec.host} className="font-mono break-all">
                        TXT <strong>{rec.host}</strong> = {rec.value}
                      </p>
                    ))}
                    <div className="flex flex-wrap gap-2 pt-1">
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={busy}
                        onClick={() => handleVerify(p.id, 'dns')}
                      >
                        Verify DNS TXT
                      </Button>
                      {isPlatformAdmin && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() => handleVerify(p.id, 'platform_admin')}
                        >
                          Attest domain (Platform Admin / Air-gapped)
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Add SAML 2.0 or OIDC provider</CardTitle>
          <CardDescription>
            Choose an enterprise IdP preset to pre-fill recommended security defaults, then copy the
            generated Service Provider URLs into your identity provider.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="space-y-1.5">
              <Label htmlFor="sso-preset">Identity provider template</Label>
              <select
                id="sso-preset"
                value={presetId}
                onChange={(e) => applyPreset(e.target.value)}
                className="h-9 w-full rounded-md border border-[var(--field-border)] bg-[var(--panel-surface)] px-3 text-sm"
              >
                {SSO_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.label}
                  </option>
                ))}
              </select>
              <p className="text-xs text-slate-600">{selectedPreset.guidance}</p>
            </div>

            <div className="rounded-md border border-[var(--field-border)] bg-[var(--oak-mist)] p-3 text-xs text-slate-800 space-y-1">
              <p className="font-semibold uppercase text-slate-600">
                Service Provider endpoints to register in your IdP
              </p>
              {protocol === 'saml' ? (
                <>
                  <p>
                    <strong>SP Entity ID / Audience:</strong>{' '}
                    <code className="break-all">{previewUrls.entityId}</code>
                  </p>
                  <p>
                    <strong>ACS (Reply) URL:</strong>{' '}
                    <code className="break-all">{previewUrls.acsUrl}</code>
                  </p>
                  <p>
                    <strong>Single Logout URL:</strong>{' '}
                    <code className="break-all">{previewUrls.sloUrl}</code>
                  </p>
                </>
              ) : (
                <p>
                  <strong>Redirect URI:</strong>{' '}
                  <code className="break-all">{previewUrls.oidcCallbackUrl}</code>
                </p>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="sso-display-name">Display name</Label>
                <Input
                  id="sso-display-name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sso-provider-id">Provider ID (slug)</Label>
                <Input
                  id="sso-provider-id"
                  value={providerId}
                  onChange={(e) => setProviderId(e.target.value)}
                  placeholder="entra-id"
                  required
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sso-domains">Allowed email domains (comma-separated)</Label>
              <Input
                id="sso-domains"
                value={domainsText}
                onChange={(e) => setDomainsText(e.target.value)}
                placeholder="agency.gov.au, sub.agency.gov.au"
                required
              />
              <p className="text-xs text-slate-600">
                Strict domain fence: assertions whose email domain is not listed here are rejected.
              </p>
            </div>

            {protocol === 'saml' ? (
              <div className="space-y-4 rounded-md border border-[var(--field-border)] p-4">
                <p className="text-xs font-semibold uppercase text-slate-600">
                  SAML 2.0 Identity Provider Configuration
                </p>
                <div className="space-y-1.5">
                  <Label htmlFor="saml-metadata">
                    IdP Federation Metadata XML (recommended for Entra ID &amp; AWS IAM Identity Center)
                  </Label>
                  <textarea
                    id="saml-metadata"
                    rows={4}
                    value={idpMetadataXml}
                    onChange={(e) => setIdpMetadataXml(e.target.value)}
                    placeholder="Paste <EntityDescriptor ...> XML here, or fill in the manual fields below"
                    className="w-full rounded-md border border-[var(--field-border)] bg-[var(--panel-surface)] p-2.5 font-mono text-xs"
                  />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="saml-entity-id">IdP Entity ID (optional if XML supplied)</Label>
                    <Input
                      id="saml-entity-id"
                      value={idpEntityId}
                      onChange={(e) => setIdpEntityId(e.target.value)}
                      placeholder="https://sts.windows.net/<tenant-id>/"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="saml-entry-point">
                      IdP Single Sign-On URL (optional if XML supplied)
                    </Label>
                    <Input
                      id="saml-entry-point"
                      value={entryPoint}
                      onChange={(e) => setEntryPoint(e.target.value)}
                      placeholder="https://login.microsoftonline.com/<tenant-id>/saml2"
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="saml-cert">
                    IdP X.509 Signing Certificate PEM (optional if XML supplied)
                  </Label>
                  <textarea
                    id="saml-cert"
                    rows={4}
                    value={cert}
                    onChange={(e) => setCert(e.target.value)}
                    placeholder="-----BEGIN CERTIFICATE-----&#10;...&#10;-----END CERTIFICATE-----"
                    className="w-full rounded-md border border-[var(--field-border)] bg-[var(--panel-surface)] p-2.5 font-mono text-xs"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-4 rounded-md border border-[var(--field-border)] p-4">
                <p className="text-xs font-semibold uppercase text-slate-600">
                  OIDC Identity Provider Configuration (Authorization Code + PKCE S256)
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="oidc-issuer">Issuer URL</Label>
                    <Input
                      id="oidc-issuer"
                      value={oidcIssuer}
                      onChange={(e) => setOidcIssuer(e.target.value)}
                      placeholder="https://login.microsoftonline.com/<tenant-id>/v2.0"
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="oidc-discovery">Discovery Endpoint (optional)</Label>
                    <Input
                      id="oidc-discovery"
                      value={oidcDiscoveryEndpoint}
                      onChange={(e) => setOidcDiscoveryEndpoint(e.target.value)}
                      placeholder="https://login.microsoftonline.com/<tenant-id>/v2.0/.well-known/openid-configuration"
                    />
                  </div>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="oidc-client-id">Client ID</Label>
                    <Input
                      id="oidc-client-id"
                      value={oidcClientId}
                      onChange={(e) => setOidcClientId(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="oidc-client-secret">Client Secret</Label>
                    <Input
                      id="oidc-client-secret"
                      type="password"
                      value={oidcClientSecret}
                      onChange={(e) => setOidcClientSecret(e.target.value)}
                      required
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="oidc-scopes">Scopes</Label>
                  <Input
                    id="oidc-scopes"
                    value={oidcScopes}
                    onChange={(e) => setOidcScopes(e.target.value)}
                  />
                </div>
              </div>
            )}

            <div className="space-y-4 rounded-md border border-[var(--field-border)] p-4">
              <p className="text-xs font-semibold uppercase text-slate-600">
                Security, Provisioning &amp; Role Mapping
              </p>
              <div className="space-y-2 text-sm">
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={enforceSso}
                    onChange={(e) => setEnforceSso(e.target.checked)}
                    className="mt-1"
                  />
                  <span>
                    <strong>Enforce SSO-only for these domains</strong> — blocks email/password and
                    magic-link sign-in for users on the allowed domains.
                  </span>
                </label>
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={trustIdpMfa}
                    onChange={(e) => setTrustIdpMfa(e.target.checked)}
                    className="mt-1"
                  />
                  <span>
                    <strong>Trust IdP-enforced MFA</strong> — satisfies workspace MFA policy when
                    signing in through this IdP (e.g., Entra Conditional Access / AWS SSO MFA).
                  </span>
                </label>
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={jitProvisioning}
                    onChange={(e) => setJitProvisioning(e.target.checked)}
                    className="mt-1"
                  />
                  <span>
                    <strong>Allow Just-in-Time (JIT) provisioning</strong> — automatically creates
                    accounts on first verified SSO sign-in. When disabled, users must be invited first.
                  </span>
                </label>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="sso-default-role">Default JIT tenant role</Label>
                  <select
                    id="sso-default-role"
                    value={defaultRole}
                    onChange={(e) =>
                      setDefaultRole(e.target.value as 'none' | 'assessor_admin' | 'tenant_owner')
                    }
                    className="h-9 w-full rounded-md border border-[var(--field-border)] bg-[var(--panel-surface)] px-3 text-sm"
                  >
                    <option value="none">None (require group match or engagement invite)</option>
                    <option value="assessor_admin">Assessor Admin</option>
                    <option value="tenant_owner">Tenant Owner</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sso-group-claim">Group claim / SAML attribute name</Label>
                  <Input
                    id="sso-group-claim"
                    value={groupClaim}
                    onChange={(e) => setGroupClaim(e.target.value)}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="sso-group-mapping">
                  Group-to-role mapping (one per line: <code>group_id=role</code>)
                </Label>
                <textarea
                  id="sso-group-mapping"
                  rows={3}
                  value={groupRoleMappingText}
                  onChange={(e) => setGroupRoleMappingText(e.target.value)}
                  placeholder={'00000000-0000-0000-0000-000000000001=tenant_owner\nIRAP-Assessors=assessor_admin'}
                  className="w-full rounded-md border border-[var(--field-border)] bg-[var(--panel-surface)] p-2.5 font-mono text-xs"
                />
              </div>
            </div>

            {error && <p className="text-sm text-red-700">{error}</p>}
            {notice && <p className="text-sm text-emerald-800">{notice}</p>}

            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save SSO provider'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
