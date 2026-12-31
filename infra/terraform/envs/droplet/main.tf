# The AWS side of the single-droplet MVP (ADR-028). The five roles, Postgres and Valkey run
# on the droplet; queues, buckets, malware scanning and mail stay on AWS in ap-southeast-1
# (ADR-003 residency), built from the same modules as envs/prod so the move to the launch
# profile (ADR-023) keeps every name and setting. Almost all of it is free tier or
# pay-per-use: a few cents a month at one tenant.
#
# The droplet signs in as the IAM user `<name>-droplet`. Its access key is created by hand
# (`aws iam create-access-key`), so it never lands in Terraform state.

data "aws_caller_identity" "current" {}

locals {
  region     = "ap-southeast-1"
  bucket_pfx = "${var.name}-${data.aws_caller_identity.current.account_id}"
  app_url    = "https://${var.app_domain}"
}

# One customer-managed key for the data buckets (the prod root gets it from modules/data).
resource "aws_kms_key" "data" {
  description             = "${var.name} data buckets"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

resource "aws_kms_alias" "data" {
  name          = "alias/${var.name}-data"
  target_key_id = aws_kms_key.data.key_id
}

module "queues" {
  source = "../../modules/queues"
  name   = var.name
}

module "storage" {
  source      = "../../modules/storage"
  name        = local.bucket_pfx
  kms_key_arn = aws_kms_key.data.arn
  # The dashboard PUTs uploads to presigned quarantine URLs (FEAT-015 §3.2).
  upload_origins = [local.app_url]
}

module "mail" {
  source               = "../../modules/mail"
  name                 = var.name
  mail_domain          = var.mail_domain
  dmarc_report_address = var.dmarc_report_address
  region               = local.region
  inbound_bucket_name  = "${local.bucket_pfx}-inbound-mail"
  incident_runbook_url = var.incident_runbook_url
}

# Nightly pg_dump copies (infra/droplet/server/backup.sh), so a lost droplet loses at most
# a day. Same residency and encryption as the data buckets.
resource "aws_s3_bucket" "backups" {
  bucket = "${local.bucket_pfx}-backups"
}

resource "aws_s3_bucket_public_access_block" "backups" {
  bucket                  = aws_s3_bucket.backups.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "backups" {
  bucket = aws_s3_bucket.backups.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.data.arn
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "backups" {
  bucket = aws_s3_bucket.backups.id
  rule {
    id     = "expire-dumps"
    status = "Enabled"
    filter { prefix = "db/" }
    expiration { days = var.backup_retention_days }
    abort_incomplete_multipart_upload { days_after_initiation = 1 }
  }
}

# Everything the five roles need, as one identity: the droplet runs them all under one
# user, so per-role policies (envs/prod) would add nothing. Scoped to this root's queues,
# buckets, key and the account's SES identities; bucket deletion and policy changes stay out.
data "aws_iam_policy_document" "droplet" {
  statement {
    sid = "Queues"
    actions = [
      "sqs:SendMessage", "sqs:ReceiveMessage", "sqs:DeleteMessage",
      "sqs:ChangeMessageVisibility", "sqs:GetQueueAttributes", "sqs:GetQueueUrl",
    ]
    resources = concat(values(module.queues.queue_arns), [module.mail.inbound.queue_arn])
  }
  statement {
    sid = "Objects"
    actions = [
      "s3:GetObject", "s3:GetObjectTagging", "s3:PutObject", "s3:DeleteObject",
      "s3:DeleteObjectVersion", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts",
      "s3:PutObjectRetention",
    ]
    resources = concat(
      [for arn in values(module.storage.bucket_arns) : "${arn}/*"],
      ["${module.mail.inbound.bucket_arn}/*", "${aws_s3_bucket.backups.arn}/*"],
    )
  }
  statement {
    sid = "Buckets"
    actions = [
      "s3:ListBucket", "s3:ListBucketVersions", "s3:ListBucketMultipartUploads",
    ]
    resources = concat(
      values(module.storage.bucket_arns),
      [module.mail.inbound.bucket_arn, aws_s3_bucket.backups.arn],
    )
  }
  statement {
    sid       = "Keys"
    actions   = ["kms:Decrypt", "kms:GenerateDataKey"]
    resources = [aws_kms_key.data.arn, module.mail.inbound.kms_key_arn]
  }
  # Tenants' own sending domains (FEAT-036 §5.6).
  statement {
    sid = "MailIdentities"
    actions = [
      "ses:CreateEmailIdentity", "ses:GetEmailIdentity", "ses:DeleteEmailIdentity",
      "ses:PutEmailIdentityMailFromAttributes",
    ]
    resources = [
      "arn:aws:ses:${local.region}:${data.aws_caller_identity.current.account_id}:identity/*",
      module.mail.configuration_set_arn,
    ]
  }
}

resource "aws_iam_user" "droplet" {
  name = "${var.name}-droplet"
}

resource "aws_iam_user_policy" "droplet" {
  name   = "${var.name}-droplet"
  user   = aws_iam_user.droplet.name
  policy = data.aws_iam_policy_document.droplet.json
}

# SES SMTP sending (SMTP_URL). A separate user, because SMTP credentials are derived from
# its access key; create that key by hand too and convert it (see the runbook).
resource "aws_iam_user" "smtp" {
  name = "${var.name}-smtp"
}

data "aws_iam_policy_document" "smtp" {
  statement {
    actions   = ["ses:SendRawEmail"]
    resources = ["*"]
    condition {
      test     = "StringLike"
      variable = "ses:FromAddress"
      values   = ["*@${var.mail_domain}", "*@${module.mail.inbound.domain}"]
    }
  }
}

resource "aws_iam_user_policy" "smtp" {
  name   = "${var.name}-smtp"
  user   = aws_iam_user.smtp.name
  policy = data.aws_iam_policy_document.smtp.json
}
