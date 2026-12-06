'use client';

import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import Link from 'next/link';
import { authClient, signIn } from '@/lib/auth/client';
import { safeNextPath } from '@/lib/auth/redirect';

const schema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(14, 'Password must be at least 14 characters'),
});

type FormValues = z.infer<typeof schema>;

export type SsoSignInConfig = {
  ssoOnly: boolean;
  breakGlassConfigured: boolean;
  hasConfiguredProviders: boolean;
  bootstrapProvider: {
    providerId: string;
    displayName: string;
    protocol: 'saml' | 'oidc';
  } | null;
};

export function SignInForm({ ssoConfig }: { ssoConfig?: SsoSignInConfig }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = searchParams.get('next');
  const callbackError = searchParams.get('error');
  const [serverError, setServerError] = useState<string | null>(
    callbackError ? formatSsoError(callbackError) : null,
  );
  const [ssoEmail, setSsoEmail] = useState('');
  const [ssoBusy, setSsoBusy] = useState(false);
  const [showSsoForm, setShowSsoForm] = useState(Boolean(ssoConfig?.ssoOnly));
  const [showBreakGlass, setShowBreakGlass] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ resolver: zodResolver(schema) });

  const ssoOnly = Boolean(ssoConfig?.ssoOnly);
  const showPasswordForm = !ssoOnly || showBreakGlass;

  async function onSubmit(values: FormValues) {
    setServerError(null);
    const result = await signIn.email({
      email: values.email,
      password: values.password,
    });
    if (result.error) {
      setServerError(result.error.message ?? 'Unable to sign in');
      return;
    }
    if (result.data && 'twoFactorRedirect' in result.data && result.data.twoFactorRedirect) {
      router.replace('/mfa/challenge');
      return;
    }
    router.replace(safeNextPath(next));
  }

  async function startSsoWithProvider(providerId: string) {
    setServerError(null);
    setSsoBusy(true);
    try {
      const callbackURL = safeNextPath(next);
      const result = await authClient.signIn.sso({
        providerId,
        callbackURL,
        errorCallbackURL: '/sign-in',
      });
      if (result.error) {
        setServerError(result.error.message ?? 'Unable to start SSO sign-in.');
      }
    } catch (err) {
      setServerError((err as Error).message || 'Unable to start SSO sign-in.');
    } finally {
      setSsoBusy(false);
    }
  }

  async function startSsoByEmail(event: React.FormEvent) {
    event.preventDefault();
    const email = ssoEmail.trim();
    if (!email || !email.includes('@')) {
      setServerError('Enter your corporate work email to continue with SSO.');
      return;
    }
    setServerError(null);
    setSsoBusy(true);
    try {
      const lookupRes = await fetch('/api/auth/sso-discovery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const lookup = (await lookupRes.json()) as {
        matched?: boolean;
        providerId?: string;
        error?: string;
      };
      if (!lookupRes.ok || !lookup.matched || !lookup.providerId) {
        setServerError(
          lookup.error ?? 'No active enterprise SSO provider is configured for that email domain.',
        );
        return;
      }
      const callbackURL = safeNextPath(next);
      const result = await authClient.signIn.sso({
        providerId: lookup.providerId,
        loginHint: email,
        callbackURL,
        errorCallbackURL: '/sign-in',
      });
      if (result.error) {
        setServerError(result.error.message ?? 'Unable to start SSO sign-in.');
      }
    } catch (err) {
      setServerError((err as Error).message || 'Unable to contact SSO discovery.');
    } finally {
      setSsoBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {ssoConfig?.bootstrapProvider && (
        <Button
          type="button"
          variant={ssoOnly ? 'primary' : 'outline'}
          disabled={ssoBusy}
          className="w-full"
          onClick={() => startSsoWithProvider(ssoConfig.bootstrapProvider!.providerId)}
        >
          {ssoBusy
            ? 'Redirecting to identity provider…'
            : `Sign in with ${ssoConfig.bootstrapProvider.displayName} (${ssoConfig.bootstrapProvider.protocol.toUpperCase()})`}
        </Button>
      )}

      {(ssoOnly || ssoConfig?.hasConfiguredProviders) && showSsoForm && (
        <form onSubmit={startSsoByEmail} className="space-y-3 rounded-md border border-[var(--field-border)] bg-[var(--oak-mist)] p-3">
          <div className="space-y-1.5">
            <Label htmlFor="sso-email">Work email (SAML / OIDC SSO)</Label>
            <Input
              id="sso-email"
              type="email"
              autoComplete="email"
              placeholder="name@organisation.gov.au"
              value={ssoEmail}
              onChange={(e) => setSsoEmail(e.target.value)}
            />
          </div>
          <Button
            type="submit"
            variant={ssoOnly && !ssoConfig?.bootstrapProvider ? 'primary' : 'outline'}
            disabled={ssoBusy}
            className="w-full"
          >
            {ssoBusy ? 'Redirecting…' : 'Continue with Enterprise SSO'}
          </Button>
        </form>
      )}

      {showPasswordForm && (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="email">Work email</Label>
            <Input id="email" type="email" autoComplete="email" {...register('email')} />
            {errors.email && <p className="text-xs text-red-700">{errors.email.message}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              {...register('password')}
            />
            {errors.password && <p className="text-xs text-red-700">{errors.password.message}</p>}
            {!ssoOnly && (
              <p className="text-right text-xs">
                <Link href="/forgot-password" className="text-[var(--oak-shield)] hover:underline">
                  Forgot password
                </Link>
              </p>
            )}
          </div>
          <Button type="submit" variant="primary" disabled={isSubmitting} className="w-full">
            {isSubmitting ? 'Signing in…' : ssoOnly ? 'Break-glass sign in' : 'Sign in'}
          </Button>
          {!ssoOnly && (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              onClick={() => authClient.signIn.passkey()}
            >
              Sign in with a passkey
            </Button>
          )}
        </form>
      )}

      {!ssoOnly && !showSsoForm && (
        <Button
          type="button"
          variant="outline"
          className="w-full"
          onClick={() => setShowSsoForm(true)}
        >
          Sign in with Enterprise SSO (SAML / OIDC)
        </Button>
      )}

      {ssoOnly && ssoConfig?.breakGlassConfigured && !showBreakGlass && (
        <p className="text-center text-xs text-slate-600">
          <button
            type="button"
            className="underline hover:text-slate-900"
            onClick={() => setShowBreakGlass(true)}
          >
            Break-glass administrator sign-in
          </button>
        </p>
      )}

      {serverError && <p className="text-sm text-red-700">{serverError}</p>}
    </div>
  );
}

function formatSsoError(code: string): string {
  switch (code) {
    case 'SSO_DOMAIN_MISMATCH':
      return 'Your email domain is not authorised for the selected identity provider.';
    case 'SSO_DOMAIN_UNVERIFIED':
      return 'Domain ownership has not been verified for this enterprise SSO provider yet.';
    case 'SSO_JIT_DISABLED':
      return 'Your account is not provisioned in this workspace. Ask an administrator for an invitation.';
    case 'SSO_PROVIDER_DISABLED':
      return 'This enterprise SSO provider is currently disabled.';
    case 'SSO_EMAIL_UNVERIFIED':
      return 'Your identity provider did not assert a verified email address.';
    case 'USER_DISABLED':
      return 'This account has been disabled by an administrator.';
    default:
      return `Sign-in could not be completed (${code}).`;
  }
}
