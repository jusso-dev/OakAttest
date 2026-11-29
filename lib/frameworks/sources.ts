const repo = 'AustralianCyberSecurityCentre/ism-oscal';
const rawBase = `https://raw.githubusercontent.com/${repo}`;
const apiBase = `https://api.github.com/repos/${repo}`;
const catalogName = 'ISM_catalog.json';
const FETCH_TIMEOUT_MS = 30_000;
const MAX_CATALOG_BYTES = 25 * 1024 * 1024;

export type IsmRelease = {
  name: string;
  catalogUrl: string;
};

export function latestIsmCatalogUrl(): string {
  return process.env.ISM_OSCAL_URL ?? `${rawBase}/main/${catalogName}`;
}

export function releaseIsmCatalogUrl(release: string): string {
  const tag = release.startsWith('v') ? release : `v${release}`;
  return `${rawBase}/refs/tags/${encodeURIComponent(tag)}/${catalogName}`;
}

/**
 * Validate external OSCAL catalogue URLs to block non-HTTPS schemes and obvious
 * loopback/private/link-local targets (SSRF defence-in-depth).
 */
export function assertSafeExternalCatalogUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Framework catalogue URL is invalid.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Framework catalogue URLs must use HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Framework catalogue URLs must not contain embedded credentials.');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    isPrivateOrLoopbackIp(host)
  ) {
    throw new Error('Framework catalogue URL cannot target loopback or private network addresses.');
  }
  return parsed;
}

function isPrivateOrLoopbackIp(host: string): boolean {
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) {
    const octets = host.split('.').map(Number);
    if (octets.some((n) => n > 255)) return true;
    const [a, b] = octets;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (host.includes(':')) {
    const lower = host.toLowerCase();
    return (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80:') ||
      lower.startsWith('::ffff:')
    );
  }
  return false;
}

export async function listIsmReleases(limit = 20): Promise<IsmRelease[]> {
  const res = await fetch(`${apiBase}/tags?per_page=${limit}`, {
    headers: { Accept: 'application/vnd.github+json' },
    next: { revalidate: 60 * 60 * 6 },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Failed to load ACSC ISM OSCAL releases: ${res.status}`);
  }

  const tags = (await res.json()) as Array<{ name: string }>;
  return tags
    .filter((tag) => /^v\d{4}\.\d{2}\.\d{1,2}$/.test(tag.name))
    .map((tag) => ({ name: tag.name, catalogUrl: releaseIsmCatalogUrl(tag.name) }));
}

export async function fetchIsmCatalog(url: string): Promise<unknown> {
  const parsed = assertSafeExternalCatalogUrl(url);
  const res = await fetch(parsed.toString(), {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch ISM OSCAL catalog from ${parsed.origin}${parsed.pathname}: ${res.status}`);
  }
  const declaredLength = Number(res.headers.get('content-length') ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_CATALOG_BYTES) {
    throw new Error('OSCAL catalog exceeds the 25 MB response limit.');
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.byteLength > MAX_CATALOG_BYTES) {
    throw new Error('OSCAL catalog exceeds the 25 MB response limit.');
  }
  return JSON.parse(buffer.toString('utf8'));
}
