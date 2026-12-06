import crypto from 'node:crypto';
import type { OIDCConfig, SAMLConfig } from '@better-auth/sso';
export { SSO_PRESETS } from './sso-presets';

const XMLDSIG_RSA_SHA256 = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256';
const XMLENC_SHA256 = 'http://www.w3.org/2001/04/xmlenc#sha256';

export type SsoProtocol = 'saml' | 'oidc';
export type SsoDefaultRole = 'none' | 'assessor_admin' | 'tenant_owner';
export type SsoGroupRoleMapping = Record<string, 'tenant_owner' | 'assessor_admin'>;

export type SamlCertificateInfo = {
  subject: string;
  issuer: string;
  validFrom: Date;
  validTo: Date;
  fingerprint256: string;
  daysUntilExpiry: number;
  isExpired: boolean;
  isExpiringSoon: boolean;
};

export type ParsedIdpMetadata = {
  entityId: string | null;
  ssoUrl: string | null;
  certificates: string[];
};

export type EnvSsoBootstrapProvider = {
  providerId: string;
  displayName: string;
  protocol: SsoProtocol;
  domain: string;
  allowedDomains: string[];
  tenantSlug?: string;
  enforceSso: boolean;
  jitProvisioning: boolean;
  defaultRole: SsoDefaultRole;
  groupClaim: string;
  groupRoleMapping: SsoGroupRoleMapping;
  trustIdpMfa: boolean;
  samlConfig?: SAMLConfig;
  oidcConfig?: OIDCConfig;
};

const DOMAIN_REGEX = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const PROVIDER_ID_REGEX = /^[a-z0-9][a-z0-9._-]{1,62}[a-z0-9]$/;

export function isAirGappedMode(): boolean {
  return (
    process.env.AIR_GAPPED === 'true' ||
    process.env.OUTBOUND_NETWORK_DISABLED === 'true'
  );
}

export function isGlobalSsoOnlyEnforced(): boolean {
  return process.env.SSO_ENFORCE_ONLY === 'true';
}

export function getBreakGlassEmails(): string[] {
  const raw = process.env.SSO_BREAK_GLASS_EMAILS ?? '';
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.includes('@'));
}

export function isBreakGlassEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  return getBreakGlassEmails().includes(normalized);
}

export function normalizeDomain(input: string): string {
  return input.trim().toLowerCase().replace(/^@+/, '').replace(/\.$/, '');
}

export function isValidDomain(input: string): boolean {
  return DOMAIN_REGEX.test(normalizeDomain(input));
}

export function parseDomainList(input: string | readonly string[]): string[] {
  const raw = typeof input === 'string' ? input.split(/[\s,;]+/) : input;
  const unique = new Set<string>();
  for (const item of raw) {
    const normalized = normalizeDomain(item);
    if (normalized) unique.add(normalized);
  }
  return Array.from(unique);
}

export function validateProviderId(providerId: string): boolean {
  return PROVIDER_ID_REGEX.test(providerId);
}

export function extractEmailDomain(email: string | null | undefined): string | null {
  if (!email) return null;
  const trimmed = email.trim().toLowerCase();
  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === trimmed.length - 1) return null;
  const domain = trimmed.slice(atIndex + 1);
  return DOMAIN_REGEX.test(domain) ? domain : null;
}

/**
 * Strictly checks whether an email's domain is explicitly in the provider's
 * allowed domain list. Exact domain equality only — never suffix/substring.
 */
export function emailMatchesAllowedDomains(
  email: string | null | undefined,
  allowedDomains: readonly string[],
): boolean {
  const domain = extractEmailDomain(email);
  if (!domain || allowedDomains.length === 0) return false;
  const normalized = new Set(allowedDomains.map(normalizeDomain).filter(Boolean));
  return normalized.has(domain);
}

export function normalizePemCertificate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('X.509 signing certificate is required.');
  const stripped = trimmed
    .replace(/-----BEGIN CERTIFICATE-----/g, '')
    .replace(/-----END CERTIFICATE-----/g, '')
    .replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(stripped) || stripped.length < 100) {
    throw new Error('Certificate must be a valid PEM or Base64-encoded X.509 certificate.');
  }
  const wrapped = stripped.match(/.{1,64}/g)?.join('\n') ?? stripped;
  return `-----BEGIN CERTIFICATE-----\n${wrapped}\n-----END CERTIFICATE-----`;
}

export function inspectSamlCertificate(
  pemOrBase64: string,
  now: Date = new Date(),
): SamlCertificateInfo {
  const pem = normalizePemCertificate(pemOrBase64);
  let cert: crypto.X509Certificate;
  try {
    cert = new crypto.X509Certificate(pem);
  } catch {
    throw new Error('Unable to parse X.509 signing certificate.');
  }
  const validFrom = new Date(cert.validFrom);
  const validTo = new Date(cert.validTo);
  const msRemaining = validTo.getTime() - now.getTime();
  const daysUntilExpiry = Math.floor(msRemaining / (24 * 60 * 60 * 1000));
  return {
    subject: cert.subject,
    issuer: cert.issuer,
    validFrom,
    validTo,
    fingerprint256: cert.fingerprint256,
    daysUntilExpiry,
    isExpired: validTo.getTime() <= now.getTime(),
    isExpiringSoon: msRemaining > 0 && daysUntilExpiry <= 30,
  };
}

/**
 * Extracts EntityID, HTTP-Redirect/POST SingleSignOnService URL, and X.509
 * signing certificates from standard SAML 2.0 IdP metadata XML (Microsoft Entra
 * ID Federation Metadata, AWS IAM Identity Center, Okta, Ping, ADFS).
 */
export function parseSamlIdpMetadataXml(xml: string): ParsedIdpMetadata {
  const trimmed = xml.trim();
  if (!trimmed) return { entityId: null, ssoUrl: null, certificates: [] };
  // Block XML external entity declarations before any XML parsing.
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(trimmed)) {
    throw new Error('SAML metadata XML must not contain DOCTYPE or ENTITY declarations.');
  }

  const entityIdMatch = /EntityDescriptor[^>]*\bentityID\s*=\s*["']([^"']+)["']/i.exec(trimmed);
  const entityId = entityIdMatch?.[1]?.trim() ?? null;

  const ssoRedirectMatch =
    /SingleSignOnService[^>]*Binding\s*=\s*["'][^"']*HTTP-Redirect["'][^>]*Location\s*=\s*["']([^"']+)["']/i.exec(
      trimmed,
    ) ??
    /SingleSignOnService[^>]*Location\s*=\s*["']([^"']+)["'][^>]*Binding\s*=\s*["'][^"']*HTTP-Redirect["']/i.exec(
      trimmed,
    );
  const ssoAnyMatch =
    ssoRedirectMatch ??
    /SingleSignOnService[^>]*\bLocation\s*=\s*["']([^"']+)["']/i.exec(trimmed);
  const ssoUrl = ssoAnyMatch?.[1]?.trim() ?? null;

  const certificates: string[] = [];
  const certRegex = /<(?:[a-z0-9_-]+:)?X509Certificate\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?X509Certificate>/gi;
  let match: RegExpExecArray | null;
  while ((match = certRegex.exec(trimmed)) !== null) {
    const raw = match[1]?.trim();
    if (raw) {
      try {
        certificates.push(normalizePemCertificate(raw));
      } catch {
        // Skip malformed cert blocks inside non-signing descriptors.
      }
    }
  }

  return { entityId, ssoUrl, certificates };
}

export function assertSafeHttpsUrl(
  rawUrl: string,
  label: string,
  opts?: { allowHttpLocalhost?: boolean },
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`${label} must be a valid URL.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not contain embedded credentials.`);
  }
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:') {
    if (!(opts?.allowHttpLocalhost && parsed.protocol === 'http:' && isLocal)) {
      throw new Error(`${label} must use HTTPS.`);
    }
  }
  return parsed.toString();
}

export function buildSamlServiceProviderUrls(baseUrl: string, providerId: string) {
  const origin = baseUrl.replace(/\/+$/, '');
  const encodedId = encodeURIComponent(providerId);
  return {
    entityId: `${origin}/api/auth/sso/saml2/sp/metadata?providerId=${encodedId}`,
    acsUrl: `${origin}/api/auth/sso/saml2/sp/acs/${encodedId}`,
    sloUrl: `${origin}/api/auth/sso/saml2/sp/slo/${encodedId}`,
    metadataUrl: `${origin}/api/auth/sso/saml2/sp/metadata?providerId=${encodedId}`,
    oidcCallbackUrl: `${origin}/api/auth/sso/callback/${encodedId}`,
  };
}

export function buildHardenedSamlConfig(input: {
  baseUrl: string;
  providerId: string;
  idpEntityId?: string;
  entryPoint?: string;
  cert?: string;
  idpMetadataXml?: string;
  spEntityId?: string;
  groupClaim?: string;
  allowExpiredCert?: boolean;
}): { samlConfig: SAMLConfig; issuer: string; certExpiresAt: Date | null } {
  const urls = buildSamlServiceProviderUrls(input.baseUrl, input.providerId);
  const spEntityId = input.spEntityId?.trim() || urls.entityId;
  const groupClaim = input.groupClaim?.trim() || 'groups';

  let parsedMetadata: ParsedIdpMetadata | null = null;
  if (input.idpMetadataXml?.trim()) {
    parsedMetadata = parseSamlIdpMetadataXml(input.idpMetadataXml);
  }

  const resolvedIdpEntityId = input.idpEntityId?.trim() || parsedMetadata?.entityId || '';
  if (!resolvedIdpEntityId) {
    throw new Error('IdP Entity ID is required (either explicitly or inside IdP Metadata XML).');
  }

  const resolvedEntryPoint = input.entryPoint?.trim() || parsedMetadata?.ssoUrl || '';
  if (!resolvedEntryPoint) {
    throw new Error('IdP Single Sign-On URL is required (either explicitly or inside IdP Metadata XML).');
  }
  assertSafeHttpsUrl(resolvedEntryPoint, 'IdP Single Sign-On URL', {
    allowHttpLocalhost: process.env.NODE_ENV !== 'production',
  });

  const certsToCheck: string[] = [];
  if (input.cert?.trim()) {
    certsToCheck.push(normalizePemCertificate(input.cert));
  } else if (parsedMetadata?.certificates.length) {
    certsToCheck.push(...parsedMetadata.certificates);
  }
  if (certsToCheck.length === 0) {
    throw new Error('At least one IdP X.509 signing certificate is required.');
  }

  let earliestValidTo: Date | null = null;
  for (const pem of certsToCheck) {
    const info = inspectSamlCertificate(pem);
    if (info.isExpired && !input.allowExpiredCert) {
      throw new Error(
        `IdP signing certificate expired on ${info.validTo.toISOString().slice(0, 10)}. Upload a current certificate.`,
      );
    }
    if (!earliestValidTo || info.validTo.getTime() < earliestValidTo.getTime()) {
      earliestValidTo = info.validTo;
    }
  }

  const idpMetadata = input.idpMetadataXml?.trim()
    ? {
        metadata: input.idpMetadataXml.trim(),
        entityID: resolvedIdpEntityId,
      }
    : {
        entityID: resolvedIdpEntityId,
        cert: certsToCheck.length === 1 ? certsToCheck[0] : certsToCheck,
      };

  const samlConfig: SAMLConfig = {
    issuer: spEntityId,
    entryPoint: resolvedEntryPoint,
    cert: certsToCheck.length === 1 ? certsToCheck[0] : certsToCheck,
    audience: spEntityId,
    callbackUrl: '/dashboard',
    wantAssertionsSigned: true,
    authnRequestsSigned: false,
    signatureAlgorithm: XMLDSIG_RSA_SHA256,
    digestAlgorithm: XMLENC_SHA256,
    idpMetadata,
    mapping: {
      email: 'email',
      name: 'name',
      firstName: 'firstName',
      lastName: 'lastName',
      extraFields: {
        groups: groupClaim,
      },
    },
  };

  return {
    samlConfig,
    issuer: resolvedIdpEntityId,
    certExpiresAt: earliestValidTo,
  };
}

export function buildHardenedOidcConfig(input: {
  issuer: string;
  discoveryEndpoint?: string;
  clientId: string;
  clientSecret?: string;
  scopes?: string[];
  groupClaim?: string;
}): { oidcConfig: OIDCConfig; issuer: string } {
  const allowLocal = process.env.NODE_ENV !== 'production';
  const issuer = assertSafeHttpsUrl(input.issuer, 'OIDC Issuer URL', {
    allowHttpLocalhost: allowLocal,
  }).replace(/\/+$/, '');
  const discoveryEndpoint = assertSafeHttpsUrl(
    input.discoveryEndpoint?.trim() || `${issuer}/.well-known/openid-configuration`,
    'OIDC Discovery Endpoint',
    { allowHttpLocalhost: allowLocal },
  );
  const clientId = input.clientId.trim();
  if (!clientId) throw new Error('OIDC Client ID is required.');

  const groupClaim = input.groupClaim?.trim() || 'groups';
  const scopes = input.scopes?.length
    ? Array.from(new Set(['openid', 'email', 'profile', ...input.scopes]))
    : ['openid', 'email', 'profile'];

  const oidcConfig: OIDCConfig = {
    issuer,
    discoveryEndpoint,
    clientId,
    clientSecret: input.clientSecret?.trim() || undefined,
    pkce: true,
    scopes,
    overrideUserInfo: false,
    allowIdpInitiated: false,
    mapping: {
      email: 'email',
      emailVerified: 'email_verified',
      name: 'name',
      extraFields: {
        groups: groupClaim,
      },
    },
  };

  return { oidcConfig, issuer };
}

/**
 * Extracts group/role claims from either OIDC ID token / UserInfo claims or
 * SAML 2.0 assertion attributes (including Microsoft Entra ID schema URIs).
 */
export function extractGroupsFromClaims(
  claims: Record<string, unknown> | undefined | null,
  preferredClaim = 'groups',
): string[] {
  if (!claims) return [];
  const candidateKeys = [
    preferredClaim,
    'groups',
    'roles',
    'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups',
    'http://schemas.microsoft.com/ws/2008/06/identity/claims/role',
    'http://schemas.xmlsoap.org/claims/Group',
  ];

  const found = new Set<string>();
  for (const key of candidateKeys) {
    const value = claims[key];
    if (typeof value === 'string') {
      for (const part of value.split(',')) {
        const trimmed = part.trim();
        if (trimmed) found.add(trimmed);
      }
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string' && item.trim()) found.add(item.trim());
      }
    }
  }
  return Array.from(found);
}

/**
 * Resolves the effective OakAttest tenant role from IdP group claims and
 * configured group-to-role mapping. Returns `null` when no role is granted
 * (fail-closed least privilege).
 */
export function resolveSsoTenantRole(input: {
  groups: readonly string[];
  groupRoleMapping?: SsoGroupRoleMapping | null;
  defaultRole?: SsoDefaultRole | null;
}): 'tenant_owner' | 'assessor_admin' | null {
  const mapping = input.groupRoleMapping ?? {};
  const normalizedMap = new Map<string, 'tenant_owner' | 'assessor_admin'>();
  for (const [groupKey, role] of Object.entries(mapping)) {
    const trimmed = groupKey.trim().toLowerCase();
    if (trimmed && (role === 'tenant_owner' || role === 'assessor_admin')) {
      normalizedMap.set(trimmed, role);
    }
  }

  let resolved: 'tenant_owner' | 'assessor_admin' | null = null;
  for (const group of input.groups) {
    const mapped = normalizedMap.get(group.trim().toLowerCase());
    if (mapped === 'tenant_owner') return 'tenant_owner';
    if (mapped === 'assessor_admin') resolved = 'assessor_admin';
  }
  if (resolved) return resolved;
  if (input.defaultRole === 'tenant_owner' || input.defaultRole === 'assessor_admin') {
    return input.defaultRole;
  }
  return null;
}

export function parseGroupRoleMappingText(raw: string): SsoGroupRoleMapping {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const result: SsoGroupRoleMapping = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (value === 'tenant_owner' || value === 'assessor_admin') {
        if (key.trim()) result[key.trim()] = value;
      }
    }
    return result;
  }
  const result: SsoGroupRoleMapping = {};
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith('#')) continue;
    const eqIndex = clean.indexOf('=');
    if (eqIndex <= 0) continue;
    const groupId = clean.slice(0, eqIndex).trim();
    const role = clean.slice(eqIndex + 1).trim();
    if (groupId && (role === 'tenant_owner' || role === 'assessor_admin')) {
      result[groupId] = role;
    }
  }
  return result;
}

export function daysUntilCertificateExpiry(
  certExpiresAt: Date | null | undefined,
  now: Date = new Date(),
): number | null {
  if (!certExpiresAt) return null;
  return Math.floor((certExpiresAt.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));
}

export function maskSecretValue(value: string | undefined | null): string | null {
  if (!value) return null;
  if (value.length <= 6) return '••••••';
  return `••••••${value.slice(-4)}`;
}

/**
 * Computes a deterministic, unforgeable per-tenant domain verification token
 * used for DNS TXT ownership proof (`_oakattest-sso.<domain>`).
 */
export function computeDomainVerificationToken(
  tenantId: string,
  domain: string,
  secret: string = process.env.BETTER_AUTH_SECRET || 'dev-insecure-please-set-BETTER_AUTH_SECRET',
): string {
  const normalized = normalizeDomain(domain);
  const digest = crypto
    .createHmac('sha256', secret)
    .update(`oakattest-sso-domain-verify:${tenantId}:${normalized}`)
    .digest('hex')
    .slice(0, 32);
  return `oakattest-domain-verify=${digest}`;
}

export function dnsVerificationRecordForDomain(
  tenantId: string,
  domain: string,
  secret?: string,
): { host: string; value: string } {
  const normalized = normalizeDomain(domain);
  return {
    host: `_oakattest-sso.${normalized}`,
    value: computeDomainVerificationToken(tenantId, normalized, secret),
  };
}

/**
 * Canonicalises a provider's primary + allowed domains into a deterministic
 * snapshot so verification can detect concurrent domain changes before
 * committing `domainVerified = true`.
 */
export function canonicalizeDomainSnapshot(
  primaryDomain: string,
  allowedDomains?: readonly string[] | null,
): { domain: string; allowedDomains: string[] } {
  const domain = normalizeDomain(primaryDomain);
  const rawList =
    Array.isArray(allowedDomains) && allowedDomains.length > 0
      ? allowedDomains
      : [primaryDomain];
  const normalized = Array.from(
    new Set(rawList.map(normalizeDomain).filter(Boolean)),
  ).sort();
  return { domain, allowedDomains: normalized };
}

export function domainSnapshotsEqual(
  a: { domain: string; allowedDomains?: readonly string[] | null },
  b: { domain: string; allowedDomains?: readonly string[] | null },
): boolean {
  const ca = canonicalizeDomainSnapshot(a.domain, a.allowedDomains);
  const cb = canonicalizeDomainSnapshot(b.domain, b.allowedDomains);
  if (ca.domain !== cb.domain) return false;
  if (ca.allowedDomains.length !== cb.allowedDomains.length) return false;
  return ca.allowedDomains.every((domain, idx) => domain === cb.allowedDomains[idx]);
}

/**
 * Loads an optional environment-bootstrapped enterprise SSO provider so
 * Terraform / Bicep / ECS / Azure Container Apps deployments can launch
 * pre-integrated with Microsoft Entra ID or AWS IAM Identity Center with
 * zero manual click-ops.
 */
export function loadEnvBootstrapSsoProvider(): EnvSsoBootstrapProvider | null {
  if (process.env.SSO_BOOTSTRAP_ENABLED !== 'true') return null;

  const baseUrl = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000';
  const providerId = (process.env.SSO_BOOTSTRAP_PROVIDER_ID ?? 'enterprise-sso').trim().toLowerCase();
  if (!validateProviderId(providerId)) {
    throw new Error(`Invalid SSO_BOOTSTRAP_PROVIDER_ID: ${providerId}`);
  }

  const domains = parseDomainList(process.env.SSO_BOOTSTRAP_DOMAINS ?? '');
  if (domains.length === 0 || !domains.every(isValidDomain)) {
    throw new Error('SSO_BOOTSTRAP_DOMAINS must contain at least one valid domain when SSO_BOOTSTRAP_ENABLED=true.');
  }

  const protocol: SsoProtocol =
    process.env.SSO_BOOTSTRAP_PROTOCOL?.toLowerCase() === 'oidc' ? 'oidc' : 'saml';
  const displayName =
    process.env.SSO_BOOTSTRAP_DISPLAY_NAME?.trim() ||
    (protocol === 'saml' ? 'Enterprise SAML SSO' : 'Enterprise OIDC SSO');

  const rawDefaultRole = process.env.SSO_BOOTSTRAP_DEFAULT_ROLE?.trim();
  const defaultRole: SsoDefaultRole =
    rawDefaultRole === 'tenant_owner' || rawDefaultRole === 'assessor_admin'
      ? rawDefaultRole
      : 'none';

  const groupClaim = process.env.SSO_BOOTSTRAP_GROUP_CLAIM?.trim() || 'groups';
  const groupRoleMapping = process.env.SSO_BOOTSTRAP_GROUP_ROLE_MAPPING
    ? parseGroupRoleMappingText(process.env.SSO_BOOTSTRAP_GROUP_ROLE_MAPPING)
    : {};

  const base: Omit<EnvSsoBootstrapProvider, 'samlConfig' | 'oidcConfig'> = {
    providerId,
    displayName,
    protocol,
    domain: domains[0],
    allowedDomains: domains,
    tenantSlug: process.env.SSO_BOOTSTRAP_TENANT_SLUG?.trim() || undefined,
    enforceSso:
      process.env.SSO_BOOTSTRAP_ENFORCE_SSO === 'true' || isGlobalSsoOnlyEnforced(),
    jitProvisioning: process.env.SSO_BOOTSTRAP_JIT_PROVISIONING === 'true',
    defaultRole,
    groupClaim,
    groupRoleMapping,
    trustIdpMfa: process.env.SSO_BOOTSTRAP_TRUST_IDP_MFA === 'true',
  };

  if (protocol === 'saml') {
    const metadataXml = process.env.SSO_BOOTSTRAP_SAML_METADATA_XML_BASE64
      ? Buffer.from(process.env.SSO_BOOTSTRAP_SAML_METADATA_XML_BASE64, 'base64').toString('utf8')
      : process.env.SSO_BOOTSTRAP_SAML_METADATA_XML;
    const cert = process.env.SSO_BOOTSTRAP_SAML_CERT_BASE64
      ? Buffer.from(process.env.SSO_BOOTSTRAP_SAML_CERT_BASE64, 'base64').toString('utf8')
      : process.env.SSO_BOOTSTRAP_SAML_CERT;

    const { samlConfig } = buildHardenedSamlConfig({
      baseUrl,
      providerId,
      idpEntityId: process.env.SSO_BOOTSTRAP_SAML_ENTITY_ID,
      entryPoint: process.env.SSO_BOOTSTRAP_SAML_ENTRY_POINT,
      cert,
      idpMetadataXml: metadataXml,
      spEntityId: process.env.SSO_BOOTSTRAP_SAML_SP_ENTITY_ID,
      groupClaim,
    });
    return { ...base, samlConfig };
  }

  const { oidcConfig } = buildHardenedOidcConfig({
    issuer: process.env.SSO_BOOTSTRAP_OIDC_ISSUER ?? '',
    discoveryEndpoint: process.env.SSO_BOOTSTRAP_OIDC_DISCOVERY_URL,
    clientId: process.env.SSO_BOOTSTRAP_OIDC_CLIENT_ID ?? '',
    clientSecret: process.env.SSO_BOOTSTRAP_OIDC_CLIENT_SECRET,
    groupClaim,
  });
  return { ...base, oidcConfig };
}
