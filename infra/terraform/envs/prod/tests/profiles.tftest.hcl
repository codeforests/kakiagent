# Plans both profiles against mocked providers (no AWS account needed) and checks that
# each builds what ADR-023 / ADR-024 and ADR-003 / ADR-004 say. Run: terraform test

mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["ap-southeast-1a", "ap-southeast-1b", "ap-southeast-1c"] }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_data "aws_ami" {
    defaults = { id = "ami-0123456789abcdef0" }
  }
}

mock_provider "aws" {
  alias = "us_east_1"
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
}

mock_provider "random" {}

variables {
  allowed_account_ids    = ["000000000000"]
  origin_domain_name     = "origin.example.sg"
  origin_certificate_arn = "arn:aws:acm:ap-southeast-1:000000000000:certificate/00000000-0000-0000-0000-000000000000"
  mail_domain            = "example.sg"
  dmarc_report_address   = "dmarc@example.sg"
}

run "launch_profile" {
  command = plan

  assert {
    condition     = module.service["ingest-worker"].environment.EXPORTS_BUCKET == module.storage.bucket_names["exports"] && module.service["api"].environment.EXPORTS_BUCKET == module.storage.bucket_names["exports"] && contains(module.service["ingest-worker"].task_policy_names, "exports") && contains(module.service["api"].task_policy_names, "exports") && contains(module.service["ingest-worker"].secret_names, "EXPORT_DATABASE_URL")
    error_message = "The ingest worker builds exports with its own zone's URL and the api signs downloads, both on the exports bucket (FEAT-062)."
  }
  assert {
    condition     = module.service["ingest-worker"].environment.AUDIT_ANCHOR_BUCKET == module.storage.bucket_names["audit-anchors"] && contains(module.service["ingest-worker"].task_policy_names, "purge") && module.storage.purge_lifecycle.archive_prefix == "archive/" && module.storage.purge_lifecycle.archive_days == 366 && module.storage.purge_lifecycle.noncurrent_days["sources"] == 35 && module.storage.purge_lifecycle.noncurrent_days["attachments"] == 35
    error_message = "The ingest worker purges deleted tenants (archive in the audit bucket, expiring after a year) and deleted file versions expire within 35 days (FEAT-010)."
  }
  assert {
    condition     = module.storage.exports_lifecycle.expiration_days == 2 && module.storage.exports_lifecycle.abort_days == 1
    error_message = "Export files expire after 2 days as the sweep's backstop, unfinished uploads after 1 (FEAT-062 D12)."
  }
  assert {
    condition     = contains(keys(module.queues.queue_urls), "ingest") && contains(keys(module.queues.queue_urls), "conversation-turns")
    error_message = "Each outbox topic has its queue: conversation-turns and ingest (FEAT-012)."
  }
  assert {
    condition     = length(module.network.app_subnet_ids) == 2
    error_message = "The launch profile uses 2 AZs (ADR-023)."
  }
  assert {
    condition     = module.data.database_summary.engine == "rds" && module.data.database_summary.instances == 1
    error_message = "The launch profile runs RDS PostgreSQL, not Aurora (ADR-024)."
  }
  assert {
    condition     = module.data.database_summary.multi_az == false && module.data.database_summary.instance_class == "db.t4g.small"
    error_message = "RDS is db.t4g.small, single AZ (ADR-024)."
  }
  assert {
    condition     = module.data.database_summary.backup_days == 35
    error_message = "Backups keep 35 days (NFR-08)."
  }
  assert {
    condition     = module.network.nat_gateway_count == 0 && module.network.nat_instance_count == 1
    error_message = "The launch profile uses one NAT instance (ADR-023 C1)."
  }
  assert {
    condition     = module.network.interface_endpoint_count == 0
    error_message = "The launch profile has no interface endpoints (ADR-023)."
  }
  assert {
    condition     = module.service["api"].task_count_range.min == 1 && module.service["ingest-worker"].task_count_range.min == 0
    error_message = "One task per role; ingest-worker scales to zero (ADR-023)."
  }
  assert {
    condition     = module.storage.upload_scanning.malware_protection && module.storage.upload_scanning.tagging == "ENABLED"
    error_message = "GuardDuty Malware Protection scans and tags quarantine uploads (FEAT-015 §5.3)."
  }
  assert {
    condition     = contains(module.storage.upload_scanning.object_prefixes, "uploads/")
    error_message = "GuardDuty scans every object under uploads/ (FEAT-015 §5.3)."
  }
  assert {
    condition     = length(module.storage.upload_scanning.upload_origins) == 1
    error_message = "Only the app's origin may PUT uploads into quarantine (FEAT-015 §5.8)."
  }
  assert {
    condition     = module.service["ingest-worker"].environment.MALWARE_SCANNER == "guardduty" && module.service["ingest-worker"].environment.QUARANTINE_BUCKET == module.storage.bucket_names["quarantine"] && module.service["ingest-worker"].environment.SOURCES_BUCKET == module.storage.bucket_names["sources"]
    error_message = "The ingest worker reads GuardDuty's verdict and knows both file buckets (FEAT-015)."
  }
  assert {
    condition     = module.service["api"].environment.QUARANTINE_BUCKET == module.storage.bucket_names["quarantine"] && contains(module.service["api"].task_policy_names, "uploads") && contains(module.service["ingest-worker"].task_policy_names, "files")
    error_message = "The api signs uploads into quarantine and the ingest worker has the file-store policy (FEAT-015)."
  }
  # FEAT-037 §5.6: Telegram webhooks reach the api through CloudFront and the ALB, past the
  # common rule set's 8 KB body limit (the api caps them at 64 KB); the roles that call
  # Telegram know the hook URL and get the channel secret.
  assert {
    condition     = contains(module.edge.routes.api_paths, "/hooks/*") && contains(module.edge.routes.alb_paths, "/hooks/*")
    error_message = "POST /hooks/* must reach the api (FEAT-037 §5.6)."
  }
  assert {
    condition     = contains(module.edge.routes.api_paths, "/ops/v1/*") && contains(module.edge.routes.alb_paths, "/ops/v1/*") && contains(module.service["api"].secret_names, "OPERATOR_DATABASE_URL") && contains(module.service["api"].secret_names, "OPERATOR_LINK_SECRET") && module.service["api"].environment.OPERATOR_CONSOLE_URL != ""
    error_message = "The operator API /ops/v1/* must reach the api with its zone URL, link secret and console URL (FEAT-070 §5.7)."
  }
  assert {
    condition     = contains(module.edge.routes.waf_rules, "body-size")
    error_message = "The WAF must keep the 8 KB body limit outside /hooks/*."
  }
  # FEAT-071 §5.6 (AC-9): the widget's per-IP rule and known bad inputs; no Bot Control yet.
  assert {
    condition     = contains(module.edge.routes.waf_rules, "widget-rate-per-ip") && contains(module.edge.routes.waf_rules, "aws-known-bad-inputs") && !contains(module.edge.routes.waf_rules, "aws-bot-control")
    error_message = "The launch WAF has the widget rate rule and known bad inputs, and no Bot Control (ADR-023 C4)."
  }
  assert {
    condition     = contains(keys(module.service["scheduler-worker"].environment), "OPERATOR_CONSOLE_URL")
    error_message = "The scheduler links alert emails to the operator console (FEAT-071 §5.4)."
  }
  assert {
    condition     = alltrue([for r in ["api", "scheduler-worker"] : contains(keys(module.service[r].environment), "PUBLIC_HOOKS_URL")]) && alltrue([for r in ["api", "agent-worker", "scheduler-worker"] : contains(module.service[r].secret_names, "CHANNEL_SECRET_KEY")])
    error_message = "The api and the scheduler need the hook URL, and every role that calls Telegram the channel secret."
  }
  # FEAT-060 §5.6: "Verify audit chain" lists the anchors bucket from the api.
  assert {
    condition     = module.service["api"].environment.AUDIT_ANCHOR_BUCKET == module.storage.bucket_names["audit-anchors"] && contains(module.service["api"].task_policy_names, "audit")
    error_message = "The api lists the audit anchors bucket (FEAT-060)."
  }
}

run "full_profile" {
  command = plan

  variables {
    profile = "full"
  }

  assert {
    condition     = length(module.network.app_subnet_ids) == 3
    error_message = "The full profile uses 3 AZs (ADR-003)."
  }
  assert {
    condition     = module.data.database_summary.engine == "aurora" && module.data.database_summary.instances == 2 && module.data.database_summary.multi_az
    error_message = "The full profile runs Aurora writer + reader (ADR-004)."
  }
  assert {
    condition     = module.network.nat_gateway_count == 3 && module.network.nat_instance_count == 0
    error_message = "The full profile uses a NAT gateway per AZ (ADR-003)."
  }
  assert {
    condition     = module.network.interface_endpoint_count == 8
    error_message = "The full profile has the interface endpoints (ADR-003)."
  }
  assert {
    condition     = module.service["api"].task_count_range.min == 2
    error_message = "The full profile keeps at least 2 api tasks (ADR-003)."
  }
  assert {
    condition     = contains(module.edge.routes.waf_rules, "aws-bot-control") && contains(module.edge.routes.waf_rules, "widget-rate-per-ip")
    error_message = "The full profile adds Bot Control to the WAF (ADR-023 C4, FEAT-071 D3)."
  }
}

# Email authentication (NFR-18; FEAT-052 §5.6, AC-10).
run "mail" {
  command = plan

  assert {
    condition     = module.mail.dkim_signing_key_length == "RSA_2048_BIT"
    error_message = "SES signs with Easy DKIM, RSA 2048 (NFR-18)."
  }
  assert {
    condition     = module.mail.mail_from_domain == "mail.example.sg"
    error_message = "A custom MAIL FROM domain aligns SPF (NFR-18)."
  }
  assert {
    condition     = module.mail.dmarc_record.name == "_dmarc.example.sg" && module.mail.dmarc_record.value == "v=DMARC1; p=quarantine; adkim=s; aspf=s; rua=mailto:dmarc@example.sg"
    error_message = "The DMARC record quarantines with strict alignment and reports to dmarc_report_address (NFR-18)."
  }
  assert {
    condition     = module.mail.bounce_alarm.metric == "Reputation.BounceRate" && module.mail.bounce_alarm.threshold == 0.05 && module.mail.bounce_alarm.operator == "GreaterThanThreshold"
    error_message = "An alarm fires on a bounce rate above 5% (NFR-18)."
  }
  assert {
    condition     = endswith(module.mail.bounce_alarm.description, "Runbook: https://github.com/codeforests/kakiagent/blob/main/docs/operations/incident-runbook.md")
    error_message = "Alarm descriptions link the incident runbook (GOV-10; FEAT-072 §5.5, AC-10)."
  }
  assert {
    condition     = module.mail.from_address == "no-reply@example.sg"
    error_message = "Email is sent from no-reply@<mail_domain>."
  }
}

# The email channel (FEAT-036 §5.6; NFR-18).
run "email_channel" {
  command = plan

  # The queue URL and topic ARN are only known after apply; fixed here so the wiring is checked.
  override_resource {
    target          = module.mail.aws_sns_topic.inbound
    override_during = plan
    values          = { arn = "arn:aws:sns:ap-southeast-1:000000000000:kaki-prod-email-inbound" }
  }
  override_resource {
    target          = module.mail.aws_sqs_queue.inbound
    override_during = plan
    values = {
      arn = "arn:aws:sqs:ap-southeast-1:000000000000:kaki-prod-email-inbound"
      url = "https://sqs.ap-southeast-1.amazonaws.com/000000000000/kaki-prod-email-inbound"
    }
  }
  override_resource {
    target          = module.mail.aws_sqs_queue.inbound_dlq
    override_during = plan
    values          = { arn = "arn:aws:sqs:ap-southeast-1:000000000000:kaki-prod-email-inbound-dlq" }
  }
  override_resource {
    target          = module.queues.aws_sqs_queue.this["channel-send"]
    override_during = plan
    values          = { url = "https://sqs.ap-southeast-1.amazonaws.com/000000000000/kaki-prod-channel-send.fifo" }
  }

  assert {
    condition     = module.mail.inbound.domain == "in.example.sg" && module.service["api"].environment.EMAIL_INBOUND_DOMAIN == "in.example.sg" && module.service["agent-worker"].environment.EMAIL_INBOUND_DOMAIN == "in.example.sg"
    error_message = "Mail is forwarded to in.<mail_domain>, and the api and agent-worker agree on it (FEAT-036)."
  }
  assert {
    condition     = module.mail.inbound.mx_record == { name = "in.example.sg", type = "MX", value = "10 inbound-smtp.ap-southeast-1.amazonaws.com" }
    error_message = "The in. domain's MX points at SES receiving in ap-southeast-1 (FEAT-036, NFR-07)."
  }
  assert {
    condition     = module.mail.inbound.rule_set_active && module.mail.inbound.rule_recipients == toset(["in.example.sg"]) && module.mail.inbound.rule_scan_enabled && module.mail.inbound.rule_tls_policy == "Require"
    error_message = "One active receipt rule takes the whole in. domain, scans it and requires TLS (FEAT-036 §5.6)."
  }
  assert {
    condition     = module.mail.inbound.rule_bucket == module.mail.inbound.bucket_name && module.mail.inbound.rule_topic_arn == module.mail.inbound.topic_arn
    error_message = "The receipt rule stores raw mail in the inbound bucket and notifies the inbound topic (FEAT-036 §5.2)."
  }
  assert {
    condition     = module.mail.inbound.retention_days == 7
    error_message = "Raw received mail expires after 7 days (FEAT-036 §5.6)."
  }
  assert {
    condition     = module.mail.inbound.max_receive_count == 5 && module.mail.inbound.dead_letter_target == module.mail.inbound.dlq_arn && module.mail.inbound.raw_delivery == false
    error_message = "The email-inbound queue has a DLQ after 5 receives and gets the SNS envelope (the consumer checks TopicArn)."
  }
  assert {
    condition     = module.mail.inbound.feedback_events == toset(["BOUNCE", "COMPLAINT"]) && module.mail.inbound.feedback_topic_arn == module.mail.inbound.topic_arn
    error_message = "The configuration set sends bounces and complaints to the inbound topic (FEAT-036 §5.3)."
  }
  assert {
    condition     = module.mail.inbound.identity == "in.example.sg" && module.mail.inbound.identity_dkim == "RSA_2048_BIT" && module.mail.inbound.identity_mail_from == "mail.in.example.sg"
    error_message = "Replies from the in. domain are signed with DKIM RSA 2048 and use their own MAIL FROM (NFR-18)."
  }
  assert {
    condition     = contains(keys(module.queues.queue_urls), "channel-send") && module.service["agent-worker"].environment.SQS_CHANNEL_SEND_QUEUE_URL == module.queues.queue_urls["channel-send"] && module.service["scheduler-worker"].environment.SQS_CHANNEL_SEND_QUEUE_URL == module.queues.queue_urls["channel-send"]
    error_message = "channel-send.fifo exists; the agent-worker consumes it and the scheduler's sweep enqueues to it (FEAT-036 §5.3)."
  }
  assert {
    condition     = module.service["agent-worker"].environment.SQS_EMAIL_INBOUND_QUEUE_URL == module.mail.inbound.queue_url && module.service["agent-worker"].environment.EMAIL_SNS_TOPIC_ARN == module.mail.inbound.topic_arn && module.service["agent-worker"].environment.EMAIL_INBOUND_BUCKET == module.mail.inbound.bucket_name
    error_message = "The agent-worker reads the inbound queue, checks the topic and fetches from the inbound bucket (FEAT-036 §5.2)."
  }
  assert {
    condition     = module.service["agent-worker"].environment.SES_MESSAGE_ID_DOMAIN == "ap-southeast-1.amazonses.com" && contains(module.service["agent-worker"].task_policy_names, "mail")
    error_message = "The agent-worker knows SES's Message-ID domain and has the mail-receiver policy (FEAT-036)."
  }
  assert {
    condition = alltrue([for r in ["api", "scheduler-worker"] :
      module.service[r].environment.EMAIL_IDENTITY_PROVIDER == "ses" && module.service[r].environment.SES_CONFIGURATION_SET == module.mail.configuration_set_name && contains(module.service[r].task_policy_names, "identities")
    ])
    error_message = "The api and scheduler manage SES identities on the configuration set, never the fixture provider (FEAT-036 D1)."
  }
  assert {
    condition     = module.service["api"].environment.ATTACHMENTS_BUCKET == module.storage.bucket_names["attachments"] && contains(module.service["api"].task_policy_names, "attachments") && module.service["ingest-worker"].environment.ATTACHMENTS_BUCKET == module.storage.bucket_names["attachments"] && contains(module.service["ingest-worker"].task_policy_names, "attachments")
    error_message = "The ingest worker copies scanned attachments to the attachments bucket and the api signs their downloads (FEAT-036 §5.2, §5.5)."
  }
  assert {
    condition     = contains(module.storage.upload_scanning.object_prefixes, "email/")
    error_message = "GuardDuty also scans quarantined email attachments (FEAT-036 D9)."
  }
}
