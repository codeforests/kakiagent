variable "allowed_account_ids" {
  description = "The AWS account this root may touch."
  type        = list(string)
}

variable "name" {
  description = "Name prefix."
  type        = string
  default     = "kaki"
}

variable "app_domain" {
  description = "The dashboard and widget domain on the droplet, e.g. app.example.com."
  type        = string
}

variable "mail_domain" {
  description = "The domain mail is sent from (no-reply@) and received at (in.<domain>)."
  type        = string
}

variable "dmarc_report_address" {
  description = "Where DMARC aggregate reports go."
  type        = string
}

variable "incident_runbook_url" {
  description = "Linked from the bounce-rate alarm."
  type        = string
  default     = "https://github.com/codeforests/kakiagent/blob/main/docs/operations/droplet-mvp.md"
}

variable "backup_retention_days" {
  description = "How long nightly database dumps are kept in S3."
  type        = number
  default     = 35
}
