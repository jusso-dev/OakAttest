import crypto from 'node:crypto';
import {
  BlobSASPermissions,
  BlobServiceClient,
  SASProtocol,
  StorageSharedKeyCredential,
  generateBlobSASQueryParameters,
  type UserDelegationKey,
} from '@azure/storage-blob';
import { DefaultAzureCredential } from '@azure/identity';

export type AzureStorageConfig = {
  accountName?: string;
  accountKey?: string;
  connectionString?: string;
  container: string;
  endpoint?: string;
  encryptionScope?: string;
};

export function readAzureStorageConfig(): AzureStorageConfig {
  const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING?.trim() || undefined;
  const accountName =
    process.env.AZURE_STORAGE_ACCOUNT_NAME?.trim() ||
    extractConnectionStringValue(connectionString, 'AccountName') ||
    undefined;
  const accountKey =
    process.env.AZURE_STORAGE_ACCOUNT_KEY?.trim() ||
    extractConnectionStringValue(connectionString, 'AccountKey') ||
    undefined;

  return {
    accountName,
    accountKey,
    connectionString,
    container: process.env.AZURE_STORAGE_CONTAINER?.trim() || 'oakattest-evidence',
    endpoint: process.env.AZURE_STORAGE_ENDPOINT?.trim() || undefined,
    encryptionScope: process.env.AZURE_STORAGE_ENCRYPTION_SCOPE?.trim() || undefined,
  };
}

export function isAzureStorageConfigured(): boolean {
  const explicit = process.env.STORAGE_PROVIDER?.trim().toLowerCase();
  if (explicit === 'azure' || explicit === 'azure-blob') return true;
  if (explicit === 's3' || explicit === 'r2') return false;
  return Boolean(
    process.env.AZURE_STORAGE_ACCOUNT_NAME?.trim() ||
      process.env.AZURE_STORAGE_CONNECTION_STRING?.trim(),
  );
}

function extractConnectionStringValue(
  connectionString: string | undefined,
  key: string,
): string | null {
  if (!connectionString) return null;
  const parts = connectionString.split(';');
  const prefix = `${key}=`;
  for (const part of parts) {
    if (part.startsWith(prefix)) {
      return part.slice(prefix.length).trim() || null;
    }
  }
  return null;
}

let cachedServiceClient: BlobServiceClient | null = null;
let cachedConfigKey: string | null = null;
let cachedDelegationKey: {
  key: UserDelegationKey;
  expiresAtMs: number;
  accountName: string;
} | null = null;

function getBlobServiceClient(): {
  serviceClient: BlobServiceClient;
  config: AzureStorageConfig;
  sharedKey?: StorageSharedKeyCredential;
} {
  const config = readAzureStorageConfig();
  const configKey = [
    config.accountName ?? '',
    Boolean(config.accountKey),
    Boolean(config.connectionString),
    config.container,
    config.endpoint ?? '',
  ].join('|');

  let sharedKey: StorageSharedKeyCredential | undefined;
  if (config.accountName && config.accountKey) {
    sharedKey = new StorageSharedKeyCredential(config.accountName, config.accountKey);
  }

  if (!cachedServiceClient || cachedConfigKey !== configKey) {
    if (config.connectionString) {
      cachedServiceClient = BlobServiceClient.fromConnectionString(config.connectionString);
    } else if (config.accountName) {
      const endpoint =
        config.endpoint?.replace(/\/+$/, '') ||
        `https://${config.accountName}.blob.core.windows.net`;
      if (sharedKey) {
        cachedServiceClient = new BlobServiceClient(endpoint, sharedKey);
      } else {
        // Managed Identity / Azure Workload Identity (zero static storage keys).
        cachedServiceClient = new BlobServiceClient(endpoint, new DefaultAzureCredential());
      }
    } else {
      throw new Error(
        'Azure Blob Storage is not configured. Set AZURE_STORAGE_ACCOUNT_NAME (with Managed Identity) or AZURE_STORAGE_CONNECTION_STRING.',
      );
    }
    cachedConfigKey = configKey;
    cachedDelegationKey = null;
  }

  return { serviceClient: cachedServiceClient, config, sharedKey };
}

async function getUserDelegationKeyCached(
  serviceClient: BlobServiceClient,
  accountName: string,
): Promise<UserDelegationKey> {
  const nowMs = Date.now();
  if (
    cachedDelegationKey &&
    cachedDelegationKey.accountName === accountName &&
    cachedDelegationKey.expiresAtMs - nowMs > 15 * 60 * 1000
  ) {
    return cachedDelegationKey.key;
  }
  const startsOn = new Date(nowMs - 5 * 60 * 1000);
  const expiresOn = new Date(nowMs + 60 * 60 * 1000);
  const key = await serviceClient.getUserDelegationKey(startsOn, expiresOn);
  cachedDelegationKey = {
    key,
    expiresAtMs: expiresOn.getTime(),
    accountName,
  };
  return key;
}

async function buildBlobSasUrl(opts: {
  key: string;
  permissions: string;
  expiresInSeconds: number;
  contentType?: string;
}): Promise<{ url: string; container: string }> {
  const { serviceClient, config, sharedKey } = getBlobServiceClient();
  const containerClient = serviceClient.getContainerClient(config.container);
  const blobClient = containerClient.getBlockBlobClient(opts.key);

  const nowMs = Date.now();
  const startsOn = new Date(nowMs - 2 * 60 * 1000);
  const expiresOn = new Date(nowMs + opts.expiresInSeconds * 1000);
  const isLocalHttp = blobClient.url.startsWith('http://');

  const sasOptions = {
    containerName: config.container,
    blobName: opts.key,
    permissions: BlobSASPermissions.parse(opts.permissions),
    startsOn,
    expiresOn,
    protocol: isLocalHttp ? SASProtocol.HttpsAndHttp : SASProtocol.Https,
    contentType: opts.contentType,
  };

  let sasToken: string;
  if (sharedKey) {
    sasToken = generateBlobSASQueryParameters(sasOptions, sharedKey).toString();
  } else {
    const accountName = config.accountName || serviceClient.accountName;
    if (!accountName) {
      throw new Error('AZURE_STORAGE_ACCOUNT_NAME is required to mint User Delegation SAS URLs.');
    }
    const delegationKey = await getUserDelegationKeyCached(serviceClient, accountName);
    sasToken = generateBlobSASQueryParameters(sasOptions, delegationKey, accountName).toString();
  }

  return {
    url: `${blobClient.url}?${sasToken}`,
    container: config.container,
  };
}

export async function azurePresignUpload(opts: {
  key: string;
  contentType?: string;
  contentLength?: number;
  expiresIn?: number;
}): Promise<{ url: string; bucket: string; key: string; headers: Record<string, string> }> {
  const { config } = getBlobServiceClient();
  const { url, container } = await buildBlobSasUrl({
    key: opts.key,
    permissions: 'cw',
    expiresInSeconds: opts.expiresIn ?? 600,
    contentType: opts.contentType,
  });

  return {
    url,
    bucket: container,
    key: opts.key,
    headers: {
      'x-ms-blob-type': 'BlockBlob',
      ...(opts.contentType ? { 'Content-Type': opts.contentType } : {}),
      ...(config.encryptionScope ? { 'x-ms-encryption-scope': config.encryptionScope } : {}),
    },
  };
}

export async function azurePresignDownload(opts: {
  key: string;
  expiresIn?: number;
}): Promise<string> {
  const { url } = await buildBlobSasUrl({
    key: opts.key,
    permissions: 'r',
    expiresInSeconds: opts.expiresIn ?? 300,
  });
  return url;
}

export async function azureGetObjectBuffer(key: string): Promise<Buffer> {
  const { serviceClient, config } = getBlobServiceClient();
  const blobClient = serviceClient.getContainerClient(config.container).getBlockBlobClient(key);
  return blobClient.downloadToBuffer();
}

export async function azureVerifyObject(opts: {
  key: string;
  expectedSizeBytes?: number;
}): Promise<{ bucket: string; key: string; sizeBytes: number | null; etag: string | null }> {
  const { serviceClient, config } = getBlobServiceClient();
  const blobClient = serviceClient.getContainerClient(config.container).getBlockBlobClient(opts.key);
  const props = await blobClient.getProperties();
  const sizeBytes = props.contentLength ?? null;
  if (
    opts.expectedSizeBytes !== undefined &&
    sizeBytes !== null &&
    sizeBytes !== opts.expectedSizeBytes
  ) {
    throw new Error(
      `Uploaded object size mismatch: expected ${opts.expectedSizeBytes}, got ${sizeBytes}`,
    );
  }
  return {
    bucket: config.container,
    key: opts.key,
    sizeBytes,
    etag: props.etag?.replaceAll('"', '') ?? null,
  };
}

export async function azureVerifyObjectChecksum(opts: {
  key: string;
  expectedSha256: string;
  expectedSizeBytes?: number;
}): Promise<{
  bucket: string;
  key: string;
  sha256: string;
  sizeBytes: number;
  etag: string | null;
}> {
  const { serviceClient, config } = getBlobServiceClient();
  const head = await azureVerifyObject({
    key: opts.key,
    expectedSizeBytes: opts.expectedSizeBytes,
  });
  const blobClient = serviceClient.getContainerClient(config.container).getBlockBlobClient(opts.key);
  const response = await blobClient.download(0);
  const stream = response.readableStreamBody;
  if (!stream) throw new Error('Uploaded object is empty or unreadable');

  const hash = crypto.createHash('sha256');
  let sizeBytes = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    sizeBytes += buffer.byteLength;
    hash.update(buffer);
  }

  if (opts.expectedSizeBytes !== undefined && sizeBytes !== opts.expectedSizeBytes) {
    throw new Error(
      `Uploaded object size mismatch: expected ${opts.expectedSizeBytes}, got ${sizeBytes}`,
    );
  }

  const sha256 = hash.digest('hex');
  if (sha256 !== opts.expectedSha256.toLowerCase()) {
    throw new Error('Uploaded object checksum mismatch');
  }

  return {
    bucket: config.container,
    key: opts.key,
    sha256,
    sizeBytes,
    etag: head.etag,
  };
}

export async function azurePutBuffer(opts: {
  key: string;
  body: Buffer;
  contentType: string;
}): Promise<{ bucket: string; key: string }> {
  const { serviceClient, config } = getBlobServiceClient();
  const blobClient = serviceClient.getContainerClient(config.container).getBlockBlobClient(opts.key);
  await blobClient.uploadData(opts.body, {
    blobHTTPHeaders: { blobContentType: opts.contentType },
  });
  return { bucket: config.container, key: opts.key };
}

export async function azureDeleteObject(key: string): Promise<void> {
  const { serviceClient, config } = getBlobServiceClient();
  const blobClient = serviceClient.getContainerClient(config.container).getBlockBlobClient(key);
  await blobClient.deleteIfExists();
}
