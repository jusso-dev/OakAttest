ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "auth_method" text NOT NULL DEFAULT 'password';
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "sso_provider_id" text;

CREATE TABLE IF NOT EXISTS "sso_providers" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "provider_id" text NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "user_id" uuid REFERENCES "users"("id") ON DELETE set null,
  "issuer" text NOT NULL,
  "domain" text NOT NULL,
  "allowed_domains" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "domain_verified" boolean NOT NULL DEFAULT false,
  "protocol" text NOT NULL DEFAULT 'saml',
  "display_name" text NOT NULL,
  "enabled" boolean NOT NULL DEFAULT true,
  "enforce_sso" boolean NOT NULL DEFAULT false,
  "jit_provisioning" boolean NOT NULL DEFAULT false,
  "default_role" text NOT NULL DEFAULT 'none',
  "group_claim" text NOT NULL DEFAULT 'groups',
  "group_role_mapping" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "trust_idp_mfa" boolean NOT NULL DEFAULT false,
  "oidc_config" text,
  "saml_config" text,
  "cert_expires_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "sso_providers_provider_id_uq"
  ON "sso_providers" USING btree ("provider_id");
CREATE INDEX IF NOT EXISTS "sso_providers_tenant_idx"
  ON "sso_providers" USING btree ("tenant_id");
CREATE INDEX IF NOT EXISTS "sso_providers_domain_idx"
  ON "sso_providers" USING btree ("domain");
