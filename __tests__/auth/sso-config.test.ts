import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildHardenedOidcConfig,
  buildHardenedSamlConfig,
  buildSamlServiceProviderUrls,
  computeDomainVerificationToken,
  dnsVerificationRecordForDomain,
  emailMatchesAllowedDomains,
  extractGroupsFromClaims,
  inspectSamlCertificate,
  isBreakGlassEmail,
  isGlobalSsoOnlyEnforced,
  loadEnvBootstrapSsoProvider,
  parseDomainList,
  parseGroupRoleMappingText,
  parseSamlIdpMetadataXml,
  resolveSsoTenantRole,
  validateProviderId,
} from '@/lib/auth/sso-config';

function generateSelfSignedCert(days = 365): string {
  return execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-keyout',
      '/dev/null',
      '-days',
      String(days),
      '-nodes',
      '-subj',
      '/CN=test-idp.example.gov.au',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
}

const VALID_CERT = generateSelfSignedCert(365);

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL_ENV);
});

describe('Enterprise SSO & SAML configuration security', () => {
  it('enforces exact domain fencing and blocks suffix spoofing', () => {
    expect(emailMatchesAllowedDomains('alice@agency.gov.au', ['agency.gov.au'])).toBe(true);
    expect(emailMatchesAllowedDomains('Alice@AGENCY.GOV.AU', ['agency.gov.au'])).toBe(true);
    expect(emailMatchesAllowedDomains('eve@evil-agency.gov.au', ['agency.gov.au'])).toBe(false);
    expect(emailMatchesAllowedDomains('eve@sub.agency.gov.au', ['agency.gov.au'])).toBe(false);
    expect(emailMatchesAllowedDomains('eve@agency.gov.au.evil.com', ['agency.gov.au'])).toBe(false);
    expect(emailMatchesAllowedDomains('not-an-email', ['agency.gov.au'])).toBe(false);
    expect(parseDomainList('Agency.Gov.AU, @sub.agency.gov.au; agency.gov.au')).toEqual([
      'agency.gov.au',
      'sub.agency.gov.au',
    ]);
  });

  it('validates provider IDs strictly', () => {
    expect(validateProviderId('entra-id')).toBe(true);
    expect(validateProviderId('aws_iam.sso-1')).toBe(true);
    expect(validateProviderId('../evil')).toBe(false);
    expect(validateProviderId('UPPERCASE')).toBe(false);
    expect(validateProviderId('ab')).toBe(false);
  });

  it('inspects X.509 signing certificates and detects expiry', () => {
    const info = inspectSamlCertificate(VALID_CERT);
    expect(info.isExpired).toBe(false);
    expect(info.daysUntilExpiry).toBeGreaterThan(300);
    expect(info.fingerprint256).toMatch(/^[A-F0-9:]+$/i);

    const futureDate = new Date(Date.now() + 400 * 24 * 60 * 60 * 1000);
    const expiredCheck = inspectSamlCertificate(VALID_CERT, futureDate);
    expect(expiredCheck.isExpired).toBe(true);

    expect(() => inspectSamlCertificate('not-a-cert')).toThrow(/valid PEM/i);
  });

  it('parses Entra ID / AWS IAM Identity Center SAML metadata XML and blocks XXE', () => {
    const base64Body = VALID_CERT.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    const xml = `
      <md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://sts.windows.net/tenant-123/">
        <md:IDPSSODescriptor>
          <md:KeyDescriptor use="signing">
            <ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">
              <ds:X509Data>
                <ds:X509Certificate>${base64Body}</ds:X509Certificate>
              </ds:X509Data>
            </ds:KeyInfo>
          </md:KeyDescriptor>
          <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://login.microsoftonline.com/tenant-123/saml2" />
        </md:IDPSSODescriptor>
      </md:EntityDescriptor>
    `;

    const parsed = parseSamlIdpMetadataXml(xml);
    expect(parsed.entityId).toBe('https://sts.windows.net/tenant-123/');
    expect(parsed.ssoUrl).toBe('https://login.microsoftonline.com/tenant-123/saml2');
    expect(parsed.certificates).toHaveLength(1);

    expect(() =>
      parseSamlIdpMetadataXml('<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><EntityDescriptor/>'),
    ).toThrow(/DOCTYPE|ENTITY/i);
  });

  it('builds hardened SAML 2.0 configs with signed assertions and SHA-256 algorithms', () => {
    const built = buildHardenedSamlConfig({
      baseUrl: 'https://irap.customer.gov.au',
      providerId: 'entra-id',
      idpEntityId: 'https://sts.windows.net/tenant-123/',
      entryPoint: 'https://login.microsoftonline.com/tenant-123/saml2',
      cert: VALID_CERT,
    });

    expect(built.issuer).toBe('https://sts.windows.net/tenant-123/');
    expect(built.samlConfig.wantAssertionsSigned).toBe(true);
    expect(built.samlConfig.signatureAlgorithm).toContain('rsa-sha256');
    expect(built.samlConfig.digestAlgorithm).toContain('sha256');
    expect(built.certExpiresAt).toBeInstanceOf(Date);

    const urls = buildSamlServiceProviderUrls('https://irap.customer.gov.au/', 'entra-id');
    expect(urls.acsUrl).toBe('https://irap.customer.gov.au/api/auth/sso/saml2/sp/acs/entra-id');
    expect(urls.sloUrl).toBe('https://irap.customer.gov.au/api/auth/sso/saml2/sp/slo/entra-id');
    expect(urls.oidcCallbackUrl).toBe('https://irap.customer.gov.au/api/auth/sso/callback/entra-id');
  });

  it('builds hardened OIDC configs with PKCE enabled and HTTPS-only issuer', () => {
    const built = buildHardenedOidcConfig({
      issuer: 'https://login.microsoftonline.com/tenant-123/v2.0/',
      clientId: 'app-client-id',
      clientSecret: 'super-secret-value',
    });

    expect(built.issuer).toBe('https://login.microsoftonline.com/tenant-123/v2.0');
    expect(built.oidcConfig.pkce).toBe(true);
    expect(built.oidcConfig.allowIdpInitiated).toBe(false);
    expect(built.oidcConfig.discoveryEndpoint).toBe(
      'https://login.microsoftonline.com/tenant-123/v2.0/.well-known/openid-configuration',
    );

    expect(() =>
      buildHardenedOidcConfig({
        issuer: 'http://insecure-idp.example.com',
        clientId: 'client',
      }),
    ).toThrow(/HTTPS/i);
  });

  it('extracts Entra ID & AWS group claims and resolves least-privilege tenant roles', () => {
    const groups = extractGroupsFromClaims({
      'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups': [
        'group-assessor-1',
        'group-owner-1',
      ],
    });
    expect(groups).toEqual(['group-assessor-1', 'group-owner-1']);

    const mapping = parseGroupRoleMappingText(
      'group-owner-1=tenant_owner\ngroup-assessor-1=assessor_admin\n# comment\ninvalid=superadmin',
    );
    expect(mapping).toEqual({
      'group-owner-1': 'tenant_owner',
      'group-assessor-1': 'assessor_admin',
    });

    expect(
      resolveSsoTenantRole({
        groups: ['group-assessor-1', 'group-owner-1'],
        groupRoleMapping: mapping,
        defaultRole: 'none',
      }),
    ).toBe('tenant_owner');

    expect(
      resolveSsoTenantRole({
        groups: ['unrelated-group'],
        groupRoleMapping: mapping,
        defaultRole: 'none',
      }),
    ).toBeNull();
  });

  it('supports SSO-only enforcement, break-glass emails, and env-bootstrapped SAML providers', () => {
    process.env.SSO_ENFORCE_ONLY = 'true';
    process.env.SSO_BREAK_GLASS_EMAILS = 'BreakGlass@Firm.com.au, admin@firm.com.au';
    expect(isGlobalSsoOnlyEnforced()).toBe(true);
    expect(isBreakGlassEmail('breakglass@firm.com.au')).toBe(true);
    expect(isBreakGlassEmail('user@firm.com.au')).toBe(false);

    process.env.BETTER_AUTH_URL = 'https://irap.customer.gov.au';
    process.env.SSO_BOOTSTRAP_ENABLED = 'true';
    process.env.SSO_BOOTSTRAP_PROVIDER_ID = 'entra-id';
    process.env.SSO_BOOTSTRAP_PROTOCOL = 'saml';
    process.env.SSO_BOOTSTRAP_DISPLAY_NAME = 'Microsoft Entra ID';
    process.env.SSO_BOOTSTRAP_DOMAINS = 'customer.gov.au';
    process.env.SSO_BOOTSTRAP_SAML_ENTITY_ID = 'https://sts.windows.net/abc/';
    process.env.SSO_BOOTSTRAP_SAML_ENTRY_POINT = 'https://login.microsoftonline.com/abc/saml2';
    process.env.SSO_BOOTSTRAP_SAML_CERT_BASE64 = Buffer.from(VALID_CERT, 'utf8').toString('base64');
    process.env.SSO_BOOTSTRAP_JIT_PROVISIONING = 'true';
    process.env.SSO_BOOTSTRAP_GROUP_ROLE_MAPPING = '{"grp-1":"tenant_owner"}';

    const loaded = loadEnvBootstrapSsoProvider();
    expect(loaded).not.toBeNull();
    expect(loaded?.providerId).toBe('entra-id');
    expect(loaded?.protocol).toBe('saml');
    expect(loaded?.allowedDomains).toEqual(['customer.gov.au']);
    expect(loaded?.groupRoleMapping).toEqual({ 'grp-1': 'tenant_owner' });
    expect(loaded?.samlConfig?.wantAssertionsSigned).toBe(true);
  });

  it('derives deterministic tenant-scoped DNS TXT domain verification tokens', () => {
    const t1 = dnsVerificationRecordForDomain('tenant-a', 'Agency.Gov.AU', 'test-secret-key-32-chars-minimum!!');
    const t2 = dnsVerificationRecordForDomain('tenant-b', 'agency.gov.au', 'test-secret-key-32-chars-minimum!!');
    expect(t1.host).toBe('_oakattest-sso.agency.gov.au');
    expect(t1.value).toMatch(/^oakattest-domain-verify=[a-f0-9]{32}$/);
    expect(t1.value).not.toBe(t2.value);
    expect(
      computeDomainVerificationToken('tenant-a', 'agency.gov.au', 'test-secret-key-32-chars-minimum!!'),
    ).toBe(t1.value);
  });
});
