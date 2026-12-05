# Customer-Tenant AWS Deployment (Terraform)

Deploy OakAttest directly inside a customer's AWS account so assessment evidence, findings, SSP artefacts, and audit logs never leave the customer's cloud boundary.

## Security Architecture

- **Private by default**: Internal ALB (`internal_alb = true`), ECS Fargate tasks in private subnets (`assign_public_ip = false`), RDS PostgreSQL in isolated DB subnets.
- **Zero static cloud keys**: ECS Task Role grants least-privilege access to the dedicated S3 evidence bucket and KMS keys via `S3_USE_DEFAULT_CREDENTIAL_CHAIN=true`.
- **Privilege-separated database roles**: Running web tasks only receive the least-privilege `oakattest_app` connection string (enforcing Postgres RLS and append-only `audit_log`). The owner `DATABASE_MIGRATION_URL` lives in a separate Secrets Manager secret readable only by the one-shot migration task.
- **Customer-managed encryption & HSM signing**: Dedicated KMS CMKs for RDS/S3/Secrets/Logs plus an asymmetric `RSA_3072` `SIGN_VERIFY` KMS key for cryptographic IRAP certification bundle signatures.
- **Enterprise SAML 2.0 / OIDC SSO**: Enforces `SSO_ENFORCE_ONLY=true` with SAML2Int strict defaults (`InResponseTo`, mandatory signed assertions, SHA-256+, timestamps required).
- **SIEM-ready audit trail**: `AUDIT_LOG_STDOUT=true` streams JSON audit records to KMS-encrypted CloudWatch Logs (365-day retention) for AWS Security Lake or Splunk/Sentinel ingestion.

## Quickstart

1. Mirror the signed multi-arch container image (`ghcr.io/jusso-dev/oakattest:main`) into the customer's private Amazon ECR repository.
2. Copy `terraform.tfvars.example` to `terraform.tfvars` and fill in the customer VPC, subnets, ACM certificate ARN, and domain.
3. Deploy the infrastructure:
   ```bash
   terraform init
   terraform plan -out tfplan
   terraform apply tfplan
   ```
4. Run the one-shot database migration task using the command printed by `terraform output -raw run_migration_command`.
5. Register the SAML Service Provider URLs printed by `terraform output saml_service_provider_urls` in **AWS IAM Identity Center** (or Entra ID / Okta):
   - **Application ACS URL**: `acs_url`
   - **Application SAML audience**: `sp_entity_id`
   - **Attribute mappings**: `Subject` → `${user:email}`, `email` → `${user:email}`, `name` → `${user:name}`, `groups` → group membership attribute.
6. Base64-encode the downloaded IdP SAML Metadata XML (`base64 -w0 idp-metadata.xml`), set `sso_bootstrap_saml_metadata_xml_base64`, and re-apply `terraform apply` (or register the IdP inside **Tenant admin → Enterprise SSO**).
