# vps-mgmt — Pangolin + Dokploy + firewall + observability

One management VPS that:

- puts every dashboard behind **Pangolin** (SSO and 2FA). Pangolin is the only thing listening on 80/443.
- runs **Dokploy**, which deploys apps to your other VPSes over SSH.
- collects metrics and logs from every VPS into **Prometheus, Loki and Grafana**.
- connects to the managed VPSes over a private **WireGuard** network (`wg-mgmt`, `10.88.0.0/24`).

| File | Runs on | Purpose |
|---|---|---|
| `install.sh` | management VPS | full install (sources `node-bootstrap.sh` for the shared hardening) |
| `mgmt` | management VPS | CLI: `add-node`, `list`, `remove-node`, `set-dokploy-key`, `status` |
| `node-bootstrap.sh` | each new VPS | joins a VPS: hardening, firewall, WireGuard, Docker, Alloy, CrowdSec, Wazuh agent, optional Newt |
| `install-siem.sh` | the SIEM VPS | installs Wazuh (manager, indexer, dashboard) on a joined node |
| `install-nivrox.sh` + `nivrox/` | management VPS | the **Nivrox Cloud Console (NCC)** web UI and its host agent (also via `install.sh --with-console`) |

Supported OS: Debian 12/13, Ubuntu 22.04/24.04 (amd64/arm64). The management VPS needs at least 4 GB RAM.

## 0. Install straight from GitHub

On a fresh VPS:

```bash
curl -fsSL https://raw.githubusercontent.com/bynivrox/vps-mgmt/main/get.sh | sudo bash -s -- \
  --domain example.com --email you@example.com --with-ncc
```

- **Pin a version:** `NIVROX_REF=v1.0.0` installs that tag instead of `main`. Pin a tag so every server gets the same code.
- **Another script:** `NIVROX_SCRIPT=install-siem.sh` runs that script from the repository instead, e.g. on the SIEM VPS.
- **A fork:** `NIVROX_REPO=owner/repo` downloads from another repository.

Prompts still work through the pipe, because they read from the terminal. The source is kept in `/opt/vps-mgmt-src/<ref>`.

## 1. DNS

```
A  pangolin.example.com  → management VPS IP
A  *.example.com         → management VPS IP     (grafana., dokploy., your apps)
```

**Choosing the host names.** By default the dashboards live at `pangolin.`, `grafana.`, `dokploy.` and `nivrox.` under
`--domain`. Pick any host instead, at any depth or even on another domain:

```bash
bash install.sh --domain nivrox.be --email you@nivrox.be \
  --pangolin-host access.servers.nivrox.be --grafana-host grafana.servers.nivrox.be \
  --dokploy-host deploy.servers.nivrox.be --ncc-host console.servers.nivrox.be
```

The installer asks for these host names (Enter keeps the suggestion) and remembers them: a re-run uses the earlier
answers. To move Pangolin later, use `mgmt pangolin-reset --host …`.

**Pangolin edition.** The installer asks for the Pangolin edition: **Enterprise** (default, `--pangolin-edition ee`) or
Community (`ce`). Enterprise is the same Pangolin on the `ee` image, with extra features (SSO identity providers, audit
logs, more roles…) behind a license key. It's free for personal use and for businesses under $100K gross annual revenue
([license](https://pangolin.net/fcl)); get a key at app.pangolin.net → Licenses and enter it in Pangolin under
`https://<pangolin host>/admin/license`. Without a key it runs with the Enterprise features locked. Switch an existing
server with `mgmt pangolin-edition ee` or `mgmt pangolin-edition ce` (same data, backup first).

Each host needs a DNS record pointing to the management VPS. A wildcard only covers one level: `*.nivrox.be` doesn't
cover `access.servers.nivrox.be`, so add those records explicitly (or a `*.servers.nivrox.be` wildcard).
`--pangolin-sub access.servers` is a shorthand for `--pangolin-host access.servers.<domain>`. Certificates are issued per
host by Let's Encrypt, so no wildcard certificate is needed. Choose the hosts at the first install: changing them
later means editing `/opt/pangolin/config/config.yml` and the Traefik rules by hand.

## 2. Install the management VPS

Put your SSH key on the VPS first. The installer turns off password login only if it finds a key.

```bash
scp -r vps-mgmt root@MGMT:/root/
ssh root@MGMT
cd /root/vps-mgmt && bash install.sh --domain example.com --email you@example.com
```

Then follow the printed steps **in this order**:

1. **Pangolin** — open `https://pangolin.example.com/auth/initial-setup` and enter the setup token. Create the admin account and turn on 2FA.
2. **Pangolin** — create a site of type **Local**. Add two HTTP resources with **authentication ON**:
   - `dokploy.example.com` → `http://dokploy:3000`
   - `grafana.example.com` → `http://grafana:3000`
3. **Dokploy** — open `https://dokploy.example.com` and register the Dokploy admin. Then go to Settings → SSH Keys, create a key and copy its public part:

   ```bash
   mgmt set-dokploy-key "ssh-ed25519 AAAA... dokploy"
   ```

4. **Grafana** — log in with `admin` and the password from `/root/vps-mgmt-credentials.txt`. Store the password in your password manager, then delete that file.

Can't reach Dokploy yet? Run `mgmt local-dokploy on`, then `ssh -L 3000:127.0.0.1:3000 root@MGMT` and open http://localhost:3000.

## 3. Add a VPS

```bash
# on the management VPS
mgmt add-node web1                      # prints a one-time token
scp /opt/vps-mgmt/node-bootstrap.sh root@NEW_VPS:/root/

# on the new VPS (leading space = not saved in shell history)
 bash /root/node-bootstrap.sh --token '<token>'
```

Options:

- `--no-public-ssh` — SSH only over WireGuard; reach the node with `ssh -J root@MGMT root@10.88.0.X`
- `--no-public-web` — no public 80/443; apps are reachable only through Pangolin
- `--open-port 8080` — open an extra public port
- `--newt-id ID --newt-secret S` — run a Pangolin site connector on this node

- `--allow-on wg0:445` — allow a port on one interface only (for example, Samba only over your VPN)

**A VPS that already runs a WireGuard server (for example, Samba for your users):** the bootstrap adds `wg-mgmt` as a *second*, client-only interface, so your server keeps running. It detects each WireGuard server, keeps its UDP port open, and, if `smbd` is running, allows 445/tcp **over that WireGuard interface only**. Samba is never opened to the internet. It stops with a clear error if your VPN already uses the `10.88.0.0/24` range (then install the management VPS with `--wg-net 10.89.0`). If your VPN runs in Docker (wg-easy and similar), pass its port yourself: `--open-port 51820/udp`. Suggested run for such a node: `--no-public-web`.

Then in Dokploy go to **Remote Servers → Create**. Use the node's **WireGuard IP** (`10.88.0.X`), user `root`, and your Dokploy key, then click **Setup Server**. The Dokploy key only works from `10.88.0.1` (`from=` in `authorized_keys`), so the public IP won't work.

## 4. SIEM (Wazuh) and CrowdSec

**CrowdSec** is installed by default on the management VPS and on every node (skip it with `--no-crowdsec`):

- It reads SSH logs everywhere and the Pangolin/Traefik access log on the management VPS.
- It bans attacking IPs at the firewall, in front of the host *and* the Docker containers, and adds the community blocklist of known attackers.
- The WireGuard range and Docker networks are whitelisted.
- Useful commands: `cscli decisions list` (current bans), `cscli decisions delete --ip 1.2.3.4` (unban), `cscli metrics`.

**Wazuh** runs on its own VPS: 4 vCPU and 8 GB RAM for up to 25 agents. Debian or Ubuntu both work. **Don't** add this VPS to Dokploy.

```bash
# on the management VPS
mgmt add-node siem
scp /opt/vps-mgmt/node-bootstrap.sh /opt/vps-mgmt/install-siem.sh root@SIEM_VPS:/root/

# on the SIEM VPS
 bash /root/node-bootstrap.sh --token '<token>' --no-public-web
bash /root/install-siem.sh                     # 5-15 min; prints the next command

# back on the management VPS
mgmt set-siem --ip 10.88.0.X --password <enrollment password>
```

After that:

- New nodes get the Wazuh agent automatically.
- Nodes that already joined: `bash node-bootstrap.sh --wazuh-only --wazuh-password $(mgmt siem-password)`. Run `mgmt siem-password` on the management VPS and paste the value.
- Publish the dashboard in Pangolin: a Local site HTTPS resource `siem.<domain>` → `https://10.88.0.X:443`, with auth ON.

How it's wired:

- Agents connect to `10.88.0.1:1514/1515`. The ingest gateway relays that over WireGuard to the SIEM VPS, so nodes never talk to each other.
- The SIEM VPS only accepts Wazuh traffic from `10.88.0.1`.
- Every agent watches `authorized_keys`, `sshd_config`, sudoers, cron, systemd units, `/etc/passwd` and `/etc/shadow`, and the WireGuard and vps-mgmt configs. Those last ones are hashed only, so no secrets leave the machine.
- Wazuh also detects vulnerable packages, rootkits, and gaps against the CIS benchmark.
- Alerts of level 7+ go to Loki (Security dashboard). Level 12+ trigger the **Wazuh high-severity alert** e-mail through Grafana.

## 5. Nivrox Cloud Console (NCC)

```bash
bash install.sh --domain example.com --email you@example.com --with-ncc
# or later:  bash /opt/vps-mgmt/install-nivrox.sh
```

After installing:

- In Pangolin, add a Local site resource `nivrox.<domain>` → `http://nivrox:8080` with **auth ON**.
- Sign in with `admin` and the password printed by the installer (also in `/root/nivrox-credentials.txt`).
- Run `bash /opt/vps-mgmt/install-nivrox.sh --configure` to paste the Dokploy, Pangolin, Grafana and Wazuh API keys.

Pages:

| Page | What it does |
|---|---|
| Overview | servers online, firing alerts, banned IPs, SIEM agents, recent SSH logins |
| Servers | every server with CPU / RAM / disk / uptime and WireGuard status; **Add server** sets up a VPS by itself over SSH, with a live log; remove server |
| Server detail | CPU and memory graphs (6 h / 24 h / 7 d), SSH logins, bans and SIEM alerts for that server |
| Apps & access | Dokploy apps with **Deploy**, Pangolin sites (online/offline) and resources (with/without sign-in) |
| Security | CrowdSec bans (ban/unban), fail2ban bans, failed SSH logins, Wazuh alerts |
| Firewall | extra public ports per server, applied to UFW and the Docker guard; base ports are locked |
| Integrations | what's connected, and the output of `mgmt status` |
| Audit log | every change made from the console |

**Adding a server:** register the provisioning key (shown on the Add server page) as an SSH key at your VPS provider, or use the root password once. The console then:

1. registers the server on WireGuard,
2. copies your admin SSH keys,
3. runs `node-bootstrap.sh`,
4. locks the provisioning key to the WireGuard network.

Servers you bootstrapped by hand can be adopted: add the provisioning key to the server as `from="10.88.0.1" <key>`, then on the management VPS run `touch /var/lib/nivrox/managed/<name>`.

**How it's built:**

- An ASP.NET Core 10 JSON API (`/api/*`) and a React + shadcn/ui front end (`nivrox/web`), served by the same
  container behind the login. The API talks to every backend itself, so API keys never reach the browser.
- The console container has no Docker socket and no SSH key. It asks the **host agent** (`nivrox-agent`, a Python service on a unix socket only the console's group can open, protected by a token) to run a fixed list of actions.

**Logos:** product logos (Grafana, Prometheus, Dokploy, Pangolin, Wazuh, CrowdSec…) come from the [Dashboard Icons](https://github.com/homarr-labs/dashboard-icons) collection on jsDelivr, by name. Each integration and provider declares its `IconSlug`. Your browser loads them from the CDN:

- To serve them yourself, copy the SVGs into a folder and set `ICON_BASE_URL` to that folder's URL.
- `ICON_BASE_URL=off` shows plain icons instead.

**DNS (Cloudflare):** with a Cloudflare API token (`install-nivrox.sh --configure`), the DNS page lists, adds, edits and deletes records in your zones. Names that the stack itself uses (Pangolin, Dokploy, Grafana, the console) are flagged, because a wrong value there can lock you out.

**DNS assistant:** every minute NCC collects the domains configured in Dokploy and in Pangolin and checks them against your Cloudflare zones. A domain without a record shows up on the Overview and DNS pages, as a badge on the DNS menu item and as a notification, with a **Create record** button. The record points to the management VPS (`DNS_TARGET_IPV4`/`DNS_TARGET_IPV6` in `/opt/nivrox/.env`; the installer sets the IPv4 from the public IP) and is DNS-only (not proxied), so Let's Encrypt and Pangolin keep working. Domains whose record points elsewhere are shown for review but never changed automatically.

**Extending it:** server providers (Hetzner, DigitalOcean…) and integrations (metrics, apps, access, SIEM, bans) are plug-in interfaces, one class each. See `nivrox/src/Nivrox/Providers/README.md`.

## Ports

| Where | Port | Open to | What |
|---|---|---|---|
| mgmt | 22/tcp | internet (rate-limited, keys only, fail2ban) | SSH |
| mgmt | 80, 443/tcp | internet | Pangolin / Traefik (ACME, dashboards, apps) |
| mgmt | 51820, 21820/udp | internet | Pangolin tunnels (Newt, clients) |
| mgmt | 51830/udp | internet | `wg-mgmt` (silent without a valid key) |
| mgmt | 10.88.0.1:9090, :3100 | WireGuard peers only | write-only ingest (remote-write and Loki push) |
| mgmt | 10.88.0.1:1514, :1515 | WireGuard peers only | Wazuh agent relay → SIEM VPS |
| siem | 1514, 1515, 443/tcp | 10.88.0.1 over WireGuard only | Wazuh manager and dashboard |
| node | 22/tcp | internet (optional) plus mgmt over WireGuard | SSH / Dokploy |
| node | 80, 443/tcp, 443/udp | internet (optional) | Dokploy's Traefik on the node |

Docker publishes container ports *around* UFW. `vps-guard` (a systemd service with a 2-minute timer) fills the `DOCKER-USER` chain so the public interface can only reach the ports listed in `/etc/vps-mgmt/guard.conf`. Edit that file to change the allowed ports, then run `systemctl start vps-guard`.

## Daily use

```
mgmt status              # health of everything
mgmt list                # nodes + WireGuard handshake age
mgmt remove-node web1    # revoke WireGuard access (also remove it in Dokploy/Pangolin)
mgmt setup-token         # Pangolin's initial setup token again
```

**Update.** `mgmt update` brings a running management VPS up to date. It backs up `/etc/vps-mgmt`, `/opt/pangolin`
(Pangolin stopped for a moment, so its database copy is consistent) and the stack settings to `/root/vps-mgmt-backups/`,
downloads the latest kit, re-runs the installer with the settings saved at install (host names, Pangolin edition,
CrowdSec, console…), then pulls new images for Pangolin and the observability stack and restarts them. Options:
`--ref v1.2.0` installs a tag or branch instead of `main`, `--no-images` keeps the current container images, `-y`
skips the question. Pangolin recommends pinning `PANGOLIN_TAG`/`GERBIL_TAG` and reading its release notes before
pulling new images. OS security updates already install automatically.

**Start Pangolin over.** `mgmt pangolin-reset` wipes Pangolin's users, organisations, sites and resources and gives a new
setup token, for example after a test or when the first setup went wrong. Add `--host access.servers.example.com` to move
the dashboard to another host at the same time (point its DNS here first). It keeps the TLS certificates, backs up
`/opt/pangolin` to `/root/vps-mgmt-backups/` first, and asks you to type the current host name to confirm.

**Uninstall.** `mgmt uninstall` removes what the installers added: the console and its agent, Pangolin, the
observability stack, Alloy and CrowdSec (only if the installer installed them), the `wg-mgmt` network, the Docker
firewall guard and the firewall rules for Pangolin and WireGuard, the `mgmt` CLI and its state. It keeps Docker, Dokploy
and your apps, SSH and its hardening, UFW with its SSH rules, unattended upgrades and the kernel hardening. Everything it
removes is backed up to `/root/vps-mgmt-backups/` first (that archive contains the console's `.env` with its API keys:
it's root-only, delete it when you no longer need it). Prometheus/Loki/Grafana data volumes stay unless you add
`--purge-data`. You type `uninstall` to confirm. Afterwards Dokploy runs on its own without a Traefik: republish its UI
(the command is printed) and recreate its Traefik as Dokploy's documentation describes.

Pin image versions after the first install. The versions are set with environment variables at the top of `install.sh`: `PANGOLIN_TAG`, `GERBIL_TAG`, `GRAFANA_TAG` and so on. Update deliberately, following Pangolin's release notes. Gerbil and Badger sometimes need to move in lockstep with Pangolin.

## Known caveats

- **Dokploy's own Traefik is removed** on the management VPS. Deploy apps to nodes, not to the management server itself. `vps-guard` removes `dokploy-traefik` again if Dokploy ever recreates it.
- **Git webhooks** (auto-deploy on push) can't get through Pangolin SSO. Add a Pangolin resource rule that bypasses auth **only** for path `/api/deploy/*`.
- **Re-running Dokploy's own installer** recreates `dokploy-network`. Afterwards run `cd /opt/pangolin && docker compose up -d --force-recreate gerbil traefik`.
- Docker is pinned to 28.5.0 (the version Dokploy's installer uses). Docker's nftables firewall backend has no `DOCKER-USER` chain, so keep the iptables backend.
- No backups are configured. Back up `/opt/pangolin/config`, `/etc/dokploy`, `/etc/vps-mgmt` and the Dokploy Postgres database.

## Observability

Every VPS runs Grafana Alloy (a systemd service). Alloy pushes data over WireGuard to the write-only ingest gateway on `10.88.0.1`:

- **Metrics → Prometheus:** CPU, RAM, disk and network (node exporter), plus per-container usage (cAdvisor). Labels are `instance=<node>` and `job=node|cadvisor`.
- **Logs → Loki:** the systemd journal (sshd, fail2ban, kernel and therefore UFW blocks, Docker guard drops), all container logs and, on the management VPS, the Pangolin/Traefik access log (`job="edge-access"`).

Grafana → Dashboards → Infrastructure has two dashboards:

- **Node Exporter Full** — machine health per node.
- **Security** — SSH failures, fail2ban bans, firewall drops and edge 4xx/5xx per node, plus the latest bans and denied requests.

### E-mail alerts

Nine alert rules are provisioned in Grafana → Alerting (folder Infrastructure). To connect your mailbox, run this on the management VPS (it asks for the SMTP password):

```bash
mgmt alerts-email --to you@example.com --smtp-host smtp.office365.com:587 --smtp-user alerts@example.com
```

You can also pass `--alert-email/--smtp-host/--smtp-user` to `install.sh`. Use port 587: many VPS providers block outgoing 25 and 465. Send a test from Alerting → Contact points → alert-email → Test.

| Alert | Fires when | Severity |
|---|---|---|
| Node stopped reporting | a VPS sends no metrics for over 5 min (down, offline, WireGuard broken) | critical |
| Pangolin edge stack down | pangolin, gerbil or traefik isn't running | critical |
| Disk almost full | a filesystem is over 90% for 10 min | critical |
| Memory exhausted | memory is over 92% for 10 min | critical |
| CPU saturated | CPU is over 95% for 20 min (runaway process or crypto-miner) | warning |
| SSH login (not from Dokploy) | **any** SSH login that didn't come from Dokploy over WireGuard | warning |
| Brute-force wave | fail2ban bans more than 20 IPs in 15 min on one node | warning |
| Heavy SSH brute force | more than 200 failed SSH attempts in 10 min on one node | warning |
| Pangolin login failures | more than 20 failed Pangolin sign-ins in 10 min | warning |

Alerts are grouped per alert and node and repeat every 4 h while they're still firing. You can tune thresholds in `/opt/observability/grafana/provisioning/alerting/rules.yml`, then run `cd /opt/observability && docker compose restart grafana`.

Useful queries in Explore (Loki):

```
{job="journal", unit="fail2ban.service"} |= "Ban"
{job="journal"} |= "UFW BLOCK"
{job="journal", unit=~"ssh.service|sshd.service"} |= "Accepted"
```

See `SECURITY.md` for the threat review.

## License

MIT. See [LICENSE](LICENSE).
