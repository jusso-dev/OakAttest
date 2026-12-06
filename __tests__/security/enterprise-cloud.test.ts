import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AZURE_KV_REPORT_ALGORITHM,
  detectCloudSigningKeyProvider,
  parseAzureKeyVaultKeyUrl,
  signCertificationBundle,
  verifyCertificationSignature,
  type CertificationSigner,
} from '@/lib/security/signing';
import { isAzureStorageConfigured } from '@/lib/storage/azure-blob';
import { getActiveStorageProvider } from '@/lib/storage/s3';
import { clientIpFromHeaders } from '@/lib/security/ip-allowlist';
import { shouldRequireMfaEnrollment } from '@/lib/auth/mfa-policy';
import { runEnterprisePreflight } from '@/lib/config/preflight';

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL_ENV);
});

describe('Multi-cloud Azure & AWS enterprise capabilities', () => {
  it('detects AWS KMS ARNs and Azure Key Vault key URLs and verifies Azure Key Vault PS256 signatures', async () => {
    const awsArn = 'arn:aws:kms:ap-southeast-2:123456789012:key/12345678-1234-1234-1234-1234567890ab';
    const azureUrl = 'https://kv-oakattest-prod.vault.azure.net/keys/oakattest-signing/abcdef123456';

    expect(detectCloudSigningKeyProvider(awsArn)).toBe('aws_kms');
    expect(detectCloudSigningKeyProvider(azureUrl)).toBe('azure_keyvault');
    expect(detectCloudSigningKeyProvider('https://evil.example.com/keys/a/b')).toBeNull();

    const parsed = parseAzureKeyVaultKeyUrl(azureUrl);
    expect(parsed).toEqual({
      vaultUrl: 'https://kv-oakattest-prod.vault.azure.net',
      keyName: 'oakattest-signing',
      keyVersion: 'abcdef123456',
    });

    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const fakeAzureSigner: CertificationSigner = {
      async getPublicKey() {
        return publicKey;
      },
      async sign(_keyId, payload) {
        return crypto
          .sign('sha256', payload, {
            key: privateKey,
            padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
            saltLength: 32,
          })
          .toString('base64');
      },
    };

    const bundleHash = crypto.createHash('sha256').update('irap-bundle-bytes').digest('hex');
    const signed = await signCertificationBundle({
      tenantId: 'tenant-azure-1',
      bundleHash,
      signingKey: { kmsKeyArn: azureUrl },
      signer: fakeAzureSigner,
    });

    expect(signed.signatureAlgorithm).toBe(AZURE_KV_REPORT_ALGORITHM);
    const verified = verifyCertificationSignature({
      tenantId: 'tenant-azure-1',
      bundleHash,
      signatureValue: signed.signatureValue,
      signatureAlgorithm: signed.signatureAlgorithm,
      signingKey: {
        publicKey: signed.publicKey,
        fingerprint: signed.keyFingerprint,
      },
    });
    expect(verified.valid).toBe(true);
    expect(verified.status).toBe('valid');
  });

  it('auto-detects Azure Blob vs AWS S3 vs Cloudflare R2 storage providers', () => {
    delete process.env.STORAGE_PROVIDER;
    delete process.env.AZURE_STORAGE_ACCOUNT_NAME;
    delete process.env.AZURE_STORAGE_CONNECTION_STRING;
    delete process.env.R2_ENDPOINT;
    delete process.env.R2_BUCKET;

    expect(isAzureStorageConfigured()).toBe(false);
    expect(getActiveStorageProvider()).toBe('s3');

    process.env.AZURE_STORAGE_ACCOUNT_NAME = 'stoakattestprod';
    expect(isAzureStorageConfigured()).toBe(true);
    expect(getActiveStorageProvider()).toBe('azure');

    process.env.STORAGE_PROVIDER = 's3';
    expect(isAzureStorageConfigured()).toBe(false);
    expect(getActiveStorageProvider()).toBe('s3');
  });

  it('prevents X-Forwarded-For spoofing when TRUSTED_PROXY_COUNT is configured', () => {
    // Untrusted attacker sends spoofed leftmost IP, ALB appends real client IP 198.51.100.42
    const headers = new Headers({
      'cf-connecting-ip': '10.0.0.1',
      'x-forwarded-for': '10.0.0.1, 198.51.100.42',
    });

    // With 1 trusted reverse proxy (AWS ALB / Azure Container Apps), extract rightmost hop
    expect(clientIpFromHeaders(headers, { trustedProxyCount: 1 })).toBe('198.51.100.42');

    // With 2 trusted proxies (Front Door -> App Gateway -> App), extract 2nd from right
    const twoProxyHeaders = new Headers({
      'x-forwarded-for': '1.1.1.1, 203.0.113.77, 10.42.0.5',
    });
    expect(clientIpFromHeaders(twoProxyHeaders, { trustedProxyCount: 2 })).toBe('203.0.113.77');
  });

  it('honours trusted IdP MFA only when explicitly flagged on an SSO session', () => {
    expect(
      shouldRequireMfaEnrollment({
        roles: ['tenant_owner'],
        policy: { mfaMode: 'assessor_required', mfaGracePeriodDays: 0 },
        twoFactorEnabled: false,
        idpMfaTrusted: false,
      }),
    ).toBe(true);

    expect(
      shouldRequireMfaEnrollment({
        roles: ['tenant_owner'],
        policy: { mfaMode: 'assessor_required', mfaGracePeriodDays: 0 },
        twoFactorEnabled: false,
        idpMfaTrusted: true,
      }),
    ).toBe(false);
  });

  it('evaluates enterprise deployment preflight checks accurately', () => {
    const failing = runEnterprisePreflight({
      NODE_ENV: 'production',
      BETTER_AUTH_SECRET: 'local-dev-change-me-at-least-32-characters',
      BETTER_AUTH_URL: 'http://insecure.local',
      DATABASE_URL: '',
    });
    expect(failing.ok).toBe(false);
    expect(failing.checks.some((c) => c.id === 'auth.secret' && c.severity === 'fail')).toBe(true);
    expect(failing.checks.some((c) => c.id === 'auth.url' && c.severity === 'fail')).toBe(true);

    const passingAzure = runEnterprisePreflight({
      NODE_ENV: 'production',
      BETTER_AUTH_SECRET: 'a9f8c7d6e5b4a3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6',
      BETTER_AUTH_URL: 'https://irap.customer.gov.au',
      ALLOW_PUBLIC_SIGNUP: 'false',
      DATABASE_URL: 'postgresql://oakattest_app:pw@pg.internal:5432/oakattest?sslmode=require',
      STORAGE_PROVIDER: 'azure',
      AZURE_STORAGE_ACCOUNT_NAME: 'stoakattestprod',
      CERTIFICATION_SIGNING_KEY_ID: 'https://kv-oakattest.vault.azure.net/keys/signing/v1',
      TRUSTED_PROXY_COUNT: '1',
      SSO_ENFORCE_ONLY: 'true',
      AIR_GAPPED: 'true',
    });
    expect(passingAzure.ok).toBe(true);
    expect(passingAzure.checks.every((c) => c.severity !== 'fail')).toBe(true);
  });
});
