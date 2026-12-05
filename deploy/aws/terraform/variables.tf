variable "name_prefix" {
  description = "Short resource name prefix (lowercase letters, numbers, hyphens)."
  type        = string
  default     = "oakattest"
}

variable "environment" {
  description = "Deployment environment label (e.g. prod, irap-prod, staging)."
  type        = string
  default     = "prod"
}

variable "aws_region" {
  description = "Target AWS region inside the customer account (Australian IRAP default: ap-southeast-2)."
  type        = string
  default     = "ap-southeast-2"
}

variable "vpc_id" {
  description = "Existing customer VPC ID."
  type        = string
}

variable "alb_subnet_ids" {
  description = "Subnet IDs for the Application Load Balancer (private subnets when internal_alb=true)."
  type        = list(string)
}

variable "app_subnet_ids" {
  description = "Private subnet IDs for ECS Fargate tasks."
  type        = list(string)
}

variable "db_subnet_ids" {
  description = "Isolated private subnet IDs for RDS PostgreSQL."
  type        = list(string)
}

variable "internal_alb" {
  description = "Deploy an internal-only ALB reachable via customer VPN/Direct Connect/PrivateLink. Recommended true for IRAP assessments."
  type        = bool
  default     = true
}

variable "alb_ingress_cidrs" {
  description = "CIDR blocks permitted to reach the ALB over HTTPS (443)."
  type        = list(string)
  default     = ["10.0.0.0/8"]
}

variable "app_domain" {
  description = "Canonical HTTPS hostname for OakAttest (e.g. irap.customer.gov.au)."
  type        = string
}

variable "acm_certificate_arn" {
  description = "ACM TLS certificate ARN matching app_domain."
  type        = string
}

variable "container_image" {
  description = "Pinned container image digest or tag (recommended: mirrored into customer ECR)."
  type        = string
  default     = "ghcr.io/jusso-dev/oakattest:main"
}

variable "cpu" {
  description = "Fargate task CPU units (e.g. 1024 = 1 vCPU)."
  type        = number
  default     = 1024
}

variable "memory" {
  description = "Fargate task memory in MiB."
  type        = number
  default     = 2048
}

variable "desired_count" {
  description = "Number of web replicas behind the ALB."
  type        = number
  default     = 2
}

variable "db_instance_class" {
  description = "RDS PostgreSQL instance class."
  type        = string
  default     = "db.t4g.medium"
}

variable "db_allocated_storage_gb" {
  description = "Initial RDS storage allocation in GiB."
  type        = number
  default     = 50
}

variable "db_multi_az" {
  description = "Enable Multi-AZ high availability on RDS PostgreSQL."
  type        = bool
  default     = true
}

variable "db_backup_retention_days" {
  description = "Automated RDS backup retention in days (ISM recommended >= 35)."
  type        = number
  default     = 35
}

variable "enable_s3_object_lock" {
  description = "Enable S3 Object Lock for immutable evidence storage."
  type        = bool
  default     = true
}

variable "enable_bedrock" {
  description = "Grant the ECS task role permission to invoke Amazon Bedrock in-region for Burl AI."
  type        = bool
  default     = false
}

variable "bedrock_model_id" {
  description = "Bedrock model or AU inference profile ID when enable_bedrock=true."
  type        = string
  default     = "au.anthropic.claude-haiku-4-5-20251001-v1:0"
}

variable "air_gapped" {
  description = "Disable outbound internet calls (HIBP password API and public GitHub ISM release sync)."
  type        = bool
  default     = false
}

variable "sso_enforce_only" {
  description = "Enforce enterprise SSO-only authentication (blocks password and magic-link sign-in)."
  type        = bool
  default     = true
}

variable "sso_break_glass_emails" {
  description = "Optional comma-separated emergency break-glass emails (audited on every login)."
  type        = string
  default     = ""
}

variable "sso_bootstrap_enabled" {
  description = "Pre-configure an enterprise SAML 2.0 or OIDC SSO provider at boot via environment variables."
  type        = bool
  default     = false
}

variable "sso_bootstrap_provider_id" {
  description = "Provider slug for the bootstrapped SSO IdP (e.g. aws-iam-identity-center or entra-id)."
  type        = string
  default     = "aws-iam-identity-center"
}

variable "sso_bootstrap_protocol" {
  description = "Protocol for bootstrapped SSO provider: saml or oidc."
  type        = string
  default     = "saml"
  validation {
    condition     = contains(["saml", "oidc"], var.sso_bootstrap_protocol)
    error_message = "sso_bootstrap_protocol must be 'saml' or 'oidc'."
  }
}

variable "sso_bootstrap_display_name" {
  description = "Display label shown on the OakAttest sign-in page."
  type        = string
  default     = "AWS IAM Identity Center"
}

variable "sso_bootstrap_domains" {
  description = "Comma-separated corporate email domains permitted for the bootstrapped SSO provider."
  type        = string
  default     = ""
}

variable "sso_bootstrap_saml_metadata_xml_base64" {
  description = "Base64-encoded SAML 2.0 IdP Federation Metadata XML (from AWS IAM Identity Center / Entra ID / Okta)."
  type        = string
  default     = ""
  sensitive   = true
}

variable "sso_bootstrap_oidc_issuer" {
  description = "OIDC issuer URL when sso_bootstrap_protocol=oidc."
  type        = string
  default     = ""
}

variable "sso_bootstrap_oidc_client_id" {
  description = "OIDC client ID when sso_bootstrap_protocol=oidc."
  type        = string
  default     = ""
}

variable "sso_bootstrap_oidc_client_secret" {
  description = "OIDC client secret when sso_bootstrap_protocol=oidc (stored in Secrets Manager)."
  type        = string
  default     = ""
  sensitive   = true
}

variable "sso_bootstrap_jit_provisioning" {
  description = "Allow Just-in-Time account creation for domain-verified SSO users."
  type        = bool
  default     = false
}

variable "sso_bootstrap_default_role" {
  description = "Default tenant role for JIT users: none, assessor_admin, or tenant_owner."
  type        = string
  default     = "none"
}

variable "sso_bootstrap_group_claim" {
  description = "SAML attribute or OIDC claim carrying group memberships."
  type        = string
  default     = "groups"
}

variable "sso_bootstrap_group_role_mapping_json" {
  description = "JSON object mapping IdP group IDs/names to tenant_owner or assessor_admin."
  type        = string
  default     = "{}"
}

variable "sso_bootstrap_trust_idp_mfa" {
  description = "Trust IdP-enforced MFA (e.g. AWS IAM Identity Center / Entra Conditional Access) to satisfy OakAttest MFA policy."
  type        = bool
  default     = true
}

variable "tags" {
  description = "Additional AWS tags applied to all resources."
  type        = map(string)
  default     = {}
}
