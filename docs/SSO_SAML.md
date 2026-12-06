# Enterprise SSO (SAML 2.0 & OIDC)

OakAttest supports enterprise Single Sign-On using **SAML 2.0** and **OpenID Connect (OIDC)** so assessor firms and customer organisations can enforce corporate identity governance, phishing-resistant MFA, Conditional Access, and instant offboarding through **Microsoft Entra ID**, **AWS IAM Identity Center**, **Okta**, **PingFederate**, or **ADFS**.

## Security Guarantees

| Control | Implementation |
| --- | --- |
| **SAML2Int hardened profile** | `wantAssertionsSigned: true`, `InResponseTo` replay validation enabled (`enableInResponseToValidation: true`), `NotBefore`/`NotOnOrAfter` timestamps required (`requireTimestamps: true`, 2-minute clock skew), IdP-initiated unsolicited assertions disabled by default (`allowIdpInitiated: false`). |
| **Cryptographic algorithm enforcement** | Rejects deprecated SAML algorithms (`SHA-1`, `RSA-SHA1`, `RSA 1.5`, `3DES`) via `algorithms.onDeprecated: 'reject'`. Enforces `RSA-SHA256` and `SHA-256` digests. |
| **XXE protection** | SAML IdP metadata XML rejects any `<!DOCTYPE>` or `<!ENTITY>` declarations before parsing. |
| **Certificate lifecycle checks** | X.509 signing certificates are parsed with Node `crypto.X509Certificate`; expired certificates are rejected at save time and expiry countdowns surface in **Tenant admin → Enterprise SSO**. |
| **OIDC PKCE + verified email** | All OIDC connections require HTTPS discovery/issuer URLs, Authorization Code + PKCE (`S256`), and verified email assertions (`email_verified: true`). |
| **Cross-tenant domain fencing & ownership proof** | Persisted tenant SSO providers must prove domain control via DNS TXT (`_oakattest-sso.<domain> = oakattest-domain-verify=<hmac>`) or Platform Admin air-gapped attestation before authenticating or linking existing accounts (`SSO_DOMAIN_UNVERIFIED`). Every SSO login runs inside a native PostgreSQL transaction (`drizzleAdapter(..., { transaction: true })`) and enforces exact email-domain membership in `allowed_domains`. |
| **RBAC-gated provider lifecycle** | Raw Better Auth `/api/auth/sso/register|update-provider|delete-provider` endpoints are blocked. Only `tenant_owner` users (via `ACTIONS.tenantManageSso`) or infrastructure environment variables (`SSO_BOOTSTRAP_*`) may manage SSO providers. Every mutation is written to the append-only `audit_log`. |
| **Least-privilege JIT & group mapping** | Just-in-Time provisioning is disabled by default (`jitProvisioning: false`, `defaultRole: 'none'`). When enabled, corporate security groups map explicitly to `assessor_admin` or `tenant_owner`. The sole remaining `tenant_owner` cannot be accidentally demoted via a group claim sync. |
| **SSO-only lockdown & audited break-glass** | Setting `SSO_ENFORCE_ONLY=true` (deployment-wide) or `enforceSso: true` (per domain) blocks email/password, password reset, and magic-link sign-in. Optional `SSO_BREAK_GLASS_EMAILS` emergency accounts remain subject to MFA and write `auth.break_glass.sign_in` audit records. |
| **Brute-force lockout** | Failed password logins are tracked in `login_attempts` (5 failed attempts within 15 minutes triggers a 15-minute lockout). |

## Service Provider Endpoints

For a provider with slug `<providerId>` on origin `https://<host>`:

- **SAML SP Entity ID / Metadata XML**: `https://<host>/api/auth/sso/saml2/sp/metadata?providerId=<providerId>`
- **SAML Assertion Consumer Service (ACS / Reply URL)**: `https://<host>/api/auth/sso/saml2/sp/acs/<providerId>`
- **SAML Single Logout (SLO) URL**: `https://<host>/api/auth/sso/saml2/sp/slo/<providerId>`
- **OIDC Redirect URI**: `https://<host>/api/auth/sso/callback/<providerId>`

## Configuration Guide: Microsoft Entra ID (SAML 2.0)

1. In the **Microsoft Entra admin center**, navigate to **Identity → Applications → Enterprise applications → New application → Create your own application** (Non-gallery).
2. Open **Single sign-on → SAML** and set:
   - **Identifier (Entity ID)**: `https://<host>/api/auth/sso/saml2/sp/metadata?providerId=entra-id`
   - **Reply URL (ACS URL)**: `https://<host>/api/auth/sso/saml2/sp/acs/entra-id`
   - **Logout URL**: `https://<host>/api/auth/sso/saml2/sp/slo/entra-id`
3. Under **Attributes & Claims**:
   - Ensure `email` (`user.mail` or `user.userprincipalname`) and `name` (`user.displayname`) are emitted.
   - Add a **Group claim** → **Groups assigned to the application** (or Security groups) emitting **Group ID** (`http://schemas.microsoft.com/ws/2008/06/identity/claims/groups`).
4. Assign your Entra ID security groups (e.g. `OakAttest-Owners`, `OakAttest-Assessors`) to the Enterprise Application and attach a **Conditional Access** policy enforcing phishing-resistant MFA (FIDO2 / Microsoft Authenticator).
5. Download **Federation Metadata XML** and either:
   - Paste it into **Tenant admin → Enterprise SSO** in OakAttest, or
   - Base64-encode it (`base64 -w0 metadata.xml`) and supply it to `SSO_BOOTSTRAP_SAML_METADATA_XML_BASE64` in Azure Bicep (`deploy/azure/bicep/`) or AWS Terraform (`deploy/aws/terraform/`).

## Configuration Guide: AWS IAM Identity Center (SAML 2.0)

1. In **AWS IAM Identity Center**, choose **Applications → Add application → Add custom SAML 2.0 application**.
2. Set **Application metadata**:
   - **Application ACS URL**: `https://<host>/api/auth/sso/saml2/sp/acs/aws-iam-identity-center`
   - **Application SAML audience**: `https://<host>/api/auth/sso/saml2/sp/metadata?providerId=aws-iam-identity-center`
3. Configure **Attribute mappings**:
   - `Subject` → `${user:email}` (format: `emailAddress`)
   - `email` → `${user:email}`
   - `name` → `${user:name}`
   - `groups` → `${user:groups}` (or custom group attribute)
4. Download the **IAM Identity Center SAML metadata file**, assign your assessor/customer groups, and import it into OakAttest via **Tenant admin → Enterprise SSO** or `sso_bootstrap_saml_metadata_xml_base64` in `deploy/aws/terraform/`.

## Infrastructure-Managed (Zero Click-Ops) Bootstrap

For automated customer-tenant deployments, set `SSO_BOOTSTRAP_ENABLED=true` along with `SSO_ENFORCE_ONLY=true`. See `.env.example`, `deploy/aws/terraform/terraform.tfvars.example`, and `deploy/azure/bicep/main.bicepparam.example` for complete templates.

## Audit Events

All SSO lifecycle and sign-in actions are recorded in the append-only `audit_log` table (and streamed as JSON to stdout when `AUDIT_LOG_STDOUT=true`):

- `tenant.sso_provider.create` / `tenant.sso_provider.update` / `tenant.sso_provider.enable` / `tenant.sso_provider.disable` / `tenant.sso_provider.delete`
- `auth.sso.sign_in`
- `auth.sso.jit_provision`
- `auth.sso.role_sync`
- `auth.break_glass.sign_in`
