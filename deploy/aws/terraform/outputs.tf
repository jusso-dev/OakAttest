output "alb_dns_name" {
  description = "ALB DNS name (create a Route 53 ALIAS / CNAME record for app_domain pointing here)."
  value       = aws_lb.app.dns_name
}

output "evidence_bucket_name" {
  description = "Encrypted S3 bucket for IRAP evidence and exported artefacts."
  value       = aws_s3_bucket.evidence.bucket
}

output "certification_signing_kms_key_arn" {
  description = "Asymmetric RSA-3072 KMS key ARN used to sign IRAP certification bundles."
  value       = aws_kms_key.signing.arn
}

output "ecs_cluster_name" {
  value = aws_ecs_cluster.app.name
}

output "migration_task_definition_arn" {
  description = "Run this one-shot Fargate task on initial deploy and after upgrades to apply migrations and Postgres RLS grants."
  value       = aws_ecs_task_definition.migrate.arn
}

output "saml_service_provider_urls" {
  description = "Register these Service Provider URLs in AWS IAM Identity Center, Entra ID, or Okta."
  value = {
    sp_entity_id  = "https://${var.app_domain}/api/auth/sso/saml2/sp/metadata?providerId=${var.sso_bootstrap_provider_id}"
    acs_url       = "https://${var.app_domain}/api/auth/sso/saml2/sp/acs/${var.sso_bootstrap_provider_id}"
    slo_url       = "https://${var.app_domain}/api/auth/sso/saml2/sp/slo/${var.sso_bootstrap_provider_id}"
    metadata_url  = "https://${var.app_domain}/api/auth/sso/saml2/sp/metadata?providerId=${var.sso_bootstrap_provider_id}"
    oidc_callback = "https://${var.app_domain}/api/auth/sso/callback/${var.sso_bootstrap_provider_id}"
  }
}

output "run_migration_command" {
  description = "AWS CLI command to execute the one-shot database migration task."
  value       = "aws ecs run-task --region ${var.aws_region} --cluster ${aws_ecs_cluster.app.name} --launch-type FARGATE --task-definition ${aws_ecs_task_definition.migrate.arn} --network-configuration 'awsvpcConfiguration={subnets=[${join(",", var.app_subnet_ids)}],securityGroups=[${aws_security_group.ecs.id}],assignPublicIp=DISABLED}'"
}
