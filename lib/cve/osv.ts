import type { PackagePin } from './manifest';

// OSV.dev client. We use the querybatch endpoint which accepts up to 1000
// queries per call. The response shape is one object per input query;
// `vulns[]` is empty if there are no matches.

const ENDPOINT = 'https://api.osv.dev/v1/querybatch';
const OSV_TIMEOUT_MS = 15_000;
const ADVISORY_CONCURRENCY = 8;

type OsvQuery = { package: { name: string; ecosystem: string }; version: string };
type OsvBatchResult = {
  results: Array<{
    vulns?: Array<{ id: string; modified?: string }>;
  }>;
};

export type OsvAdvisory = {
  id: string;
  summary: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'unknown';
  cvss?: number;
  references: string[];
  fixedVersions: string[];
};

type OsvDetail = {
  id: string;
  summary?: string;
  details?: string;
  severity?: Array<{ type: string; score: string }>;
  database_specific?: { severity?: string };
  references?: Array<{ type: string; url: string }>;
  affected?: Array<{
    ranges?: Array<{ events?: Array<{ fixed?: string }> }>;
  }>;
};

export type ScanFinding = {
  pin: PackagePin;
  advisory: OsvAdvisory;
};

// Look up advisories for a pin set. Returns one finding per (pin, advisory).
export async function scanPins(pins: PackagePin[]): Promise<ScanFinding[]> {
  if (pins.length === 0) return [];

  const queries: OsvQuery[] = pins.map((p) => ({
    package: { name: p.name, ecosystem: p.ecosystem },
    version: p.version,
  }));

  const matches: Array<{ pin: PackagePin; advisoryId: string }> = [];
  const uniqueIds = new Set<string>();

  // Batch in chunks of 800 to leave headroom.
  for (let i = 0; i < queries.length; i += 800) {
    const slice = queries.slice(i, i + 800);
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ queries: slice }),
      signal: AbortSignal.timeout(OSV_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`OSV batch query failed: ${res.status} ${res.statusText}`);
    }
    const data = (await res.json()) as OsvBatchResult;
    for (let j = 0; j < data.results.length; j += 1) {
      const r = data.results[j];
      if (!r.vulns?.length) continue;
      const pin = pins[i + j];
      for (const v of r.vulns) {
        matches.push({ pin, advisoryId: v.id });
        uniqueIds.add(v.id);
      }
    }
  }

  const advisoryCache = new Map<string, OsvAdvisory | null>();
  const ids = Array.from(uniqueIds);
  for (let i = 0; i < ids.length; i += ADVISORY_CONCURRENCY) {
    const batch = ids.slice(i, i + ADVISORY_CONCURRENCY);
    const details = await Promise.all(batch.map((id) => fetchAdvisory(id)));
    batch.forEach((id, idx) => advisoryCache.set(id, details[idx]));
  }

  const findings: ScanFinding[] = [];
  for (const match of matches) {
    const detail = advisoryCache.get(match.advisoryId);
    if (detail) findings.push({ pin: match.pin, advisory: detail });
  }
  return findings;
}

async function fetchAdvisory(id: string): Promise<OsvAdvisory | null> {
  const res = await fetch(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`, {
    signal: AbortSignal.timeout(OSV_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  const d = (await res.json()) as OsvDetail;
  const cvss = extractCvss(d);
  return {
    id: d.id,
    summary: d.summary ?? d.details?.slice(0, 240) ?? id,
    severity: cvss !== undefined ? cvssToSeverity(cvss) : parseDatabaseSeverity(d.database_specific?.severity),
    cvss,
    references: (d.references ?? []).map((r) => r.url).slice(0, 8),
    fixedVersions: extractFixedVersions(d),
  };
}

export function extractCvss(d: OsvDetail): number | undefined {
  const cvss = d.severity?.find((s) => s.type.toUpperCase().startsWith('CVSS'));
  if (!cvss) return undefined;
  const vectorScore = computeCvss3BaseScore(cvss.score);
  if (vectorScore !== undefined) return vectorScore;
  const m = cvss.score.match(/CVSS:3\.[01]\/.*\/(\d+\.\d+)$/);
  if (m) return Number(m[1]);
  const direct = Number(cvss.score);
  return Number.isFinite(direct) ? direct : undefined;
}

// Standard CVSS v3.0 / v3.1 base score calculation from vector string.
export function computeCvss3BaseScore(vector: string): number | undefined {
  if (!/^CVSS:3\.[01]\//i.test(vector)) return undefined;
  const metrics = new Map<string, string>();
  for (const part of vector.split('/').slice(1)) {
    const [k, v] = part.split(':');
    if (k && v) metrics.set(k.toUpperCase(), v.toUpperCase());
  }
  const av = ({ N: 0.85, A: 0.62, L: 0.55, P: 0.2 } as Record<string, number>)[metrics.get('AV') ?? ''];
  const ac = ({ L: 0.77, H: 0.44 } as Record<string, number>)[metrics.get('AC') ?? ''];
  const s = metrics.get('S');
  const prMap = s === 'C'
    ? ({ N: 0.85, L: 0.68, H: 0.5 } as Record<string, number>)
    : ({ N: 0.85, L: 0.62, H: 0.27 } as Record<string, number>);
  const pr = prMap[metrics.get('PR') ?? ''];
  const ui = ({ N: 0.85, R: 0.62 } as Record<string, number>)[metrics.get('UI') ?? ''];
  const ciaMap = { N: 0, L: 0.22, H: 0.56 } as Record<string, number>;
  const c = ciaMap[metrics.get('C') ?? ''];
  const i = ciaMap[metrics.get('I') ?? ''];
  const a = ciaMap[metrics.get('A') ?? ''];
  if ([av, ac, pr, ui, c, i, a].some((v) => v === undefined) || (s !== 'U' && s !== 'C')) {
    return undefined;
  }
  const iss = 1 - (1 - c) * (1 - i) * (1 - a);
  const impact = s === 'U' ? 6.42 * iss : 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15;
  if (impact <= 0) return 0;
  const exploitability = 8.22 * av * ac * pr * ui;
  const raw = s === 'U' ? Math.min(impact + exploitability, 10) : Math.min(1.08 * (impact + exploitability), 10);
  // CVSS v3 Roundup: round up to 1 decimal place using integer arithmetic to avoid FP drift.
  return Math.ceil(Math.round(raw * 100_000) / 10_000) / 10;
}

export function parseDatabaseSeverity(value: string | undefined): OsvAdvisory['severity'] {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'critical') return 'critical';
  if (normalized === 'high') return 'high';
  if (normalized === 'moderate' || normalized === 'medium') return 'medium';
  if (normalized === 'low') return 'low';
  return 'unknown';
}

function cvssToSeverity(score: number | undefined): OsvAdvisory['severity'] {
  if (score === undefined) return 'unknown';
  if (score >= 9.0) return 'critical';
  if (score >= 7.0) return 'high';
  if (score >= 4.0) return 'medium';
  if (score >= 0.1) return 'low';
  return 'unknown';
}

function extractFixedVersions(d: OsvDetail): string[] {
  const out = new Set<string>();
  for (const a of d.affected ?? []) {
    for (const r of a.ranges ?? []) {
      for (const e of r.events ?? []) {
        if (e.fixed) out.add(e.fixed);
      }
    }
  }
  return [...out];
}
