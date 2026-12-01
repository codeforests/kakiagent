output "bucket_names" {
  description = "Bucket name per purpose."
  value       = { for k, b in aws_s3_bucket.this : k => b.bucket }
}

output "bucket_arns" {
  description = "Bucket ARN per purpose."
  value       = { for k, b in aws_s3_bucket.this : k => b.arn }
}

output "static_bucket_regional_domain_name" {
  description = "Origin domain for CloudFront."
  value       = aws_s3_bucket.this["static"].bucket_regional_domain_name
}

output "upload_scanning" {
  description = "How quarantine uploads are scanned and who may PUT them (FEAT-015)."
  value = {
    malware_protection = var.malware_protection
    object_prefixes    = var.malware_protection ? one(one(aws_guardduty_malware_protection_plan.quarantine[0].protected_resource).s3_bucket).object_prefixes : []
    tagging            = var.malware_protection ? one(one(aws_guardduty_malware_protection_plan.quarantine[0].actions).tagging).status : null
    upload_origins     = var.upload_origins
  }
}

output "exports_lifecycle" {
  description = "The exports bucket's backstop expiry (FEAT-062 D12)."
  value = {
    expiration_days = one(aws_s3_bucket_lifecycle_configuration.exports.rule).expiration[0].days
    abort_days      = one(aws_s3_bucket_lifecycle_configuration.exports.rule).abort_incomplete_multipart_upload[0].days_after_initiation
  }
}

output "purge_lifecycle" {
  description = "Noncurrent-version expiry on sources and attachments, and the chain archive's expiry (FEAT-010 §5.3)."
  value = {
    noncurrent_days = { for k, v in aws_s3_bucket_lifecycle_configuration.noncurrent : k => one(v.rule).noncurrent_version_expiration[0].noncurrent_days }
    archive_prefix  = one(aws_s3_bucket_lifecycle_configuration.audit_archive.rule).filter[0].prefix
    archive_days    = one(aws_s3_bucket_lifecycle_configuration.audit_archive.rule).expiration[0].days
  }
}
