#!/usr/bin/env bash
# One-time (and re-runnable) setup of the shared droplet for KakiAgent (ADR-028).
# Run as root on the droplet; deploy.sh --setup copies this folder there and runs it.
#
#   setup-server.sh --app-domain app.example.com --ops-domain ops.example.com \
#     [--node-version 22.x.y] [--playwright 1.64.1] [--yes]
#
# It is careful with the apps already on the box:
# - everything KakiAgent runs lives under its own `kaki` user, /opt/kaki and /etc/kaki;
# - Node is a private copy in /opt/kaki/node (the system Node and PM2 are untouched);
# - Postgres 16 and Valkey listen on 127.0.0.1 only; Valkey runs as its own unit on 6380,
#   so an existing Redis or Valkey on 6379 is untouched;
# - all of it runs in kaki.slice with memory limits, lower CPU and IO weight, so under
#   memory pressure the kernel reclaims (swaps) KakiAgent's memory before anyone else's;
# - the web server is only given an extra site file, tested before a graceful reload;
# - nothing else is restarted, and no firewall rule is changed (it prints advice instead).
set -euo pipefail

APP_DOMAIN="" OPS_DOMAIN="" NODE_VERSION="" PLAYWRIGHT_VERSION="" YES=0
here=$(cd "$(dirname "$0")" && pwd)
while [ $# -gt 0 ]; do
  case $1 in
    --app-domain) APP_DOMAIN=$2; shift 2 ;;
    --ops-domain) OPS_DOMAIN=$2; shift 2 ;;
    --node-version) NODE_VERSION=$2; shift 2 ;;
    --playwright) PLAYWRIGHT_VERSION=$2; shift 2 ;;
    --yes) YES=1; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
[ -n "$APP_DOMAIN" ] && [ -n "$OPS_DOMAIN" ] || {
  echo "usage: setup-server.sh --app-domain <app.example.com> --ops-domain <ops.example.com>" >&2
  exit 2
}
[ -n "$PLAYWRIGHT_VERSION" ] || PLAYWRIGHT_VERSION=$(cat "$here/../PLAYWRIGHT_VERSION" 2>/dev/null || echo 1.64.1)

KAKI_PORTS=(3100 3101 3102 3103 3104 6380)
log() { printf '\n==> %s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }

log "pre-flight checks"
free -m
df -h / | tail -1
# The user owning whatever listens on a TCP port, or nothing when it's free.
port_user() {
  local pid
  pid=$(ss -ltnpH "sport = :$1" | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)
  [ -n "$pid" ] && ps -o user= -p "$pid" | tr -d ' '
}
for p in "${KAKI_PORTS[@]}"; do
  u=$(port_user "$p" || true)
  if [ -n "$u" ] && [ "$u" != kaki ]; then
    echo "port $p is already used by another program (user $u):" >&2
    ss -ltnpH "sport = :$p" >&2
    exit 1
  fi
done
u=$(port_user 5432 || true)
if [ -n "$u" ] && [ "$u" != postgres ]; then
  echo "port 5432 is used by something other than Postgres (user $u); stop and ask before going on" >&2
  exit 1
fi
swap_mb=$(free -m | awk '/^Swap:/ {print $2}')
if [ "${swap_mb:-0}" -lt 2000 ]; then
  warn "only ${swap_mb} MB of swap; adding a 2 GB swap file at /swap-kaki"
  if [ ! -f /swap-kaki ]; then
    fallocate -l 2G /swap-kaki && chmod 600 /swap-kaki && mkswap /swap-kaki >/dev/null
    grep -q '^/swap-kaki ' /etc/fstab || echo '/swap-kaki none swap sw 0 0' >>/etc/fstab
  fi
  swapon /swap-kaki 2>/dev/null || true
fi
if [ "$YES" != 1 ]; then
  read -r -p "Install KakiAgent for https://$APP_DOMAIN and https://$OPS_DOMAIN? [y/N] " ok
  [ "$ok" = y ] || [ "$ok" = Y ] || exit 1
fi

log "packages (Postgres 16 + pgvector from PGDG, Valkey, OCR and PDF tools)"
export DEBIAN_FRONTEND=noninteractive
# Low priority, so the other apps keep their CPU and disk during the install.
APT="nice -n 10 ionice -c3 apt-get -y -q -o Dpkg::Options::=--force-confold"
$APT update >/dev/null
$APT install postgresql-common ca-certificates curl rsync xz-utils >/dev/null
if [ ! -f /etc/apt/sources.list.d/pgdg.list ] && [ ! -f /etc/apt/sources.list.d/pgdg.sources ]; then
  /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y >/dev/null
fi
# Remember whether a packaged Redis/Valkey was already running, so only one this install
# starts gets stopped again.
had_redis=0
for svc in valkey-server redis-server; do systemctl is-active --quiet "$svc" && had_redis=1; done
$APT install postgresql-16 postgresql-16-pgvector tesseract-ocr tesseract-ocr-eng \
  tesseract-ocr-chi-sim poppler-utils >/dev/null
if apt-cache show valkey-server >/dev/null 2>&1; then
  $APT install valkey-server >/dev/null
  VALKEY_BIN=/usr/bin/valkey-server
else
  $APT install redis-server >/dev/null
  VALKEY_BIN=/usr/bin/redis-server
fi
# The packaged Valkey/Redis service isn't used (ours is kaki-valkey on 127.0.0.1:6380).
if [ "$had_redis" = 0 ]; then
  for svc in valkey-server redis-server; do
    systemctl disable --now "$svc" >/dev/null 2>&1 || true
  done
fi

log "user and folders"
id kaki >/dev/null 2>&1 || useradd --system --create-home --home-dir /opt/kaki --shell /usr/sbin/nologin kaki
install -d -o kaki -g kaki -m 755 /opt/kaki /opt/kaki/releases
install -d -o kaki -g kaki -m 750 /opt/kaki/shared /opt/kaki/shared/valkey
install -d -o root -g kaki -m 750 /etc/kaki
install -d -o kaki -g kaki -m 750 /var/backups/kaki

log "Node.js (private copy in /opt/kaki/node)"
if [ -z "$NODE_VERSION" ]; then
  major=$(cat "$here/../.nvmrc" 2>/dev/null || echo 22)
  # index.json lists the newest release first.
  NODE_VERSION=$(curl -fsSL https://nodejs.org/dist/index.json |
    grep -o "\"version\":\"v${major}\.[0-9]*\.[0-9]*\"" | head -1 | sed -E 's/.*"v([0-9.]+)"/\1/')
fi
if [ "$(/opt/kaki/node/bin/node -v 2>/dev/null)" != "v$NODE_VERSION" ]; then
  tmp=$(mktemp -d)
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz" -o "$tmp/node.tar.xz"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep " node-v$NODE_VERSION-linux-x64.tar.xz\$" SHASUMS256.txt |
    sed "s/node-v$NODE_VERSION-linux-x64.tar.xz/node.tar.xz/" | sha256sum -c - >/dev/null)
  rm -rf /opt/kaki/node.new && mkdir -p /opt/kaki/node.new
  tar -xJf "$tmp/node.tar.xz" -C /opt/kaki/node.new --strip-components=1
  rm -rf /opt/kaki/node && mv /opt/kaki/node.new /opt/kaki/node
  rm -rf "$tmp"
fi
/opt/kaki/node/bin/node -v

log "Chromium for website crawling (headless shell $PLAYWRIGHT_VERSION) and its libraries"
export PLAYWRIGHT_BROWSERS_PATH=/opt/kaki/shared/ms-playwright
PATH=/opt/kaki/node/bin:$PATH nice -n 10 /opt/kaki/node/bin/npx -y "playwright-core@$PLAYWRIGHT_VERSION" \
  install-deps chromium >/dev/null
runuser -u kaki -- env PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH PATH=/opt/kaki/node/bin:$PATH \
  HOME=/opt/kaki/shared nice -n 10 /opt/kaki/node/bin/npx -y "playwright-core@$PLAYWRIGHT_VERSION" \
  install --only-shell chromium >/dev/null

log "configuration file /etc/kaki/kaki.env"
rand() { openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 40; }
key32() { openssl rand 32 | base64 | tr '+/' '-_' | tr -d '='; }
if [ ! -f /etc/kaki/kaki.env ]; then
  tmpenv=$(mktemp)
  sed -e "s/__APP_DOMAIN__/$APP_DOMAIN/g" -e "s/__OPS_DOMAIN__/$OPS_DOMAIN/g" \
    "$here/kaki.env.example" >"$tmpenv"
  # One password per database role, used in both its password and its URL lines.
  for name in OWNER APP_DASHBOARD APP_AGENT_VISITOR APP_OUTBOX APP_IDENTITY APP_INGEST APP_EXPORT APP_OPERATOR; do
    pw=$(rand)
    sed -i "s/__PW_${name}__/$pw/g" "$tmpenv"
  done
  while grep -q '__SECRET__' "$tmpenv"; do sed -i "0,/__SECRET__/s//$(rand)/" "$tmpenv"; done
  while grep -q '__KEY32__' "$tmpenv"; do sed -i "0,/__KEY32__/s//$(key32)/" "$tmpenv"; done
  install -o kaki -g kaki -m 600 "$tmpenv" /etc/kaki/kaki.env
  rm -f "$tmpenv"
  echo "wrote /etc/kaki/kaki.env: fill in every '<you set>' value before the first deploy"
else
  echo "kept the existing /etc/kaki/kaki.env"
fi
# Per-role ports, on 127.0.0.1 (HOST and HEALTH_HOST are in kaki.env).
declare -A ROLE_PORT=([api]=3100 [realtime]=3101 [agent-worker]=3102 [ingest-worker]=3103 [scheduler-worker]=3104)
for role in "${!ROLE_PORT[@]}"; do
  printf 'PORT=%s\nHEALTH_PORT=%s\n' "${ROLE_PORT[$role]}" "${ROLE_PORT[$role]}" >"/etc/kaki/$role.env"
  chown kaki:kaki "/etc/kaki/$role.env" && chmod 600 "/etc/kaki/$role.env"
done

log "systemd: kaki.slice, kaki@<role>, kaki-valkey, nightly backup"
install -m 644 "$here/systemd/kaki.slice" /etc/systemd/system/kaki.slice
install -m 644 "$here/systemd/kaki@.service" /etc/systemd/system/kaki@.service
install -m 644 "$here/systemd/kaki.target" /etc/systemd/system/kaki.target
install -m 644 "$here/systemd/kaki-backup.service" /etc/systemd/system/kaki-backup.service
install -m 644 "$here/systemd/kaki-backup.timer" /etc/systemd/system/kaki-backup.timer
sed "s#__VALKEY_BIN__#$VALKEY_BIN#" "$here/systemd/kaki-valkey.service" >/etc/systemd/system/kaki-valkey.service
for role in api realtime agent-worker ingest-worker scheduler-worker; do
  install -d "/etc/systemd/system/kaki@$role.service.d"
  install -m 644 "$here/systemd/kaki@$role.service.d/memory.conf" "/etc/systemd/system/kaki@$role.service.d/memory.conf"
done
install -d /etc/systemd/system/postgresql@16-main.service.d
install -m 644 "$here/systemd/postgresql-kaki.conf" /etc/systemd/system/postgresql@16-main.service.d/kaki.conf
install -m 640 -o kaki -g kaki "$here/valkey-kaki.conf" /etc/kaki/valkey.conf
install -m 755 "$here/backup.sh" /opt/kaki/backup.sh
systemctl daemon-reload

log "Postgres 16: small-box settings, local connections only"
if ! [ -d /etc/postgresql/16/main ]; then pg_createcluster 16 main >/dev/null; fi
install -m 644 "$here/postgresql-kaki.conf" /etc/postgresql/16/main/conf.d/kaki.conf
sed -i "s/^#\?listen_addresses.*/listen_addresses = '127.0.0.1'/" /etc/postgresql/16/main/postgresql.conf
systemctl enable postgresql@16-main >/dev/null 2>&1 || true
systemctl restart postgresql@16-main
owner_pw=$(grep '^DATABASE_OWNER_URL=' /etc/kaki/kaki.env | sed -E 's#.*kaki_owner:([^@]*)@.*#\1#')
runuser -u postgres -- psql -qtA -v ON_ERROR_STOP=1 -v pw="$owner_pw" <<'SQL' >/dev/null
select format('create role kaki_owner with login superuser password %L', :'pw')
where not exists (select 1 from pg_roles where rolname = 'kaki_owner') \gexec
select format('alter role kaki_owner with login superuser password %L', :'pw') \gexec
select 'create database kakiagent owner kaki_owner'
where not exists (select 1 from pg_database where datname = 'kakiagent') \gexec
SQL

log "Valkey on 127.0.0.1:6380"
systemctl enable --now kaki-valkey >/dev/null 2>&1
systemctl enable kaki-backup.timer >/dev/null 2>&1 && systemctl start kaki-backup.timer

log "web server: routes for $APP_DOMAIN and $OPS_DOMAIN"
web_done=0
if systemctl is-active --quiet nginx; then
  sed -e "s/__APP_DOMAIN__/$APP_DOMAIN/g" -e "s/__OPS_DOMAIN__/$OPS_DOMAIN/g" "$here/web/nginx-kaki.conf" \
    >/etc/nginx/sites-available/kaki.conf
  ln -sf /etc/nginx/sites-available/kaki.conf /etc/nginx/sites-enabled/kaki.conf
  if nginx -t 2>/dev/null; then
    systemctl reload nginx && web_done=1
    if command -v certbot >/dev/null; then
      certbot --nginx -n --keep-until-expiring --redirect -d "$APP_DOMAIN" -d "$OPS_DOMAIN" \
        --agree-tos --register-unsafely-without-email || warn "certbot failed: check that both domains point at this droplet, then run: certbot --nginx -d $APP_DOMAIN -d $OPS_DOMAIN"
    else
      warn "nginx serves KakiAgent over HTTP only until you add certificates: apt install certbot python3-certbot-nginx, then certbot --nginx -d $APP_DOMAIN -d $OPS_DOMAIN"
    fi
  else
    rm -f /etc/nginx/sites-enabled/kaki.conf
    warn "nginx -t failed with the KakiAgent site, so it was not enabled:"; nginx -t || true
  fi
elif systemctl is-active --quiet caddy; then
  install -d /etc/caddy/conf.d
  sed -e "s/__APP_DOMAIN__/$APP_DOMAIN/g" -e "s/__OPS_DOMAIN__/$OPS_DOMAIN/g" "$here/web/kaki.caddy" \
    >/etc/caddy/conf.d/kaki.caddy
  grep -q '^import /etc/caddy/conf.d/\*' /etc/caddy/Caddyfile || printf '\nimport /etc/caddy/conf.d/*.caddy\n' >>/etc/caddy/Caddyfile
  if caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
    systemctl reload caddy && web_done=1
  else
    warn "caddy validate failed with the KakiAgent site; not reloaded:"; caddy validate --config /etc/caddy/Caddyfile || true
  fi
fi
if [ "$web_done" != 1 ]; then
  warn "no running nginx or Caddy found. Add one of these to your web server by hand:"
  echo "  $here/web/nginx-kaki.conf  or  $here/web/kaki.caddy"
fi
# The web server reads the static builds under /opt/kaki/current (no secrets there; they
# are only in /etc/kaki and /opt/kaki/shared).
chmod 755 /opt/kaki /opt/kaki/releases

touch /etc/kaki/.installed
log "done"
cat <<EOF
Next:
 1. Fill in every '<you set>' value in /etc/kaki/kaki.env (OpenAI key, AWS keys, the
    terraform output, SES SMTP URL, SUPPORT_EMAIL).
 2. From your machine or GitHub Actions: infra/droplet/deploy.sh root@<droplet>
Firewall advice (not changed by this script): allow only 22, 80 and 443 from outside;
ports 3100-3104, 5432 and 6380 listen on 127.0.0.1 only. Check: ss -ltnp
EOF
ss -ltnpH | awk '$4 !~ /^(127\.0\.0\.1|\[::1\]):/ {print "  listening publicly: " $4 "  " $6}'
