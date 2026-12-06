# Enterprise Customer-Tenant Deployment Guide (AWS & Azure)

Many government agencies, defence suppliers, financial institutions, and regulated enterprises require IRAP evidence, System Security Plans (SSPs), vulnerability scans, and findings to **remain strictly inside the customer's own AWS account or Azure subscription**.

OakAttest is built to be deployed directly into a customer's cloud tenant by an assessor firm or the customer's cloud platform team with **zero static cloud credentials**, **strict network isolation**, **customer-managed encryption & signing keys**, and **enforced enterprise SSO (SAML 2.0 / OIDC)**.

## Deployment Packs

| Target Cloud | IaC Location | Compute | Database | Evidence Storage | Signing Keys | Identity |
| --- | --- | --- | --- | --- | --- | --- |
| **AWS** | [`deploy/aws/terraform/`](../deploy/aws/terraform/) | ECS Fargate (private subnets) + Internal ALB (TLS 1.3) | RDS PostgreSQL 17 (Multi-AZ, KMS, `rds.force_ssl=1`) | S3 (SSE-KMS CMK, Object Lock, TLS-only, Public Access Blocked) | AWS KMS asymmetric `RSA_3072` (`RSASSA_PSS_SHA_256`) | AWS IAM Identity Center / Entra ID / Okta (SAML 2.0 or OIDC) |
| **Azure** | [`deploy/azure/bicep/`](../deploy/azure/bicep/) | Azure Container Apps (VNet-integrated, internal ingress) | Azure Database for PostgreSQL Flexible Server (private VNet, TLS) | Azure Blob Storage (Managed Identity RBAC, `allowSharedKeyAccess=false`, User Delegation SAS) | Azure Key Vault asymmetric `RSA-3072` (`PS256`) | Microsoft Entra ID (SAML 2.0 or OIDC) + Conditional Access |

## Defence-in-Depth Controls

### 1. Zero Static Cloud Credentials
- **AWS**: Set `S3_USE_DEFAULT_CREDENTIAL_CHAIN=true` so ECS Task Roles / IRSA supply short-lived STS credentials for S3, KMS, and optional Bedrock.
- **Azure**: Set `STORAGE_PROVIDER=azure` and `AZURE_STORAGE_ACCOUNT_NAME` (without keys or connection strings) so `DefaultAzureCredential` uses the User-Assigned Managed Identity for Azure Blob Storage (with User Delegation SAS) and Azure Key Vault cryptographic signing.

### 2. Database Role Separation & Row-Level Security
- Both IaC packs deploy **two separate execution paths**:
  1. **One-shot Migration Task / Job** (`MIGRATION_ONLY=true`): holds `DATABASE_MIGRATION_URL` (schema owner), applies Drizzle migrations, configures the least-privilege `oakattest_app` role (`NOBYPASSRLS`), enforces append-only triggers on `audit_log`, and applies Postgres Row-Level Security (`db/migrations/post/rls_policies.sql`).
  2. **Running Web Replicas** (`RUN_MIGRATIONS=false`): receive **only** `DATABASE_URL` authenticated as `oakattest_app`. Even if the web container were compromised, it cannot alter schema, bypass RLS, or `UPDATE`/`DELETE` audit log entries.
- Multi-replica starts and scheduled jobs coordinate with PostgreSQL advisory locks (`pg_advisory_lock` / `pg_try_advisory_lock`) so concurrent replicas never race.

### 3. Network Isolation & Air-Gapped / Zero-Egress Mode
- Both packs default to **internal-only ingress** (`internal_alb = true` on AWS, `internalOnly = true` on Azure) reachable exclusively over corporate VPN, Direct Connect / ExpressRoute, or PrivateLink.
- Set `AIR_GAPPED=true` in egress-restricted customer environments to automatically disable outbound HaveIBeenPwned API lookups and public GitHub ISM catalogue polling. Frameworks can be imported offline from bundled OSCAL catalogues or signed internal artefacts.
- Set `TRUSTED_PROXY_COUNT=1` and `TRUST_CLOUDFLARE_HEADERS=false` behind AWS ALB or Azure Container Apps / Application Gateway so `X-Forwarded-For` cannot be spoofed against tenant IP allowlists.

### 4. Supply-Chain & Container Hardening
- Official images are published multi-arch (`linux/amd64,linux/arm64`) with SLSA provenance and SBOM attestations to `ghcr.io/jusso-dev/oakattest`.
- For customer deployments, mirror the verified digest into the customer's private **Amazon ECR** or **Azure Container Registry (ACR)** before applying Terraform/Bicep.
- The container runs as non-root user `node` with dedicated liveness (`/api/health/live`) and readiness (`/api/health`) endpoints.

### 5. SIEM & Audit Log Streaming
- Enable `AUDIT_LOG_STDOUT=true` (enabled by default in both IaC packs) so every audit event is written both to the append-only PostgreSQL `audit_log` table and as single-line structured JSON (`event: "oakattest.audit"`) to stdout for native ingestion into **AWS CloudWatch Logs / Security Lake** and **Azure Log Analytics / Microsoft Sentinel**.

## Pre-Deployment Verification

Before handing a deployment over to assessors or client stakeholders, run the built-in preflight validator against the target environment:

```bash
npm run deploy:preflight
```

The preflight checks authentication secret entropy, canonical HTTPS origin, closed public signup, PostgreSQL TLS enforcement, cloud object storage credentials, bootstrapped SSO configuration, HSM/KMS signing key validity, reverse-proxy trust configuration, and air-gapped flags without printing any secret material.
