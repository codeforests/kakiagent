output "droplet_env" {
  description = "Paste into /etc/kaki/kaki.env on the droplet (replacing the blank lines)."
  value       = <<-EOT
    AWS_REGION=${local.region}
    SQS_TURNS_QUEUE_URL=${module.queues.queue_urls["conversation-turns"]}
    SQS_INGEST_QUEUE_URL=${module.queues.queue_urls["ingest"]}
    SQS_CHANNEL_SEND_QUEUE_URL=${module.queues.queue_urls["channel-send"]}
    SQS_EMAIL_INBOUND_QUEUE_URL=${module.mail.inbound.queue_url}
    EMAIL_SNS_TOPIC_ARN=${module.mail.inbound.topic_arn}
    QUARANTINE_BUCKET=${module.storage.bucket_names["quarantine"]}
    SOURCES_BUCKET=${module.storage.bucket_names["sources"]}
    ATTACHMENTS_BUCKET=${module.storage.bucket_names["attachments"]}
    EXPORTS_BUCKET=${module.storage.bucket_names["exports"]}
    AUDIT_ANCHOR_BUCKET=${module.storage.bucket_names["audit-anchors"]}
    BACKUP_BUCKET=${aws_s3_bucket.backups.bucket}
    EMAIL_INBOUND_BUCKET=${module.mail.inbound.bucket_name}
    EMAIL_INBOUND_DOMAIN=${module.mail.inbound.domain}
    SES_CONFIGURATION_SET=${module.mail.configuration_set_name}
    SES_MESSAGE_ID_DOMAIN=${module.mail.message_id_domain}
    EMAIL_FROM=KakiAgent <${module.mail.from_address}>
    EMAIL_IDENTITY_PROVIDER=ses
  EOT
}

output "dns_records" {
  description = "Add these at your DNS host for mail (DKIM, MAIL FROM, DMARC, inbound MX)."
  value       = module.mail.dns_records
}

output "iam_users" {
  description = "Create one access key for each by hand: aws iam create-access-key --user-name <name>."
  value       = { droplet = aws_iam_user.droplet.name, smtp = aws_iam_user.smtp.name }
}

output "droplet_policy_json" {
  description = "The droplet user's policy, for review."
  value       = data.aws_iam_policy_document.droplet.json
}
