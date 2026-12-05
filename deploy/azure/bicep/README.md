# Customer-Tenant Azure Deployment (Bicep)

Deploy OakAttest directly inside a customer's Microsoft Azure subscription so all IRAP assessment artefacts, evidence files, findings, and audit logs remain inside the customer's tenant and VNet boundary.

## Security Architecture

- **Private VNet integration**: Azure Container Apps Environment (`internalOnly = true` by default) and Azure Database for PostgreSQL Flexible Server in dedicated delegated subnets with Private DNS (`privatelink.postgres.database.azure.com`).
- **Zero static cloud keys**:
  - Azure Storage disables shared-key access (`allowSharedKeyAccess: false`) and public blob access (`allowBlobPublicAccess: false`). The Container App authenticates exclusively via User-Assigned Managed Identity (`Storage Blob Data Contributor` + `Storage Blob Delegator`) and mints short-lived User Delegation SAS URLs for evidence uploads/downloads.
  - Azure Key Vault uses RBAC-only authorization (`enableRbacAuthorization: true`) with soft delete (90 days) and purge protection.
- **Privilege-separated database roles**: Two distinct User-Assigned Managed Identities separate `ca-oakattest-web` (which only accesses `oakattest_app` DB credentials — enforcing Postgres RLS and append-only `audit_log`) from `job-oakattest-migrate` (one-shot Container Apps Job holding owner migration credentials).
- **Azure Key Vault HSM/RSA-3072 Certification Signing**: Automatically creates an asymmetric RSA-3072 signing key (`oakattest-certification-signing`) and grants the web identity `Key Vault Crypto User` (sign/verify only; private key never leaves Key Vault).
- **Microsoft Entra ID SAML 2.0 / OIDC SSO**: Supports `SSO_ENFORCE_ONLY=true`, Entra Conditional Access MFA trust, and Entra Security Group Object ID → OakAttest role mapping.
- **Microsoft Sentinel ready**: `AUDIT_LOG_STDOUT=true` streams JSON audit records to Log Analytics (365-day retention).

## Quickstart

1. Mirror the signed multi-arch container image (`ghcr.io/jusso-dev/oakattest:main`) into the customer's Azure Container Registry (ACR).
2. Create a resource group in `australiaeast` (or `australiasoutheast`):
   ```bash
   az group create --name rg-oakattest-prod --location australiaeast
   ```
3. Generate high-entropy deployment secrets and deploy:
   ```bash
   export OAK_DB_ADMIN_PASSWORD=$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9')
   export OAK_DB_APP_PASSWORD=$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9')
   export OAK_BETTER_AUTH_SECRET=$(openssl rand -hex 32)
   export OAK_CRON_SECRET=$(openssl rand -hex 24)
   export OAK_ENTRA_METADATA_B64="" # fill after step 5

   cp main.bicepparam.example main.bicepparam
   # Edit main.bicepparam with customer domain, ACR image, and Entra ID group mappings
   az deployment group create \
     --resource-group rg-oakattest-prod \
     --template-file main.bicep \
     --parameters main.bicepparam
   ```
4. Execute the one-shot database migration job (applies Drizzle migrations, `oakattest_app` grants, append-only `audit_log` triggers, Postgres RLS policies, and framework seeds):
   ```bash
   az containerapp job start \
     --resource-group rg-oakattest-prod \
     --name job-oakattest-prod-migrate
   ```
5. Register the SAML 2.0 Enterprise Application in **Microsoft Entra ID**:
   - **Identifier (Entity ID)**: `samlSpEntityId` output
   - **Reply URL (Assertion Consumer Service URL)**: `samlAcsUrl` output
   - **Logout URL**: `samlSloUrl` output
   - **Attributes & Claims**: include `email`, `name`, and **Group claim** (Security groups → Group ID).
   - Assign Conditional Access policy requiring phishing-resistant MFA (FIDO2 / Authenticator).
   - Download **Federation Metadata XML**, base64-encode it (`base64 -w0 metadata.xml`), export as `OAK_ENTRA_METADATA_B64`, and re-run `az deployment group create` (or configure inside **Tenant admin → Enterprise SSO**).
