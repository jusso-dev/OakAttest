import { NextRequest } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { ssoProviders } from '@/db/schema/auth';
import {
  getBreakGlassEmails,
  isGlobalSsoOnlyEnforced,
  loadEnvBootstrapSsoProvider,
} from '@/lib/auth/sso-config';
import { findActiveSsoProviderByDomain } from '@/lib/auth/sso-policy';

export const dynamic = 'force-dynamic';

const lookupSchema = z.object({
  email: z.string().email(),
});

/**
 * Returns deployment-level SSO sign-in flags without enumerating private
 * tenant domains. Used by `/sign-in` to decide whether to render the
 * enterprise SSO button and whether password login is locked down.
 */
export async function GET() {
  const ssoOnly = isGlobalSsoOnlyEnforced();
  const breakGlassConfigured = getBreakGlassEmails().length > 0;

  let bootstrapProvider: {
    providerId: string;
    displayName: string;
    protocol: 'saml' | 'oidc';
  } | null = null;

  try {
    const env = loadEnvBootstrapSsoProvider();
    if (env) {
      bootstrapProvider = {
        providerId: env.providerId,
        displayName: env.displayName,
        protocol: env.protocol,
      };
    }
  } catch {
    // Misconfigured env bootstrap handled at startup / preflight.
  }

  let hasConfiguredProviders = Boolean(bootstrapProvider);
  if (!hasConfiguredProviders) {
    try {
      const [row] = await db
        .select({ id: ssoProviders.id })
        .from(ssoProviders)
        .where(eq(ssoProviders.enabled, true))
        .limit(1);
      hasConfiguredProviders = Boolean(row);
    } catch {
      hasConfiguredProviders = false;
    }
  }

  return Response.json(
    {
      ssoOnly,
      breakGlassConfigured,
      hasConfiguredProviders,
      bootstrapProvider,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

/**
 * Discovers whether a work email address maps to an active enterprise SSO
 * provider (SAML 2.0 or OIDC).
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Invalid request body' }, { status: 400 });
  }

  const parsed = lookupSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: 'Enter a valid work email address' }, { status: 400 });
  }

  const provider = await findActiveSsoProviderByDomain(parsed.data.email);
  if (!provider) {
    return Response.json(
      { matched: false, ssoOnly: isGlobalSsoOnlyEnforced() },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }

  return Response.json(
    {
      matched: true,
      providerId: provider.providerId,
      displayName: provider.displayName,
      protocol: provider.protocol,
      enforceSso: provider.enforceSso || isGlobalSsoOnlyEnforced(),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
