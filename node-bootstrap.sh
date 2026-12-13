#!/usr/bin/env bash
# =============================================================================
# node-bootstrap.sh — prepares a VPS to be managed by the management VPS.
#
#   1. On the management VPS:   mgmt add-node <name>      (prints a token)
#   2. Copy this file to the new VPS and run as root:
#        bash node-bootstrap.sh --token <TOKEN> [options]
#
# What it does: base hardening (SSH keys only, fail2ban, auto security updates),
# UFW + a Docker-aware firewall guard, a WireGuard link to the management VPS,
# authorises the Dokploy SSH key, installs Docker (version Dokploy expects),
# ships metrics + logs to the management VPS with Grafana Alloy, and optionally
# runs a Pangolin Newt connector.
#
# This file also serves as the shared function library for install.sh
# (sourced with VPS_MGMT_LIB_ONLY=1), so both machines get identical hardening.
# =============================================================================
set -Eeuo pipefail

# ----------------------------------------------------------------- defaults ---
DOCKER_VERSION="${DOCKER_VERSION:-28.5.0}"   # matches what Dokploy's installer pins
NEWT_TAG="${NEWT_TAG:-latest}"
WG_IF="wg-mgmt"
STATE_DIR="/etc/vps-mgmt"

# ------------------------------------------------------------------ helpers ---
c_blue=$'\e[34m'; c_yel=$'\e[33m'; c_red=$'\e[31m'; c_grn=$'\e[32m'; c_off=$'\e[0m'
[ -t 1 ] || { c_blue=; c_yel=; c_red=; c_grn=; c_off=; }
log()  { printf '%s==>%s %s\n' "$c_blue" "$c_off" "$*"; }
ok()   { printf '%s ✓%s %s\n'  "$c_grn" "$c_off" "$*"; }
warn() { printf '%s !!%s %s\n' "$c_yel" "$c_off" "$*" >&2; }
die()  { printf '%s xx%s %s\n' "$c_red" "$c_off" "$*" >&2; exit 1; }
trap 'die "failed at line $LINENO: $BASH_COMMAND"' ERR

require_root() { [ "$(id -u)" -eq 0 ] || die "run as root"; }

# host names end up in Pangolin's YAML and in Traefik rules: only plain DNS names get through
HOST_RE='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
valid_host() { [ "${#1}" -le 253 ] && [[ "$1" =~ $HOST_RE ]]; }

# dns_ip HOST — the first IPv4 address HOST resolves to (empty when it doesn't resolve)
dns_ip() { getent ahostsv4 "$1" | awk 'NR==1{print $1}' || true; }

# pangolin_image ee|ce TAG — Pangolin's image: Community fosrl/pangolin:TAG, Enterprise ee-latest or TAG-ee
pangolin_image() {
  case "$1" in
    ee) if [ "$2" = latest ]; then echo "docker.io/fosrl/pangolin:ee-latest"; else echo "docker.io/fosrl/pangolin:${2}-ee"; fi ;;
    *)  echo "docker.io/fosrl/pangolin:${2}" ;;
  esac
}

check_os() {
  [ -r /etc/os-release ] || die "cannot detect OS"
  # shellcheck disable=SC1091
  . /etc/os-release
  case "${ID:-}" in
    debian|ubuntu) ;;
    *) die "supported: Debian 12/13, Ubuntu 22.04/24.04 (found ${ID:-unknown})";;
  esac
  case "$(uname -m)" in x86_64|aarch64) ;; *) die "unsupported arch $(uname -m)";; esac
}

public_iface() {
  ip -4 route show default | awk '{for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}'
}

ssh_ports() {
  mkdir -p /run/sshd
  local p; p=$(sshd -T 2>/dev/null | awk '$1=="port"{print $2}' | sort -u | tr '\n' ' ')
  echo "${p:-22}"
}

apt_install() {
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q \
    -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "$@"
}

base_packages() {
  log "Installing base packages"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  DEBIAN_FRONTEND=noninteractive apt-get upgrade -y -q \
    -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold
  apt_install curl ca-certificates gnupg jq openssl iproute2 iptables ufw fail2ban \
    python3-systemd wireguard-tools unattended-upgrades acl logrotate
}

auto_updates() {
  log "Enabling unattended security updates"
  cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
  systemctl enable --now unattended-upgrades >/dev/null 2>&1 || true
}

kernel_hardening() {
  cat > /etc/sysctl.d/90-vps-mgmt.conf <<'EOF'
# vps-mgmt hardening
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.default.accept_redirects = 0
net.ipv6.conf.all.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.all.accept_source_route = 0
net.ipv4.conf.all.rp_filter = 2
net.ipv4.tcp_syncookies = 1
net.ipv4.icmp_echo_ignore_broadcasts = 1
kernel.kptr_restrict = 2
kernel.dmesg_restrict = 1
# lets Docker bind published ports to the WireGuard IP even before wg is up
net.ipv4.ip_nonlocal_bind = 1
EOF
  sysctl --system >/dev/null
}

harden_ssh() {
  [ "${SKIP_SSH_HARDENING:-0}" = 1 ] && { warn "SSH hardening skipped"; return; }
  local f has_key=0
  for f in /root/.ssh/authorized_keys /home/*/.ssh/authorized_keys; do
    if [ -s "$f" ] && grep -qE '^(ssh-|ecdsa-|sk-)' "$f"; then has_key=1; fi
  done
  if [ "$has_key" -ne 1 ]; then
    warn "No SSH public key found in any authorized_keys — password login left ON."
    warn "Add your key, then re-run to disable passwords."
    return
  fi
  log "Hardening SSH (keys only, root via key only)"
  mkdir -p /etc/ssh/sshd_config.d /run/sshd
  cat > /etc/ssh/sshd_config.d/10-vps-mgmt.conf <<'EOF'
# vps-mgmt: first match wins in sshd, so this file is named to sort first
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitEmptyPasswords no
PermitRootLogin prohibit-password
PubkeyAuthentication yes
X11Forwarding no
AllowAgentForwarding no
MaxAuthTries 3
LoginGraceTime 30
ClientAliveInterval 300
ClientAliveCountMax 2
EOF
  grep -qE '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config\.d/\*\.conf' /etc/ssh/sshd_config \
    || sed -i '1i Include /etc/ssh/sshd_config.d/*.conf' /etc/ssh/sshd_config
  sshd -t || die "sshd config test failed — not reloading"
  systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || systemctl restart ssh
  [ "$(sshd -T | awk '$1=="passwordauthentication"{print $2}')" = no ] \
    && ok "SSH password login disabled" || warn "another sshd setting still allows passwords — check sshd -T"
}

setup_fail2ban() {
  log "Configuring fail2ban"
  local ports; ports=$(ssh_ports | xargs | tr ' ' ',')
  cat > /etc/fail2ban/jail.d/vps-mgmt.local <<EOF
[DEFAULT]
bantime  = 1h
bantime.increment = true
findtime = 10m
maxretry = 5
backend  = systemd
banaction = ufw
ignoreip = 127.0.0.1/8 ::1 ${WG_NET_CIDR:-10.88.0.0/24}

[sshd]
enabled = true
port    = ${ports}
EOF
  # log bans to the journal so Alloy ships them to Loki (default is a local file)
  printf '[Definition]\nlogtarget = SYSTEMD-JOURNAL\n' > /etc/fail2ban/fail2ban.d/vps-mgmt.local
  systemctl enable fail2ban >/dev/null 2>&1
  systemctl restart fail2ban
}

# Docker ignores UFW for published container ports. This guard fills the
# DOCKER-USER chain so the PUBLIC interface can only reach the listed ports.
# Traffic over WireGuard / docker bridges is not affected.
install_guard() {
  local allow_tcp="$1" allow_udp="$2" remove_dokploy_traefik="${3:-no}" wg_origdst="${4:-}"
  log "Installing Docker firewall guard (public TCP: ${allow_tcp:-none}, UDP: ${allow_udp:-none})"
  mkdir -p "$STATE_DIR"
  cat > "$STATE_DIR/guard.conf" <<EOF
# Ports the public interface may reach on Docker containers (space separated)
ALLOW_TCP="${allow_tcp}"
ALLOW_UDP="${allow_udp}"
# Management VPS only: keep Dokploy's own Traefik from grabbing 80/443
REMOVE_DOKPLOY_TRAEFIK="${remove_dokploy_traefik}"
# Management VPS only: WireGuard peers may only reach containers published on this IP
WG_IF="${WG_IF}"
WG_ORIGDST="${wg_origdst}"
EOF
  chmod 600 "$STATE_DIR/guard.conf"

  cat > /usr/local/sbin/vps-guard <<'EOF'
#!/usr/bin/env bash
# Applies DOCKER-USER rules atomically; also self-heals the edge on the mgmt VPS.
set -euo pipefail
. /etc/vps-mgmt/guard.conf
# extra public ports opened from the cloud console / vps-firewall
if [ -r /etc/vps-mgmt/fw-extra.conf ]; then . /etc/vps-mgmt/fw-extra.conf; fi
ALLOW_TCP="$ALLOW_TCP ${EXTRA_TCP:-}"; ALLOW_UDP="$ALLOW_UDP ${EXTRA_UDP:-}"
PUB_IF="${PUB_IF:-$(ip -4 route show default | awk '{for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}')}"
[ -n "$PUB_IF" ] || { echo "vps-guard: no default route interface" >&2; exit 1; }
for _ in $(seq 1 30); do iptables -n -L DOCKER-USER >/dev/null 2>&1 && break; sleep 1; done

rules=$(mktemp); trap 'rm -f "$rules"' EXIT
{
  echo "*filter"
  echo ":DOCKER-USER - [0:0]"          # declaring the chain flushes it inside the same transaction
  # CrowdSec firewall bouncer: banned IPs are dropped before they reach any container
  if iptables -n -L CROWDSEC_CHAIN >/dev/null 2>&1; then echo "-A DOCKER-USER -j CROWDSEC_CHAIN"; fi
  echo "-A DOCKER-USER -m conntrack --ctstate RELATED,ESTABLISHED -j RETURN"
  if [ -n "${WG_ORIGDST:-}" ]; then
    echo "-A DOCKER-USER -i $WG_IF -m conntrack --ctorigdst $WG_ORIGDST -j RETURN"
    echo "-A DOCKER-USER -i $WG_IF -j DROP"
  fi
  echo "-A DOCKER-USER ! -i $PUB_IF -j RETURN"
  for p in $ALLOW_TCP; do echo "-A DOCKER-USER -i $PUB_IF -p tcp -m conntrack --ctorigdstport $p --ctdir ORIGINAL -j RETURN"; done
  for p in $ALLOW_UDP; do echo "-A DOCKER-USER -i $PUB_IF -p udp -m conntrack --ctorigdstport $p --ctdir ORIGINAL -j RETURN"; done
  echo "-A DOCKER-USER -i $PUB_IF -m limit --limit 6/min -j LOG --log-prefix \"[docker-guard drop] \""
  echo "-A DOCKER-USER -i $PUB_IF -j DROP"
  echo "-A DOCKER-USER -j RETURN"
  echo "COMMIT"
} > "$rules"
iptables-restore --noflush < "$rules"
# same rules for IPv6 (they are address-family neutral) when Docker manages ip6tables
if ip6tables -n -L DOCKER-USER >/dev/null 2>&1; then
  v6filter='--ctorigdst '
  ip6tables -n -L CROWDSEC_CHAIN >/dev/null 2>&1 || v6filter='--ctorigdst |CROWDSEC_CHAIN'
  grep -Ev -- "$v6filter" "$rules" | ip6tables-restore --noflush || echo "vps-guard: ip6tables rules failed" >&2
fi

if [ "${REMOVE_DOKPLOY_TRAEFIK:-no}" = yes ] && command -v docker >/dev/null; then
  if docker ps -a --format '{{.Names}}' | grep -qx dokploy-traefik; then
    docker rm -f dokploy-traefik >/dev/null && echo "vps-guard: removed dokploy-traefik (ports 80/443 belong to Pangolin)"
  fi
  if [ -f /opt/pangolin/docker-compose.yml ] && ! docker ps --format '{{.Names}}' | grep -qx gerbil; then
    (cd /opt/pangolin && docker compose up -d >/dev/null 2>&1) \
      && echo "vps-guard: restarted Pangolin stack" || echo "vps-guard: Pangolin stack not running!" >&2
  fi
fi
EOF
  chmod 750 /usr/local/sbin/vps-guard
  install_fw_tool

  cat > /etc/systemd/system/vps-guard.service <<'EOF'
[Unit]
Description=Docker-aware firewall guard (DOCKER-USER) for vps-mgmt
After=docker.service ufw.service
Wants=docker.service

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/vps-guard

[Install]
WantedBy=multi-user.target docker.service
EOF
  cat > /etc/systemd/system/vps-guard.timer <<'EOF'
[Unit]
Description=Re-apply vps-guard periodically (Docker can rebuild its chains)

[Timer]
OnBootSec=1min
OnUnitActiveSec=2min

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable vps-guard.service vps-guard.timer >/dev/null 2>&1
  systemctl start vps-guard.timer
  if iptables -n -L DOCKER-USER >/dev/null 2>&1; then systemctl start vps-guard.service; fi
}

# vps-firewall: one interface (used by the cloud console) to read and change the
# extra public ports of this server. Base ports (SSH, web, WireGuard) are never touched.
install_fw_tool() {
  cat > /usr/local/sbin/vps-firewall <<'EOF'
#!/usr/bin/env bash
# vps-firewall get                         → JSON
# vps-firewall set "<tcp ports>" "<udp ports>"   (space separated; replaces the extra ports)
set -euo pipefail
EXTRA=/etc/vps-mgmt/fw-extra.conf
. /etc/vps-mgmt/guard.conf
EXTRA_TCP=""; EXTRA_UDP=""
if [ -r "$EXTRA" ]; then . "$EXTRA"; fi
ssh_ports() { mkdir -p /run/sshd; sshd -T 2>/dev/null | awk '$1=="port"{print $2}' | sort -u | xargs; }
# ports in UFW rules not created by this tool (installer, WireGuard, Wazuh...) are protected
other_rules() { ufw status 2>/dev/null | grep -v '# vps-firewall' | grep -oE "^[0-9,:]+/$1" | tr ',:' '  ' | sed "s#/$1##" | xargs -n1 2>/dev/null | sort -un | xargs; }
valid() { local p; for p in $1; do [[ "$p" =~ ^[0-9]{1,5}$ ]] && [ "$p" -ge 1 ] && [ "$p" -le 65535 ] || { echo "invalid port: $p" >&2; exit 2; }; done; }
case "${1:-}" in
  get)
    BASE_TCP="$(ssh_ports) $ALLOW_TCP $(other_rules tcp)" BASE_UDP="$ALLOW_UDP $(other_rules udp)" EXTRA_TCP="$EXTRA_TCP" EXTRA_UDP="$EXTRA_UDP" \
    UFW="$(ufw status verbose 2>&1 || true)" python3 -c '
import json, os
nums = lambda k: sorted({int(x) for x in os.environ.get(k, "").split()})
print(json.dumps({"baseTcp": nums("BASE_TCP"), "baseUdp": nums("BASE_UDP"),
                  "extraTcp": nums("EXTRA_TCP"), "extraUdp": nums("EXTRA_UDP"),
                  "ufw": os.environ.get("UFW", "")}))'
    ;;
  set)
    new_tcp="$(xargs -n1 <<< "${2:-}" | sort -un | xargs)"; new_udp="$(xargs -n1 <<< "${3:-}" | sort -un | xargs)"
    valid "$new_tcp"; valid "$new_udp"
    for p in $new_tcp; do
      if grep -qw "$p" <<< "$(ssh_ports) $ALLOW_TCP $(other_rules tcp)"; then echo "port $p/tcp is a base port (managed by the installer)" >&2; exit 2; fi
    done
    for p in $new_udp; do
      if grep -qw "$p" <<< "$ALLOW_UDP $(other_rules udp)"; then echo "port $p/udp is a base port (managed by the installer)" >&2; exit 2; fi
    done
    for p in $EXTRA_TCP; do grep -qw "$p" <<< "$new_tcp" || ufw delete allow "$p/tcp" >/dev/null 2>&1 || true; done
    for p in $EXTRA_UDP; do grep -qw "$p" <<< "$new_udp" || ufw delete allow "$p/udp" >/dev/null 2>&1 || true; done
    for p in $new_tcp; do ufw allow "$p/tcp" comment 'vps-firewall' >/dev/null; done
    for p in $new_udp; do ufw allow "$p/udp" comment 'vps-firewall' >/dev/null; done
    umask 077
    printf 'EXTRA_TCP="%s"\nEXTRA_UDP="%s"\n' "$new_tcp" "$new_udp" > "$EXTRA"
    /usr/local/sbin/vps-guard >/dev/null
    logger -t vps-firewall "extra public ports set: tcp=[$new_tcp] udp=[$new_udp]"
    echo "ok"
    ;;
  *) echo "usage: vps-firewall get | set \"<tcp ports>\" \"<udp ports>\"" >&2; exit 2;;
esac
EOF
  chmod 750 /usr/local/sbin/vps-firewall
}

docker_after_wg() {
  mkdir -p /etc/systemd/system/docker.service.d
  cat > /etc/systemd/system/docker.service.d/10-after-wg.conf <<EOF
[Unit]
After=wg-quick@${WG_IF}.service
Wants=wg-quick@${WG_IF}.service
EOF
  systemctl daemon-reload
}

install_docker() {
  mkdir -p /etc/docker
  if [ ! -s /etc/docker/daemon.json ]; then
    cat > /etc/docker/daemon.json <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
EOF
  fi
  if command -v docker >/dev/null 2>&1; then ok "Docker already installed ($(docker --version))"; return; fi
  log "Installing Docker ${DOCKER_VERSION}"
  curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
  sh /tmp/get-docker.sh --version "$DOCKER_VERSION" || { warn "pinned version unavailable, installing latest"; sh /tmp/get-docker.sh; }
  rm -f /tmp/get-docker.sh
  systemctl enable --now docker >/dev/null 2>&1
}

install_alloy() {
  if ! command -v alloy >/dev/null 2>&1; then
    log "Installing Grafana Alloy (metrics + logs shipper)"
    mkdir -p /etc/apt/keyrings
    curl -fsSL https://apt.grafana.com/gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/grafana.gpg
    echo "deb [signed-by=/etc/apt/keyrings/grafana.gpg] https://apt.grafana.com stable main" \
      > /etc/apt/sources.list.d/grafana.list
    apt-get update -q
    apt_install alloy
    mkdir -p "$STATE_DIR" && touch "$STATE_DIR/installed-alloy"
  fi
  usermod -aG systemd-journal,adm alloy
  # NOTE: docker group == root-equivalent. Needed for container logs/metrics.
  if getent group docker >/dev/null; then usermod -aG docker alloy; fi
}

# write_alloy_config <node-name> <ingest-ip> [extra file-log path] [job name for it]
write_alloy_config() {
  local node="$1" ingest="$2" extra_log="${3:-}" extra_job="${4:-edge-access}"
  mkdir -p /etc/alloy
  cat > /etc/alloy/config.alloy <<EOF
// Managed by vps-mgmt. Ships host + container metrics and logs to the
// management VPS over WireGuard (write-only ingest gateway on ${ingest}).

// ---------- metrics ----------
prometheus.exporter.unix "host" {
  disable_collectors = ["mdadm"]
}

discovery.relabel "host" {
  targets = prometheus.exporter.unix.host.targets
  rule {
    target_label = "instance"
    replacement  = "${node}"
  }
  rule {
    target_label = "job"
    replacement  = "node"
  }
}

prometheus.scrape "host" {
  targets         = discovery.relabel.host.output
  forward_to      = [prometheus.remote_write.mgmt.receiver]
  scrape_interval = "30s"
}

prometheus.exporter.cadvisor "docker" {
  docker_host      = "unix:///var/run/docker.sock"
  docker_only      = true
  storage_duration = "5m"
}

discovery.relabel "cadvisor" {
  targets = prometheus.exporter.cadvisor.docker.targets
  rule {
    target_label = "instance"
    replacement  = "${node}"
  }
  rule {
    target_label = "job"
    replacement  = "cadvisor"
  }
}

prometheus.scrape "cadvisor" {
  targets         = discovery.relabel.cadvisor.output
  forward_to      = [prometheus.remote_write.mgmt.receiver]
  scrape_interval = "30s"
}

prometheus.remote_write "mgmt" {
  external_labels = { node = "${node}" }
  endpoint {
    url = "http://${ingest}:9090/api/v1/write"
  }
}

// ---------- logs ----------
loki.relabel "journal" {
  forward_to = []
  rule {
    source_labels = ["__journal__systemd_unit"]
    target_label  = "unit"
  }
  rule {
    source_labels = ["__journal_priority_keyword"]
    target_label  = "level"
  }
}

loki.source.journal "journal" {
  max_age       = "12h"
  relabel_rules = loki.relabel.journal.rules
  labels        = { job = "journal", node = "${node}" }
  forward_to    = [loki.write.mgmt.receiver]
}

discovery.docker "containers" {
  host = "unix:///var/run/docker.sock"
}

discovery.relabel "containers" {
  targets = []
  rule {
    source_labels = ["__meta_docker_container_name"]
    regex         = "/(.*)"
    target_label  = "container"
  }
}

loki.source.docker "containers" {
  host          = "unix:///var/run/docker.sock"
  targets       = discovery.docker.containers.targets
  relabel_rules = discovery.relabel.containers.rules
  labels        = { job = "docker", node = "${node}" }
  forward_to    = [loki.write.mgmt.receiver]
}
EOF
  if [ -n "$extra_log" ] && [ "$extra_job" = "wazuh-alerts" ]; then
    cat >> /etc/alloy/config.alloy <<EOF

// Wazuh alerts (level 7+) so Grafana can e-mail the serious ones
local.file_match "extra" {
  path_targets = [{ __path__ = "${extra_log}", job = "${extra_job}", node = "${node}" }]
}

loki.source.file "extra" {
  targets    = local.file_match.extra.targets
  forward_to = [loki.process.wazuh.receiver]
}

loki.process "wazuh" {
  forward_to = [loki.write.mgmt.receiver]
  stage.json {
    expressions = { level = "rule.level" }
  }
  stage.drop {
    source     = "level"
    expression = "^[0-6]$"
  }
}
EOF
  elif [ -n "$extra_log" ]; then
    cat >> /etc/alloy/config.alloy <<EOF

// extra log file (on the mgmt VPS: Pangolin/Traefik access log)
local.file_match "extra" {
  path_targets = [{ __path__ = "${extra_log}", job = "${extra_job}", node = "${node}" }]
}

loki.source.file "extra" {
  targets    = local.file_match.extra.targets
  forward_to = [loki.write.mgmt.receiver]
}
EOF
  fi
  cat >> /etc/alloy/config.alloy <<EOF

loki.write "mgmt" {
  endpoint {
    url = "http://${ingest}:3100/loki/api/v1/push"
  }
}
EOF
  systemctl enable alloy >/dev/null 2>&1
  systemctl restart alloy
}

# install_wazuh_agent <agent-name> <manager-ip> <enrollment-password>
install_wazuh_agent() {
  local name="$1" manager="$2" pass="$3"
  if dpkg -s wazuh-agent >/dev/null 2>&1; then ok "Wazuh agent already installed"; return 0; fi
  log "Installing Wazuh agent '${name}' (manager reached via ${manager})"
  apt_install rsyslog            # Debian 12 has no /var/log/auth.log without it; Wazuh reads it
  curl -fsSL https://packages.wazuh.com/key/GPG-KEY-WAZUH | gpg --dearmor --yes -o /usr/share/keyrings/wazuh.gpg
  chmod 644 /usr/share/keyrings/wazuh.gpg
  echo "deb [signed-by=/usr/share/keyrings/wazuh.gpg] https://packages.wazuh.com/4.x/apt/ stable main" \
    > /etc/apt/sources.list.d/wazuh.list
  apt-get update -q
  WAZUH_MANAGER="$manager" WAZUH_REGISTRATION_PASSWORD="$pass" WAZUH_AGENT_NAME="$name" \
    DEBIAN_FRONTEND=noninteractive apt-get install -y -q wazuh-agent
  apt-mark hold wazuh-agent >/dev/null   # an agent must never be newer than the manager
  systemctl daemon-reload
  systemctl enable --now wazuh-agent >/dev/null 2>&1
  ok "Wazuh agent enrolled (check: Wazuh dashboard → Agents)"
}

# install_crowdsec [traefik access-log path]
install_crowdsec() {
  local traefik_log="${1:-}"
  if ! command -v cscli >/dev/null 2>&1; then
    log "Installing CrowdSec + firewall bouncer"
    curl -fsSL https://install.crowdsec.net -o /tmp/crowdsec-repo.sh
    sh /tmp/crowdsec-repo.sh >/dev/null && rm -f /tmp/crowdsec-repo.sh
    apt_install crowdsec
    apt_install crowdsec-firewall-bouncer-iptables
    # tells `mgmt uninstall` that this kit installed CrowdSec (and may remove it again)
    mkdir -p "$STATE_DIR" && touch "$STATE_DIR/installed-crowdsec"
  fi
  mkdir -p /etc/crowdsec/acquis.d /etc/crowdsec/parsers/s02-enrich
  if [ ! -f /var/log/auth.log ]; then
    cat > /etc/crowdsec/acquis.d/vps-mgmt-sshd.yaml <<'EOF'
source: journalctl
journalctl_filter:
  - "_SYSTEMD_UNIT=ssh.service"
labels:
  type: syslog
EOF
  fi
  cscli collections install crowdsecurity/linux crowdsecurity/sshd >/dev/null 2>&1 || true
  if [ -n "$traefik_log" ]; then
    cat > /etc/crowdsec/acquis.d/vps-mgmt-traefik.yaml <<EOF
filenames:
  - ${traefik_log}
labels:
  type: traefik
EOF
    cscli collections install crowdsecurity/traefik crowdsecurity/http-cve crowdsecurity/base-http-scenarios >/dev/null 2>&1 || true
  fi
  # never ban the private management network
  cat > /etc/crowdsec/parsers/s02-enrich/vps-mgmt-whitelist.yaml <<EOF
name: vps-mgmt/whitelist
description: "Never ban the vps-mgmt private network"
whitelist:
  reason: "vps-mgmt private network"
  cidr:
    - "${WG_NET_CIDR:-10.88.0.0/24}"
    - "127.0.0.0/8"
    - "172.16.0.0/12"    # Docker bridges (e.g. IPv6 requests proxied by docker-proxy)
    - "::1/128"
EOF
  systemctl enable crowdsec crowdsec-firewall-bouncer >/dev/null 2>&1
  systemctl restart crowdsec
  systemctl restart crowdsec-firewall-bouncer
  sleep 3
  # put the bouncer's chain in front of Docker containers too
  if systemctl is-enabled vps-guard.service >/dev/null 2>&1; then systemctl start vps-guard.service || true; fi
  ok "CrowdSec active (community blocklist + local detection). Bans: cscli decisions list"
}

save_node_env() {
  install -d -m 700 "$STATE_DIR"
  {
    printf 'NODE_NAME=%q\n' "$T_NODE_NAME"
    printf 'NODE_WG_IP=%q\n' "$T_NODE_WG_IP"
    printf 'MGMT_WG_IP=%q\n' "$T_MGMT_WG_IP"
    printf 'WG_NET_CIDR=%q\n' "$WG_NET_CIDR"
  } > "$STATE_DIR/node.env"
  chmod 600 "$STATE_DIR/node.env"
}

# ------------------------------------------------------------- node flow ----
usage() {
  cat <<'EOF'
Usage: bash node-bootstrap.sh --token <TOKEN> [options]

  --token TOKEN         token printed by 'mgmt add-node <name>' (required)
  --token-file FILE     read the token from FILE instead (file is shredded after reading)
  --no-public-ssh       only allow SSH over WireGuard (from the mgmt VPS);
                        you then reach the node with: ssh -J root@<mgmt> root@<wg-ip>
  --no-public-web       don't open 80/443 publicly (apps only reachable via Pangolin/Newt)
  --open-port PORT[/udp] open an extra public port to containers/host (repeatable)
  --allow-on IF:PORT[/udp] allow a port only on one interface, e.g. wg0:445 (repeatable)
                        Existing WireGuard servers are detected and kept reachable, and
                        Samba (smbd) is allowed over them automatically.
  --newt-id ID          Pangolin site ID   } run a Newt connector so Pangolin can
  --newt-secret SECRET  Pangolin site secret } expose apps on this node via tunnel
  --skip-ssh-hardening  leave sshd config untouched
  --no-crowdsec         don't install CrowdSec (community blocklist + auto-bans)

Later, on an already-joined node:
  bash node-bootstrap.sh --wazuh-only --wazuh-password <PASSWORD>
                        install + enroll the Wazuh SIEM agent (password: 'mgmt siem-password')
EOF
}

parse_token() {
  local raw k v
  raw=$(printf '%s' "$1" | base64 -d 2>/dev/null | gunzip 2>/dev/null) || die "token is not valid"
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    k=${line%%=*}; v=${line#*=}
    case "$k" in
      V|NODE_NAME|NODE_WG_IP|NODE_WG_PRIVKEY|WG_PSK|MGMT_WG_PUBKEY|MGMT_WG_ENDPOINT|MGMT_WG_IP|WG_NET_CIDR|PANGOLIN_URL|DOKPLOY_PUBKEY|WAZUH_PASSWORD)
        printf -v "T_$k" '%s' "$v" ;;
      *) warn "ignoring unknown token field $k" ;;
    esac
  done <<< "$raw"
  local b64='^[A-Za-z0-9+/]{43}=$' ip='^([0-9]{1,3}\.){3}[0-9]{1,3}$'
  [[ "${T_NODE_NAME:-}" =~ ^[a-z0-9][a-z0-9-]{0,30}$ ]] || die "token: bad node name"
  [[ "${T_NODE_WG_IP:-}" =~ $ip ]]       || die "token: bad node IP"
  [[ "${T_MGMT_WG_IP:-}" =~ $ip ]]       || die "token: bad mgmt IP"
  [[ "${T_NODE_WG_PRIVKEY:-}" =~ $b64 ]] || die "token: bad private key"
  [[ "${T_MGMT_WG_PUBKEY:-}" =~ $b64 ]]  || die "token: bad mgmt public key"
  [[ "${T_WG_PSK:-}" =~ $b64 ]]          || die "token: bad preshared key"
  [[ "${T_MGMT_WG_ENDPOINT:-}" =~ ^[A-Za-z0-9.:-]+:[0-9]+$ ]] || die "token: bad endpoint"
  if [ -n "${T_WAZUH_PASSWORD:-}" ] && ! [[ "$T_WAZUH_PASSWORD" =~ ^[A-Za-z0-9]{16,64}$ ]]; then
    die "token: bad Wazuh enrollment password"
  fi
  if [ -n "${T_DOKPLOY_PUBKEY:-}" ] && ! [[ "$T_DOKPLOY_PUBKEY" =~ ^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521))\ [A-Za-z0-9+/=]+(\ .*)?$ ]]; then
    die "token: Dokploy key doesn't look like an SSH public key"
  fi
}

check_subnet_overlap() {
  local prefix="${T_MGMT_WG_IP%.*}." clash
  clash=$(ip -4 -o addr show | awk -v p="$prefix" -v me="$WG_IF" '$2!=me && index($4,p)==1 {print $2" "$4}')
  if [ -n "$clash" ]; then
    die "this VPS already uses ${prefix}0/24 on: ${clash}. Re-install the management VPS with a different --wg-net (e.g. 10.89.0)."
  fi
}

setup_wg_client() {
  check_subnet_overlap
  log "Connecting WireGuard to management VPS (${T_MGMT_WG_ENDPOINT})"
  umask 077
  mkdir -p /etc/wireguard
  cat > "/etc/wireguard/${WG_IF}.conf" <<EOF
# Managed by vps-mgmt node-bootstrap
[Interface]
Address = ${T_NODE_WG_IP}/32
PrivateKey = ${T_NODE_WG_PRIVKEY}

[Peer]
# management VPS
PublicKey = ${T_MGMT_WG_PUBKEY}
PresharedKey = ${T_WG_PSK}
Endpoint = ${T_MGMT_WG_ENDPOINT}
AllowedIPs = ${T_MGMT_WG_IP}/32
PersistentKeepalive = 25
EOF
  umask 022
  systemctl enable "wg-quick@${WG_IF}" >/dev/null 2>&1
  systemctl restart "wg-quick@${WG_IF}"
  local i
  for i in $(seq 1 15); do
    if ping -c1 -W1 "$T_MGMT_WG_IP" >/dev/null 2>&1; then ok "WireGuard up — mgmt reachable at ${T_MGMT_WG_IP}"; WG_OK=1; return; fi
    sleep 1
  done
  WG_OK=0
  warn "Can't reach ${T_MGMT_WG_IP} over WireGuard yet (check UDP ${T_MGMT_WG_ENDPOINT##*:} on the mgmt VPS)."
}

authorise_dokploy() {
  if [ -z "${T_DOKPLOY_PUBKEY:-}" ]; then
    warn "No Dokploy key in token — add it later to /root/.ssh/authorized_keys"
    return
  fi
  mkdir -p /root/.ssh && chmod 700 /root/.ssh
  touch /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys
  local keybody; keybody=$(awk '{print $2}' <<< "$T_DOKPLOY_PUBKEY")
  if grep -qF "$keybody" /root/.ssh/authorized_keys; then ok "Dokploy key already authorised"; return; fi
  # from= limits this key to connections arriving over the WireGuard link
  printf 'from="%s",no-agent-forwarding,no-X11-forwarding %s\n' "$T_MGMT_WG_IP" "$T_DOKPLOY_PUBKEY" >> /root/.ssh/authorized_keys
  ok "Dokploy key authorised (only usable from ${T_MGMT_WG_IP})"
}

node_firewall() {
  log "Configuring UFW"
  local p
  ufw --force default deny incoming >/dev/null
  ufw --force default allow outgoing >/dev/null
  for p in $(ssh_ports); do
    ufw allow in on "$WG_IF" from "$T_MGMT_WG_IP" to any port "$p" proto tcp comment 'ssh from mgmt (wg)' >/dev/null
  done
  if [ "$PUBLIC_SSH" = 1 ]; then
    for p in $(ssh_ports); do ufw limit "$p/tcp" comment 'ssh' >/dev/null; done
  elif [ "${WG_OK:-0}" != 1 ]; then
    warn "WireGuard not confirmed — keeping public SSH open to avoid locking you out"
    for p in $(ssh_ports); do ufw limit "$p/tcp" comment 'ssh (temporary)' >/dev/null; done
  else
    for p in $(ssh_ports); do ufw delete limit "$p/tcp" >/dev/null 2>&1 || true; ufw delete allow "$p/tcp" >/dev/null 2>&1 || true; done
  fi
  GUARD_TCP=""; GUARD_UDP=""
  if [ "$PUBLIC_WEB" = 1 ]; then
    ufw allow 80/tcp comment 'http' >/dev/null
    ufw allow 443/tcp comment 'https' >/dev/null
    ufw allow 443/udp comment 'http3' >/dev/null
    GUARD_TCP="80 443"; GUARD_UDP="443"
  fi
  # existing WireGuard servers on this host (e.g. a VPN for Samba users) keep working
  local ifc wport
  for ifc in $(wg show interfaces 2>/dev/null); do
    [ "$ifc" = "$WG_IF" ] && continue
    wport=$(wg show "$ifc" listen-port 2>/dev/null || true)
    if [ -n "$wport" ] && [ "$wport" != 0 ]; then
      ufw allow "$wport/udp" comment "existing wireguard $ifc" >/dev/null
      GUARD_UDP="$GUARD_UDP $wport"
      ok "Kept your WireGuard server $ifc reachable on ${wport}/udp"
    fi
    if systemctl is-active --quiet smbd 2>/dev/null; then
      ufw allow in on "$ifc" to any port 445 proto tcp comment "samba over $ifc" >/dev/null
      ok "Samba (445/tcp) allowed over $ifc only — it is NOT reachable from the internet"
    fi
  done
  for a in "${ALLOW_ON[@]}"; do
    local aif="${a%%:*}" ap="${a#*:}" proto=tcp
    [[ "$ap" == */udp ]] && proto=udp
    ap="${ap%/*}"
    ufw allow in on "$aif" to any port "$ap" proto "$proto" comment "allowed on $aif" >/dev/null
    ok "Allowed ${ap}/${proto} on $aif only"
  done
  for p in "${OPEN_PORTS[@]}"; do
    if [[ "$p" == */udp ]]; then ufw allow "$p" >/dev/null; GUARD_UDP="$GUARD_UDP ${p%/udp}"
    else ufw allow "${p%/tcp}/tcp" >/dev/null; GUARD_TCP="$GUARD_TCP ${p%/tcp}"; fi
  done
  ufw logging low >/dev/null      # "[UFW BLOCK]" lines → kernel log → journal → Loki
  ufw --force enable >/dev/null
  ok "UFW enabled"
}

run_newt() {
  [ -n "$NEWT_ID" ] || return 0
  [ -n "$NEWT_SECRET" ] || die "--newt-secret required with --newt-id"
  [ -n "${T_PANGOLIN_URL:-}" ] || die "token has no Pangolin URL"
  log "Starting Pangolin Newt connector"
  docker rm -f newt >/dev/null 2>&1 || true
  docker run -d --name newt --restart unless-stopped --network host \
    -e PANGOLIN_ENDPOINT="$T_PANGOLIN_URL" -e NEWT_ID="$NEWT_ID" -e NEWT_SECRET="$NEWT_SECRET" \
    "fosrl/newt:${NEWT_TAG}" >/dev/null
  ok "Newt running (targets like 127.0.0.1:<port> work because it uses the host network)"
}

node_main() {
  local TOKEN=""
  PUBLIC_SSH=1; PUBLIC_WEB=1; OPEN_PORTS=(); ALLOW_ON=(); NEWT_ID=""; NEWT_SECRET=""
  CROWDSEC=1; WAZUH_ONLY=0; WAZUH_PASSWORD=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --token) TOKEN="${2:-}"; shift 2;;
      --token-file) [ -r "${2:-}" ] || die "can't read ${2:-}"; TOKEN=$(tr -d '[:space:]' < "$2"); shred -u "$2" 2>/dev/null || rm -f "$2"; shift 2;;
      --no-public-ssh) PUBLIC_SSH=0; shift;;
      --no-public-web) PUBLIC_WEB=0; shift;;
      --open-port) [[ "${2:-}" =~ ^[0-9]{1,5}(/(tcp|udp))?$ ]] || die "bad --open-port"; OPEN_PORTS+=("$2"); shift 2;;
      --allow-on) [[ "${2:-}" =~ ^[A-Za-z0-9_.-]{1,15}:[0-9]{1,5}(/(tcp|udp))?$ ]] || die "bad --allow-on (use IFACE:PORT[/udp], e.g. wg0:445)"; ALLOW_ON+=("$2"); shift 2;;
      --newt-id) NEWT_ID="${2:-}"; shift 2;;
      --newt-secret) NEWT_SECRET="${2:-}"; shift 2;;
      --skip-ssh-hardening) SKIP_SSH_HARDENING=1; shift;;
      --no-crowdsec) CROWDSEC=0; shift;;
      --wazuh-only) WAZUH_ONLY=1; shift;;
      --wazuh-password) WAZUH_PASSWORD="${2:-}"; shift 2;;
      -h|--help) usage; exit 0;;
      *) usage; die "unknown option $1";;
    esac
  done
  if [ "$WAZUH_ONLY" = 1 ]; then
    require_root
    [ -r "$STATE_DIR/node.env" ] || die "this VPS hasn't been bootstrapped with a token yet"
    [[ "$WAZUH_PASSWORD" =~ ^[A-Za-z0-9]{16,64}$ ]] || die "--wazuh-password missing or invalid (get it with: mgmt siem-password)"
    # shellcheck disable=SC1091
    . "$STATE_DIR/node.env"
    install_wazuh_agent "$NODE_NAME" "$MGMT_WG_IP" "$WAZUH_PASSWORD"
    exit 0
  fi
  [ -n "$TOKEN" ] || { usage; die "--token is required"; }
  require_root; check_os
  parse_token "$TOKEN"
  WG_NET_CIDR="${T_WG_NET_CIDR:-10.88.0.0/24}"
  exec > >(tee -a /var/log/vps-mgmt-node.log) 2>&1
  log "Bootstrapping node '${T_NODE_NAME}' (wg ${T_NODE_WG_IP})"

  base_packages
  auto_updates
  kernel_hardening
  setup_wg_client
  save_node_env
  authorise_dokploy
  harden_ssh
  docker_after_wg
  install_docker
  node_firewall
  install_guard "$(xargs <<< "$GUARD_TCP")" "$(xargs <<< "$GUARD_UDP")" no
  setup_fail2ban
  install_alloy
  write_alloy_config "$T_NODE_NAME" "$T_MGMT_WG_IP"
  if [ "$CROWDSEC" = 1 ]; then install_crowdsec; fi
  if [ -n "${T_WAZUH_PASSWORD:-}" ]; then install_wazuh_agent "$T_NODE_NAME" "$T_MGMT_WG_IP" "$T_WAZUH_PASSWORD"; fi
  run_newt

  cat <<EOF

${c_grn}Node '${T_NODE_NAME}' is ready.${c_off}

Next, in Dokploy (on the management VPS):
  Remote Servers → Create Server
    IP:        ${T_NODE_WG_IP}      ← the WireGuard IP, not the public one
    Port:      $(ssh_ports | awk '{print $1}')
    Username:  root
    SSH key:   the key whose public part you gave 'mgmt set-dokploy-key'
  then  Setup Server → Deployments → Setup Server.

Metrics/logs appear in Grafana under instance="${T_NODE_NAME}" within a minute.
Is this the SIEM VPS? Don't add it to Dokploy — run:  bash install-siem.sh
Log: /var/log/vps-mgmt-node.log
EOF
}

if [ "${VPS_MGMT_LIB_ONLY:-0}" != 1 ]; then
  node_main "$@"
fi
