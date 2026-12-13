#!/usr/bin/env bash
# =============================================================================
# install.sh — turns a fresh Debian/Ubuntu VPS into the MANAGEMENT VPS:
#
#   • Pangolin (Pangolin + Gerbil + Traefik) owns ports 80/443 and is the only
#     public way into dashboards: Dokploy and Grafana sit behind Pangolin SSO.
#   • Dokploy (UI + Swarm) — its own Traefik is removed and port 3000 is unpublished.
#   • Observability: Prometheus + Loki + Grafana, fed by Grafana Alloy on every
#     VPS through a write-only ingest gateway that only listens on WireGuard.
#   • A private WireGuard network (wg-mgmt, 10.88.0.0/24) to all managed VPSes:
#     Dokploy SSH and telemetry travel over it.
#   • Firewall: UFW for host ports + a DOCKER-USER guard for container ports
#     (Docker bypasses UFW otherwise), fail2ban, SSH keys only, auto updates.
#   • 'mgmt' CLI:  mgmt add-node <name>  → token for node-bootstrap.sh
#
# Usage (as root, from the folder holding install.sh, mgmt and node-bootstrap.sh):
#   bash install.sh --domain example.com --email you@example.com
#
# DNS first:  A  pangolin.example.com → this VPS   and   A  *.example.com → this VPS
# =============================================================================
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

[ -f "$SCRIPT_DIR/node-bootstrap.sh" ] || { echo "node-bootstrap.sh must be next to install.sh" >&2; exit 1; }
[ -f "$SCRIPT_DIR/mgmt" ] || { echo "mgmt must be next to install.sh" >&2; exit 1; }
# shared functions (hardening, docker, guard, alloy)
# shellcheck source=node-bootstrap.sh
VPS_MGMT_LIB_ONLY=1 . "$SCRIPT_DIR/node-bootstrap.sh"

# ----------------------------------------------------------- pinned versions --
# Pin these to exact versions after a first successful install (docker ps → image tags).
PANGOLIN_TAG="${PANGOLIN_TAG:-latest}"
GERBIL_TAG="${GERBIL_TAG:-latest}"
TRAEFIK_TAG="${TRAEFIK_TAG:-v3.7}"
BADGER_VERSION="${BADGER_VERSION:-v1.8.0}"
PROMETHEUS_TAG="${PROMETHEUS_TAG:-latest}"
LOKI_TAG="${LOKI_TAG:-latest}"
GRAFANA_TAG="${GRAFANA_TAG:-latest}"
NGINX_TAG="${NGINX_TAG:-stable-alpine}"

# ------------------------------------------------------------------ options ---
BASE_DOMAIN=""; ACME_EMAIL=""; PANGOLIN_SUB=""; GRAFANA_SUB=""; DOKPLOY_SUB=""
PANGOLIN_HOST=""; GRAFANA_HOST=""; DOKPLOY_HOST=""; NCC_HOST=""; PANGOLIN_EDITION=""
PUBLIC_IP=""; WG_PORT=""; WG_NET=""; ASSUME_YES=0
ALERT_EMAIL=""; SMTP_HOST=""; SMTP_USER=""; SMTP_FROM=""; CROWDSEC=""; WITH_CONSOLE=""; SKIP_SSH_HARDENING=""

usage() {
  cat <<'EOF'
Usage: bash install.sh --domain example.com --email you@example.com [options]

  --domain D           base domain your apps are published under through Pangolin (DNS: *.D → this VPS)
  --email E            Let's Encrypt contact e-mail
  --pangolin-host H    Pangolin dashboard host, any depth or domain (default: pangolin.D),
                       e.g. access.servers.example.com. Hosts you don't pass are asked for.
  --grafana-host H     Grafana host                   (default: grafana.D)
  --dokploy-host H     Dokploy host                   (default: dokploy.D)
  --ncc-host H         Nivrox Cloud Console host      (default: nivrox.D)
  --pangolin-edition E ee (Enterprise, default) or ce (Community). Enterprise is free for personal use and
                       businesses under \$100K revenue (license key in Pangolin → Server Admin → License)
  --pangolin-sub S     shorthand for --pangolin-host S.D; S may contain dots (access.servers)
  --grafana-sub S      shorthand for --grafana-host S.D
  --dokploy-sub S      shorthand for --dokploy-host S.D
  --public-ip IP       override auto-detected public IPv4
  --wg-port P          WireGuard port for managed VPSes (default: 51830/udp)
  --wg-net A.B.C       /24 prefix for the private network (default: 10.88.0)
  --skip-ssh-hardening leave sshd untouched
  --no-crowdsec        don't install CrowdSec (edge + SSH auto-bans, community blocklist)
  --crowdsec           install CrowdSec after all (a re-run otherwise keeps the earlier choice)
  --with-ncc           also install the Nivrox Cloud Console (NCC): web UI to add servers, firewall, bans…
  --alert-email E      send high-risk alerts to E (needs the --smtp-* options)
  --smtp-host H:P      SMTP server, e.g. smtp.office365.com:587 (password: SMTP_PASSWORD env or prompt)
  --smtp-user U        SMTP username
  --smtp-from F        sender address (default: the SMTP user)
  -y, --yes            don't ask for confirmation
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) BASE_DOMAIN="${2:-}"; shift 2;;
    --email) ACME_EMAIL="${2:-}"; shift 2;;
    --pangolin-sub) PANGOLIN_SUB="${2:-}"; shift 2;;
    --grafana-sub) GRAFANA_SUB="${2:-}"; shift 2;;
    --dokploy-sub) DOKPLOY_SUB="${2:-}"; shift 2;;
    --pangolin-host) PANGOLIN_HOST="${2:-}"; shift 2;;
    --grafana-host) GRAFANA_HOST="${2:-}"; shift 2;;
    --dokploy-host) DOKPLOY_HOST="${2:-}"; shift 2;;
    --ncc-host) NCC_HOST="${2:-}"; shift 2;;
    --pangolin-edition) PANGOLIN_EDITION="${2:-}"; shift 2;;
    --public-ip) PUBLIC_IP="${2:-}"; shift 2;;
    --wg-port) WG_PORT="${2:-}"; shift 2;;
    --wg-net) WG_NET="${2:-}"; shift 2;;
    --skip-ssh-hardening) SKIP_SSH_HARDENING=1; shift;;
    --no-crowdsec) CROWDSEC=0; shift;;
    --crowdsec) CROWDSEC=1; shift;;
    --with-ncc|--with-console) WITH_CONSOLE=1; shift;;
    --alert-email) ALERT_EMAIL="${2:-}"; shift 2;;
    --smtp-host) SMTP_HOST="${2:-}"; shift 2;;
    --smtp-user) SMTP_USER="${2:-}"; shift 2;;
    --smtp-from) SMTP_FROM="${2:-}"; shift 2;;
    -y|--yes) ASSUME_YES=1; shift;;
    -h|--help) usage; exit 0;;
    *) usage; die "unknown option $1";;
  esac
done

confirm() {
  [ "$ASSUME_YES" = 1 ] && return 0
  local a; read -r -p "$1 [y/N] " a </dev/tty || return 1
  [[ "$a" =~ ^[Yy] ]]
}
ask() { # ask VAR "prompt"
  local __v="$1" __a
  [ -n "${!__v}" ] && return 0
  # works when piped from curl too: prompts read from the terminal, not stdin
  { : </dev/tty; } 2>/dev/null || die "missing option for: $2 (no terminal to ask on)"
  read -r -p "$2: " __a </dev/tty; printf -v "$__v" '%s' "$__a"
}

# ---------------------------------------------------------------- preflight ---
require_root; check_os
# a re-run on an installed server keeps the earlier answers as defaults, so the generated configs stay consistent
# (Pangolin's own config.yml is only written on the first install)
prev() { [ -r "$STATE_DIR/mgmt.env" ] && awk -F= -v k="$1" '$1==k{sub(/^[^=]*=/,""); print; exit}' "$STATE_DIR/mgmt.env" || true; }
if [ -r "$STATE_DIR/mgmt.env" ]; then
  log "Existing install found: earlier settings are the defaults"
  BASE_DOMAIN="${BASE_DOMAIN:-$(prev BASE_DOMAIN)}"; ACME_EMAIL="${ACME_EMAIL:-$(prev ACME_EMAIL)}"
  CROWDSEC="${CROWDSEC:-$(prev CROWDSEC)}"; WITH_CONSOLE="${WITH_CONSOLE:-$(prev WITH_CONSOLE)}"
  SKIP_SSH_HARDENING="${SKIP_SSH_HARDENING:-$(prev SKIP_SSH_HARDENING)}"
  PANGOLIN_HOST="${PANGOLIN_HOST:-$(prev PANGOLIN_HOST)}"; GRAFANA_HOST="${GRAFANA_HOST:-$(prev GRAFANA_HOST)}"
  DOKPLOY_HOST="${DOKPLOY_HOST:-$(prev DOKPLOY_HOST)}"; NCC_HOST="${NCC_HOST:-$(prev NCC_HOST)}"
  PANGOLIN_EDITION="${PANGOLIN_EDITION:-$(prev PANGOLIN_EDITION)}"
  WG_PORT="${WG_PORT:-$(prev WG_PORT)}"; WG_NET="${WG_NET:-$(prev WG_NET)}"
fi
WG_PORT="${WG_PORT:-51830}"; WG_NET="${WG_NET:-10.88.0}"
CROWDSEC="${CROWDSEC:-1}"; WITH_CONSOLE="${WITH_CONSOLE:-0}"; SKIP_SSH_HARDENING="${SKIP_SSH_HARDENING:-0}"
ask BASE_DOMAIN "domain (e.g. example.com)"
ask ACME_EMAIL "email for Let's Encrypt"
BASE_DOMAIN="${BASE_DOMAIN,,}"
valid_host "$BASE_DOMAIN" || die "invalid domain: $BASE_DOMAIN"
[[ "$ACME_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || die "invalid email"
[[ "$WG_PORT" =~ ^[0-9]+$ ]] && [ "$WG_PORT" -ne 51820 ] && [ "$WG_PORT" -ne 21820 ] || die "wg port must be numeric and not 51820/21820 (Pangolin uses those)"
[[ "$WG_NET" =~ ^([0-9]{1,3}\.){2}[0-9]{1,3}$ ]] || die "--wg-net must look like 10.88.0"

# ask_host VAR "label" default — a host given as an option is only checked; otherwise ask, with the
# default pre-filled (Enter keeps it). With --yes or without a terminal the default is used.
ask_host() {
  local __v="$1" __a="${!1}"
  if [ -n "$__a" ]; then
    __a="${__a,,}"; valid_host "$__a" || die "invalid host name for $2: $__a"
  elif [ "$ASSUME_YES" = 1 ] || ! { : </dev/tty; } 2>/dev/null; then
    __a="$3"
  else
    while :; do
      read -r -p "  $2 [$3]: " __a </dev/tty
      __a="${__a:-$3}"; __a="${__a,,}"
      valid_host "$__a" && break
      echo "  '$__a' isn't a valid host name, e.g. access.servers.${BASE_DOMAIN}" >/dev/tty
    done
  fi
  printf -v "$__v" '%s' "$__a"
}
# the --*-sub shorthands are the same as giving the full host
[ -z "$PANGOLIN_SUB" ] || PANGOLIN_HOST="${PANGOLIN_HOST:-${PANGOLIN_SUB}.${BASE_DOMAIN}}"
[ -z "$GRAFANA_SUB" ] || GRAFANA_HOST="${GRAFANA_HOST:-${GRAFANA_SUB}.${BASE_DOMAIN}}"
[ -z "$DOKPLOY_SUB" ] || DOKPLOY_HOST="${DOKPLOY_HOST:-${DOKPLOY_SUB}.${BASE_DOMAIN}}"
if [ "$ASSUME_YES" != 1 ] && { : </dev/tty; } 2>/dev/null \
   && { [ -z "$PANGOLIN_HOST" ] || [ -z "$GRAFANA_HOST" ] || [ -z "$DOKPLOY_HOST" ]; }; then
  echo "Host names (Enter keeps the suggestion; any depth works, e.g. access.servers.${BASE_DOMAIN}):" >/dev/tty
fi
ask_host PANGOLIN_HOST "Pangolin dashboard" "pangolin.${BASE_DOMAIN}"
if [ -n "$(prev PANGOLIN_HOST)" ] && [ "$(prev PANGOLIN_HOST)" != "$PANGOLIN_HOST" ]; then
  die "Pangolin already runs on $(prev PANGOLIN_HOST); the installer can't move it. Use: mgmt pangolin-reset --host $PANGOLIN_HOST"
fi
ask_host GRAFANA_HOST "Grafana" "grafana.${BASE_DOMAIN}"
ask_host DOKPLOY_HOST "Dokploy" "dokploy.${BASE_DOMAIN}"
if [ "$WITH_CONSOLE" = 1 ]; then
  ask_host NCC_HOST "Nivrox Cloud Console" "nivrox.${BASE_DOMAIN}"
else
  NCC_HOST="${NCC_HOST:-nivrox.${BASE_DOMAIN}}"; NCC_HOST="${NCC_HOST,,}"
  valid_host "$NCC_HOST" || die "invalid host name for the console: $NCC_HOST"
fi
[ "$(printf '%s\n' "$PANGOLIN_HOST" "$GRAFANA_HOST" "$DOKPLOY_HOST" "$NCC_HOST" | sort -u | wc -l)" -eq 4 ] \
  || die "Pangolin, Grafana, Dokploy and the console each need their own host name"

# Pangolin Enterprise Edition is the same Pangolin on another image; without a license key it runs with the
# Enterprise features locked. Free for personal use and businesses under $100K gross revenue (pangolin.net/fcl).
if [ -z "$PANGOLIN_EDITION" ]; then
  if [ "$ASSUME_YES" != 1 ] && { : </dev/tty; } 2>/dev/null; then
    read -r -p "  Pangolin edition: ee = Enterprise (license key, free under \$100K revenue), ce = Community [ee]: " \
      PANGOLIN_EDITION </dev/tty || true
  fi
  PANGOLIN_EDITION="${PANGOLIN_EDITION:-ee}"
fi
PANGOLIN_EDITION="${PANGOLIN_EDITION,,}"
case "$PANGOLIN_EDITION" in
  ee|enterprise) PANGOLIN_EDITION=ee ;;
  ce|community) PANGOLIN_EDITION=ce ;;
  *) die "--pangolin-edition must be ee or ce" ;;
esac
[[ "$PANGOLIN_TAG" =~ ^[A-Za-z0-9._-]+$ ]] || die "bad PANGOLIN_TAG"
PANGOLIN_IMAGE=$(pangolin_image "$PANGOLIN_EDITION" "$PANGOLIN_TAG")
WG_SERVER_IP="${WG_NET}.1"
WG_NET_CIDR="${WG_NET}.0/24"

exec > >(tee -a /var/log/vps-mgmt-install.log) 2>&1
log "vps-mgmt management install — $(date -Is)"

apt-get update -q >/dev/null && apt_install curl ca-certificates iproute2 >/dev/null
if [ -z "$PUBLIC_IP" ]; then
  PUBLIC_IP=$(curl -4fsS --max-time 6 https://api.ipify.org 2>/dev/null || true)
  [ -n "$PUBLIC_IP" ] || PUBLIC_IP=$(ip -4 route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}')
fi
[[ "$PUBLIC_IP" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || die "could not detect public IPv4, pass --public-ip"
ok "Public IP: $PUBLIC_IP"

check_dns() {
  local host="$1" got
  got=$(dns_ip "$host")
  if [ "$got" = "$PUBLIC_IP" ]; then ok "DNS $host → $got"; return; fi
  warn "$host resolves to '${got:-nothing}', expected $PUBLIC_IP. Let's Encrypt will fail until this is fixed."
  confirm "Continue anyway?" || die "fix DNS and re-run"
}
check_dns "$PANGOLIN_HOST"
check_dns "$GRAFANA_HOST"

EXISTING_DOKPLOY=0
if command -v docker >/dev/null 2>&1 && docker service inspect dokploy >/dev/null 2>&1; then
  EXISTING_DOKPLOY=1
  warn "Existing Dokploy detected. It will be kept, but its Traefik (dokploy-traefik) will be"
  warn "removed and port 3000 unpublished. Apps Dokploy deployed ON THIS server will stop"
  warn "being reachable through Dokploy's Traefik — re-expose them via Pangolin."
  confirm "Adopt the existing Dokploy?" || die "aborted"
else
  for p in 80 443 3000; do
    if ss -ltnH "sport = :$p" | grep -q .; then die "port $p is in use — this installer expects a fresh VPS"; fi
  done
fi

# ------------------------------------------------------------------- base ---
base_packages
auto_updates
kernel_hardening

# ---------------------------------------------------- state + mgmt CLI + wg ---
log "Setting up WireGuard management network ${WG_NET_CIDR} on UDP ${WG_PORT}"
install -d -m 700 "$STATE_DIR" "$STATE_DIR/nodes"
{
  printf 'BASE_DOMAIN=%q\n' "$BASE_DOMAIN"
  printf 'ACME_EMAIL=%q\n' "$ACME_EMAIL"
  printf 'CROWDSEC=%q\n' "$CROWDSEC"
  printf 'WITH_CONSOLE=%q\n' "$WITH_CONSOLE"
  printf 'SKIP_SSH_HARDENING=%q\n' "$SKIP_SSH_HARDENING"
  printf 'PANGOLIN_HOST=%q\n' "$PANGOLIN_HOST"
  printf 'GRAFANA_HOST=%q\n' "$GRAFANA_HOST"
  printf 'DOKPLOY_HOST=%q\n' "$DOKPLOY_HOST"
  printf 'NCC_HOST=%q\n' "$NCC_HOST"
  printf 'PANGOLIN_EDITION=%q\n' "$PANGOLIN_EDITION"
  printf 'PUBLIC_IP=%q\n' "$PUBLIC_IP"
  printf 'WG_PORT=%q\n' "$WG_PORT"
  printf 'WG_NET=%q\n' "$WG_NET"
} > "$STATE_DIR/mgmt.env"
chmod 600 "$STATE_DIR/mgmt.env"
if [ ! -s "$STATE_DIR/wg-mgmt.key" ]; then (umask 077; wg genkey > "$STATE_DIR/wg-mgmt.key"); fi
wg pubkey < "$STATE_DIR/wg-mgmt.key" > "$STATE_DIR/wg-mgmt.pub"

install -d -m 755 /opt/vps-mgmt
install -m 750 "$SCRIPT_DIR/mgmt" /opt/vps-mgmt/mgmt
install -m 644 "$SCRIPT_DIR/node-bootstrap.sh" /opt/vps-mgmt/node-bootstrap.sh
[ -f "$SCRIPT_DIR/install-siem.sh" ] && install -m 644 "$SCRIPT_DIR/install-siem.sh" /opt/vps-mgmt/install-siem.sh
if [ -d "$SCRIPT_DIR/nivrox" ]; then
  install -m 644 "$SCRIPT_DIR/install-nivrox.sh" /opt/vps-mgmt/install-nivrox.sh
  rm -rf /opt/vps-mgmt/nivrox && cp -r "$SCRIPT_DIR/nivrox" /opt/vps-mgmt/nivrox
fi
ln -sf /opt/vps-mgmt/mgmt /usr/local/sbin/mgmt
mgmt _render-wg
systemctl enable "wg-quick@${WG_IF}" >/dev/null 2>&1
systemctl restart "wg-quick@${WG_IF}"
ok "wg-mgmt up at ${WG_SERVER_IP}"

# -------------------------------------------------------------- hardening ---
harden_ssh

log "Configuring UFW"
ufw --force default deny incoming >/dev/null
ufw --force default allow outgoing >/dev/null
for p in $(ssh_ports); do ufw limit "$p/tcp" comment 'ssh' >/dev/null; done
ufw allow 80/tcp comment 'pangolin http (acme + redirect)' >/dev/null
ufw allow 443/tcp comment 'pangolin https' >/dev/null
ufw allow 51820/udp comment 'pangolin gerbil (newt tunnels)' >/dev/null
ufw allow 21820/udp comment 'pangolin clients' >/dev/null
ufw allow "${WG_PORT}/udp" comment 'wg-mgmt (managed VPSes)' >/dev/null
ufw logging low >/dev/null
ufw --force enable >/dev/null
ok "UFW enabled"
setup_fail2ban

# ---------------------------------------------------------------- docker ---
docker_after_wg
install_docker
# guard BEFORE Dokploy so its port 3000 is never publicly reachable, not even briefly
install_guard "80 443" "51820 21820" no "$WG_SERVER_IP"

# --------------------------------------------------------------- dokploy ---
if [ "$EXISTING_DOKPLOY" = 0 ]; then
  mkdir -p "$STATE_DIR" && touch "$STATE_DIR/installed-dokploy"
  log "Installing Dokploy (official installer)"
  curl -fsSL https://dokploy.com/install.sh -o /tmp/dokploy-install.sh
  ADVERTISE_ADDR="$PUBLIC_IP" sh /tmp/dokploy-install.sh
  rm -f /tmp/dokploy-install.sh
fi

log "Waiting for Dokploy service"
for i in $(seq 1 90); do
  if docker service ls --filter name=dokploy --format '{{.Name}} {{.Replicas}}' | grep -q '^dokploy 1/1'; then break; fi
  sleep 2
done
docker service ls --filter name=dokploy --format '{{.Name}} {{.Replicas}}' | grep -q '^dokploy 1/1' || warn "dokploy service not 1/1 yet — check 'docker service ps dokploy'"

log "Removing Dokploy's Traefik (Pangolin owns 80/443) and unpublishing port 3000"
systemctl disable --now dokploy-traefik.service >/dev/null 2>&1 || true
docker rm -f dokploy-traefik >/dev/null 2>&1 || true
if docker service inspect dokploy --format '{{range .Spec.EndpointSpec.Ports}}{{.PublishedPort}} {{end}}' | grep -qw 3000; then
  docker service update --publish-rm 3000 --detach=false dokploy >/dev/null
fi
if docker service inspect dokploy --format '{{range .Spec.EndpointSpec.Ports}}{{.PublishedPort}} {{end}}' | grep -qw 3000; then
  warn "port 3000 still published — the DOCKER-USER guard still blocks it publicly"
else
  ok "Dokploy only reachable inside dokploy-network (via Pangolin)"
fi

# -------------------------------------------------------------- pangolin ---
log "Installing Pangolin stack in /opt/pangolin"
P=/opt/pangolin
install -d -m 750 "$P" "$P/config" "$P/config/traefik" "$P/config/traefik/logs" "$P/config/db" "$P/config/letsencrypt" "$P/config/logs"

cat > "$P/docker-compose.yml" <<EOF
# Managed by vps-mgmt install.sh (layout follows docs.pangolin.net manual install)
name: pangolin
services:
  pangolin:
    image: ${PANGOLIN_IMAGE}
    container_name: pangolin
    restart: unless-stopped
    volumes:
      - ./config:/app/config
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:3001/api/v1/"]
      interval: 10s
      timeout: 10s
      retries: 15

  gerbil:
    image: docker.io/fosrl/gerbil:${GERBIL_TAG}
    container_name: gerbil
    restart: unless-stopped
    depends_on:
      pangolin:
        condition: service_healthy
    command:
      - --reachableAt=http://gerbil:3004
      - --generateAndSaveKeyTo=/var/config/key
      - --remoteConfig=http://pangolin:3001/api/v1/
    volumes:
      - ./config/:/var/config
    cap_add:
      - NET_ADMIN
      - SYS_MODULE
    ports:
      - 51820:51820/udp
      - 21820:21820/udp
      - 443:443
      - 80:80

  traefik:
    image: docker.io/traefik:${TRAEFIK_TAG}
    container_name: traefik
    restart: unless-stopped
    network_mode: service:gerbil   # traefik shares gerbil's network stack
    depends_on:
      pangolin:
        condition: service_healthy
    command:
      - --configFile=/etc/traefik/traefik_config.yml
    volumes:
      - ./config/traefik:/etc/traefik:ro
      - ./config/letsencrypt:/letsencrypt
      - ./config/traefik/logs:/var/log/traefik

networks:
  default:
    driver: bridge
    name: pangolin
EOF

cat > "$P/docker-compose.override.yml" <<'EOF'
# vps-mgmt: let Traefik (inside gerbil's netns) reach the Dokploy UI as http://dokploy:3000
services:
  gerbil:
    networks:
      - default
      - dokploy-network
networks:
  dokploy-network:
    external: true
EOF

if [ ! -f "$P/config/config.yml" ]; then
  SECRET=$(openssl rand -hex 32)
  cat > "$P/config/config.yml" <<EOF
gerbil:
  start_port: 51820
  base_endpoint: "${PANGOLIN_HOST}"

app:
  dashboard_url: "https://${PANGOLIN_HOST}"
  log_level: "info"
  telemetry:
    anonymous_usage: false

domains:
  domain1:
    base_domain: "${BASE_DOMAIN}"
    cert_resolver: "letsencrypt"

server:
  secret: "${SECRET}"
  cors:
    origins: ["https://${PANGOLIN_HOST}"]
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH"]
    allowed_headers: ["X-CSRF-Token", "Content-Type"]
    credentials: false

flags:
  require_email_verification: false
  disable_signup_without_invite: true
  disable_user_create_org: false
  allow_raw_resources: true
EOF
  chmod 600 "$P/config/config.yml"
else
  ok "Keeping existing Pangolin config.yml"
fi

cat > "$P/config/traefik/traefik_config.yml" <<EOF
api:
  insecure: false
  dashboard: false

providers:
  http:
    endpoint: "http://pangolin:3001/api/v1/traefik-config"
    pollInterval: "5s"
  file:
    filename: "/etc/traefik/dynamic_config.yml"

experimental:
  plugins:
    badger:
      moduleName: "github.com/fosrl/badger"
      version: "${BADGER_VERSION}"

log:
  level: "INFO"
  format: "common"
  maxSize: 100
  maxBackups: 3
  maxAge: 3
  compress: true

accessLog:
  filePath: "/var/log/traefik/access.log"
  format: json
  bufferingSize: 100

certificatesResolvers:
  letsencrypt:
    acme:
      httpChallenge:
        entryPoint: web
      email: "${ACME_EMAIL}"
      storage: "/letsencrypt/acme.json"
      caServer: "https://acme-v02.api.letsencrypt.org/directory"

entryPoints:
  web:
    address: ":80"
  websecure:
    address: ":443"
    transport:
      respondingTimeouts:
        readTimeout: "30m"
    http:
      tls:
        certResolver: "letsencrypt"
      encodedCharacters:
        allowEncodedSlash: true
        allowEncodedQuestionMark: true

serversTransport:
  insecureSkipVerify: true

ping:
  entryPoint: "web"
EOF

cat > "$P/config/traefik/dynamic_config.yml" <<EOF
http:
  middlewares:
    badger:
      plugin:
        badger:
          disableForwardAuth: true
    redirect-to-https:
      redirectScheme:
        scheme: https
    security-headers:
      headers:
        stsSeconds: 31536000
        stsIncludeSubdomains: true
        contentTypeNosniff: true
        frameDeny: true
        referrerPolicy: "strict-origin-when-cross-origin"

  routers:
    main-app-router-redirect:
      rule: "Host(\`${PANGOLIN_HOST}\`)"
      service: next-service
      entryPoints: [web]
      middlewares: [redirect-to-https, badger]

    next-router:
      rule: "Host(\`${PANGOLIN_HOST}\`) && !PathPrefix(\`/api/v1\`)"
      service: next-service
      entryPoints: [websecure]
      middlewares: [badger, security-headers]
      tls:
        certResolver: letsencrypt

    api-router:
      rule: "Host(\`${PANGOLIN_HOST}\`) && PathPrefix(\`/api/v1\`)"
      service: api-service
      entryPoints: [websecure]
      middlewares: [badger, security-headers]
      tls:
        certResolver: letsencrypt

    ws-router:
      rule: "Host(\`${PANGOLIN_HOST}\`)"
      service: api-service
      entryPoints: [websecure]
      middlewares: [badger]
      tls:
        certResolver: letsencrypt

  services:
    next-service:
      loadBalancer:
        servers:
          - url: "http://pangolin:3002"
    api-service:
      loadBalancer:
        servers:
          - url: "http://pangolin:3000"

tcp:
  serversTransports:
    pp-transport-v1:
      proxyProtocol:
        version: 1
    pp-transport-v2:
      proxyProtocol:
        version: 2
EOF

docker compose -f "$P/docker-compose.yml" -f "$P/docker-compose.override.yml" --project-directory "$P" pull -q
docker compose -f "$P/docker-compose.yml" -f "$P/docker-compose.override.yml" --project-directory "$P" up -d
log "Waiting for Pangolin to become healthy"
for i in $(seq 1 60); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' pangolin 2>/dev/null)" = healthy ] && break
  sleep 3
done
[ "$(docker inspect -f '{{.State.Health.Status}}' pangolin 2>/dev/null)" = healthy ] && ok "Pangolin healthy" || warn "Pangolin not healthy yet — docker logs pangolin"

# from now on the guard also keeps dokploy-traefik away and restarts Pangolin if needed
install_guard "80 443" "51820 21820" yes "$WG_SERVER_IP"

cat > /etc/logrotate.d/pangolin-traefik <<'EOF'
/opt/pangolin/config/traefik/logs/*.log {
  daily
  rotate 14
  compress
  delaycompress
  missingok
  notifempty
  copytruncate
}
EOF

# --------------------------------------------------------- observability ---
log "Installing observability stack in /opt/observability"
O=/opt/observability
install -d -m 750 "$O" "$O/prometheus" "$O/loki" "$O/ingest" "$O/ingest/stream.d" "$O/grafana/provisioning/datasources" \
  "$O/grafana/provisioning/dashboards" "$O/grafana/provisioning/alerting" "$O/grafana/dashboards"

if [ ! -f "$O/.env" ]; then
  printf 'GRAFANA_ADMIN_PASSWORD=%s\n' "$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-28)" > "$O/.env"
  chmod 600 "$O/.env"
fi

cat > "$O/docker-compose.yml" <<EOF
name: observability
services:
  prometheus:
    image: prom/prometheus:${PROMETHEUS_TAG}
    container_name: prometheus
    restart: unless-stopped
    command:
      - --config.file=/etc/prometheus/prometheus.yml
      - --storage.tsdb.path=/prometheus
      - --storage.tsdb.retention.time=30d
      - --storage.tsdb.retention.size=10GB
      - --web.enable-remote-write-receiver
    volumes:
      - ./prometheus/prometheus.yml:/etc/prometheus/prometheus.yml:ro
      - prometheus-data:/prometheus
    networks: [obs]

  loki:
    image: grafana/loki:${LOKI_TAG}
    container_name: loki
    restart: unless-stopped
    command: -config.file=/etc/loki/loki.yml
    volumes:
      - ./loki/loki.yml:/etc/loki/loki.yml:ro
      - loki-data:/loki
    networks: [obs]

  # write-only ingest gateway: the ONLY thing managed VPSes can reach, and only over WireGuard
  ingest:
    image: nginx:${NGINX_TAG}
    container_name: ingest
    restart: unless-stopped
    depends_on: [prometheus, loki]
    volumes:
      - ./ingest/nginx.conf:/etc/nginx/nginx.conf:ro
      - ./ingest/stream.d:/etc/nginx/stream.d:ro
    ports:
      - "${WG_SERVER_IP}:9090:9090"
      - "${WG_SERVER_IP}:3100:3100"
      - "${WG_SERVER_IP}:1514:1514"   # Wazuh agent relay (configured by 'mgmt set-siem')
      - "${WG_SERVER_IP}:1515:1515"
    networks: [obs]

  grafana:
    image: grafana/grafana:${GRAFANA_TAG}
    container_name: grafana
    restart: unless-stopped
    depends_on: [prometheus, loki]
    environment:
      GF_SECURITY_ADMIN_USER: admin
      GF_SECURITY_ADMIN_PASSWORD: \${GRAFANA_ADMIN_PASSWORD}
      GF_SERVER_ROOT_URL: https://${GRAFANA_HOST}
      GF_USERS_ALLOW_SIGN_UP: "false"
      GF_AUTH_ANONYMOUS_ENABLED: "false"
      GF_SECURITY_COOKIE_SECURE: "true"
      GF_SECURITY_DISABLE_GRAVATAR: "true"
      GF_ANALYTICS_REPORTING_ENABLED: "false"
      GF_ANALYTICS_CHECK_FOR_UPDATES: "false"
      # e-mail alerts: values come from .env, set them with 'mgmt alerts-email'
      GF_SMTP_ENABLED: "\${SMTP_ENABLED:-false}"
      GF_SMTP_HOST: "\${SMTP_HOST:-}"
      GF_SMTP_USER: "\${SMTP_USER:-}"
      GF_SMTP_PASSWORD: "\${SMTP_PASSWORD:-}"
      GF_SMTP_FROM_ADDRESS: "\${SMTP_FROM:-}"
      GF_SMTP_FROM_NAME: VPS alerts
      ALERT_EMAIL: "\${ALERT_EMAIL:-}"
    volumes:
      - grafana-data:/var/lib/grafana
      - ./grafana/provisioning:/etc/grafana/provisioning:ro
      - ./grafana/dashboards:/var/lib/grafana/dashboards:ro
    networks: [obs, pangolin]   # no published ports — reached only through Pangolin

networks:
  obs: {}
  pangolin:
    external: true

volumes:
  prometheus-data:
  loki-data:
  grafana-data:
EOF

cat > "$O/prometheus/prometheus.yml" <<'EOF'
global:
  scrape_interval: 30s
scrape_configs:
  - job_name: prometheus
    static_configs:
      - targets: ["localhost:9090"]
EOF

cat > "$O/loki/loki.yml" <<'EOF'
auth_enabled: false
server:
  http_listen_port: 3100
common:
  instance_addr: 127.0.0.1
  path_prefix: /loki
  storage:
    filesystem:
      chunks_directory: /loki/chunks
      rules_directory: /loki/rules
  replication_factor: 1
  ring:
    kvstore:
      store: inmemory
schema_config:
  configs:
    - from: 2024-01-01
      store: tsdb
      object_store: filesystem
      schema: v13
      index:
        prefix: index_
        period: 24h
limits_config:
  retention_period: 720h
  ingestion_rate_mb: 8
  ingestion_burst_size_mb: 16
compactor:
  working_directory: /loki/compactor
  retention_enabled: true
  delete_request_store: filesystem
analytics:
  reporting_enabled: false
EOF

cat > "$O/ingest/nginx.conf" <<'EOF'
worker_processes 1;
events { worker_connections 1024; }
# TCP relay for Wazuh agents → SIEM VPS; empty until 'mgmt set-siem'
stream { include /etc/nginx/stream.d/*.conf; }
http {
  server_tokens off;
  access_log off;
  client_max_body_size 16m;
  limit_req_zone $binary_remote_addr zone=ingest:10m rate=50r/s;

  server {                      # Prometheus remote-write only
    listen 9090;
    location = /api/v1/write {
      limit_except POST { deny all; }
      limit_req zone=ingest burst=200 nodelay;
      proxy_pass http://prometheus:9090;
    }
    location / { return 403; }
  }
  server {                      # Loki push only
    listen 3100;
    location = /loki/api/v1/push {
      limit_except POST { deny all; }
      limit_req zone=ingest burst=200 nodelay;
      proxy_pass http://loki:3100;
    }
    location / { return 403; }
  }
}
EOF

cat > "$O/grafana/provisioning/datasources/datasources.yml" <<'EOF'
apiVersion: 1
datasources:
  - name: Prometheus
    uid: prometheus
    type: prometheus
    access: proxy
    url: http://prometheus:9090
    isDefault: true
  - name: Loki
    uid: loki
    type: loki
    access: proxy
    url: http://loki:3100
EOF

cat > "$O/grafana/provisioning/dashboards/dashboards.yml" <<'EOF'
apiVersion: 1
providers:
  - name: vps-mgmt
    folder: Infrastructure
    type: file
    options:
      path: /var/lib/grafana/dashboards
EOF

if [ ! -s "$O/grafana/dashboards/node-exporter-full.json" ]; then
  if curl -fsSL --max-time 30 https://grafana.com/api/dashboards/1860/revisions/latest/download -o /tmp/node-full.json; then
    sed 's/\${DS_PROMETHEUS}/prometheus/g' /tmp/node-full.json > "$O/grafana/dashboards/node-exporter-full.json"
    rm -f /tmp/node-full.json
    ok "Provisioned 'Node Exporter Full' dashboard"
  else
    warn "Couldn't download dashboard 1860 — import it later from Grafana's UI"
  fi
fi
cat > "$O/grafana/dashboards/security.json" <<'EOF'
{
 "title": "Security",
 "uid": "vps-security",
 "schemaVersion": 39,
 "version": 2,
 "editable": true,
 "time": {
  "from": "now-24h",
  "to": "now"
 },
 "refresh": "1m",
 "tags": [
  "vps-mgmt"
 ],
 "panels": [
  {
   "type": "timeseries",
   "title": "SSH failed logins (per node, 5m)",
   "datasource": {
    "type": "loki",
    "uid": "loki"
   },
   "gridPos": {
    "h": 8,
    "w": 12,
    "x": 0,
    "y": 0
   },
   "targets": [
    {
     "refId": "A",
     "datasource": {
      "type": "loki",
      "uid": "loki"
     },
     "expr": "sum by (node) (count_over_time({job=\"journal\", unit=~\"ssh.service|sshd.service\"} |~ \"Failed password|Failed publickey|Invalid user|authentication failure|Connection closed by authenticating user\" [5m]))",
     "legendFormat": "{{node}}"
    }
   ],
   "fieldConfig": {
    "defaults": {
     "custom": {
      "drawStyle": "bars",
      "fillOpacity": 60,
      "stacking": {
       "mode": "normal"
      }
     }
    },
    "overrides": []
   }
  },
  {
   "type": "timeseries",
   "title": "fail2ban bans (per node, 5m)",
   "datasource": {
    "type": "loki",
    "uid": "loki"
   },
   "gridPos": {
    "h": 8,
    "w": 12,
    "x": 12,
    "y": 0
   },
   "targets": [
    {
     "refId": "A",
     "datasource": {
      "type": "loki",
      "uid": "loki"
     },
     "expr": "sum by (node) (count_over_time({job=\"journal\", unit=\"fail2ban.service\"} |~ \"\\\\] Ban \" [5m]))",
     "legendFormat": "{{node}}"
    }
   ],
   "fieldConfig": {
    "defaults": {
     "custom": {
      "drawStyle": "bars",
      "fillOpacity": 60,
      "stacking": {
       "mode": "normal"
      }
     }
    },
    "overrides": []
   }
  },
  {
   "type": "timeseries",
   "title": "Firewall drops: UFW + Docker guard (per node, 5m)",
   "datasource": {
    "type": "loki",
    "uid": "loki"
   },
   "gridPos": {
    "h": 8,
    "w": 12,
    "x": 0,
    "y": 8
   },
   "targets": [
    {
     "refId": "A",
     "datasource": {
      "type": "loki",
      "uid": "loki"
     },
     "expr": "sum by (node) (count_over_time({job=\"journal\"} |~ \"UFW BLOCK|docker-guard drop\" [5m]))",
     "legendFormat": "{{node}}"
    }
   ],
   "fieldConfig": {
    "defaults": {
     "custom": {
      "drawStyle": "bars",
      "fillOpacity": 60,
      "stacking": {
       "mode": "normal"
      }
     }
    },
    "overrides": []
   }
  },
  {
   "type": "timeseries",
   "title": "Pangolin edge: 4xx/5xx by status (5m)",
   "datasource": {
    "type": "loki",
    "uid": "loki"
   },
   "gridPos": {
    "h": 8,
    "w": 12,
    "x": 12,
    "y": 8
   },
   "targets": [
    {
     "refId": "A",
     "datasource": {
      "type": "loki",
      "uid": "loki"
     },
     "expr": "sum by (DownstreamStatus) (count_over_time({job=\"edge-access\"} | json | DownstreamStatus >= 400 [5m]))",
     "legendFormat": "{{DownstreamStatus}}"
    }
   ],
   "fieldConfig": {
    "defaults": {
     "custom": {
      "drawStyle": "bars",
      "fillOpacity": 60,
      "stacking": {
       "mode": "normal"
      }
     }
    },
    "overrides": []
   }
  },
  {
   "type": "logs",
   "title": "Recent bans",
   "datasource": {
    "type": "loki",
    "uid": "loki"
   },
   "gridPos": {
    "h": 9,
    "w": 12,
    "x": 0,
    "y": 16
   },
   "options": {
    "showTime": true,
    "sortOrder": "Descending",
    "wrapLogMessage": true
   },
   "targets": [
    {
     "refId": "A",
     "datasource": {
      "type": "loki",
      "uid": "loki"
     },
     "expr": "{job=\"journal\", unit=\"fail2ban.service\"} |~ \"\\\\] Ban \""
    }
   ]
  },
  {
   "type": "logs",
   "title": "Recent SSH failures",
   "datasource": {
    "type": "loki",
    "uid": "loki"
   },
   "gridPos": {
    "h": 9,
    "w": 12,
    "x": 12,
    "y": 16
   },
   "options": {
    "showTime": true,
    "sortOrder": "Descending",
    "wrapLogMessage": true
   },
   "targets": [
    {
     "refId": "A",
     "datasource": {
      "type": "loki",
      "uid": "loki"
     },
     "expr": "{job=\"journal\", unit=~\"ssh.service|sshd.service\"} |~ \"Failed password|Failed publickey|Invalid user|authentication failure|Connection closed by authenticating user\""
    }
   ]
  },
  {
   "type": "logs",
   "title": "Edge requests denied (401/403)",
   "datasource": {
    "type": "loki",
    "uid": "loki"
   },
   "gridPos": {
    "h": 9,
    "w": 24,
    "x": 0,
    "y": 25
   },
   "options": {
    "showTime": true,
    "sortOrder": "Descending",
    "wrapLogMessage": true
   },
   "targets": [
    {
     "refId": "A",
     "datasource": {
      "type": "loki",
      "uid": "loki"
     },
     "expr": "{job=\"edge-access\"} | json | DownstreamStatus =~ \"401|403\" | line_format \"{{.ClientHost}} {{.RequestMethod}} {{.RequestHost}}{{.RequestPath}} \u2192 {{.DownstreamStatus}}\""
    }
   ]
  },
  {
   "type": "timeseries",
   "title": "Wazuh alerts level 7+ by agent (5m)",
   "datasource": {
    "type": "loki",
    "uid": "loki"
   },
   "gridPos": {
    "h": 8,
    "w": 12,
    "x": 0,
    "y": 34
   },
   "targets": [
    {
     "refId": "A",
     "datasource": {
      "type": "loki",
      "uid": "loki"
     },
     "expr": "sum by (agent_name) (count_over_time({job=\"wazuh-alerts\"} | json [5m]))",
     "legendFormat": "{{agent_name}}"
    }
   ],
   "fieldConfig": {
    "defaults": {
     "custom": {
      "drawStyle": "bars",
      "fillOpacity": 60,
      "stacking": {
       "mode": "normal"
      }
     }
    },
    "overrides": []
   }
  },
  {
   "type": "logs",
   "title": "Latest Wazuh alerts (level 10+)",
   "datasource": {
    "type": "loki",
    "uid": "loki"
   },
   "gridPos": {
    "h": 8,
    "w": 12,
    "x": 12,
    "y": 34
   },
   "options": {
    "showTime": true,
    "sortOrder": "Descending",
    "wrapLogMessage": true
   },
   "targets": [
    {
     "refId": "A",
     "datasource": {
      "type": "loki",
      "uid": "loki"
     },
     "expr": "{job=\"wazuh-alerts\"} | json | rule_level >= 10 | line_format \"L{{.rule_level}} {{.agent_name}}: {{.rule_description}}\""
    }
   ]
  }
 ]
}
EOF
# high-risk alert rules (routed to e-mail once 'mgmt alerts-email' is set)
cat > "$O/grafana/provisioning/alerting/rules.yml" <<'EOF'
apiVersion: 1
groups:
- orgId: 1
  name: vps-high-risk
  folder: Infrastructure
  interval: 1m
  rules:
  - uid: vps-node-silent
    title: Node stopped reporting
    condition: C
    data:
    - refId: A
      relativeTimeRange:
        from: 1200
        to: 0
      datasourceUid: prometheus
      model:
        refId: A
        instant: true
        expr: count by (instance) (node_boot_time_seconds{job="node"} offset 15m) unless count by (instance) (node_boot_time_seconds{job="node"})
    - refId: B
      datasourceUid: __expr__
      model:
        refId: B
        type: reduce
        expression: A
        reducer: last
    - refId: C
      datasourceUid: __expr__
      model:
        refId: C
        type: threshold
        expression: B
        conditions:
        - evaluator:
            type: gt
            params:
            - 0
    noDataState: OK
    execErrState: Error
    for: 2m
    labels:
      severity: critical
    annotations:
      summary: '{{ .Labels.instance }} has sent no metrics for over 5 minutes: it is down, offline, or its WireGuard link is broken.'
  - uid: vps-edge-down
    title: Pangolin edge stack down
    condition: C
    data:
    - refId: A
      relativeTimeRange:
        from: 900
        to: 0
      datasourceUid: prometheus
      model:
        refId: A
        instant: true
        expr: count(container_last_seen{job="cadvisor", name=~"pangolin|gerbil|traefik"}) or vector(0)
    - refId: B
      datasourceUid: __expr__
      model:
        refId: B
        type: reduce
        expression: A
        reducer: last
    - refId: C
      datasourceUid: __expr__
      model:
        refId: C
        type: threshold
        expression: B
        conditions:
        - evaluator:
            type: lt
            params:
            - 3
    noDataState: OK
    execErrState: Error
    for: 3m
    labels:
      severity: critical
    annotations:
      summary: 'Fewer than 3 of pangolin/gerbil/traefik are running on the management VPS: dashboards and tunnels are unreachable. Run ''mgmt status''.'
  - uid: vps-disk-full
    title: Disk almost full
    condition: C
    data:
    - refId: A
      relativeTimeRange:
        from: 900
        to: 0
      datasourceUid: prometheus
      model:
        refId: A
        instant: true
        expr: max by (instance, mountpoint) (100 * (1 - node_filesystem_avail_bytes{job="node",fstype!~"tmpfs|overlay|squashfs|ramfs"} / node_filesystem_size_bytes{job="node",fstype!~"tmpfs|overlay|squashfs|ramfs"}))
    - refId: B
      datasourceUid: __expr__
      model:
        refId: B
        type: reduce
        expression: A
        reducer: last
    - refId: C
      datasourceUid: __expr__
      model:
        refId: C
        type: threshold
        expression: B
        conditions:
        - evaluator:
            type: gt
            params:
            - 90
    noDataState: OK
    execErrState: Error
    for: 10m
    labels:
      severity: critical
    annotations:
      summary: '{{ .Labels.instance }} {{ .Labels.mountpoint }} is over 90% full.'
  - uid: vps-memory-high
    title: Memory exhausted
    condition: C
    data:
    - refId: A
      relativeTimeRange:
        from: 900
        to: 0
      datasourceUid: prometheus
      model:
        refId: A
        instant: true
        expr: max by (instance) (100 * (1 - node_memory_MemAvailable_bytes{job="node"} / node_memory_MemTotal_bytes{job="node"}))
    - refId: B
      datasourceUid: __expr__
      model:
        refId: B
        type: reduce
        expression: A
        reducer: last
    - refId: C
      datasourceUid: __expr__
      model:
        refId: C
        type: threshold
        expression: B
        conditions:
        - evaluator:
            type: gt
            params:
            - 92
    noDataState: OK
    execErrState: Error
    for: 10m
    labels:
      severity: critical
    annotations:
      summary: '{{ .Labels.instance }} has used over 92% of its memory for 10 minutes.'
  - uid: vps-cpu-high
    title: CPU saturated
    condition: C
    data:
    - refId: A
      relativeTimeRange:
        from: 900
        to: 0
      datasourceUid: prometheus
      model:
        refId: A
        instant: true
        expr: 100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{job="node",mode="idle"}[5m])))
    - refId: B
      datasourceUid: __expr__
      model:
        refId: B
        type: reduce
        expression: A
        reducer: last
    - refId: C
      datasourceUid: __expr__
      model:
        refId: C
        type: threshold
        expression: B
        conditions:
        - evaluator:
            type: gt
            params:
            - 95
    noDataState: OK
    execErrState: Error
    for: 20m
    labels:
      severity: warning
    annotations:
      summary: '{{ .Labels.instance }} CPU has been above 95% for 20 minutes (runaway process or crypto-miner?).'
  - uid: vps-ssh-login
    title: SSH login (not from Dokploy)
    condition: C
    data:
    - refId: A
      relativeTimeRange:
        from: 300
        to: 0
      datasourceUid: loki
      model:
        refId: A
        queryType: instant
        expr: sum by (node) (count_over_time({job="journal", unit=~"ssh.service|sshd.service"} |= "Accepted" != "from __WG_IP__ port" [5m]))
    - refId: B
      datasourceUid: __expr__
      model:
        refId: B
        type: reduce
        expression: A
        reducer: last
    - refId: C
      datasourceUid: __expr__
      model:
        refId: C
        type: threshold
        expression: B
        conditions:
        - evaluator:
            type: gt
            params:
            - 0
    noDataState: OK
    execErrState: Error
    for: 0s
    labels:
      severity: warning
    annotations:
      summary: Someone logged in over SSH to {{ .Labels.node }}. If this wasn't you, treat it as an incident.
  - uid: vps-ban-wave
    title: Brute-force wave (fail2ban)
    condition: C
    data:
    - refId: A
      relativeTimeRange:
        from: 900
        to: 0
      datasourceUid: loki
      model:
        refId: A
        queryType: instant
        expr: sum by (node) (count_over_time({job="journal", unit="fail2ban.service"} |~ "\\] Ban " [15m]))
    - refId: B
      datasourceUid: __expr__
      model:
        refId: B
        type: reduce
        expression: A
        reducer: last
    - refId: C
      datasourceUid: __expr__
      model:
        refId: C
        type: threshold
        expression: B
        conditions:
        - evaluator:
            type: gt
            params:
            - 20
    noDataState: OK
    execErrState: Error
    for: 0s
    labels:
      severity: warning
    annotations:
      summary: fail2ban banned more than 20 IPs in 15 minutes on {{ .Labels.node }}.
  - uid: vps-ssh-failures
    title: Heavy SSH brute force
    condition: C
    data:
    - refId: A
      relativeTimeRange:
        from: 600
        to: 0
      datasourceUid: loki
      model:
        refId: A
        queryType: instant
        expr: sum by (node) (count_over_time({job="journal", unit=~"ssh.service|sshd.service"} |~ "Failed password|Failed publickey|Invalid user" [10m]))
    - refId: B
      datasourceUid: __expr__
      model:
        refId: B
        type: reduce
        expression: A
        reducer: last
    - refId: C
      datasourceUid: __expr__
      model:
        refId: C
        type: threshold
        expression: B
        conditions:
        - evaluator:
            type: gt
            params:
            - 200
    noDataState: OK
    execErrState: Error
    for: 0s
    labels:
      severity: warning
    annotations:
      summary: More than 200 failed SSH attempts in 10 minutes on {{ .Labels.node }} despite fail2ban.
  - uid: vps-pangolin-auth-fail
    title: Pangolin login failures
    condition: C
    data:
    - refId: A
      relativeTimeRange:
        from: 600
        to: 0
      datasourceUid: loki
      model:
        refId: A
        queryType: instant
        expr: sum(count_over_time({job="edge-access"} | json | RequestPath=~"/api/v1/auth/.*" | DownstreamStatus=~"401|403|429" [10m]))
    - refId: B
      datasourceUid: __expr__
      model:
        refId: B
        type: reduce
        expression: A
        reducer: last
    - refId: C
      datasourceUid: __expr__
      model:
        refId: C
        type: threshold
        expression: B
        conditions:
        - evaluator:
            type: gt
            params:
            - 20
    noDataState: OK
    execErrState: Error
    for: 0s
    labels:
      severity: warning
    annotations:
      summary: 'More than 20 failed sign-ins on Pangolin in 10 minutes: possible password-guessing on the only public entry.'
  - uid: vps-wazuh-high
    title: Wazuh high-severity alert
    condition: C
    data:
    - refId: A
      relativeTimeRange:
        from: 300
        to: 0
      datasourceUid: loki
      model:
        refId: A
        queryType: instant
        expr: sum by (agent_name, rule_description) (count_over_time({job="wazuh-alerts"} | json | rule_level >= 12 [5m]))
    - refId: B
      datasourceUid: __expr__
      model:
        refId: B
        type: reduce
        expression: A
        reducer: last
    - refId: C
      datasourceUid: __expr__
      model:
        refId: C
        type: threshold
        expression: B
        conditions:
        - evaluator:
            type: gt
            params:
            - 0
    noDataState: OK
    execErrState: Error
    for: 0s
    labels:
      severity: critical
    annotations:
      summary: 'Wazuh level 12+ on {{ .Labels.agent_name }}: {{ .Labels.rule_description }}. Investigate in the Wazuh dashboard.'
EOF
sed -i "s/__WG_IP__/${WG_SERVER_IP}/g" "$O/grafana/provisioning/alerting/rules.yml"
chmod -R o+rX "$O/grafana" "$O/prometheus" "$O/loki" "$O/ingest"

docker compose -f "$O/docker-compose.yml" --project-directory "$O" pull -q
docker compose -f "$O/docker-compose.yml" --project-directory "$O" up -d
ok "Observability stack running"
if [ -n "$ALERT_EMAIL" ]; then
  mgmt alerts-email --to "$ALERT_EMAIL" --smtp-host "$SMTP_HOST" --smtp-user "$SMTP_USER" ${SMTP_FROM:+--from "$SMTP_FROM"} \
    || warn "alert e-mail setup failed — run 'mgmt alerts-email' later"
else
  warn "No alert e-mail configured. Later: mgmt alerts-email --to you@example.com --smtp-host smtp.example.com:587 --smtp-user user"
fi

# ----------------------------------------------------- alloy on this host ---
install_alloy
setfacl -R -m u:alloy:rX /opt/pangolin/config/traefik/logs
setfacl -d -m u:alloy:rX /opt/pangolin/config/traefik/logs
setfacl -m u:alloy:x /opt/pangolin /opt/pangolin/config /opt/pangolin/config/traefik
write_alloy_config "mgmt-$(hostname -s)" "$WG_SERVER_IP" "/opt/pangolin/config/traefik/logs/access.log"
ok "Alloy shipping this host's metrics and logs"

if [ "$CROWDSEC" = 1 ]; then
  install_crowdsec /opt/pangolin/config/traefik/logs/access.log
fi

if [ "$WITH_CONSOLE" = 1 ]; then
  bash "$SCRIPT_DIR/install-nivrox.sh" --yes || warn "console install failed — re-run: bash /opt/vps-mgmt/install-nivrox.sh"
fi

# ------------------------------------------------------------- summary -----
SETUP_TOKEN=$(docker logs pangolin 2>&1 | grep -iA2 'setup token' | grep -oE '[A-Za-z0-9_-]{16,}' | tail -1 || true)
GRAFANA_PW=$(grep -oP '(?<=GRAFANA_ADMIN_PASSWORD=).*' "$O/.env")
CRED=/root/vps-mgmt-credentials.txt
cat > "$CRED" <<EOF
vps-mgmt credentials — $(date -Is)
Pangolin:      https://${PANGOLIN_HOST}/auth/initial-setup   (edition: ${PANGOLIN_EDITION})
Setup token:   ${SETUP_TOKEN:-run 'mgmt setup-token'}
Grafana:       https://${GRAFANA_HOST}   user: admin   password: ${GRAFANA_PW}
EOF
chmod 600 "$CRED"

cat <<EOF

${c_grn}Management VPS is ready.${c_off}  (credentials in ${CRED}, log in /var/log/vps-mgmt-install.log)

1. Pangolin — create the admin account NOW (the setup page is open until you do):
     https://${PANGOLIN_HOST}/auth/initial-setup      token: ${SETUP_TOKEN:-see 'mgmt setup-token'}
$([ "$PANGOLIN_EDITION" = ee ] && printf '%s\n' \
"   Enterprise Edition: activate a license at https://${PANGOLIN_HOST}/admin/license (free personal key:" \
"   app.pangolin.net → Licenses → Get License Key). Without one the Enterprise features stay locked.")
   Turn on 2FA for the admin user.

2. In Pangolin create a site of type "Local", then two HTTP resources on it, both with
   authentication ON (Pangolin SSO):
     ${DOKPLOY_HOST}  →  http://dokploy:3000
     ${GRAFANA_HOST}  →  http://grafana:3000

3. Open https://${DOKPLOY_HOST} and register the Dokploy admin (do this right after step 2).
   Settings → SSH Keys → create a key, copy the PUBLIC key, then here:
     mgmt set-dokploy-key "ssh-ed25519 AAAA... dokploy"

4. Add a VPS:
     mgmt add-node web1            → prints a token + the command to run on the new VPS

5. SIEM (optional, separate 8 GB VPS): mgmt add-node siem → bootstrap it with
   --no-public-web → run install-siem.sh there → mgmt set-siem ...

Grafana: https://${GRAFANA_HOST} (admin / see ${CRED}) → Dashboards → Infrastructure.
Alerts:  Grafana → Alerting → Alert rules (folder Infrastructure). Test e-mail: Alerting → Contact points → Test.
Status any time:  mgmt status
EOF
