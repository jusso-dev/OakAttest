data "aws_caller_identity" "current" {}

locals {
  prefix   = "${var.name_prefix}-${var.environment}"
  base_url = "https://${var.app_domain}"
}

# ── KMS Customer-Managed Keys ─────────────────────────────────────────────────

resource "aws_kms_key" "data" {
  description             = "OakAttest ${var.environment} CMK for RDS, S3 evidence, Secrets Manager, and CloudWatch Logs"
  deletion_window_in_days = 30
  enable_key_rotation     = true

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "EnableAccountAdmin"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "AllowCloudWatchLogs"
        Effect    = "Allow"
        Principal = { Service = "logs.${var.aws_region}.amazonaws.com" }
        Action = [
          "kms:Encrypt*",
          "kms:Decrypt*",
          "kms:ReEncrypt*",
          "kms:GenerateDataKey*",
          "kms:Describe*",
        ]
        Resource = "*"
        Condition = {
          ArnEquals = {
            "kms:EncryptionContext:aws:logs:arn" = "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:/ecs/${local.prefix}"
          }
        }
      }
    ]
  })
}

resource "aws_kms_alias" "data" {
  name          = "alias/${local.prefix}-data"
  target_key_id = aws_kms_key.data.key_id
}

# Asymmetric RSA-3072 key for cryptographic IRAP certification bundle signing.
resource "aws_kms_key" "signing" {
  description              = "OakAttest ${var.environment} asymmetric RSA-3072 key for certification bundle signing"
  customer_master_key_spec = "RSA_3072"
  key_usage                = "SIGN_VERIFY"
  deletion_window_in_days  = 30
}

resource "aws_kms_alias" "signing" {
  name          = "alias/${local.prefix}-signing"
  target_key_id = aws_kms_key.signing.key_id
}

# ── S3 Evidence Bucket (SSE-KMS + TLS-only + Block Public Access) ─────────────

resource "aws_s3_bucket" "evidence" {
  bucket              = "${local.prefix}-evidence-${data.aws_caller_identity.current.account_id}"
  object_lock_enabled = var.enable_s3_object_lock
}

resource "aws_s3_bucket_public_access_block" "evidence" {
  bucket                  = aws_s3_bucket.evidence.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "evidence" {
  bucket = aws_s3_bucket.evidence.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "evidence" {
  bucket = aws_s3_bucket.evidence.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.data.arn
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_policy" "evidence_tls_only" {
  bucket = aws_s3_bucket.evidence.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource = [
          aws_s3_bucket.evidence.arn,
          "${aws_s3_bucket.evidence.arn}/*",
        ]
        Condition = {
          Bool = { "aws:SecureTransport" = "false" }
        }
      }
    ]
  })
}

# ── Secrets (Generated in AWS Secrets Manager, encrypted with CMK) ────────────

resource "random_password" "db_admin" {
  length  = 32
  special = false
}

resource "random_password" "db_app" {
  length  = 32
  special = false
}

resource "random_password" "better_auth_secret" {
  length  = 64
  special = false
}

resource "random_password" "cron_secret" {
  length  = 48
  special = false
}

resource "aws_secretsmanager_secret" "app" {
  name                    = "${local.prefix}/app-secrets"
  kms_key_id              = aws_kms_key.data.arn
  recovery_window_in_days = 30
}

resource "aws_secretsmanager_secret_version" "app" {
  secret_id = aws_secretsmanager_secret.app.id
  secret_string = jsonencode({
    BETTER_AUTH_SECRET               = random_password.better_auth_secret.result
    CRON_SECRET                      = random_password.cron_secret.result
    DATABASE_URL                     = "postgresql://oakattest_app:${random_password.db_app.result}@${aws_db_instance.postgres.address}:${aws_db_instance.postgres.port}/oakattest?sslmode=require"
    SSO_BOOTSTRAP_OIDC_CLIENT_SECRET = var.sso_bootstrap_oidc_client_secret
  })
}

# Separate secret readable ONLY by the one-shot migration task role.
# Running web tasks NEVER have access to the database owner role credentials.
resource "aws_secretsmanager_secret" "migration" {
  name                    = "${local.prefix}/migration-secrets"
  kms_key_id              = aws_kms_key.data.arn
  recovery_window_in_days = 30
}

resource "aws_secretsmanager_secret_version" "migration" {
  secret_id = aws_secretsmanager_secret.migration.id
  secret_string = jsonencode({
    DATABASE_MIGRATION_URL = "postgresql://oakattest_admin:${random_password.db_admin.result}@${aws_db_instance.postgres.address}:${aws_db_instance.postgres.port}/oakattest?sslmode=require"
    DATABASE_APP_PASSWORD  = random_password.db_app.result
  })
}

# ── Networking & Security Groups ──────────────────────────────────────────────

resource "aws_security_group" "alb" {
  name        = "${local.prefix}-alb-sg"
  description = "OakAttest ALB ingress"
  vpc_id      = var.vpc_id

  ingress {
    description = "HTTPS from allowed corporate CIDRs"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = var.alb_ingress_cidrs
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "ecs" {
  name        = "${local.prefix}-ecs-sg"
  description = "OakAttest ECS tasks"
  vpc_id      = var.vpc_id

  ingress {
    description     = "App traffic from ALB only"
    from_port       = 3000
    to_port         = 3000
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "db" {
  name        = "${local.prefix}-db-sg"
  description = "OakAttest RDS PostgreSQL (ECS tasks only)"
  vpc_id      = var.vpc_id

  ingress {
    description     = "PostgreSQL from ECS tasks"
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.ecs.id]
  }
}

# ── RDS PostgreSQL (Encrypted, TLS-Enforced, Private Subnets) ─────────────────

resource "aws_db_subnet_group" "postgres" {
  name       = "${local.prefix}-db-subnets"
  subnet_ids = var.db_subnet_ids
}

resource "aws_db_parameter_group" "postgres" {
  name   = "${local.prefix}-pg17"
  family = "postgres17"

  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
}

resource "aws_db_instance" "postgres" {
  identifier                 = "${local.prefix}-postgres"
  engine                     = "postgres"
  engine_version             = "17"
  instance_class             = var.db_instance_class
  allocated_storage          = var.db_allocated_storage_gb
  storage_type               = "gp3"
  storage_encrypted          = true
  kms_key_id                 = aws_kms_key.data.arn
  db_name                    = "oakattest"
  username                   = "oakattest_admin"
  password                   = random_password.db_admin.result
  db_subnet_group_name       = aws_db_subnet_group.postgres.name
  vpc_security_group_ids     = [aws_security_group.db.id]
  parameter_group_name       = aws_db_parameter_group.postgres.name
  multi_az                   = var.db_multi_az
  publicly_accessible        = false
  backup_retention_period    = var.db_backup_retention_days
  deletion_protection        = true
  skip_final_snapshot        = false
  final_snapshot_identifier  = "${local.prefix}-final-snapshot"
  auto_minor_version_upgrade = true
  copy_tags_to_snapshot      = true
}

# ── CloudWatch Logs (KMS-Encrypted, 365-Day Retention) ────────────────────────

resource "aws_cloudwatch_log_group" "app" {
  name              = "/ecs/${local.prefix}"
  retention_in_days = 365
  kms_key_id        = aws_kms_key.data.arn
}

# ── Least-Privilege IAM Roles (Zero Static Access Keys) ───────────────────────

resource "aws_iam_role" "ecs_execution" {
  name = "${local.prefix}-ecs-execution"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "ecs_execution_managed" {
  role       = aws_iam_role.ecs_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "ecs_execution_app_secrets" {
  name = "${local.prefix}-read-app-secrets"
  role = aws_iam_role.ecs_execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue"]
        Resource = [aws_secretsmanager_secret.app.arn]
      },
      {
        Effect   = "Allow"
        Action   = ["kms:Decrypt"]
        Resource = [aws_kms_key.data.arn]
      }
    ]
  })
}

resource "aws_iam_role" "ecs_migration_execution" {
  name = "${local.prefix}-ecs-migration-execution"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "ecs_migration_execution_managed" {
  role       = aws_iam_role.ecs_migration_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "ecs_migration_secrets" {
  name = "${local.prefix}-read-migration-secrets"
  role = aws_iam_role.ecs_migration_execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = ["secretsmanager:GetSecretValue"]
        Resource = [
          aws_secretsmanager_secret.app.arn,
          aws_secretsmanager_secret.migration.arn,
        ]
      },
      {
        Effect   = "Allow"
        Action   = ["kms:Decrypt"]
        Resource = [aws_kms_key.data.arn]
      }
    ]
  })
}

resource "aws_iam_role" "ecs_task" {
  name = "${local.prefix}-ecs-task"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "ecs_task_least_privilege" {
  name = "${local.prefix}-task-least-privilege"
  role = aws_iam_role.ecs_task.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat(
      [
        {
          Sid    = "EvidenceBucketAccess"
          Effect = "Allow"
          Action = [
            "s3:GetObject",
            "s3:PutObject",
            "s3:DeleteObject",
            "s3:ListBucket",
          ]
          Resource = [
            aws_s3_bucket.evidence.arn,
            "${aws_s3_bucket.evidence.arn}/*",
          ]
        },
        {
          Sid    = "DataKmsAccess"
          Effect = "Allow"
          Action = [
            "kms:Decrypt",
            "kms:GenerateDataKey",
            "kms:DescribeKey",
          ]
          Resource = [aws_kms_key.data.arn]
        },
        {
          Sid    = "CertificationSigningKms"
          Effect = "Allow"
          Action = [
            "kms:GetPublicKey",
            "kms:Sign",
          ]
          Resource = [aws_kms_key.signing.arn]
        }
      ],
      var.enable_bedrock ? [
        {
          Sid      = "OptionalBedrockBurl"
          Effect   = "Allow"
          Action   = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
          Resource = "*"
        }
      ] : [],
    )
  })
}

# ── Application Load Balancer (TLS 1.3 Policy) ────────────────────────────────

resource "aws_lb" "app" {
  name                       = "${local.prefix}-alb"
  internal                   = var.internal_alb
  load_balancer_type         = "application"
  security_groups            = [aws_security_group.alb.id]
  subnets                    = var.alb_subnet_ids
  drop_invalid_header_fields = true
}

resource "aws_lb_target_group" "app" {
  name        = "${local.prefix}-tg"
  port        = 3000
  protocol    = "HTTP"
  vpc_id      = var.vpc_id
  target_type = "ip"

  health_check {
    path                = "/api/health"
    matcher             = "200"
    interval            = 30
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.app.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.acm_certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.app.arn
  }
}

# ── ECS Cluster, Web Service, and Dedicated Migration Task ────────────────────

resource "aws_ecs_cluster" "app" {
  name = "${local.prefix}-cluster"
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

locals {
  common_env = [
    { name = "NODE_ENV", value = "production" },
    { name = "BETTER_AUTH_URL", value = local.base_url },
    { name = "NEXT_PUBLIC_BETTER_AUTH_URL", value = local.base_url },
    { name = "ALLOW_PUBLIC_SIGNUP", value = "false" },
    { name = "DATABASE_SSL", value = "require" },
    { name = "STORAGE_PROVIDER", value = "s3" },
    { name = "S3_REGION", value = var.aws_region },
    { name = "S3_BUCKET", value = aws_s3_bucket.evidence.bucket },
    { name = "S3_KMS_KEY_ID", value = aws_kms_key.data.arn },
    { name = "S3_USE_DEFAULT_CREDENTIAL_CHAIN", value = "true" },
    { name = "AWS_REGION", value = var.aws_region },
    { name = "CERTIFICATION_SIGNING_KEY_ID", value = aws_kms_key.signing.arn },
    { name = "TRUSTED_PROXY_COUNT", value = "1" },
    { name = "TRUST_CLOUDFLARE_HEADERS", value = "false" },
    { name = "AUDIT_LOG_STDOUT", value = "true" },
    { name = "AIR_GAPPED", value = tostring(var.air_gapped) },
    { name = "SSO_ENFORCE_ONLY", value = tostring(var.sso_enforce_only) },
    { name = "SSO_BREAK_GLASS_EMAILS", value = var.sso_break_glass_emails },
    { name = "SSO_BOOTSTRAP_ENABLED", value = tostring(var.sso_bootstrap_enabled) },
    { name = "SSO_BOOTSTRAP_PROVIDER_ID", value = var.sso_bootstrap_provider_id },
    { name = "SSO_BOOTSTRAP_PROTOCOL", value = var.sso_bootstrap_protocol },
    { name = "SSO_BOOTSTRAP_DISPLAY_NAME", value = var.sso_bootstrap_display_name },
    { name = "SSO_BOOTSTRAP_DOMAINS", value = var.sso_bootstrap_domains },
    { name = "SSO_BOOTSTRAP_SAML_METADATA_XML_BASE64", value = var.sso_bootstrap_saml_metadata_xml_base64 },
    { name = "SSO_BOOTSTRAP_OIDC_ISSUER", value = var.sso_bootstrap_oidc_issuer },
    { name = "SSO_BOOTSTRAP_OIDC_CLIENT_ID", value = var.sso_bootstrap_oidc_client_id },
    { name = "SSO_BOOTSTRAP_JIT_PROVISIONING", value = tostring(var.sso_bootstrap_jit_provisioning) },
    { name = "SSO_BOOTSTRAP_DEFAULT_ROLE", value = var.sso_bootstrap_default_role },
    { name = "SSO_BOOTSTRAP_GROUP_CLAIM", value = var.sso_bootstrap_group_claim },
    { name = "SSO_BOOTSTRAP_GROUP_ROLE_MAPPING", value = var.sso_bootstrap_group_role_mapping_json },
    { name = "SSO_BOOTSTRAP_TRUST_IDP_MFA", value = tostring(var.sso_bootstrap_trust_idp_mfa) },
    { name = "OAK_AI_PROVIDER", value = var.enable_bedrock ? "bedrock" : "" },
    { name = "OAK_AI_BEDROCK_MODEL_ID", value = var.bedrock_model_id },
  ]
}

resource "aws_ecs_task_definition" "web" {
  family                   = "${local.prefix}-web"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = var.cpu
  memory                   = var.memory
  execution_role_arn       = aws_iam_role.ecs_execution.arn
  task_role_arn            = aws_iam_role.ecs_task.arn

  container_definitions = jsonencode([
    {
      name      = "oakattest"
      image     = var.container_image
      essential = true
      portMappings = [{
        containerPort = 3000
        protocol      = "tcp"
      }]
      environment = concat(local.common_env, [
        { name = "RUN_MIGRATIONS", value = "false" },
      ])
      secrets = [
        { name = "BETTER_AUTH_SECRET", valueFrom = "${aws_secretsmanager_secret.app.arn}:BETTER_AUTH_SECRET::" },
        { name = "CRON_SECRET", valueFrom = "${aws_secretsmanager_secret.app.arn}:CRON_SECRET::" },
        { name = "DATABASE_URL", valueFrom = "${aws_secretsmanager_secret.app.arn}:DATABASE_URL::" },
        { name = "SSO_BOOTSTRAP_OIDC_CLIENT_SECRET", valueFrom = "${aws_secretsmanager_secret.app.arn}:SSO_BOOTSTRAP_OIDC_CLIENT_SECRET::" },
      ]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.app.name
          "awslogs-region"        = var.aws_region
          "awslogs-stream-prefix" = "web"
        }
      }
      healthCheck = {
        command     = ["CMD-SHELL", "curl -fsS http://127.0.0.1:3000/api/health/live || exit 1"]
        interval    = 30
        timeout     = 5
        retries     = 3
        startPeriod = 60
      }
    }
  ])
}

resource "aws_ecs_task_definition" "migrate" {
  family                   = "${local.prefix}-migrate"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.ecs_migration_execution.arn
  task_role_arn            = aws_iam_role.ecs_task.arn

  container_definitions = jsonencode([
    {
      name      = "oakattest-migrate"
      image     = var.container_image
      essential = true
      environment = [
        { name = "NODE_ENV", value = "production" },
        { name = "MIGRATION_ONLY", value = "true" },
        { name = "RUN_MIGRATIONS", value = "true" },
        { name = "DATABASE_SSL", value = "require" },
      ]
      secrets = [
        { name = "DATABASE_URL", valueFrom = "${aws_secretsmanager_secret.app.arn}:DATABASE_URL::" },
        { name = "DATABASE_MIGRATION_URL", valueFrom = "${aws_secretsmanager_secret.migration.arn}:DATABASE_MIGRATION_URL::" },
        { name = "DATABASE_APP_PASSWORD", valueFrom = "${aws_secretsmanager_secret.migration.arn}:DATABASE_APP_PASSWORD::" },
      ]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.app.name
          "awslogs-region"        = var.aws_region
          "awslogs-stream-prefix" = "migrate"
        }
      }
    }
  ])
}

resource "aws_ecs_service" "web" {
  name            = "${local.prefix}-web"
  cluster         = aws_ecs_cluster.app.id
  task_definition = aws_ecs_task_definition.web.arn
  desired_count   = var.desired_count
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = var.app_subnet_ids
    security_groups  = [aws_security_group.ecs.id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.app.arn
    container_name   = "oakattest"
    container_port   = 3000
  }

  depends_on = [aws_lb_listener.https]
}
