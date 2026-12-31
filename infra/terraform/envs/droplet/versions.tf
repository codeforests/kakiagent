terraform {
  required_version = ">= 1.9"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.69"
    }
  }
  # Local state by default (one person, a handful of resources). To keep it in S3 instead,
  # add `backend "s3" {}` and pass -backend-config like envs/prod does.
}

provider "aws" {
  region              = "ap-southeast-1"
  allowed_account_ids = var.allowed_account_ids
  default_tags {
    tags = { Project = "kakiagent", Environment = "droplet-mvp", ManagedBy = "terraform" }
  }
}
