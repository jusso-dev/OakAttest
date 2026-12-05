import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { passkey } from '@better-auth/passkey';
import { sso } from '@better-auth/sso';
import { admin, haveIBeenPwned, magicLink, twoFactor } from 'better-auth/plugins';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  accounts,
  passkeys,
  sessions,
  ssoProviders,
  twoFactor as twoFactorTable,
  users,
  verificationTokens,
} from '@/db/schema/auth';
import { auditLog } from '@/db/schema/audit';
import { sendMagicLinkEmail, sendPasswordResetEmail } from '@/emails/send';
import { emailHasOpenInvite } from '@/lib/auth/open-invite';
import { isPublicSignupEnabled } from '@/lib/auth/signup-policy';
import {
  emailMatchesAllowedDomains,
  isAirGappedMode,
  isBreakGlassEmail,
  loadEnvBootstrapSsoProvider,
} from '@/lib/auth/sso-config';
import {
  checkPasswordAuthPolicy,
  findActiveSsoProviderByDomain,
  findSsoProviderById,
  syncSsoUserProvisioning,
} from '@/lib/auth/sso-policy';
import { isLoginLockedOut, recordLoginAttempt } from '@/lib/auth/login-lockout';
import { clientIpFromHeaders } from '@/lib/security/ip-allowlist';

// BetterAuth configuration per spec §5 + enterprise SSO/SAML 2.0 & OIDC.
//
// Enterprise SSO:
// - SAML 2.0 (Microsoft Entra ID, AWS IAM Identity Center, Okta, ADFS, Ping)
//   with InResponseTo replay protection, mandatory signed assertions, SAML2Int
//   timestamp validation, strict rejection of deprecated SHA-1/3DES algorithms,
//   Single Logout (SLO), and SP Metadata XML endpoint.
// - OIDC (Microsoft Entra ID v2.0, AWS Cognito, Okta, Keycloak) with PKCE S256.
// - Raw Better Auth `/sso/register|update-provider|delete-provider|providers`
//   endpoints are disabled; all provider lifecycle mutations go through RBAC
//   and audit-logged Tenant Owner Server Actions (`app/actions/sso.ts`).
// - `resolveUser` enforces strict domain matching (preventing cross-tenant
//   account takeover), disabled/banned account checks, and JIT vs invite policy.
// - `SSO_ENFORCE_ONLY=true` or per-provider `enforceSso` blocks password and
//   magic-link auth for protected domains (with optional audited break-glass).
//
// MFA: TOTP + backup codes. Password & magic-link logins are challenged.
// HaveIBeenPwned: 14-char password minimum + k-anonymity check (auto-disabled
// in AIR_GAPPED / OUTBOUND_NETWORK_DISABLED deployments).
// Sessions: 8h idle, 12h absolute (`sessions.absoluteExpiresAt`).

function resolveAuthSecret(): string {
  const configured = process.env.BETTER_AUTH_SECRET?.trim();
  if (configured && configured.length >= 32) return configured;
  if (
    process.env.NODE_ENV === 'production' &&
    process.env.NEXT_PHASE !== 'phase-production-build'
  ) {
    throw new Error(
      'BETTER_AUTH_SECRET must be set to at least 32 characters in production.',
    );
  }
  return configured || 'dev-insecure-please-set-BETTER_AUTH_SECRET';
}

function buildDefaultSsoList() {
  try {
    const envProvider = loadEnvBootstrapSsoProvider();
    if (!envProvider) return undefined;
    return [
      {
        providerId: envProvider.providerId,
        domain: envProvider.domain,
        samlConfig: envProvider.samlConfig,
        oidcConfig: envProvider.oidcConfig,
      },
    ];
  } catch (error) {
    if (
      process.env.NODE_ENV === 'production' &&
      process.env.NEXT_PHASE !== 'phase-production-build'
    ) {
      throw error;
    }
    console.warn('[sso] Invalid SSO_BOOTSTRAP_* configuration:', (error as Error).message);
    return undefined;
  }
}

const secret = resolveAuthSecret();
const baseURL = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000';
const ABSOLUTE_SESSION_MS = 12 * 60 * 60 * 1000;

const BLOCKED_DIRECT_SSO_ADMIN_PATHS = new Set([
  '/sso/register',
  '/sso/update-provider',
  '/sso/delete-provider',
  '/sso/providers',
  '/sso/get-provider',
]);

const PASSWORD_AUTH_PATHS = new Set([
  '/sign-in/email',
  '/sign-up/email',
  '/sign-in/magic-link',
  '/request-password-reset',
  '/forget-password',
]);

export const auth = betterAuth({
  secret,
  baseURL,
  trustedOrigins: [
    baseURL,
    ...(process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  ],
  database: drizzleAdapter(db, {
    provider: 'pg',
    usePlural: false,
    schema: {
      user: users,
      session: sessions,
      account: accounts,
      verification: verificationTokens,
      twoFactor: twoFactorTable,
      passkey: passkeys,
      ssoProvider: ssoProviders,
    },
  }),

  emailAndPassword: {
    enabled: true,
    // Public page redirects when signup is closed. The before hook allows an
    // invitee to create a password account. Magic link stays closed.
    disableSignUp: false,
    minPasswordLength: 14,
    maxPasswordLength: 256,
    autoSignIn: true,
    requireEmailVerification: false,
    sendResetPassword: async ({ user, url }) => {
      await sendPasswordResetEmail({ to: user.email, url });
    },
  },

  session: {
    expiresIn: 60 * 60 * 8,
    updateAge: 60 * 60,
    cookieCache: { enabled: true, maxAge: 5 * 60 },
    additionalFields: {
      absoluteExpiresAt: {
        type: 'date',
        required: false,
        input: false,
      },
      authMethod: {
        type: 'string',
        required: false,
        defaultValue: 'password',
        input: false,
      },
      ssoProviderId: {
        type: 'string',
        required: false,
        input: false,
      },
    },
  },

  rateLimit: {
    enabled: true,
    window: 60,
    max: 30,
  },

  advanced: {
    database: { generateId: 'uuid' },
    cookies: { session_token: { attributes: { sameSite: 'lax' } } },
  },

  databaseHooks: {
    session: {
      create: {
        before: async (session) => {
          const current = session as { absoluteExpiresAt?: Date | string | null };
          const absoluteExpiresAt = current.absoluteExpiresAt
            ? new Date(current.absoluteExpiresAt)
            : new Date(Date.now() + ABSOLUTE_SESSION_MS);
          return { data: { ...session, absoluteExpiresAt } };
        },
        after: async (session) => {
          const impersonatedBy = session.impersonatedBy as string | null | undefined;
          if (!impersonatedBy) return;
          await db.insert(auditLog).values({
            actorUserId: impersonatedBy,
            action: 'auth.impersonate',
            resourceType: 'session',
            resourceId: session.id,
            afterJson: {
              userId: session.userId,
              impersonatedBy,
            },
          });
        },
      },
    },
  },

  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      // Block direct client access to Better Auth's raw SSO provider CRUD
      // routes; providers are managed solely via RBAC-enforced Tenant Owner
      // Server Actions in `app/actions/sso.ts`.
      if (BLOCKED_DIRECT_SSO_ADMIN_PATHS.has(ctx.path)) {
        throw APIError.from('FORBIDDEN', {
          message: 'Manage enterprise SSO providers through Tenant admin -> Enterprise SSO.',
          code: 'SSO_ADMIN_UI_ONLY',
        });
      }

      // Enforce enabled flag when initiating an SSO sign-in.
      if (ctx.path === '/sign-in/sso') {
        const providerId =
          typeof ctx.body?.providerId === 'string' ? ctx.body.providerId.trim() : '';
        const email = typeof ctx.body?.email === 'string' ? ctx.body.email.trim() : '';
        const domain = typeof ctx.body?.domain === 'string' ? ctx.body.domain.trim() : '';

        if (providerId) {
          const matched = await findSsoProviderById(providerId);
          if (matched && !matched.enabled) {
            throw APIError.from('FORBIDDEN', {
              message: 'This SSO provider has been disabled by your organisation.',
              code: 'SSO_PROVIDER_DISABLED',
            });
          }
        } else if (email || domain) {
          const matched = await findActiveSsoProviderByDomain(email || domain);
          if (!matched) {
            throw APIError.from('NOT_FOUND', {
              message: 'No active enterprise SSO provider is configured for this domain.',
              code: 'SSO_PROVIDER_NOT_FOUND',
            });
          }
        }
        return;
      }

      // Enforce SSO-only policy on password & magic-link endpoints.
      if (PASSWORD_AUTH_PATHS.has(ctx.path)) {
        const email = typeof ctx.body?.email === 'string' ? ctx.body.email : '';
        const policy = await checkPasswordAuthPolicy(email);
        if (policy.blocked) {
          throw APIError.from('FORBIDDEN', {
            message:
              policy.reason ??
              'Your organisation requires enterprise single sign-on (SSO).',
            code: 'SSO_REQUIRED',
          });
        }
      }

      // Enforce failed-login lockout (5 failures within 15 minutes).
      if (ctx.path === '/sign-in/email') {
        const email = typeof ctx.body?.email === 'string' ? ctx.body.email : '';
        const lockout = await isLoginLockedOut(email);
        if (lockout.locked) {
          throw APIError.from('TOO_MANY_REQUESTS', {
            message:
              'Too many failed sign-in attempts. Wait 15 minutes before trying again or sign in via SSO.',
            code: 'ACCOUNT_LOCKED',
          });
        }
      }

      if (ctx.path !== '/sign-up/email') return;
      if (isPublicSignupEnabled()) return;
      const email = typeof ctx.body?.email === 'string' ? ctx.body.email : '';
      if (await emailHasOpenInvite(email)) return;
      throw APIError.from('FORBIDDEN', {
        message: 'Sign-up is invite only.',
        code: 'SIGNUP_INVITE_ONLY',
      });
    }),
    after: createAuthMiddleware(async (ctx) => {
      const ipAddress = ctx.headers ? clientIpFromHeaders(ctx.headers) : null;

      // Record password sign-in attempts (for lockout + break-glass audit).
      if (ctx.path === '/sign-in/email') {
        const email = typeof ctx.body?.email === 'string' ? ctx.body.email : '';
        const newSession = ctx.context.newSession;
        const succeeded = Boolean(newSession);
        if (email) {
          await recordLoginAttempt({ identifier: email, ipAddress, succeeded }).catch(() => {});
        }
        if (newSession && isBreakGlassEmail(newSession.user.email)) {
          await db
            .update(sessions)
            .set({ authMethod: 'break_glass' })
            .where(eq(sessions.id, newSession.session.id))
            .catch(() => {});
          await db
            .insert(auditLog)
            .values({
              actorType: 'user',
              actorUserId: newSession.user.id,
              actorIp: ipAddress,
              action: 'auth.break_glass.sign_in',
              resourceType: 'session',
              resourceId: newSession.session.id,
              afterJson: { email: newSession.user.email } as never,
            })
            .catch(() => {});
        }
        return;
      }

      // Tag SAML / OIDC SSO sessions so session policy knows the auth method
      // and provider (for optional IdP MFA trust and audit traceability).
      if (
        ctx.path.startsWith('/sso/saml2/sp/acs/') ||
        ctx.path.startsWith('/sso/callback/')
      ) {
        const newSession = ctx.context.newSession;
        if (newSession) {
          const isSaml = ctx.path.startsWith('/sso/saml2/sp/acs/');
          const providerId = ctx.path.split('/').pop() ?? null;
          await db
            .update(sessions)
            .set({
              authMethod: isSaml ? 'sso_saml' : 'sso_oidc',
              ssoProviderId: providerId,
            })
            .where(eq(sessions.id, newSession.session.id))
            .catch(() => {});
        }
        return;
      }

      if (ctx.path !== '/magic-link/verify') return;
      const data = ctx.context.newSession;
      if (!data?.user.twoFactorEnabled) {
        if (data) {
          await db
            .update(sessions)
            .set({ authMethod: 'magic_link' })
            .where(eq(sessions.id, data.session.id))
            .catch(() => {});
        }
        return;
      }

      const maxAge = 600;
      const twoFactorCookie = ctx.context.createAuthCookie('two_factor', { maxAge });
      const identifier = `2fa-${crypto.randomBytes(12).toString('hex')}`;
      const expiresAt = new Date(Date.now() + maxAge * 1000);
      await ctx.context.internalAdapter.deleteSession(data.session.token);
      ctx.context.setNewSession(null);
      const sessionCookie = ctx.context.authCookies.sessionToken;
      ctx.setCookie(sessionCookie.name, '', { ...sessionCookie.attributes, maxAge: 0 });
      await ctx.context.internalAdapter.createVerificationValue({
        value: data.user.id,
        identifier,
        expiresAt,
      });
      await ctx.context.internalAdapter.createVerificationValue({
        value: '0',
        identifier: `2fa-attempts-${identifier}`,
        expiresAt,
      });
      await ctx.setSignedCookie(
        twoFactorCookie.name,
        identifier,
        ctx.context.secret,
        twoFactorCookie.attributes,
      );
      throw ctx.redirect(`${ctx.context.baseURL}/mfa/challenge`);
    }),
  },

  plugins: [
    twoFactor({
      issuer: 'OakAttest',
      otpOptions: { period: 30, digits: 6 },
    }),
    magicLink({
      expiresIn: 60 * 60 * 72,
      disableSignUp: !isPublicSignupEnabled(),
      sendMagicLink: async ({ email, url }) => {
        await sendMagicLinkEmail({ to: email, url });
      },
    }),
    ...(!isAirGappedMode()
      ? [
          haveIBeenPwned({
            customPasswordCompromisedMessage:
              'This password has appeared in known data breaches. Choose another.',
          }),
        ]
      : []),
    admin(),
    passkey({
      rpName: 'OakAttest',
    }),
    sso({
      defaultSSO: buildDefaultSsoList(),
      providersLimit: 0,
      provisionUserOnEveryLogin: true,
      domainVerification: {
        enabled: process.env.SSO_REQUIRE_DNS_DOMAIN_VERIFICATION === 'true',
      },
      schema: {
        ssoProvider: {
          modelName: 'ssoProvider',
          fields: {
            providerId: 'provider_id',
            organizationId: 'tenant_id',
            userId: 'user_id',
            issuer: 'issuer',
            domain: 'domain',
            domainVerified: 'domain_verified',
            oidcConfig: 'oidc_config',
            samlConfig: 'saml_config',
          },
        },
      },
      saml: {
        enableInResponseToValidation: true,
        allowIdpInitiated: process.env.SSO_SAML_ALLOW_IDP_INITIATED === 'true',
        requireTimestamps: true,
        clockSkew: 120_000,
        algorithms: {
          onDeprecated: 'reject',
        },
        enableSingleLogout: true,
        wantLogoutRequestSigned: true,
        wantLogoutResponseSigned: true,
      },
      resolveUser: async (input) => {
        const email = input.providerUser.email?.trim().toLowerCase();
        if (!email) {
          return {
            action: 'reject',
            code: 'SSO_EMAIL_MISSING',
            message: 'Identity provider did not return an email address.',
          };
        }

        const provider = await findSsoProviderById(input.providerId);
        if (!provider || !provider.enabled) {
          return {
            action: 'reject',
            code: 'SSO_PROVIDER_DISABLED',
            message: 'This SSO provider is not enabled.',
          };
        }

        // Critical cross-tenant security boundary: an IdP registered for
        // tenant A's domain can NEVER authenticate or link a user on another
        // organisation's domain.
        if (!emailMatchesAllowedDomains(email, provider.allowedDomains)) {
          return {
            action: 'reject',
            code: 'SSO_DOMAIN_MISMATCH',
            message: `Email domain is not authorised for ${provider.displayName}.`,
          };
        }

        // For OIDC, require verified email claim unless linking an existing
        // domain-matched user via a trusted enterprise tenant IdP.
        if (input.protocol === 'oidc' && !input.providerUser.emailVerified) {
          return {
            action: 'reject',
            code: 'SSO_EMAIL_UNVERIFIED',
            message: 'Your identity provider must assert a verified email address.',
          };
        }

        const [existingUser] = await db
          .select({
            id: users.id,
            banned: users.banned,
            disabledAt: users.disabledAt,
          })
          .from(users)
          .where(eq(users.email, email))
          .limit(1);

        if (existingUser) {
          if (existingUser.banned || existingUser.disabledAt) {
            return {
              action: 'reject',
              code: 'USER_DISABLED',
              message: 'This account has been disabled.',
            };
          }
          return {
            action: 'link',
            userId: existingUser.id,
            profile: 'update',
          };
        }

        if (!provider.jitProvisioning && !(await emailHasOpenInvite(email))) {
          return {
            action: 'reject',
            code: 'SSO_JIT_DISABLED',
            message:
              'Just-in-time provisioning is disabled for this workspace. Ask an administrator for an invitation.',
          };
        }

        return { action: 'continue' };
      },
      provisionUser: async ({ user, userInfo, provider }) => {
        const protocol = provider.samlConfig ? 'saml' : 'oidc';
        await syncSsoUserProvisioning({
          userId: user.id,
          email: user.email,
          providerId: provider.providerId,
          protocol,
          issuer: provider.issuer,
          claims: userInfo ?? {},
        });
      },
    }),
  ],
});

export type Auth = typeof auth;
