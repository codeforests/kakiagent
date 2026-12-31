# Plans the droplet MVP's AWS side against mocked providers (no AWS account needed).
# Run: terraform test

mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "000000000000" }
  }
}

variables {
  allowed_account_ids  = ["000000000000"]
  app_domain           = "app.example.sg"
  mail_domain          = "example.sg"
  dmarc_report_address = "dmarc@example.sg"
}

run "plan" {
  command = plan

  assert {
    condition     = module.storage.upload_scanning.malware_protection && one(module.storage.upload_scanning.upload_origins) == "https://app.example.sg"
    error_message = "Uploads are scanned by GuardDuty and presigned PUTs are allowed only from the app domain (FEAT-015)."
  }
  assert {
    condition     = length(module.queues.queue_urls) == 3
    error_message = "The three outbox queues exist (turns, ingest, channel-send)."
  }
  assert {
    condition     = aws_s3_bucket.backups.bucket == "kaki-000000000000-backups" && one(aws_s3_bucket_lifecycle_configuration.backups.rule).expiration[0].days == 35
    error_message = "Nightly dumps go to the backups bucket and expire after 35 days."
  }
  assert {
    condition     = aws_iam_user.droplet.name == "kaki-droplet" && aws_iam_user.smtp.name == "kaki-smtp"
    error_message = "The droplet and SMTP users exist (their keys are made by hand)."
  }
  assert {
    condition     = aws_iam_user_policy.smtp.user == "kaki-smtp" && aws_iam_user_policy.droplet.user == "kaki-droplet"
    error_message = "Each user carries its own inline policy."
  }
}
