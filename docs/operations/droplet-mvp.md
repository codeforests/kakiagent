# Running the MVP on the shared droplet

How to put KakiAgent live on the existing 2 GB DigitalOcean droplet next to the apps already on it, and how to run it from there (ADR-028). The files are in `infra/droplet/` (server side) and `infra/terraform/envs/droplet/` (the AWS side).

## What runs where

| Where | What | Notes |
|---|---|---|
| Droplet, `kaki.slice` | `kaki@api` :3100, `kaki@realtime` :3101, `kaki@agent-worker` :3102, `kaki@ingest-worker` :3103, `kaki@scheduler-worker` :3104 | All on 127.0.0.1, user `kaki`, code in `/opt/kaki/current` |
| Droplet, `kaki.slice` | Postgres 16 + pgvector :5432, `kaki-valkey` :6380 | Postgres on 127.0.0.1 only; Valkey keeps no data on disk |
| Droplet, existing web server | nginx or Caddy routes the app and ops domains to the ports above | Its other sites are untouched |
| AWS ap-southeast-1 | SQS queues, S3 buckets, GuardDuty upload scanning, SES mail, backups bucket | `infra/terraform/envs/droplet` |
| OpenAI | GPT-5 nano for every model tier, text-embedding-3-small for the knowledge base | `LLM_*` in `/etc/kaki/kaki.env` |

The other apps keep priority: `kaki.slice` may use up to 1,400 MB of memory, starts being reclaimed and swapped at 1,000 MB, and gets half their CPU and disk weight. Each role also has its own cap (`infra/droplet/server/systemd/kaki@<role>.service.d/memory.conf`).

## What you need first

1. **Two subdomains** pointing at the droplet's IP (A records), for example `app.<your domain>` (dashboard and widget) and `ops.<your domain>` (operator console).
2. **An OpenAI API key** from a project with a monthly budget set (platform.openai.com > Settings > Limits). US$10 is plenty for the first customer.
3. **An AWS account** and the AWS CLI signed in as an admin on your own machine.
4. **A Linux x64 machine** for builds: WSL on Windows works, and so does the GitHub Actions workflow below. The release has native modules, so it can't be built on macOS.
5. **SSH as root** to the droplet from that machine with a key (`ssh root@<droplet>` works without a password).

## One-time setup

### 1. AWS (about 5 minutes)

```sh
cd infra/terraform/envs/droplet
cp terraform.tfvars.example terraform.tfvars   # fill in your account ID and domains
terraform init && terraform apply
terraform output -raw droplet_env              # keep this for step 3
terraform output dns_records                   # add these at your DNS host (mail)
aws iam create-access-key --user-name kaki-droplet   # keep: the droplet's AWS key
aws iam create-access-key --user-name kaki-smtp      # keep: for SMTP_URL
```

New SES accounts are in the sandbox and can only send to verified addresses. Request production access in the SES console (Account dashboard > Request production access) on day one; it usually takes a day.

### 2. Server (about 10 minutes, run once)

```sh
infra/droplet/deploy.sh --setup --app-domain app.example.com --ops-domain ops.example.com root@<droplet>
```

It shows memory, disk and ports first, and installs nothing until you type `y`. It stops if any port it needs is taken by another app. Packages are installed with low CPU and disk priority, so the other apps stay responsive. It then:

- adds a 2 GB swap file if the droplet has less than 2 GB of swap;
- installs Postgres 16 + pgvector, Valkey, Tesseract, poppler and a private Node 22 in `/opt/kaki/node` (the system Node and PM2 are not touched);
- creates the `kaki` user, the systemd units and the memory limits;
- writes `/etc/kaki/kaki.env` with fresh random passwords and secrets (only the first time; it never overwrites it);
- adds a site to nginx (tested with `nginx -t` before a graceful reload, and certbot for TLS if installed) or Caddy (validated before reload);
- schedules the nightly backup at 03:30 Singapore time.

Re-running it is safe.

### 3. Fill in the env file

On the droplet, `nano /etc/kaki/kaki.env` and set:

- `LLM_API_KEY`: the OpenAI key;
- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`: the `kaki-droplet` key;
- the AWS lines from `terraform output -raw droplet_env` (replace the blank ones);
- `SMTP_URL`: on your machine run `AWS_ACCESS_KEY_ID=<kaki-smtp id> AWS_SECRET_ACCESS_KEY=<kaki-smtp secret> node infra/droplet/smtp-url.mjs` and paste the line it prints;
- `SUPPORT_EMAIL`: where customers can reach you.

A deploy refuses to start while any of these is empty.

### 4. First release

```sh
infra/droplet/deploy.sh root@<droplet>
```

It builds here, uploads, applies the database migrations, starts the five roles one at a time and waits for each to report ready. Open `https://app.example.com/healthz`: it should say `ok`.

### 5. Onboard BrainBubblz

```sh
infra/droplet/deploy.sh --tenant "BrainBubblz" brainbubblz owner@brainbubblz.com https://brainbubblz.com root@<droplet>
```

It prints the tenant ID and widget key. The owner signs in at `https://app.example.com/sign-in` with the link sent to that address, accepts the terms and runs onboarding (website crawl, business profile). For a second origin such as `www.`, add it later in the dashboard's widget settings.

The widget snippet is on the dashboard's widget page. Add it to the BrainBubblz site's HTML before `</body>`.

## Every release

```sh
infra/droplet/deploy.sh root@<droplet>
```

Or run **Deploy to droplet** from the GitHub Actions tab. It needs three repository secrets: `DROPLET_HOST` (`root@<ip>`), `DROPLET_SSH_KEY` (a deploy-only private key whose public half is in `/root/.ssh/authorized_keys`) and `DROPLET_KNOWN_HOSTS` (`ssh-keyscan <ip>`). It runs in the `droplet` environment, so you can require your approval there.

If a role isn't ready within 90 seconds, the deploy points back at the previous release, restarts it and fails. The three newest releases are kept in `/opt/kaki/releases`. To go back by hand:

```sh
ssh root@<droplet> 'ls -1t /opt/kaki/releases'
ssh root@<droplet> bash /opt/kaki/releases/<older id>/server/activate-release.sh <older id>
```

Migrations only move forward, so a rollback runs the older code on the newer schema. Every migration so far is additive, which that relies on.

## Watching it

```sh
systemctl status 'kaki@*' kaki-valkey                 # are they running
journalctl -u kaki@agent-worker -f                    # one role's logs
systemd-cgtop -m kaki.slice                           # memory and CPU, live
systemctl show kaki.slice -p MemoryCurrent -p MemorySwapCurrent
free -m
```

Signs the droplet is too small: `MemorySwapCurrent` on `kaki.slice` stays above about 300 MB during business hours, replies take more than 10 seconds, or the other apps slow down. The first fix is a resize to 4 GB in the DigitalOcean console (a few minutes of downtime, same IP). ADR-028 lists when to move to AWS instead.

To stop KakiAgent completely, without touching anything else: `systemctl stop kaki.target kaki-valkey postgresql@16-main`.

## Backups and restore

`kaki-backup.timer` dumps the database every night to `/var/backups/kaki` (kept for 7 days) and to the backups bucket (kept for 35 days). Check the last run with `journalctl -u kaki-backup -n 5`. Files, uploads and audit anchors are already in S3.

To restore onto a new droplet: run steps 2 to 4, copy the dump back (`aws s3 cp s3://<backups bucket>/db/<file> .`), stop the roles, then run as the `kaki` user:

```sh
pg_restore --clean --if-exists --no-owner -d "$DATABASE_OWNER_URL" <file>
```

Then run `activate-release.sh` again so the roles restart, and check the dashboard.

## Removing it

```sh
systemctl disable --now kaki.target 'kaki@*' kaki-valkey kaki-backup.timer
rm /etc/nginx/sites-enabled/kaki.conf && systemctl reload nginx   # or remove /etc/caddy/conf.d/kaki.caddy
```

Postgres, the `kaki` user, `/opt/kaki` and `/etc/kaki` can then be removed by hand. The swap file `/swap-kaki` is listed in `/etc/fstab`.
