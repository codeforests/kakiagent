#!/usr/bin/env bash
# Switches the droplet to an uploaded release (ADR-028). Run as root by deploy.sh:
#
#   activate-release.sh <release-id>
#
# 1. checks /etc/kaki/kaki.env has every value a deploy needs;
# 2. applies database migrations (forward-only; the roles stay up meanwhile);
# 3. points /opt/kaki/current at the release and restarts the roles one at a time, waiting
#    for each to report ready, so memory use never spikes with five cold starts at once;
# 4. if any role isn't ready within 90 s, points back at the previous release, restarts
#    the roles on it and exits 1;
# 5. keeps the three newest releases.
set -euo pipefail

id=${1:?usage: activate-release.sh <release-id>}
rel=/opt/kaki/releases/$id
env_file=/etc/kaki/kaki.env
[ -d "$rel/apps/api/dist" ] || { echo "no release at $rel" >&2; exit 1; }
[ -f "$env_file" ] || { echo "$env_file is missing: run setup-server.sh first" >&2; exit 1; }

missing=()
for var in LLM_API_KEY AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY SQS_TURNS_QUEUE_URL \
  SQS_INGEST_QUEUE_URL SQS_CHANNEL_SEND_QUEUE_URL QUARANTINE_BUCKET SOURCES_BUCKET \
  AUDIT_ANCHOR_BUCKET EMAIL_FROM SMTP_URL SUPPORT_EMAIL; do
  grep -Eq "^${var}=.+" "$env_file" || missing+=("$var")
done
if grep -q '__APP_DOMAIN__\|__OPS_DOMAIN__\|__SECRET__\|__KEY32__\|__PW_' "$env_file"; then
  missing+=("(placeholders left in kaki.env)")
fi
if [ ${#missing[@]} -gt 0 ]; then
  echo "fill these in $env_file before deploying: ${missing[*]}" >&2
  exit 1
fi

declare -A PORT=([api]=3100 [realtime]=3101 [agent-worker]=3102 [ingest-worker]=3103 [scheduler-worker]=3104)
# Workers first, the api last: the dashboard keeps working on the old api until the end.
ORDER=(scheduler-worker ingest-worker agent-worker realtime api)
node=/opt/kaki/node/bin/node
as_kaki() { runuser -u kaki -- env HOME=/opt/kaki/shared "$@"; }

ready() {
  local role=$1
  for _ in $(seq 1 45); do
    if curl -fsS -m 3 "http://127.0.0.1:${PORT[$role]}/readyz" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  echo "kaki@$role is not ready:" >&2
  curl -sS -m 3 "http://127.0.0.1:${PORT[$role]}/readyz" >&2 || true
  journalctl -u "kaki@$role" -n 30 --no-pager >&2 || true
  return 1
}

restart_all() {
  local role
  for role in "${ORDER[@]}"; do
    systemctl restart "kaki@$role"
    ready "$role" || return 1
  done
}

echo "==> release $id ($(cat "$rel/REVISION" 2>/dev/null || echo unknown))"
chown -R kaki:kaki "$rel"

echo "==> database: roles and migrations"
(cd "$rel/packages/db" && as_kaki nice -n 5 "$node" --env-file="$env_file" dist/setup.mjs)

prev=$(readlink -f /opt/kaki/current 2>/dev/null || true)
echo "==> switching /opt/kaki/current to $rel"
ln -sfn "$rel" /opt/kaki/current.next && mv -Tf /opt/kaki/current.next /opt/kaki/current
for role in "${ORDER[@]}"; do systemctl enable "kaki@$role" >/dev/null 2>&1; done
systemctl enable kaki.target >/dev/null 2>&1 || true

if ! restart_all; then
  if [ -n "$prev" ] && [ -d "$prev" ] && [ "$prev" != "$rel" ]; then
    echo "==> rolling back to $prev" >&2
    ln -sfn "$prev" /opt/kaki/current.next && mv -Tf /opt/kaki/current.next /opt/kaki/current
    restart_all || echo "the previous release isn't ready either: check journalctl -u 'kaki@*'" >&2
  fi
  exit 1
fi

echo "==> pruning old releases (keeping 3)"
current=$(readlink -f /opt/kaki/current)
ls -1dt /opt/kaki/releases/*/ 2>/dev/null | sed 's#/$##' | tail -n +4 | while read -r old; do
  [ "$old" = "$current" ] || rm -rf "$old"
done

echo "==> live: $(cat "$rel/REVISION" 2>/dev/null || echo "$id")"
systemctl --no-pager --plain list-units 'kaki@*' 'kaki-valkey.service' 'postgresql@16-main.service' | head -10
free -m
