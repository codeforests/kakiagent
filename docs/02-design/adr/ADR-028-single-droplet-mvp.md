# ADR-028: The MVP runs on one shared droplet with OpenAI models, until the launch profile

**Status:** Accepted (product owner, 2026-12-31: "Let's use the existing resource we have to run the MVP"). Defers, but doesn't replace, ADR-023 and ADR-024 (the launch profile) and the inference route of ADR-006 and ADR-007. Those return when this ADR's exit condition is met.

**Requirements addressed:** go-live for the first tenant (BrainBubblz) at the lowest running cost. While this ADR is in force, these NFRs are not met as written: NFR-04 (99.5% availability, one machine), NFR-08 (point-in-time recovery; nightly dumps only), NFR-05's secrets clause (secrets live in a root-only env file, not Secrets Manager) and NFR-07's wording (Postgres lives in DigitalOcean's Singapore region, not AWS ap-southeast-1; data still stays in Singapore).

**Context**
The owner wants to go live with one paying customer before spending on infrastructure, and to put governance work aside until there is business ("without business, I cannot even get started"). He has a 2 GB, 1 vCPU DigitalOcean droplet in sgp1 that already runs other apps (a static site for the first customer, AudioDenoiser with PM2 and rootless Docker, a Python API and NumberNinja on PocketBase), using about 550 to 650 MB. He asked for the cheapest LLM API, and for DeepSeek or OpenAI rather than Claude. OVH has no Singapore region, so moving is not cheaper.

**Decision**
1. **One droplet, native services, no Docker.** The five roles run as `kaki@<role>` systemd units under a `kaki` user, from esbuild bundles and a hoisted `node_modules` (`infra/droplet/`). Postgres 16 with pgvector and Valkey run from apt on 127.0.0.1. Nothing of KakiAgent listens on a public address; the existing nginx or Caddy routes the app and ops domains to it.
2. **Isolation by cgroups.** Every KakiAgent process, Postgres included, runs in `kaki.slice` with `MemoryHigh` 1000 MB, `MemoryMax` 1400 MB, `MemorySwapMax` 1536 MB and half the CPU and IO weight of the other apps. Each role has its own heap and memory cap. Under pressure the kernel reclaims and swaps KakiAgent first, so the other apps keep their memory. Setup adds a 2 GB swap file if swap is under 2 GB.
3. **AWS for queues, files, scanning and mail.** SQS, S3 (with the Object Lock audit anchors), GuardDuty Malware Protection and SES stay in ap-southeast-1, from the same Terraform modules as `envs/prod` (`infra/terraform/envs/droplet`). The droplet signs in as one scoped IAM user. Data at rest stays in Singapore: the droplet is in DigitalOcean sgp1 and the AWS side is in ap-southeast-1 (ADR-003).
4. **OpenAI through `openai-compat`.** Every model tier uses GPT-5 nano; embeddings use text-embedding-3-small at 1024 dimensions, so the schema (ADR-006's dimension) is unchanged. OpenAI is a sub-processor in the US. DeepSeek V4 Flash is a configuration-only fallback for chat (it has no embeddings, and processes data in China). The real-model eval (AGT-14, M1.5) runs on this configuration before the first tenant goes live.
5. **Deploys are scripted.** `infra/droplet/deploy.sh` builds on a Linux machine or GitHub Actions, uploads with rsync, applies migrations, restarts the roles one at a time and waits for each to be ready, and rolls back to the previous release if any isn't. A nightly `pg_dump` goes to S3.

**Exit condition**
Move to the ADR-023 launch profile at the earliest of: a second paying tenant whose traffic pushes `kaki.slice` into swap during business hours, 5 paying tenants, or a customer contract that needs the NFR-04 availability target. The move is a restore of the nightly dump into RDS and a switch of the env file; the code and the AWS resources carry over.

**Consequences**
- Running cost is the droplet (already paid), a few dollars of AWS pay-per-use, and model spend (about US$0.0005 per conversation at GPT-5 nano prices of 2026-12-31).
- One machine is a single point of failure. Recovery is a new droplet, `deploy.sh --setup`, and a restore of last night's dump: up to a day of data and a few hours of downtime.
- The governance gates (FEAT-073 legal review, the incident tabletop and others in pending actions) are deferred by the owner, not dropped. The privacy notice must name OpenAI as a sub-processor before the first tenant goes live.
- Inference leaves Singapore (OpenAI in the US) where ADR-006 had it in Australia. Tenants are told in the privacy notice.

**Alternatives considered**
- **The ADR-023 launch profile now:** about US$174–198 a month (`launch-cost-analysis.md` §6, estimate of 2026-10-19) before the first invoice.
- **Docker Compose on the droplet:** a second daemon and per-container overhead on a machine with about 1.2 GB free.
- **A cheaper VPS elsewhere:** OVH, the cheapest, has no Singapore region; a 4 GB droplet resize remains the first fallback if memory runs short.
- **Claude Haiku 5.5 via the anthropic provider:** the owner chose OpenAI or DeepSeek on price.
