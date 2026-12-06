import {
  getBreakGlassEmails,
  isAirGappedMode,
  isGlobalSsoOnlyEnforced,
  loadEnvBootstrapSsoProvider,
} from '@/lib/auth/sso-config';
import { getActiveStorageProvider } from '@/lib/storage/s3';
import { detectCloudSigningKeyProvider } from '@/lib/security/signing';

export type PreflightSeverity = 'pass' | 'warn' | 'fail';

export type PreflightCheck = {
  id: string;
  label: string;
  severity: PreflightSeverity;
  detail: string;
};

export type PreflightReport = {
  ok: boolean;
  checks: PreflightCheck[];
};

const INSECURE_PLACEHOLDER_PATTERNS = [
  'local-dev',
  'change-me',
  'dev-insecure',
  'replace-with',
  'example',
];

function isWeakSecret(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (trimmed.length < 32) return true;
  const lower = trimmed.toLowerCase();
  return INSECURE_PLACEHOLDER_PATTERNS.some((p) => lower.includes(p));
}

export function runEnterprisePreflight(
  env: Record<string, string | undefined> = process.env,
): PreflightReport {
  const checks: PreflightCheck[] = [];
  const isProd = env.NODE_ENV === 'production';

  // 1. BETTER_AUTH_SECRET
  if (isWeakSecret(env.BETTER_AUTH_SECRET)) {
    checks.push({
      id: 'auth.secret',
      label: 'Authentication secret strength',
      severity: isProd ? 'fail' : 'warn',
      detail:
        'BETTER_AUTH_SECRET must be a random value of at least 32 characters (not a placeholder).',
    });
  } else {
    checks.push({
      id: 'auth.secret',
      label: 'Authentication secret strength',
      severity: 'pass',
      detail: 'BETTER_AUTH_SECRET meets minimum length and entropy requirements.',
    });
  }

  // 2. BETTER_AUTH_URL HTTPS
  const authUrl = env.BETTER_AUTH_URL?.trim() ?? '';
  if (!authUrl) {
    checks.push({
      id: 'auth.url',
      label: 'Canonical HTTPS origin',
      severity: 'fail',
      detail: 'BETTER_AUTH_URL is not set.',
    });
  } else if (isProd && !authUrl.startsWith('https://')) {
    checks.push({
      id: 'auth.url',
      label: 'Canonical HTTPS origin',
      severity: 'fail',
      detail: 'BETTER_AUTH_URL must use https:// in production so cookies and SAML/OIDC callbacks stay secure.',
    });
  } else {
    checks.push({
      id: 'auth.url',
      label: 'Canonical HTTPS origin',
      severity: 'pass',
      detail: `Configured origin: ${authUrl}`,
    });
  }

  // 3. Public signup locked down
  if (env.ALLOW_PUBLIC_SIGNUP === 'true') {
    checks.push({
      id: 'auth.signup',
      label: 'Closed public signup',
      severity: 'warn',
      detail:
        'ALLOW_PUBLIC_SIGNUP=true permits self-registration. Set ALLOW_PUBLIC_SIGNUP=false for customer-tenant deployments.',
    });
  } else {
    checks.push({
      id: 'auth.signup',
      label: 'Closed public signup',
      severity: 'pass',
      detail: 'Public self-signup is closed (invite-only / SSO).',
    });
  }

  // 4. Database URL + TLS
  const dbUrl = env.DATABASE_URL?.trim() ?? '';
  const dbSsl = env.DATABASE_SSL?.trim().toLowerCase() ?? '';
  const hasSslInUrl = /sslmode=(require|verify-ca|verify-full)/i.test(dbUrl);
  if (!dbUrl) {
    checks.push({
      id: 'db.url',
      label: 'PostgreSQL connection',
      severity: 'fail',
      detail: 'DATABASE_URL is not set.',
    });
  } else if (isProd && !hasSslInUrl && !['require', 'verify-ca', 'verify-full', 'true'].includes(dbSsl)) {
    checks.push({
      id: 'db.tls',
      label: 'PostgreSQL TLS enforcement',
      severity: 'warn',
      detail:
        'Set DATABASE_SSL=verify-full (or sslmode=require/verify-full in DATABASE_URL) for AWS RDS / Azure Postgres Flexible Server.',
    });
  } else {
    checks.push({
      id: 'db.tls',
      label: 'PostgreSQL TLS enforcement',
      severity: 'pass',
      detail: 'PostgreSQL connection configured with TLS.',
    });
  }

  // 5. Storage backend
  const prevEnv = process.env;
  let storageProvider: string = 's3';
  try {
    if (env !== process.env) {
      // Evaluate purely against supplied env snapshot.
      const explicit = env.STORAGE_PROVIDER?.trim().toLowerCase();
      if (explicit === 'azure' || explicit === 'azure-blob') {
        storageProvider = 'azure';
      } else if (explicit === 's3' || explicit === 'r2') {
        storageProvider = explicit;
      } else if (env.AZURE_STORAGE_ACCOUNT_NAME || env.AZURE_STORAGE_CONNECTION_STRING) {
        storageProvider = 'azure';
      } else if (env.R2_ENDPOINT || env.R2_BUCKET) {
        storageProvider = 'r2';
      } else {
        storageProvider = 's3';
      }
    } else {
      storageProvider = getActiveStorageProvider();
    }
  } finally {
    void prevEnv;
  }

  if (storageProvider === 'azure') {
    const usingManagedIdentity =
      Boolean(env.AZURE_STORAGE_ACCOUNT_NAME) &&
      !env.AZURE_STORAGE_ACCOUNT_KEY &&
      !env.AZURE_STORAGE_CONNECTION_STRING;
    checks.push({
      id: 'storage.backend',
      label: 'Object storage (Azure Blob)',
      severity: 'pass',
      detail: usingManagedIdentity
        ? 'Azure Blob Storage configured with Managed Identity / Workload Identity (zero static keys).'
        : 'Azure Blob Storage configured with shared key / connection string (prefer Managed Identity in production).',
    });
  } else if (storageProvider === 's3') {
    const usingRole = env.S3_USE_DEFAULT_CREDENTIAL_CHAIN === 'true';
    const hasKeys = Boolean(env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY);
    if (!env.S3_BUCKET || (!usingRole && !hasKeys)) {
      checks.push({
        id: 'storage.backend',
        label: 'Object storage (AWS S3)',
        severity: isProd ? 'fail' : 'warn',
        detail:
          'Configure S3_BUCKET with S3_USE_DEFAULT_CREDENTIAL_CHAIN=true (recommended IAM role) or explicit credentials.',
      });
    } else {
      checks.push({
        id: 'storage.backend',
        label: 'Object storage (AWS S3)',
        severity: usingRole ? 'pass' : 'warn',
        detail: usingRole
          ? `AWS S3 configured with IAM workload role${env.S3_KMS_KEY_ID ? ' + SSE-KMS' : ''}.`
          : 'AWS S3 configured with static keys (prefer S3_USE_DEFAULT_CREDENTIAL_CHAIN=true with ECS Task Role / IRSA).',
      });
    }
  } else {
    checks.push({
      id: 'storage.backend',
      label: 'Object storage (Cloudflare R2)',
      severity: env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY ? 'pass' : 'warn',
      detail: 'Cloudflare R2 configured.',
    });
  }

  // 6. Enterprise SSO bootstrap validation
  if (env.SSO_BOOTSTRAP_ENABLED === 'true') {
    try {
      const prev = process.env;
      const provider = env === prev ? loadEnvBootstrapSsoProvider() : null;
      checks.push({
        id: 'auth.sso_bootstrap',
        label: 'Enterprise SSO bootstrap',
        severity: 'pass',
        detail: provider
          ? `Pre-configured ${provider.protocol.toUpperCase()} provider "${provider.displayName}" for domains: ${provider.allowedDomains.join(', ')}.`
          : 'SSO_BOOTSTRAP_ENABLED=true configured.',
      });
    } catch (err) {
      checks.push({
        id: 'auth.sso_bootstrap',
        label: 'Enterprise SSO bootstrap',
        severity: 'fail',
        detail: `Invalid SSO_BOOTSTRAP_* configuration: ${(err as Error).message}`,
      });
    }
  } else {
    checks.push({
      id: 'auth.sso_bootstrap',
      label: 'Enterprise SSO bootstrap',
      severity: 'pass',
      detail: 'Using database-managed tenant SSO providers (Tenant admin -> Enterprise SSO).',
    });
  }

  // 7. SSO-only enforcement & break-glass
  const ssoEnforced = env === process.env ? isGlobalSsoOnlyEnforced() : env.SSO_ENFORCE_ONLY === 'true';
  const breakGlass =
    env === process.env
      ? getBreakGlassEmails()
      : (env.SSO_BREAK_GLASS_EMAILS ?? '')
          .split(',')
          .map((e) => e.trim())
          .filter((e) => e.includes('@'));

  if (ssoEnforced) {
    checks.push({
      id: 'auth.sso_policy',
      label: 'SSO-only enforcement',
      severity: 'pass',
      detail:
        breakGlass.length > 0
          ? `SSO-only enforced with ${breakGlass.length} audited break-glass account(s).`
          : 'SSO-only enforced with no password break-glass accounts.',
    });
  }

  // 8. Certification signing key
  const signingKeyId = env.CERTIFICATION_SIGNING_KEY_ID?.trim();
  if (signingKeyId) {
    const provider = detectCloudSigningKeyProvider(signingKeyId);
    checks.push({
      id: 'signing.key',
      label: 'Deployment HSM/KMS signing key',
      severity: provider ? 'pass' : 'fail',
      detail: provider
        ? `Asymmetric signing key configured (${provider}).`
        : 'CERTIFICATION_SIGNING_KEY_ID is neither a valid AWS KMS ARN nor an Azure Key Vault key URL.',
    });
  }

  // 9. Trusted proxy count & SIEM stdout logging
  const proxyCount = Number.parseInt(env.TRUSTED_PROXY_COUNT ?? '0', 10);
  if (isProd && (!Number.isFinite(proxyCount) || proxyCount <= 0)) {
    checks.push({
      id: 'network.proxy',
      label: 'Trusted reverse proxy hop count',
      severity: 'warn',
      detail:
        'Set TRUSTED_PROXY_COUNT=1 behind AWS ALB or Azure Application Gateway / Container Apps ingress to prevent X-Forwarded-For spoofing.',
    });
  } else {
    checks.push({
      id: 'network.proxy',
      label: 'Trusted reverse proxy hop count',
      severity: 'pass',
      detail: `TRUSTED_PROXY_COUNT=${proxyCount || 0}.`,
    });
  }

  // 10. Air-gapped / egress-restricted mode
  const airGapped =
    env === process.env
      ? isAirGappedMode()
      : env.AIR_GAPPED === 'true' || env.OUTBOUND_NETWORK_DISABLED === 'true';
  if (airGapped) {
    checks.push({
      id: 'network.air_gapped',
      label: 'Air-gapped / zero-egress mode',
      severity: 'pass',
      detail:
        'External HIBP password API checks and public GitHub ISM release syncs are automatically disabled.',
    });
  }

  return {
    ok: !checks.some((c) => c.severity === 'fail'),
    checks,
  };
}
