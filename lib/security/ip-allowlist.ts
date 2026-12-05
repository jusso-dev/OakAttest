export function normalizeClientIp(ip: string): string {
  const trimmed = ip.trim();
  const mappedMatch = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(trimmed);
  return mappedMatch ? mappedMatch[1] : trimmed;
}

export function ipv4ToInt(ip: string): number | null {
  const normalized = normalizeClientIp(ip);
  const parts = normalized.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value << 8) + octet;
  }
  return value >>> 0;
}

export function isValidIpv4Cidr(cidr: string): boolean {
  const parts = cidr.trim().split('/');
  if (parts.length > 2) return false;
  const [base, prefixText] = parts;
  if (ipv4ToInt(base ?? '') == null) return false;
  if (prefixText === undefined) return true;
  if (!/^\d{1,2}$/.test(prefixText)) return false;
  const prefix = Number(prefixText);
  return Number.isInteger(prefix) && prefix >= 0 && prefix <= 32;
}

export function ipMatchesCidr(ip: string, cidr: string): boolean {
  const [base, prefixText] = cidr.split('/');
  const ipInt = ipv4ToInt(ip);
  const baseInt = ipv4ToInt(base ?? '');
  if (ipInt == null || baseInt == null) return false;
  const prefix = prefixText == null || prefixText === '' ? 32 : Number(prefixText);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  if (prefix === 0) return true;
  const mask = prefix === 32 ? 0xffffffff : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

/** Empty allowlist means every address is allowed. */
export function ipAllowed(ip: string | null | undefined, cidrs: readonly string[]): boolean {
  if (cidrs.length === 0) return true;
  if (!ip) return false;
  return cidrs.some((cidr) => ipMatchesCidr(ip, cidr));
}

/**
 * Extracts the client IP from reverse-proxy headers.
 *
 * When `trustedProxyCount` (or `TRUSTED_PROXY_COUNT` env var, e.g. `1` behind
 * AWS ALB / Azure Application Gateway / Azure Container Apps Ingress) is > 0,
 * selects the hop immediately before the trusted proxies from the RIGHT of
 * `X-Forwarded-For` so an untrusted client cannot spoof the leftmost entry.
 */
export function clientIpFromHeaders(
  headerList: { get(name: string): string | null },
  options?: { trustedProxyCount?: number; trustCloudflareHeader?: boolean },
): string | null {
  const envProxyCount = Number.parseInt(process.env.TRUSTED_PROXY_COUNT ?? '0', 10);
  const trustedProxyCount =
    options?.trustedProxyCount ?? (Number.isFinite(envProxyCount) && envProxyCount > 0 ? envProxyCount : 0);
  const trustCloudflare =
    options?.trustCloudflareHeader ??
    (trustedProxyCount === 0 && process.env.TRUST_CLOUDFLARE_HEADERS !== 'false');

  if (trustCloudflare) {
    const cfIp = headerList.get('cf-connecting-ip')?.trim();
    if (cfIp) return normalizeClientIp(cfIp);
  }

  const forwarded = headerList.get('x-forwarded-for');
  if (forwarded) {
    const hops = forwarded
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (hops.length > 0) {
      if (trustedProxyCount > 0) {
        const index = Math.max(0, hops.length - trustedProxyCount);
        return normalizeClientIp(hops[index]);
      }
      return normalizeClientIp(hops[0]);
    }
  }

  const realIp = headerList.get('x-real-ip')?.trim();
  return realIp ? normalizeClientIp(realIp) : null;
}
