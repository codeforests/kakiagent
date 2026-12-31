#!/usr/bin/env bash
# Deploys KakiAgent to the shared droplet (ADR-028). Run from a Linux x64 machine (WSL or
# GitHub Actions, .github/workflows/deploy-droplet.yml) that can SSH to the droplet as root.
#
#   First time, set the server up (installs Postgres, Valkey, Node, units, web routes):
#     infra/droplet/deploy.sh --setup --app-domain app.example.com --ops-domain ops.example.com root@<droplet>
#   Then, and for every release:
#     infra/droplet/deploy.sh root@<droplet>
#   Create the first tenant (after the first release):
#     infra/droplet/deploy.sh --tenant "BrainBubblz" brainbubblz owner@example.com https://brainbubblz.com root@<droplet>
#
# The release is built here, not on the droplet, and uploaded with rsync against the live
# release (unchanged files become hard links), so the droplet only copies and restarts.
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
mode=deploy app_domain="" ops_domain="" tenant=()
while [ $# -gt 1 ]; do
  case $1 in
    --setup) mode=setup; shift ;;
    --app-domain) app_domain=$2; shift 2 ;;
    --ops-domain) ops_domain=$2; shift 2 ;;
    --tenant) mode=tenant; tenant=("$2" "$3" "$4" "$5"); shift 5 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
host=${1:?usage: deploy.sh [--setup --app-domain D --ops-domain D | --tenant NAME SLUG EMAIL ORIGIN] root@<droplet>}
ssh_opts=(-o BatchMode=yes -o ServerAliveInterval=30)

if [ "$mode" = setup ]; then
  [ -n "$app_domain" ] && [ -n "$ops_domain" ] || { echo "--setup needs --app-domain and --ops-domain" >&2; exit 2; }
  tmp=$(mktemp -d)
  cp -R "$root/infra/droplet/server" "$tmp/server"
  cp "$root/.nvmrc" "$tmp/.nvmrc"
  node -p "require('$root/apps/ingest-worker/package.json').dependencies['playwright-core']" >"$tmp/PLAYWRIGHT_VERSION"
  rsync -az --delete -e "ssh ${ssh_opts[*]}" "$tmp/" "$host:/root/kaki-setup/"
  rm -rf "$tmp"
  # -t: setup-server asks for a yes before it installs anything.
  ssh "${ssh_opts[@]}" -t "$host" bash /root/kaki-setup/server/setup-server.sh \
    --app-domain "$app_domain" --ops-domain "$ops_domain" \
    --node-version "$(node -p process.versions.node)" ${KAKI_SETUP_YES:+--yes}
  exit 0
fi

if [ "$mode" = tenant ]; then
  remote=$(printf '%q ' runuser -u kaki -- /opt/kaki/node/bin/node --env-file=/etc/kaki/kaki.env \
    dist/tenant-create.mjs --name "${tenant[0]}" --slug "${tenant[1]}" \
    --owner "${tenant[2]}" --origin "${tenant[3]}")
  ssh "${ssh_opts[@]}" "$host" "cd /opt/kaki/current/packages/db && $remote"
  exit 0
fi

id="$(date -u +%Y%m%d%H%M%S)-$(git -C "$root" rev-parse --short HEAD)"
out=$(mktemp -d)/release
"$root/infra/droplet/build-release.sh" "$out"
echo "==> upload release $id"
rsync -az --delete --chown=kaki:kaki --link-dest=/opt/kaki/current/ \
  -e "ssh ${ssh_opts[*]}" "$out/" "$host:/opt/kaki/releases/$id/"
rm -rf "$(dirname "$out")"
ssh "${ssh_opts[@]}" "$host" bash "/opt/kaki/releases/$id/server/activate-release.sh" "$id"
