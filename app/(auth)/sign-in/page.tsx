import { Suspense } from 'react';
import Link from 'next/link';
import { connection } from 'next/server';
import { eq } from 'drizzle-orm';
import { SignInForm, type SsoSignInConfig } from './SignInForm';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { isPublicSignupEnabled } from '@/lib/auth/signup-policy';
import {
  getBreakGlassEmails,
  isGlobalSsoOnlyEnforced,
  loadEnvBootstrapSsoProvider,
} from '@/lib/auth/sso-config';
import { db } from '@/lib/db/client';
import { ssoProviders } from '@/db/schema/auth';

export const metadata = { title: 'Sign in · OakAttest' };

async function loadSignInSsoConfig(): Promise<SsoSignInConfig> {
  let bootstrapProvider: SsoSignInConfig['bootstrapProvider'] = null;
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
    // Handled at startup / preflight.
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

  return {
    ssoOnly: isGlobalSsoOnlyEnforced(),
    breakGlassConfigured: getBreakGlassEmails().length > 0,
    hasConfiguredProviders,
    bootstrapProvider,
  };
}

export default async function SignInPage() {
  await connection();
  const [publicSignupEnabled, ssoConfig] = await Promise.all([
    Promise.resolve(isPublicSignupEnabled()),
    loadSignInSsoConfig(),
  ]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign in</CardTitle>
        <CardDescription>
          {ssoConfig.ssoOnly
            ? 'This workspace requires enterprise single sign-on (SAML 2.0 / OIDC) through your organisation identity provider.'
            : 'Multi-factor authentication follows the assessor firm workspace policy and may be required before access is granted.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Suspense fallback={<p className="text-sm text-slate-700">Loading sign in…</p>}>
          <SignInForm ssoConfig={ssoConfig} />
        </Suspense>
        {publicSignupEnabled && !ssoConfig.ssoOnly && (
          <p className="text-sm text-slate-600">
            New to OakAttest?{' '}
            <Link href="/sign-up" className="font-medium text-[var(--oak-shield)] hover:underline">
              Create an account
            </Link>
            .
          </p>
        )}
      </CardContent>
    </Card>
  );
}
