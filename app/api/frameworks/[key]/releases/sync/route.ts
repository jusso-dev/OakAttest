import { createHash, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/auth/platform';
import { AuthRequiredAtRouteError, requireSession, SessionPolicyError } from '@/lib/auth/session';
import { syncAvailableIsmReleases } from '@/lib/frameworks/sync';

export const runtime = 'nodejs';

function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function isValidCronSecret(secret: string | null): boolean {
  const expected = process.env.CRON_SECRET;
  if (!secret || !expected) return false;
  return timingSafeEqual(sha256Digest(secret), sha256Digest(expected));
}

async function requireCronOrFrameworkAdmin(request: NextRequest) {
  if (isValidCronSecret(request.headers.get('x-cron-secret'))) return;

  const session = await requireSession();
  await requirePlatformAdmin(session.user.id);
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ key: string }> },
) {
  try {
    await requireCronOrFrameworkAdmin(request);
  } catch (err) {
    if (err instanceof AuthRequiredAtRouteError) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (err instanceof SessionPolicyError || err instanceof Error) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: 'Forbidden.' }, { status: 403 });
  }

  try {
    const { key } = await params;
    // Only ISM ships an automated release feed today. Other frameworks are
    // imported manually (OSCAL URL) or via client CSV (Phase 4).
    if (key !== 'ism') {
      return NextResponse.json(
        { error: `Automated release sync is not available for framework '${key}'.` },
        { status: 404 },
      );
    }
    const result = await syncAvailableIsmReleases();
    return NextResponse.json(result, {
      status: result.errorCount > 0 ? 207 : 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    console.error('[frameworks/sync] Release sync failed:', err);
    return NextResponse.json({ error: 'Framework release sync failed.' }, { status: 500 });
  }
}
