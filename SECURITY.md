# Threat review

## Scope

This review covers the management VPS (Pangolin, Dokploy, observability), the managed nodes, and the paths between them. The method: for each way in, it lists what the scripts already do and what risk remains.

**Biggest blast radius: Dokploy.** It holds the Docker socket on the management VPS and a root SSH key for every node. If Dokploy is compromised, everything is. Most of the design keeps Dokploy unreachable except through Pangolin SSO and WireGuard.

## Attack surface

| # | Vector | How the setup handles it | Residual risk / your action |
|---|---|---|---|
| 1 | **Unclaimed setup pages.** Pangolin's initial setup and Dokploy's first-admin registration are open until someone completes them. | Pangolin needs the setup token from the container logs. Dokploy's port 3000 is blocked by the guard *before* Dokploy is installed, then unpublished, so it's reachable only through Pangolin. | **High until done.** Complete Pangolin setup right after install. Create the Dokploy resource with **auth ON** before opening it. |
| 2 | **Docker bypassing UFW.** Published container ports skip UFW's INPUT rules. | `vps-guard` rewrites `DOCKER-USER` atomically: the public NIC can reach only listed ports. It re-applies every 2 minutes and after Docker restarts. IPv6 gets the same rules. | Docker's nftables backend (opt-in in Docker 29) has no `DOCKER-USER` chain, so keep the iptables backend. `mgmt status` shows the live chain. |
| 3 | **Pangolin account takeover**, which gives access to every dashboard behind it. | Sign-up is invite-only and HTTPS has HSTS. CrowdSec reads the Traefik access log and bans brute-force, scanning and known-CVE probes at the firewall. A Grafana alert fires on more than 20 failed sign-ins. | Turn on 2FA or passkeys for every Pangolin user. |
| 4 | **Dokploy compromise** (web vulnerability, stolen session). | Behind Pangolin SSO. The node SSH key carries `from="10.88.0.1"`, so a stolen private key is useless from anywhere else. | Turn on 2FA in Dokploy too. If you allow Git webhooks, bypass auth **only** for `/api/deploy/*`. |
| 5 | **A node gets compromised.** | Over WireGuard it can reach only the write-only ingest gateway: `/api/v1/write` and `/loki/api/v1/push`, POST only, rate-limited. It **cannot** read Grafana or Prometheus, SSH to the management VPS over WireGuard, reach Docker networks on the management VPS (blocked with `--ctorigdst`), or reach other nodes (no forwarding). | It can **inject fake metrics and logs**, including under other node names, and fill disk up to the retention caps (Prometheus 10 GB, Loki 30 days). Don't base security decisions on node-reported telemetry alone. |
| 6 | **Leaked node token.** It contains the node's WireGuard private key and PSK. | Shown once and never stored on the management VPS. `--token-file` shreds the file after reading. | Whoever holds it gets the same access as #5. If leaked, run `mgmt remove-node` and re-add the node. |
| 7 | **SSH brute force.** | Keys only, `MaxAuthTries 3`, `ufw limit`, fail2ban with increasing ban times. `--no-public-ssh` closes public SSH on nodes entirely. | Root login by key is still allowed because Dokploy needs root. Use a hardware or passphrase-protected key. Consider `--no-public-ssh` for nodes. |
| 8 | **Traefik joined to `dokploy-network`** (needed to reach the Dokploy UI). | Traefik only routes what Pangolin configures. | If Traefik or the Badger plugin were exploited, it could reach `dokploy-postgres` and redis on that network. Postgres is password-protected through a Docker secret. A stricter option is a socat sidecar as the only shared container. |
| 9 | **Swarm control ports** (2377, 7946, 4789/VXLAN). VXLAN is unauthenticated. | Dokploy advertises Swarm on the public IP, but these are host ports, and UFW's default-deny blocks them. | Verify from outside with `nmap -sU -p 4789,7946 MGMT` and `nmap -p 2377 MGMT`. |
| 10 | **Docker-socket holders are root-equivalent.** Dokploy and Alloy (docker group). | Alloy listens only on 127.0.0.1:12345, and dashboards publish no ports. | Accepted. A docker-socket-proxy for Alloy would shrink this. |
| 11 | **Supply chain.** Installs use `curl \| sh` (get.docker.com, dokploy.com) and `:latest` image tags. | Scripts are fetched over HTTPS; Docker is pinned to 28.5.0. | **Pin image tags** after the first install and read release notes before updating. Pangolin ships security fixes often, so do update, just deliberately. |
| 12 | **TLS to backends.** Traefik has `insecureSkipVerify: true` (Pangolin's default, for self-signed targets). | Backends are on the local Docker network or inside WireGuard tunnels. | Low. Use `http://` targets, as the README does, so nothing relies on skipped verification. |
| 13 | **Reconnaissance.** Certificate Transparency logs publish every hostname (dokploy.*, grafana.*). | Everything sits behind SSO. | Optionally use non-obvious subdomains, or a wildcard certificate through a DNS challenge. |
| 14 | **Exposed raw TCP/UDP resources in Pangolin** (`allow_raw_resources`). | New ports stay blocked by the guard until you add them to `guard.conf` and to Gerbil's ports. | This is intentional default-deny. |
| 15 | **Kernel and package vulnerabilities.** | Unattended security upgrades, plus sysctl hardening (no redirects or source routing, `kptr`/`dmesg` restrictions). | Kernel updates need a reboot. Add `needrestart`, or schedule reboots. |
| 16 | **No detection.** | Traefik access logs, the journal and container logs go to Loki. Guard drops are logged with prefix `[docker-guard drop]`, fail2ban logs to the journal, and the **Security** dashboard is provisioned. Nine alert rules are provisioned and sent by e-mail (see README). | Connect SMTP with `mgmt alerts-email` and send a test. Note that monitoring runs on the management VPS: if that VPS dies, nothing alerts. Add an outside uptime check of `https://pangolin.<domain>` (any free uptime monitor). |
| 17 | **No backups / ransomware.** | Not handled. | Back up `/opt/pangolin/config`, `/etc/dokploy`, `/etc/vps-mgmt` and Dokploy Postgres off-site, encrypted. |
| 18 | **Credentials at rest.** | `/etc/vps-mgmt` is 700, and secrets and `.env` are 600. | Delete `/root/vps-mgmt-credentials.txt` after saving the passwords. |
| 19 | **SIEM compromise or blind spot.** | Wazuh sits on its own VPS, so taking over the management VPS doesn't erase its history. Only `10.88.0.1` can reach it, and its dashboard sits behind Pangolin SSO. Agents can't run commands pushed from the manager (remote commands are off by default). | Change the Wazuh admin password and shred `/root/wazuh-install-files.tar`. Agents connect through the management VPS's relay, so if the management VPS is down, agents buffer events and Wazuh shows them as disconnected. |
| 20 | **CrowdSec false positives** (banning yourself). | The WireGuard range and Docker networks are whitelisted. | If you get locked out, use your provider's web console and run `cscli decisions delete --ip <your ip>`. Consider adding your office IP to `/etc/crowdsec/parsers/s02-enrich/vps-mgmt-whitelist.yaml`. |
| 21 | **Nivrox Cloud Console (NCC) takeover.** It can add and remove servers, open ports, unban IPs and deploy apps. | Two locks: Pangolin SSO in front, plus its own admin login (PBKDF2 hash, lockout after 5 failures, 8 h session, SameSite=Strict cookies). It runs read-only as a non-root user with all capabilities dropped, and has no Docker socket and no SSH key. Every action goes through the host agent's allow-list: strict input patterns, no shell with user input, a token, and a socket only its group can open. Every change is in two audit logs. | Keep the Pangolin resource's auth ON. The provisioning key on the management VPS is as powerful as the Dokploy key: on each server it's locked to `from="10.88.0.1"`, so only the management VPS can use it. |
| 22 | **Root password in the Add-server form.** | It's used once in memory by `sshpass` (passed through the environment, not the command line), never stored, and password login is disabled during bootstrap. | Prefer the provisioning key at your provider. Change the provider's root password afterwards if it was e-mailed to you. |
| 23 | **Cloudflare API token** (DNS page and DNS assistant). Anyone holding it can re-point your domains, e.g. to phish your users or to get certificates issued elsewhere. | Stored only in `/opt/nivrox/.env` (mode 600) and never sent to the browser. NCC changes only zones the token can list, allows only A, AAAA, CNAME, TXT, MX and NS records, validates every value, and audits every change. The DNS assistant takes only a host name from the browser: it checks that Dokploy or Pangolin really uses that host and that it has no record, and it decides the target IP itself (the management VPS). | Create the token with the "Edit zone DNS" template, limited to the zones NCC should manage (Zone:DNS:Edit and Zone:Zone:Read only), never a Global API Key. Set a client IP filter to the management VPS's IP in the token settings. Rotate it if `.env` may have leaked. |

## Validation checklist after install

```bash
# from your PC — only 22, 80, 443 should be open on TCP
nmap -Pn -p- MGMT_IP
nmap -Pn -sU -p 51820,21820,51830,4789,7946 MGMT_IP   # wg ports show open|filtered, 4789/7946 filtered
curl -sI http://MGMT_IP:3000 --max-time 5              # must time out
# on the management VPS
mgmt status
docker ps --format '{{.Names}}\t{{.Ports}}'            # only gerbil and ingest (10.88.0.1) publish ports
cscli decisions list                                   # CrowdSec is banning; iptables -S DOCKER-USER shows CROWDSEC_CHAIN first
# on a node, over WireGuard: must be 403, the write path is the only one allowed
curl -s -o /dev/null -w '%{http_code}\n' http://10.88.0.1:9090/api/v1/query?query=up
```
