#!/usr/bin/env bash
# =============================================================================
# install-nivrox.sh — installs the Nivrox Cloud Console (NCC) on the management VPS
# (normally called by install.sh --with-console).
#
#   bash install-nivrox.sh              install / update
#   bash install-nivrox.sh --configure  enter API keys (Dokploy, Pangolin, Grafana, Wazuh, Cloudflare)
#   bash install-nivrox.sh --reset-password   new admin password
#
# Parts:  a host agent (python, unix socket, allow-listed actions) and the console
# (ASP.NET Core Blazor + MudBlazor, in Docker, published only through Pangolin).
# =============================================================================
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=node-bootstrap.sh
VPS_MGMT_LIB_ONLY=1 . "$SCRIPT_DIR/node-bootstrap.sh"

C=/opt/nivrox
ENVF="$C/.env"
MODE=install
ASSUME_YES=0
for a in "$@"; do
  case "$a" in
    --configure) MODE=configure;;
    --reset-password) MODE=reset;;
    -y|--yes) ASSUME_YES=1;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0;;
    *) die "unknown option $a";;
  esac
done

require_root
[ -r "$STATE_DIR/mgmt.env" ] || die "run install.sh first (this is the management VPS installer's add-on)"
# shellcheck disable=SC1091
. "$STATE_DIR/mgmt.env"
NCC_HOST="${NCC_HOST:-nivrox.${BASE_DOMAIN}}"   # older mgmt.env files don't have it

set_env() { # set_env KEY VALUE — single-quoted so compose takes it literally
  local k="$1" v="$2" tmp
  [[ "$v" != *"'"* ]] || die "$k must not contain a single quote"
  tmp=$(mktemp); touch "$ENVF"
  grep -v "^$k=" "$ENVF" > "$tmp" || true
  printf "%s='%s'\n" "$k" "$v" >> "$tmp"
  install -m 600 "$tmp" "$ENVF"; rm -f "$tmp"
}
get_env() { grep -m1 "^$1=" "$ENVF" 2>/dev/null | cut -d= -f2- | sed "s/^'//; s/'\$//"; }

hash_password() {
  python3 - "$1" <<'PY'
import base64, hashlib, os, sys
salt = os.urandom(16); it = 210000
h = hashlib.pbkdf2_hmac("sha256", sys.argv[1].encode(), salt, it, 32)
print(f"pbkdf2-sha256${it}${base64.b64encode(salt).decode()}${base64.b64encode(h).decode()}")
PY
}

new_admin_password() {
  local pw; pw=$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-24)
  set_env CONSOLE_ADMIN_USER "admin"
  set_env CONSOLE_ADMIN_HASH "$(hash_password "$pw")"
  ( umask 077; printf 'Nivrox Cloud Console — %s\nURL:      https://%s (after adding the Pangolin resource)\nUser:     admin\nPassword: %s\n' \
      "$(date -Is)" "$NCC_HOST" "$pw" > /root/nivrox-credentials.txt )
  CONSOLE_PW="$pw"
}

restart_console() {
  (cd "$C" && docker compose up -d >/dev/null)
}

ask_secret() { # ask_secret KEY "prompt" — keeps the current value on empty input
  local k="$1" cur v
  cur=$(get_env "$k")
  read -r -s -p "$2 [$( [ -n "$cur" ] && echo "set, Enter keeps it" || echo "Enter skips")]: " v </dev/tty; echo
  if [ -n "$v" ]; then set_env "$k" "$v"; fi
}

if [ "$MODE" = configure ]; then
  [ -f "$ENVF" ] || die "console not installed yet"
  echo "Integration keys (input is hidden). Where to get them:"
  echo "  Dokploy:  Settings → Profile → API/CLI Keys"
  echo "  Pangolin: Admin → API Keys → create a root key (needs sites/resources read)"
  echo "  Grafana:  Administration → Service accounts → add one with role Viewer → add token"
  echo "  Wazuh:    the 'wazuh' API password from /root/vps-mgmt-siem-credentials.txt on the SIEM VPS"
  echo "  Cloudflare: My Profile → API Tokens → Create token → Edit zone DNS template,"
  echo "            limited to the zones NCC may change (Zone:DNS:Edit and Zone:Zone:Read only)"
  ask_secret DOKPLOY_API_KEY "Dokploy API key"
  ask_secret PANGOLIN_API_KEY "Pangolin API key"
  ask_secret GRAFANA_TOKEN "Grafana service-account token"
  ask_secret WAZUH_API_PASSWORD "Wazuh API password"
  ask_secret CLOUDFLARE_API_TOKEN "Cloudflare API token"
  restart_console
  ok "Saved. The console's Integrations page shows what's connected."
  exit 0
fi

if [ "$MODE" = reset ]; then
  new_admin_password
  restart_console
  ok "New admin password: ${CONSOLE_PW}   (also in /root/nivrox-credentials.txt)"
  exit 0
fi

# ---------------------------------------------------------------- install ---
log "Installing the Nivrox Cloud Console (NCC)"
apt_install sshpass python3 openssh-client >/dev/null

# group that may open the agent socket (the console container joins it)
AGENT_GID=2470
if getent group nivrox >/dev/null; then
  AGENT_GID=$(getent group nivrox | cut -d: -f3)
elif getent group "$AGENT_GID" >/dev/null; then
  groupadd nivrox; AGENT_GID=$(getent group nivrox | cut -d: -f3)
else
  groupadd -g "$AGENT_GID" nivrox
fi

# provisioning key: the console's SSH identity for setting up and managing servers
if [ ! -f "$STATE_DIR/provision_ed25519" ]; then
  ssh-keygen -q -t ed25519 -N "" -C "nivrox-provisioning" -f "$STATE_DIR/provision_ed25519"
fi
chmod 600 "$STATE_DIR/provision_ed25519"
# the management VPS itself is managed locally; nodes provisioned by the console are marked in /var/lib/nivrox/managed

[ -s "$STATE_DIR/nivrox-agent.token" ] || (umask 077; openssl rand -hex 32 > "$STATE_DIR/nivrox-agent.token")

install -m 750 "$SCRIPT_DIR/nivrox/agent/nivrox-agent.py" /opt/vps-mgmt/nivrox-agent.py
install -m 644 "$SCRIPT_DIR/nivrox/agent/nivrox-agent.service" /etc/systemd/system/nivrox-agent.service
install -d -m 755 /var/lib/nivrox
systemctl daemon-reload
systemctl enable nivrox-agent >/dev/null 2>&1
systemctl restart nivrox-agent
ok "Host agent running (socket /var/lib/nivrox/sock/agent.sock)"

# the management VPS needs the vps-firewall tool too (nodes get it from node-bootstrap.sh)
install_fw_tool

# Pangolin Integration API (internal only: http://pangolin:3003, no public route)
PCFG=/opt/pangolin/config/config.yml
if [ -f "$PCFG" ] && ! grep -q 'enable_integration_api' "$PCFG"; then
  if grep -q '^flags:' "$PCFG"; then
    sed -i '/^flags:/a\  enable_integration_api: true' "$PCFG"
  else
    printf '\nflags:\n  enable_integration_api: true\n' >> "$PCFG"
  fi
  docker restart pangolin >/dev/null
  ok "Pangolin Integration API enabled (internal only)"
fi

# console source + settings
install -d -m 750 "$C"
rm -rf "$C/src" "$C/web"
cp -r "$SCRIPT_DIR/nivrox/src" "$C/src"
# front end sources only: the image runs npm ci itself, so local node_modules/dist are never shipped
install -d -m 750 "$C/web"
tar -C "$SCRIPT_DIR/nivrox/web" --exclude=./node_modules --exclude=./dist -cf - . | tar -C "$C/web" -xf -
install -m 644 "$SCRIPT_DIR/nivrox/Dockerfile" "$C/Dockerfile"
install -m 644 "$SCRIPT_DIR/nivrox/.dockerignore" "$C/.dockerignore"
install -m 644 "$SCRIPT_DIR/nivrox/docker-compose.yml" "$C/docker-compose.yml"

FIRST=0
[ -f "$ENVF" ] || FIRST=1
set_env AGENT_TOKEN "$(cat "$STATE_DIR/nivrox-agent.token")"
set_env AGENT_GID "$AGENT_GID"
[ -n "$(get_env PROMETHEUS_URL)" ] || set_env PROMETHEUS_URL "http://prometheus:9090"
[ -n "$(get_env LOKI_URL)" ] || set_env LOKI_URL "http://loki:3100"
[ -n "$(get_env GRAFANA_URL)" ] || set_env GRAFANA_URL "http://grafana:3000"
[ -n "$(get_env DOKPLOY_URL)" ] || set_env DOKPLOY_URL "http://dokploy:3000"
[ -n "$(get_env PANGOLIN_API_URL)" ] || set_env PANGOLIN_API_URL "http://pangolin:3003/v1"
[ -n "$(get_env WAZUH_API_USER)" ] || set_env WAZUH_API_USER "wazuh"
# where the DNS assistant points new records: this VPS, which runs Pangolin's Traefik for every app
if [ -z "$(get_env DNS_TARGET_IPV4)" ] && [ -n "${PUBLIC_IP:-}" ]; then set_env DNS_TARGET_IPV4 "$PUBLIC_IP"; fi
if [ -r "$STATE_DIR/siem.env" ] && [ -z "$(get_env WAZUH_API_URL)" ]; then
  set_env WAZUH_API_URL "https://$(grep '^SIEM_IP=' "$STATE_DIR/siem.env" | cut -d= -f2):55000"
fi
set_env PANGOLIN_HOST "$PANGOLIN_HOST"
set_env GRAFANA_HOST "$GRAFANA_HOST"
set_env DOKPLOY_HOST "$DOKPLOY_HOST"
CONSOLE_PW=""
if [ "$FIRST" = 1 ] || [ -z "$(get_env CONSOLE_ADMIN_HASH)" ]; then new_admin_password; fi

log "Building the console image (first build downloads the .NET SDK, a few minutes)"
(cd "$C" && docker compose build -q && docker compose up -d)
ok "Console running as container 'console' (port 8080, Docker networks only)"

cat <<EOF

${c_grn}Nivrox Cloud Console (NCC) installed.${c_off}

1. In Pangolin (Local site) add an HTTP resource with authentication ON:
     ${NCC_HOST}  →  http://nivrox:8080
2. Sign in at https://${NCC_HOST}
     user: admin   password: ${CONSOLE_PW:-(unchanged — see /root/nivrox-credentials.txt)}
3. Connect Dokploy, Pangolin, Grafana and Wazuh:
     bash /opt/vps-mgmt/install-nivrox.sh --configure
4. Add servers from the console (Servers → Add server). Register this provisioning key
   as an SSH key at your VPS provider so new servers trust it from the start:
     $(cat "$STATE_DIR/provision_ed25519.pub")
EOF
