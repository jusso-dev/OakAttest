import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import { interviews } from '@/db/schema/interviews';
import { generateInterviewIcs } from '@/app/actions/interviews';
import { AuthRequiredAtRouteError, requireSession, SessionPolicyError } from '@/lib/auth/session';
import { AuthRequiredError, PermissionDeniedError } from '@/lib/rbac/require';
import { sanitizeDownloadFilename } from '@/lib/security/ics';

const uuidSchema = z.string().uuid();

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireSession();
    const { id } = await params;
    if (!uuidSchema.safeParse(id).success) {
      return new NextResponse('Invalid interview id', { status: 400 });
    }

    const [i] = await db.select().from(interviews).where(eq(interviews.id, id)).limit(1);
    if (!i) return new NextResponse('Not found', { status: 404 });

    const ics = await generateInterviewIcs({ engagementId: i.engagementId, interviewId: id });
    const filename = `${sanitizeDownloadFilename(i.title, 'interview')}.ics`;
    return new NextResponse(ics, {
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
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
    return new NextResponse('Unable to export interview', { status: 500 });
  }
}
