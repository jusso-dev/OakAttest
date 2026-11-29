import { describe, expect, it } from 'vitest';
import { escapeIcsText, sanitizeDownloadFilename } from '@/lib/security/ics';
import {
  clientIpFromHeaders,
  ipAllowed,
  isValidIpv4Cidr,
  normalizeClientIp,
} from '@/lib/security/ip-allowlist';
import { assertSafeExternalCatalogUrl } from '@/lib/frameworks/sources';
import { buildEvidenceKey } from '@/lib/storage/s3';
import { escapeXml } from '@/lib/xlsx/ssp';
import { renderBoundarySvg } from '@/lib/boundary/render';
import { boundaryGraphSchema } from '@/lib/boundary/schema';
import { extractPdfText } from '@/lib/burl/pdf';

describe('Security and reliability hardening helpers', () => {
  it('escapes RFC 5545 text and blocks CRLF iCalendar property injection', () => {
    const escaped = escapeIcsText('Room 1\r\nATTENDEE:mailto:evil@example.com;role=CHAIR,test\\path');
    expect(escaped).not.toContain('\r');
    expect(escaped).not.toContain('\n');
    expect(escaped).toBe('Room 1\\nATTENDEE:mailto:evil@example.com\\;role=CHAIR\\,test\\\\path');
    expect(sanitizeDownloadFilename('///...///', 'fallback')).toBe('fallback');
    expect(sanitizeDownloadFilename('Q3 IRAP / Review!', 'fallback')).toBe('Q3_IRAP_Review');
  });

  it('validates IPv4 CIDRs strictly and normalizes IPv4-mapped IPv6 addresses', () => {
    expect(isValidIpv4Cidr('203.0.113.0/24')).toBe(true);
    expect(isValidIpv4Cidr('203.0.113.5')).toBe(true);
    expect(isValidIpv4Cidr('999.0.0.1/24')).toBe(false);
    expect(isValidIpv4Cidr('203.0.113.0/33')).toBe(false);
    expect(normalizeClientIp('::ffff:203.0.113.42')).toBe('203.0.113.42');
    expect(ipAllowed('::ffff:203.0.113.42', ['203.0.113.0/24'])).toBe(true);
    expect(
      clientIpFromHeaders(
        new Headers({
          'cf-connecting-ip': '::ffff:198.51.100.7',
          'x-forwarded-for': '1.2.3.4',
        }),
      ),
    ).toBe('198.51.100.7');
  });

  it('blocks non-HTTPS and private/loopback OSCAL catalogue URLs', () => {
    expect(() => assertSafeExternalCatalogUrl('http://example.com/catalog.json')).toThrow();
    expect(() => assertSafeExternalCatalogUrl('https://127.0.0.1/catalog.json')).toThrow();
    expect(() => assertSafeExternalCatalogUrl('https://169.254.169.254/latest/meta-data')).toThrow();
    expect(() => assertSafeExternalCatalogUrl('https://10.0.0.5/catalog.json')).toThrow();
    expect(() => assertSafeExternalCatalogUrl('https://localhost/catalog.json')).toThrow();
    expect(() => assertSafeExternalCatalogUrl('https://user:pass@example.com/catalog.json')).toThrow();
    expect(
      assertSafeExternalCatalogUrl('https://raw.githubusercontent.com/AustralianCyberSecurityCentre/ism-oscal/main/ISM_catalog.json').hostname,
    ).toBe('raw.githubusercontent.com');
  });

  it('sanitizes S3 evidence storage keys against path traversal', () => {
    const key = buildEvidenceKey({
      tenantId: 't1',
      engagementId: 'e1',
      evidenceItemId: 'i1',
      filename: '../../etc/passwd',
    });
    expect(key).toBe('tenants/t1/engagements/e1/evidence/i1/passwd');

    const dotsOnly = buildEvidenceKey({
      tenantId: 't1',
      engagementId: 'e1',
      evidenceItemId: 'i1',
      filename: '...',
    });
    expect(dotsOnly).toBe('tenants/t1/engagements/e1/evidence/i1/evidence');
  });

  it('strips illegal XML 1.0 control characters in SSP XLSX output', () => {
    expect(escapeXml('OK\x00\x07\x0B<tag>&"quote"')).toBe('OK&lt;tag&gt;&amp;&quot;quote&quot;');
  });

  it('bounds boundary diagram coordinates and SVG canvas dimensions', () => {
    expect(
      boundaryGraphSchema.safeParse({
        nodes: [
          {
            id: 'far',
            position: { x: 999_999, y: 0 },
            data: { label: 'Far', componentType: 'host' },
          },
        ],
        edges: [],
      }).success,
    ).toBe(false);

    const svg = renderBoundarySvg({
      nodes: [
        { id: 'a', type: 'component', position: { x: 0, y: 0 }, data: { label: 'A', componentType: 'host' } },
        { id: 'b', type: 'component', position: { x: 10_000, y: 10_000 }, data: { label: 'B', componentType: 'host' } },
      ],
      edges: [],
    });
    expect(svg).toContain('width="4096"');
    expect(svg).toContain('height="4096"');
  });

  it('rejects non-PDF files spoofed with a .pdf extension before parsing', async () => {
    const fakePdf = new File(['not a real pdf document'], 'spoofed.pdf', {
      type: 'application/pdf',
    });
    await expect(extractPdfText(fakePdf)).rejects.toThrow(/valid PDF header/i);
  });
});
