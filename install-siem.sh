#!/usr/bin/env bash
# =============================================================================
# install-siem.sh — turns a joined node into the Wazuh SIEM VPS.
#
#   1. mgmt add-node siem                                  (on the management VPS)
#   2. bash node-bootstrap.sh --token '<token>' --no-public-web   (on this VPS)
#   3. bash install-siem.sh                                (on this VPS)
#   4. mgmt set-siem --ip <this VPS's WireGuard IP> --password <printed password>
#
# Wazuh manager + indexer + dashboard run here (all-in-one, ≥ 4 vCPU / 8 GB RAM).
# Nothing is public: agents reach the manager through the management VPS's relay
# (10.88.0.1:1514/1515 → this VPS over WireGuard), and the dashboard is published
# through Pangolin with SSO. Wazuh alerts of level 12+ are e-mailed by Grafana.
# Do NOT add this VPS to Dokploy (its Traefik would take port 443 from Wazuh).
# =============================================================================
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ -f "$SCRIPT_DIR/node-bootstrap.sh" ] || { echo "node-bootstrap.sh must be next to install-siem.sh" >&2; exit 1; }
# shellcheck source=node-bootstrap.sh
VPS_MGMT_LIB_ONLY=1 . "$SCRIPT_DIR/node-bootstrap.sh"

WAZUH_RELEASE="${WAZUH_RELEASE:-4.14}"    # installer branch; agents are held at the same 4.x line
ASSUME_YES=0
for a in "$@"; do
  case "$a" in
    -y|--yes) ASSUME_YES=1;;
    -h|--help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0;;
    *) die "unknown option $a";;
  esac
done

require_root; check_os
[ -r "$STATE_DIR/node.env" ] || die "run node-bootstrap.sh with a token from 'mgmt add-node' first"
# shellcheck disable=SC1091
. "$STATE_DIR/node.env"
exec > >(tee -a /var/log/vps-mgmt-siem.log) 2>&1
log "Installing Wazuh SIEM on node '${NODE_NAME}' (wg ${NODE_WG_IP})"

# ---------------------------------------------------------------- checks ----
mem_gb=$(awk '/MemTotal/{printf "%d", $2/1024/1024 + 0.5}' /proc/meminfo)
cpus=$(nproc)
if [ "$mem_gb" -lt 8 ] || [ "$cpus" -lt 4 ]; then
  warn "This VPS has ${cpus} vCPU / ${mem_gb} GB RAM; Wazuh recommends 4 vCPU / 8 GB for up to 25 agents."
  [ "$ASSUME_YES" = 1 ] || { read -r -p "Continue anyway? [y/N] " a </dev/tty; [[ "$a" =~ ^[Yy] ]] || die "aborted"; }
fi
if ss -ltnH 'sport = :443' | grep -q .; then
  die "port 443 is in use (Dokploy's Traefik?). The SIEM VPS must not be a Dokploy server."
fi
# shellcheck disable=SC1091
. /etc/os-release
IGNORE_CHECK=""
if [ "$ID" = debian ]; then
  warn "Debian isn't on Wazuh's recommended-OS list; installing with the assistant's -i (ignore checks)."
  IGNORE_CHECK="-i"
fi

# --------------------------------------------------------------- install ----
if ! systemctl list-unit-files wazuh-manager.service >/dev/null 2>&1 || ! systemctl is-enabled wazuh-manager >/dev/null 2>&1; then
  log "Running the Wazuh installation assistant ${WAZUH_RELEASE} (takes 5-15 minutes)"
  cd /root
  curl -fsSLO "https://packages.wazuh.com/${WAZUH_RELEASE}/wazuh-install.sh"
  # shellcheck disable=SC2086
  bash ./wazuh-install.sh -a $IGNORE_CHECK
else
  ok "Wazuh already installed — reconfiguring only"
fi

ADMIN_PW=""; API_PW=""
if [ -f /root/wazuh-install-files.tar ]; then
  API_PW=$(tar -O -xf /root/wazuh-install-files.tar wazuh-install-files/wazuh-passwords.txt 2>/dev/null \
    | awk '/api_username: .wazuh./{getline; gsub(/.*api_password: .|.$/,""); print; exit}')
  ADMIN_PW=$(tar -O -xf /root/wazuh-install-files.tar wazuh-install-files/wazuh-passwords.txt 2>/dev/null \
    | awk '/indexer_username: .admin./{getline; gsub(/.*indexer_password: .|.$/,""); print; exit}')
fi

# ----------------------------------------------- agent enrollment password --
AUTHD=/var/ossec/etc/authd.pass
if [ ! -s "$AUTHD" ]; then
  openssl rand -hex 16 > "$AUTHD"
fi
chown root:wazuh "$AUTHD"; chmod 640 "$AUTHD"
ENROLL_PW=$(cat "$AUTHD")
OSSEC=/var/ossec/etc/ossec.conf
if grep -q '<use_password>no</use_password>' "$OSSEC"; then
  sed -i 's|<use_password>no</use_password>|<use_password>yes</use_password>|' "$OSSEC"
fi
grep -q '<use_password>yes</use_password>' "$OSSEC" || warn "couldn't enable enrollment password in ossec.conf — check the <auth> block"

# ------------------------------------- central agent config (all agents) ----
# File-integrity monitoring of the things an attacker changes first.
# report_changes (diffs) only on files without secrets: never on private keys.
install -d -o wazuh -g wazuh /var/ossec/etc/shared/default
cat > /var/ossec/etc/shared/default/agent.conf <<'EOF'
<agent_config>
  <syscheck>
    <directories realtime="yes" report_changes="yes" restrict="authorized_keys$">/root/.ssh</directories>
    <directories realtime="yes" report_changes="yes" restrict="sshd_config">/etc/ssh</directories>
    <directories realtime="yes" report_changes="yes">/etc/sudoers.d,/etc/cron.d,/etc/systemd/system</directories>
    <directories realtime="yes" check_all="yes">/etc/wireguard,/etc/vps-mgmt,/etc/passwd,/etc/shadow,/etc/group</directories>
  </syscheck>
</agent_config>
EOF
chown wazuh:wazuh /var/ossec/etc/shared/default/agent.conf; chmod 660 /var/ossec/etc/shared/default/agent.conf
systemctl restart wazuh-manager
ok "Wazuh manager configured (enrollment password on, central FIM rules)"

# --------------------------------------------------------------- firewall ---
# Only the management VPS (10.88.0.1) may reach the manager and the dashboard, over WireGuard.
ufw allow in on "$WG_IF" from "$MGMT_WG_IP" to any port 1514,1515,443,55000 proto tcp comment 'wazuh via mgmt relay / pangolin / console' >/dev/null
ok "UFW: Wazuh ports reachable only from ${MGMT_WG_IP} over WireGuard"

# ------------------------------------- ship serious alerts to Loki/Grafana --
install_alloy
setfacl -m u:alloy:x /var/ossec /var/ossec/logs
setfacl -R -m u:alloy:rX /var/ossec/logs/alerts
setfacl -R -d -m u:alloy:rX /var/ossec/logs/alerts
write_alloy_config "$NODE_NAME" "$MGMT_WG_IP" /var/ossec/logs/alerts/alerts.json wazuh-alerts
ok "Wazuh alerts of level 7+ are shipped to Loki (job=\"wazuh-alerts\")"

CRED=/root/vps-mgmt-siem-credentials.txt
cat > "$CRED" <<EOF
Wazuh SIEM — $(date -Is)
Dashboard user:       admin
Dashboard password:   ${ADMIN_PW:-see /root/wazuh-install-files.tar (wazuh-passwords.txt)}
Agent enrollment pw:  ${ENROLL_PW}
API user / password:  wazuh / ${API_PW:-see wazuh-passwords.txt}   (for the Nivrox)
EOF
chmod 600 "$CRED"

cat <<EOF

${c_grn}Wazuh SIEM is installed.${c_off}  (credentials: ${CRED})

1. On the MANAGEMENT VPS, connect it:
     mgmt set-siem --ip ${NODE_WG_IP} --password ${ENROLL_PW}
   This opens the agent relay, installs an agent on the management VPS itself, and adds
   the Wazuh agent to every node created with 'mgmt add-node' from now on.

2. Existing nodes:  bash node-bootstrap.sh --wazuh-only --wazuh-password ${ENROLL_PW}

3. In Pangolin (Local site) add an HTTPS resource with authentication ON:
     siem.<your-domain>  →  https://${NODE_WG_IP}:443
   Log in as admin (password in ${CRED}) and change it.

4. Nivrox (if installed): on the management VPS run
     bash /opt/vps-mgmt/install-nivrox.sh --configure     and paste the Wazuh API password.

5. Remove the installer archive once the passwords are in your password manager:
     shred -u /root/wazuh-install-files.tar ${CRED}
EOF
