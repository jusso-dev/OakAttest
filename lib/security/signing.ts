import crypto from 'node:crypto';
import {
  GetPublicKeyCommand,
  KMSClient,
  SignCommand,
  type KMSClientConfig,
} from '@aws-sdk/client-kms';
import { CryptographyClient, KeyClient } from '@azure/keyvault-keys';
import { DefaultAzureCredential } from '@azure/identity';

export const KMS_SIGNATURE_ALGORITHM = 'RSASSA_PSS_SHA_256';
export const KMS_REPORT_ALGORITHM = 'aws-kms-rsa-pss-sha256';
export const AZURE_KV_REPORT_ALGORITHM = 'azure-keyvault-rsa-pss-sha256';
export const MANAGED_HMAC_REPORT_ALGORITHM = 'managed-hmac-sha256';
export const DEV_REPORT_ALGORITHM = 'hmac-sha256-dev';

export const AWS_KMS_KEY_ARN_REGEX = /^arn:[^:]+:kms:[^:]+:\d{12}:key\/[0-9a-fA-F-]{36}$/;
export const AZURE_KEYVAULT_KEY_URL_REGEX =
  /^https:\/\/[a-zA-Z0-9-]+\.(?:vault|managedhsm)\.(?:azure\.net|azure\.us|azure\.cn)\/keys\/[a-zA-Z0-9-]+(?:\/[a-zA-Z0-9]+)?$/;

export type CloudSigningKeyProvider = 'aws_kms' | 'azure_keyvault';

export function detectCloudSigningKeyProvider(
  keyIdentifier: string,
): CloudSigningKeyProvider | null {
  if (AWS_KMS_KEY_ARN_REGEX.test(keyIdentifier)) return 'aws_kms';
  if (AZURE_KEYVAULT_KEY_URL_REGEX.test(keyIdentifier)) return 'azure_keyvault';
  return null;
}

export function parseAzureKeyVaultKeyUrl(keyUrl: string): {
  vaultUrl: string;
  keyName: string;
  keyVersion?: string;
} {
  if (!AZURE_KEYVAULT_KEY_URL_REGEX.test(keyUrl)) {
    throw new Error('Enter a valid Azure Key Vault key URL (https://<vault>.vault.azure.net/keys/<name>/<version>).');
  }
  const parsed = new URL(keyUrl);
  const segments = parsed.pathname.split('/').filter(Boolean);
  // /keys/<keyName>[/<keyVersion>]
  const keyName = segments[1];
  const keyVersion = segments[2];
  return {
    vaultUrl: parsed.origin,
    keyName,
    keyVersion,
  };
}

export type SignatureResult = {
  signatureValue: string;
  signatureAlgorithm: string;
  keyFingerprint: string;
  publicKey?: string | null;
};

export type SigningKey = {
  id?: string | null;
  keyType?: string | null;
  kmsKeyArn?: string | null;
  fingerprint?: string | null;
  publicKey?: string | null;
  rotatedAt?: Date | string | null;
  revokedAt?: Date | string | null;
};

export type CertificationSigner = {
  getPublicKey(keyIdentifier: string): Promise<string>;
  sign(keyIdentifier: string, payload: Buffer): Promise<string>;
};

export type SignatureVerification = {
  status:
    | 'valid'
    | 'valid_with_key_warning'
    | 'invalid'
    | 'report_revoked'
    | 'missing_signature'
    | 'missing_key'
    | 'unsupported_algorithm';
  valid: boolean;
  message: string;
  keyFingerprint?: string | null;
};

export class AwsKmsCertificationSigner implements CertificationSigner {
  async getPublicKey(kmsKeyArn: string): Promise<string> {
    const client = kmsClientForKey(kmsKeyArn);
    const result = await client.send(new GetPublicKeyCommand({ KeyId: kmsKeyArn }));
    if (!result.PublicKey) throw new Error('KMS key did not return public key material.');
    return derToPem(Buffer.from(result.PublicKey), 'PUBLIC KEY');
  }

  async sign(kmsKeyArn: string, payload: Buffer): Promise<string> {
    const client = kmsClientForKey(kmsKeyArn);
    const result = await client.send(
      new SignCommand({
        KeyId: kmsKeyArn,
        Message: payload,
        MessageType: 'RAW',
        SigningAlgorithm: KMS_SIGNATURE_ALGORITHM,
      }),
    );
    if (!result.Signature) throw new Error('KMS did not return a signature.');
    return Buffer.from(result.Signature).toString('base64');
  }
}

export class AzureKeyVaultCertificationSigner implements CertificationSigner {
  private readonly credential = new DefaultAzureCredential();

  async getPublicKey(keyUrl: string): Promise<string> {
    const { vaultUrl, keyName, keyVersion } = parseAzureKeyVaultKeyUrl(keyUrl);
    const client = new KeyClient(vaultUrl, this.credential);
    const key = await client.getKey(keyName, { version: keyVersion });
    const jwk = key.key;
    if (!jwk || !jwk.n || !jwk.e) {
      throw new Error('Azure Key Vault key did not return RSA public key material.');
    }
    const pubKey = crypto.createPublicKey({
      key: {
        kty: 'RSA',
        n: Buffer.from(jwk.n).toString('base64url'),
        e: Buffer.from(jwk.e).toString('base64url'),
      },
      format: 'jwk',
    });
    return pubKey.export({ type: 'spki', format: 'pem' }).toString();
  }

  async sign(keyUrl: string, payload: Buffer): Promise<string> {
    parseAzureKeyVaultKeyUrl(keyUrl);
    const cryptoClient = new CryptographyClient(keyUrl, this.credential);
    const result = await cryptoClient.signData('PS256', payload);
    if (!result.result) throw new Error('Azure Key Vault did not return a signature.');
    return Buffer.from(result.result).toString('base64');
  }
}

function defaultSignerForKey(keyIdentifier: string): {
  signer: CertificationSigner;
  reportAlgorithm: string;
} {
  const provider = detectCloudSigningKeyProvider(keyIdentifier);
  if (provider === 'azure_keyvault') {
    return {
      signer: new AzureKeyVaultCertificationSigner(),
      reportAlgorithm: AZURE_KV_REPORT_ALGORITHM,
    };
  }
  return {
    signer: new AwsKmsCertificationSigner(),
    reportAlgorithm: KMS_REPORT_ALGORITHM,
  };
}

export async function signCertificationBundle(opts: {
  tenantId: string;
  bundleHash: string;
  signingKey?: SigningKey | null;
  signer?: CertificationSigner;
}): Promise<SignatureResult> {
  assertBundleHash(opts.bundleHash);

  const keyIdentifier =
    opts.signingKey?.kmsKeyArn || process.env.CERTIFICATION_SIGNING_KEY_ID?.trim() || null;

  if (keyIdentifier) {
    const resolved = defaultSignerForKey(keyIdentifier);
    const signer = opts.signer ?? resolved.signer;
    const publicKey = opts.signingKey?.publicKey || (await signer.getPublicKey(keyIdentifier));
    const signatureValue = await signer.sign(
      keyIdentifier,
      certificationSignaturePayload(opts.bundleHash),
    );
    return {
      signatureValue,
      signatureAlgorithm: resolved.reportAlgorithm,
      keyFingerprint: opts.signingKey?.fingerprint ?? fingerprintPublicKey(publicKey),
      publicKey,
    };
  }

  const { secret, algorithm, keyFingerprint } = managedSigningSecret(opts.tenantId);
  return {
    signatureValue: crypto
      .createHmac('sha256', `${secret}:${opts.tenantId}`)
      .update(certificationSignaturePayload(opts.bundleHash))
      .digest('hex'),
    signatureAlgorithm: algorithm,
    keyFingerprint,
  };
}

export async function fetchKmsPublicKey(
  keyIdentifier: string,
  signer?: Pick<CertificationSigner, 'getPublicKey'>,
): Promise<{
  publicKey: string;
  fingerprint: string;
  provider: CloudSigningKeyProvider;
  keyType: string;
}> {
  const provider = detectCloudSigningKeyProvider(keyIdentifier) ?? 'aws_kms';
  const resolvedSigner = signer ?? defaultSignerForKey(keyIdentifier).signer;
  const publicKey = await resolvedSigner.getPublicKey(keyIdentifier);
  return {
    publicKey,
    fingerprint: fingerprintPublicKey(publicKey),
    provider,
    keyType:
      provider === 'azure_keyvault'
        ? 'azure_keyvault_asymmetric_rsa_pss_sha256'
        : 'aws_kms_asymmetric_rsa_pss_sha256',
  };
}

export function verifyCertificationSignature(opts: {
  tenantId: string;
  bundleHash?: string | null;
  signatureValue?: string | null;
  signatureAlgorithm?: string | null;
  signingKey?: SigningKey | null;
  reportRevokedAt?: Date | string | null;
}): SignatureVerification {
  if (opts.reportRevokedAt) {
    return {
      status: 'report_revoked',
      valid: false,
      message: 'This certification report has been revoked by the issuing tenant.',
      keyFingerprint: opts.signingKey?.fingerprint ?? null,
    };
  }

  if (!opts.bundleHash || !opts.signatureValue || !opts.signatureAlgorithm) {
    return {
      status: 'missing_signature',
      valid: false,
      message: 'The report is missing signing metadata.',
      keyFingerprint: opts.signingKey?.fingerprint ?? null,
    };
  }

  assertBundleHash(opts.bundleHash);

  if (
    opts.signatureAlgorithm === MANAGED_HMAC_REPORT_ALGORITHM ||
    opts.signatureAlgorithm === DEV_REPORT_ALGORITHM
  ) {
    if (opts.signatureAlgorithm === DEV_REPORT_ALGORITHM && !allowDevCertificationSigning()) {
      return {
        status: 'unsupported_algorithm',
        valid: false,
        message: 'Legacy development HMAC signatures are not accepted in this deployment.',
        keyFingerprint: opts.signingKey?.fingerprint ?? fingerprint(`${opts.tenantId}:dev`),
      };
    }
    const { secret, keyFingerprint } = managedSigningSecret(opts.tenantId);
    const expected = crypto
      .createHmac('sha256', `${secret}:${opts.tenantId}`)
      .update(certificationSignaturePayload(opts.bundleHash))
      .digest('hex');
    const valid = timingSafeEqual(expected, opts.signatureValue);
    return {
      status: valid ? 'valid' : 'invalid',
      valid,
      message: valid
        ? 'Managed signature matches the stored bundle hash.'
        : 'Managed signature does not match the stored bundle hash.',
      keyFingerprint: opts.signingKey?.fingerprint ?? keyFingerprint,
    };
  }

  if (
    opts.signatureAlgorithm !== KMS_REPORT_ALGORITHM &&
    opts.signatureAlgorithm !== AZURE_KV_REPORT_ALGORITHM
  ) {
    return {
      status: 'unsupported_algorithm',
      valid: false,
      message: `Unsupported signature algorithm: ${opts.signatureAlgorithm}.`,
      keyFingerprint: opts.signingKey?.fingerprint ?? null,
    };
  }

  if (!opts.signingKey?.publicKey) {
    return {
      status: 'missing_key',
      valid: false,
      message: 'The public key used for signing is not available.',
      keyFingerprint: opts.signingKey?.fingerprint ?? null,
    };
  }

  let valid = false;
  try {
    valid = crypto.verify(
      'sha256',
      certificationSignaturePayload(opts.bundleHash),
      {
        key: opts.signingKey.publicKey,
        padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
        saltLength: 32,
      },
      Buffer.from(opts.signatureValue, 'base64'),
    );
  } catch {
    valid = false;
  }

  if (!valid) {
    return {
      status: 'invalid',
      valid: false,
      message: 'Signature does not match the stored bundle hash and tenant public key.',
      keyFingerprint: opts.signingKey.fingerprint ?? fingerprintPublicKey(opts.signingKey.publicKey),
    };
  }

  const hasKeyWarning = Boolean(opts.signingKey.revokedAt || opts.signingKey.rotatedAt);
  return {
    status: hasKeyWarning ? 'valid_with_key_warning' : 'valid',
    valid: true,
    message: opts.signingKey.revokedAt
      ? 'Signature is valid. The signing key has since been revoked, so treat this as historical verification.'
      : opts.signingKey.rotatedAt
        ? 'Signature is valid. The signing key has since been rotated.'
        : 'Signature is valid for the stored bundle hash and tenant public key.',
    keyFingerprint: opts.signingKey.fingerprint ?? fingerprintPublicKey(opts.signingKey.publicKey),
  };
}

export function certificationSignaturePayload(bundleHash: string): Buffer {
  assertBundleHash(bundleHash);
  return Buffer.from(`oakattest-certification-bundle-sha256:${bundleHash}`, 'utf8');
}

export function fingerprintPublicKey(publicKeyPem: string): string {
  const body = publicKeyPem
    .replace(/-----BEGIN PUBLIC KEY-----/g, '')
    .replace(/-----END PUBLIC KEY-----/g, '')
    .replace(/\s+/g, '');
  return crypto.createHash('sha256').update(Buffer.from(body, 'base64')).digest('hex');
}

function allowDevCertificationSigning(): boolean {
  return (
    process.env.NODE_ENV !== 'production' ||
    process.env.ALLOW_DEV_CERTIFICATION_SIGNING === 'true'
  );
}

function managedSigningSecret(tenantId: string): {
  secret: string;
  algorithm: typeof MANAGED_HMAC_REPORT_ALGORITHM | typeof DEV_REPORT_ALGORITHM;
  keyFingerprint: string;
} {
  const secret = process.env.CERTIFICATION_SIGNING_SECRET ?? process.env.BETTER_AUTH_SECRET;
  if (secret) {
    return {
      secret,
      algorithm: MANAGED_HMAC_REPORT_ALGORITHM,
      keyFingerprint: fingerprint(`${tenantId}:managed:${secret}`),
    };
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Set CERTIFICATION_SIGNING_SECRET or BETTER_AUTH_SECRET before signing certification bundles.');
  }
  return {
    secret: 'dev',
    algorithm: DEV_REPORT_ALGORITHM,
    keyFingerprint: fingerprint(`${tenantId}:dev`),
  };
}

function assertBundleHash(bundleHash: string): void {
  if (!/^[a-f0-9]{64}$/i.test(bundleHash)) {
    throw new Error('Certification bundle hash must be a SHA-256 hex digest.');
  }
}

function kmsClientForKey(kmsKeyArn: string): KMSClient {
  const region = process.env.AWS_REGION || regionFromArn(kmsKeyArn);
  const config: KMSClientConfig = region ? { region } : {};
  return new KMSClient(config);
}

function regionFromArn(arn: string): string | undefined {
  const parts = arn.split(':');
  return parts[0] === 'arn' && parts[2] === 'kms' ? parts[3] : undefined;
}

function derToPem(der: Buffer, label: string): string {
  const base64 = der.toString('base64').match(/.{1,64}/g)?.join('\n') ?? '';
  return `-----BEGIN ${label}-----\n${base64}\n-----END ${label}-----\n`;
}

function timingSafeEqual(a: string, b: string): boolean {
  const aBuffer = Buffer.from(a);
  const bBuffer = Buffer.from(b);
  if (aBuffer.length !== bBuffer.length) return false;
  return crypto.timingSafeEqual(aBuffer, bBuffer);
}

function fingerprint(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}
