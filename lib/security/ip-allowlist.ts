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

export function clientIpFromHeaders(headerList: { get(name: string): string | null }): string | null {
  const cfIp = headerList.get('cf-connecting-ip')?.trim();
  if (cfIp) return normalizeClientIp(cfIp);
  const forwarded = headerList.get('x-forwarded-for') ?? headerList.get('x-real-ip');
  if (!forwarded) return null;
  const first = forwarded.split(',')[0]?.trim() ?? '';
  return first ? normalizeClientIp(first) : null;
}
