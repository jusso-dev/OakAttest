import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import {
  findings,
  findingRetests,
  findingRiskAcceptances,
  remediationActions,
} from '@/db/schema/findings';
import { auditLog } from '@/db/schema/audit';
import { engagements } from '@/db/schema/engagements';
import { AuthRequiredAtRouteError, requireSession, SessionPolicyError } from '@/lib/auth/session';
import { AuthRequiredError, PermissionDeniedError, requirePermission } from '@/lib/rbac/require';
import { ACTIONS } from '@/lib/rbac/matrix';
import { toCsv } from '@/lib/security/csv';
import { sanitizeDownloadFilename } from '@/lib/security/ics';

const uuidSchema = z.string().uuid();

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireSession();
    const { id } = await params;
    if (!uuidSchema.safeParse(id).success) {
      return new NextResponse('Invalid engagement id', { status: 400 });
    }
    const [eng] = await db
      .select({ tenantId: engagements.tenantId, name: engagements.name })
      .from(engagements)
      .where(eq(engagements.id, id))
      .limit(1);
    if (!eng) return new NextResponse('Not found', { status: 404 });

    await requirePermission(ACTIONS.findingView, {
      userId: session.user.id,
      tenantId: eng.tenantId,
      engagementId: id,
    });

    const [list, remediations, retests, acceptances] = await Promise.all([
      db
        .select()
        .from(findings)
        .where(and(eq(findings.tenantId, eng.tenantId), eq(findings.engagementId, id)))
        .orderBy(findings.sequence),
      db
        .select()
        .from(remediationActions)
        .where(
          and(
            eq(remediationActions.tenantId, eng.tenantId),
            eq(remediationActions.engagementId, id),
          ),
        ),
      db
        .select()
        .from(findingRetests)
        .where(
          and(eq(findingRetests.tenantId, eng.tenantId), eq(findingRetests.engagementId, id)),
        ),
      db
        .select()
        .from(findingRiskAcceptances)
        .where(
          and(
            eq(findingRiskAcceptances.tenantId, eng.tenantId),
            eq(findingRiskAcceptances.engagementId, id),
          ),
        ),
    ]);

    const remediationCounts = new Map<string, number>();
    for (const r of remediations) {
      remediationCounts.set(r.findingId, (remediationCounts.get(r.findingId) ?? 0) + 1);
    }
    const latestRetestByFinding = new Map<string, (typeof retests)[number]>();
    for (const r of retests) {
      const existing = latestRetestByFinding.get(r.findingId);
      if (!existing || r.retestedAt.getTime() > existing.retestedAt.getTime()) {
        latestRetestByFinding.set(r.findingId, r);
      }
    }
    const latestAcceptanceByFinding = new Map<string, (typeof acceptances)[number]>();
    for (const r of acceptances) {
      const existing = latestAcceptanceByFinding.get(r.findingId);
      if (!existing || r.acceptedAt.getTime() > existing.acceptedAt.getTime()) {
        latestAcceptanceByFinding.set(r.findingId, r);
      }
    }

    const headers = [
      'code',
      'type',
      'severity',
      'status',
      'title',
      'description',
      'recommendation',
      'reportedAt',
      'signedOffAt',
      'closedAt',
      'remediationCount',
      'latestRetestResult',
      'latestRetestAt',
      'latestRetestEvidenceCount',
      'riskAcceptedBy',
      'riskAcceptedAt',
      'residualRiskId',
    ];
    const rows = list.map((f) => {
      const latestRetest = latestRetestByFinding.get(f.id);
      const latestAcceptance = latestAcceptanceByFinding.get(f.id);
      return {
        code: f.code,
        type: f.type,
        severity: f.severity,
        status: f.status,
        title: f.title,
        description: f.description,
        recommendation: f.recommendation ?? '',
        reportedAt: f.reportedAt.toISOString(),
        signedOffAt: f.signedOffAt?.toISOString() ?? '',
        closedAt: f.closedAt?.toISOString() ?? '',
        remediationCount: String(remediationCounts.get(f.id) ?? 0),
        latestRetestResult: latestRetest?.result ?? '',
        latestRetestAt: latestRetest?.retestedAt.toISOString() ?? '',
        latestRetestEvidenceCount: String(latestRetest?.evidenceItemIds?.length ?? 0),
        riskAcceptedBy: latestAcceptance?.acceptedByName ?? '',
        riskAcceptedAt: latestAcceptance?.acceptedAt.toISOString() ?? '',
        residualRiskId: latestAcceptance?.residualRiskId ?? '',
      };
    });
    const csv = toCsv(headers, rows);

    await db.insert(auditLog).values({
      tenantId: eng.tenantId,
      engagementId: id,
      actorUserId: session.user.id,
      action: 'findings.export.csv',
      resourceType: 'findings',
    });

    const filename = `findings-${sanitizeDownloadFilename(eng.name, 'engagement')}.csv`;
    return new NextResponse(`\uFEFF${csv}`, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    if (err instanceof AuthRequiredAtRouteError || err instanceof AuthRequiredError) {
      return new NextResponse('Authentication required', { status: 401 });
    }
    if (err instanceof PermissionDeniedError || err instanceof SessionPolicyError) {
      return new NextResponse('Forbidden', { status: 403 });
    }
    return new NextResponse('Unable to export findings', { status: 500 });
  }
}
