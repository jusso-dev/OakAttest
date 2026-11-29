import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeCvss3BaseScore,
  extractCvss,
  parseDatabaseSeverity,
  scanPins,
} from '@/lib/cve/osv';

describe('OSV CVSS v3 scoring and advisory scanning', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('computes accurate CVSS v3.1 base scores from vector strings', () => {
    // Critical 9.8: AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H
    expect(computeCvss3BaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H')).toBe(9.8);
    // High 7.5: AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:N
    expect(computeCvss3BaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:N')).toBe(7.5);
    // Scope changed 9.6: AV:N/AC:L/PR:N/UI:R/S:C/C:H/I:H/A:H
    expect(computeCvss3BaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:H/I:H/A:H')).toBe(9.6);
    expect(computeCvss3BaseScore('not-a-vector')).toBeUndefined();
  });

  it('extracts CVSS from vector strings and falls back to database_specific severity', () => {
    expect(
      extractCvss({
        id: 'GHSA-1',
        severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }],
      }),
    ).toBe(9.8);
    expect(parseDatabaseSeverity('MODERATE')).toBe('medium');
    expect(parseDatabaseSeverity('CRITICAL')).toBe('critical');
    expect(parseDatabaseSeverity(undefined)).toBe('unknown');
  });

  it('deduplicates repeated advisory lookups across pins', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/querybatch')) {
        return new Response(
          JSON.stringify({
            results: [
              { vulns: [{ id: 'GHSA-shared-1' }] },
              { vulns: [{ id: 'GHSA-shared-1' }] },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          id: 'GHSA-shared-1',
          summary: 'Shared vulnerability',
          severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }],
          affected: [{ ranges: [{ events: [{ fixed: '2.0.0' }] }] }],
        }),
        { status: 200 },
      );
    });

    const findings = await scanPins([
      { ecosystem: 'npm', name: 'pkg-a', version: '1.0.0' },
      { ecosystem: 'npm', name: 'pkg-b', version: '1.0.0' },
    ]);

    expect(findings).toHaveLength(2);
    expect(findings[0].advisory.severity).toBe('critical');
    expect(findings[0].advisory.cvss).toBe(9.8);
    // 1 batch call + 1 deduplicated advisory call (not 2)
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
