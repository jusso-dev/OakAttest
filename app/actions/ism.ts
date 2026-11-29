'use server';

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { and, count, eq, isNull } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import { engagementControls, frameworkControls, frameworkImports } from '@/db/schema/frameworks';
import { DEFAULT_FRAMEWORK_KEY, resolveFrameworkId } from '@/lib/frameworks/registry';
import { requireSession } from '@/lib/auth/session';
import { resolveActiveTenant } from '@/lib/auth/active-tenant';
import { requirePlatformAdmin } from '@/lib/auth/platform';
import { importFrameworkCatalogue } from '@/lib/frameworks/import';
import {
  fetchIsmCatalog,
  latestIsmCatalogUrl,
  releaseIsmCatalogUrl,
} from '@/lib/frameworks/sources';
import { recordAudit } from '@/lib/audit/log';

export type IsmActionState = {
  ok: boolean;
  message: string;
};

async function requireIsmAdmin() {
  const session = await requireSession();
  await requirePlatformAdmin(session.user.id);
  const tenant = await resolveActiveTenant(session.user.id);
  return { session, tenantId: tenant?.tenantId ?? null };
}

async function importFromSource(opts: {
  data: unknown;
  sourceUrl: string;
  source: 'url' | 'file';
  actorUserId: string;
  tenantId: string | null;
}) {
  const result = await importFrameworkCatalogue({
    source: opts.source,
    data: opts.data,
    sourceUrl: opts.sourceUrl,
    triggeredBy: opts.actorUserId,
  });

  await recordAudit({
    tenantId: opts.tenantId,
    actorUserId: opts.actorUserId,
    action: 'ism.import',
    resourceType: 'framework_revision',
    resourceId: result.revision,
    afterJson: {
      sourceUrl: opts.sourceUrl,
      controlCount: result.count,
      sourceSha256: result.sourceSha256,
    },
  });

  revalidatePath('/admin/frameworks');
  revalidatePath('/engagements/new');
  return {
    ok: true,
    message: `Imported ${result.count} ISM controls for revision ${result.revision}.`,
  };
}

export async function importLatestIsmControls(
  prevState: IsmActionState,
): Promise<IsmActionState> {
  void prevState;
  try {
    const { session, tenantId } = await requireIsmAdmin();
    const sourceUrl = latestIsmCatalogUrl();
    const data = await fetchIsmCatalog(sourceUrl);
    return importFromSource({
      data,
      sourceUrl,
      source: 'url',
      actorUserId: session.user.id,
      tenantId,
    });
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

const releaseSchema = z.object({
  release: z.string().regex(/^v?\d{4}\.\d{2}\.\d{1,2}$/, 'Select a valid ACSC release.'),
});

export async function importSpecificIsmRelease(
  prevState: IsmActionState,
  formData: FormData,
): Promise<IsmActionState> {
  void prevState;
  try {
    const { session, tenantId } = await requireIsmAdmin();
    const data = releaseSchema.parse({ release: formData.get('release') });
    const sourceUrl = releaseIsmCatalogUrl(data.release);
    const catalog = await fetchIsmCatalog(sourceUrl);
    return importFromSource({
      data: catalog,
      sourceUrl,
      source: 'url',
      actorUserId: session.user.id,
      tenantId,
    });
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

export async function seedBundledIsmControls(
  prevState: IsmActionState,
): Promise<IsmActionState> {
  void prevState;
  try {
    const { session, tenantId } = await requireIsmAdmin();
    const filePath = resolve(process.cwd(), 'db/seed/ism-sample.json');
    const data = JSON.parse(await readFile(filePath, 'utf8'));
    return importFromSource({
      data,
      sourceUrl: `file://${filePath}`,
      source: 'file',
      actorUserId: session.user.id,
      tenantId,
    });
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

const removeSchema = z.object({
  revision: z.string().min(1),
});

export async function removeIsmRevision(
  prevState: IsmActionState,
  formData: FormData,
): Promise<IsmActionState> {
  void prevState;
  try {
    const { session, tenantId } = await requireIsmAdmin();
    const data = removeSchema.parse({ revision: formData.get('revision') });

    const ismFrameworkId = await resolveFrameworkId(DEFAULT_FRAMEWORK_KEY);

    const [{ value: references }] = await db
      .select({ value: count() })
      .from(engagementControls)
      .where(
        and(
          eq(engagementControls.frameworkId, ismFrameworkId),
          eq(engagementControls.revision, data.revision),
        ),
      );

    if (references > 0) {
      return {
        ok: false,
        message: `Cannot remove ${data.revision}; ${references} engagement control rows still reference it.`,
      };
    }

    try {
      await db.transaction(async (tx) => {
        await tx
          .delete(frameworkImports)
          .where(
            and(
              eq(frameworkImports.frameworkId, ismFrameworkId),
              eq(frameworkImports.revision, data.revision),
              isNull(frameworkImports.tenantId),
            ),
          );
        await tx
          .delete(frameworkControls)
          .where(
            and(
              eq(frameworkControls.frameworkId, ismFrameworkId),
              eq(frameworkControls.revision, data.revision),
              isNull(frameworkControls.tenantId),
            ),
          );
      });
    } catch {
      return {
        ok: false,
        message:
          'Cannot remove this revision while controls are referenced by evidence, findings, interviews, or engagements.',
      };
    }

    await recordAudit({
      tenantId,
      actorUserId: session.user.id,
      action: 'ism.remove_revision',
      resourceType: 'framework_revision',
      resourceId: data.revision,
    });

    revalidatePath('/admin/frameworks');
    revalidatePath('/engagements/new');
    return { ok: true, message: `Removed ISM revision ${data.revision}.` };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}
