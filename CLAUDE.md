# vps-mgmt + Nivrox Cloud Console (NCC)

Self-hosted infrastructure kit: one **management VPS** that runs Pangolin, Dokploy, an observability stack and the
**Nivrox Cloud Console (NCC)**. Other VPSes join over a private WireGuard network (`wg-mgmt`, 10.88.0.0/24).
A separate VPS runs the Wazuh SIEM.

The owner is a C# developer. Prefer C# for backend code.

## Ground rules

- **Use packages and CLIs. Never hand-write library code.** UI components come from `npx shadcn@latest add …`,
  dependencies come from npm/NuGet, and projects are scaffolded with their official templates.
- **Nothing here has run on a real server yet.** Shell scripts are syntax-checked and the agent, firewall tool and
  token flow are sandbox-tested. The C# has **never been compiled**. Build first, then fix.
- Security posture matters. Read `SECURITY.md` before changing anything that touches the firewall, the agent,
  auth, or SSH.

## Layout

| Path | What |
|---|---|
| `install.sh` | management VPS installer (Pangolin, Dokploy adopt/install, UFW, Docker guard, WireGuard, Prometheus/Loki/Grafana + alert rules, Alloy, CrowdSec; `--with-ncc` installs NCC) |
| `node-bootstrap.sh` | joins a VPS; also the **shared bash library** (sourced by the other installers with `VPS_MGMT_LIB_ONLY=1`) |
| `mgmt` | CLI on the management VPS: `add-node`, `list`, `remove-node`, `set-dokploy-key`, `set-siem`, `alerts-email`, `status`, `setup-token`, `pangolin-reset [--host]`, `pangolin-edition ee|ce`, `update [--ref] [--no-images]`, `uninstall [--purge-data]` (both back up to `/root/vps-mgmt-backups` and need a typed confirmation; `installed-*` markers in `/etc/vps-mgmt` say what the kit installed itself) |
| `install-siem.sh` | Wazuh all-in-one on a joined node |
| `install-nivrox.sh` | installs NCC + its host agent; `--configure` stores API keys in `/opt/nivrox/.env` |
| `get.sh` | `curl … \| sudo bash -s -- …` installer from the public repo `bynivrox/vps-mgmt` (`NIVROX_REPO` for a fork) |
| `nivrox/agent/nivrox-agent.py` | host agent: unix socket `/var/lib/nivrox/sock/agent.sock`, bearer token, allow-listed actions (nodes, provision over SSH, firewall per server via `vps-firewall`, CrowdSec bans) |
| `nivrox/src/Nivrox` | NCC backend: ASP.NET Core 10 JSON API (`Api/`), login page, serves the SPA from `wwwroot` |
| `nivrox/web` | NCC front end: Vite + React + TypeScript, shadcn/ui (zinc, radix-nova), TanStack Query, lucide-react |
| `nivrox/Dockerfile`, `nivrox/docker-compose.yml` | container `nivrox` on networks pangolin, observability_obs, dokploy-network |
| `README.md`, `SECURITY.md` | operator docs and threat review (22 rows) |

## NCC architecture (keep this)

- `Core/Abstractions.cs`: capability interfaces `IMetricsSource`, `ILogSource`, `IAlertSource`, `IAppPlatform`,
  `IAccessGateway`, `ISecurityPlatform`, `IBanManager`. Each backend is one class in `Integrations/` registered with
  `services.AddIntegration<T>()`, and each one declares an `IconSlug` (Dashboard Icons).
- `Providers/IServerProvider.cs`: where new VPSes come from (`ManualServerProvider` today). Adding Hetzner, DigitalOcean
  and others is one class each. See `Providers/README.md`.
- `Core/AgentClient.cs`: the only way to make server-level changes (unix socket → `nivrox-agent`). The NCC container has
  no Docker socket and no SSH key.
- Auth: cookie auth (SameSite=Strict, 8 h) plus a PBKDF2 admin hash in `.env` (`CONSOLE_ADMIN_HASH`), behind Pangolin SSO.
- Audit: every change goes to `/data/audit.jsonl` (`Core/AuditLog.cs`).

## NCC front end (React + shadcn/ui, zinc)

- API: `Api/ServerEndpoints.cs` (servers, jobs, providers, firewall) and `Api/ConsoleEndpoints.cs` (overview, security,
  bans, apps, integrations, audit, me). A read returns `Section<T>` parts (`data`, `error`, `configured`), so one broken
  backend never breaks a page. Every mutation goes through `Changes.Run` (audited, 400 for bad input, 502 for backend
  errors). All routes need auth (an authenticated fallback policy also covers the SPA files); mutations need `X-NCC: 1`
  (`RequireNccHeader`). `/api` answers 401 instead of redirecting.
- DNS: `IDnsProvider` (Cloudflare in `Integrations/Cloudflare.cs`, endpoints in `Api/DnsEndpoints.cs`). The DNS
  assistant (`Core/DnsAssistant.cs`) reads every `IDomainSource` (Dokploy domains, Pangolin resources), reports
  Missing/Elsewhere/Ok/Wildcard/NoZone, and `POST /api/dns/assistant/fix {host}` creates A/AAAA records to the management
  VPS. The fix takes only a host from the browser; the server recomputes everything else.
- Testing without real accounts: point `CLOUDFLARE_API_URL`, `DOKPLOY_URL` and `PANGOLIN_API_URL` at a local stub.
- Name **Nivrox Cloud Console**, short **NCC**; page titles "… · NCC" (`PageHeader` sets them).
- Shared UI pieces live in `web/src/components/console.tsx` (`SectionView`, `ProductIcon`, `StatusBadge`…). Add shadcn
  components with `npx shadcn@latest add <name>`, never by hand. Format with `npm run format`.
- Docker: a node stage runs `npm ci && npm run build`, and `dist` goes into `/app/wwwroot`. `install-nivrox.sh` copies
  `web/` without `node_modules`/`dist`.

### Local development (Windows)

1. Backend: from `nivrox/src/Nivrox`, run
   `dotnet watch run --urls https://localhost:5443` with `ASPNETCORE_ENVIRONMENT=Development`, a local `DATA_DIR`,
   a `CONSOLE_ADMIN_HASH` (format `pbkdf2-sha256$iterations$salt$hash`) and `PROMETHEUS_URL=off`. Also set
   `DOTNET_WATCH_RESTART_ON_RUDE_EDIT=1`. The agent socket doesn't exist on Windows, so agent sections show an error.
2. Front end: run `npm run dev` from `nivrox/web` and open http://localhost:5173. Vite proxies `/api`, `/auth` and
   `/login` to the backend.
3. This machine's global NuGet config lists a missing offline source: restore with
   `dotnet restore --source https://api.nuget.org/v3/index.json`.

## Then

- `dotnet build` and fix everything. Run the agent's Python with stub commands like the sandbox tests did.
- Test the installers on a throw-away Debian 12/13 VPS (or a local VM) before the real management VPS. The real one
  already runs Dokploy: `install.sh` adopts it and **removes dokploy-traefik**, so apps hosted on that VPS need
  Pangolin resources afterwards. A `--check` (dry-run) mode for `install.sh` was offered and not built yet. `install.sh` asks for every host name
  (Pangolin, Grafana, Dokploy, console) and the Pangolin edition (Enterprise `ee` default, or `ce`), or takes
  `--pangolin-host` etc.; a re-run reuses the answers saved in `/etc/vps-mgmt/mgmt.env` (also ACME e-mail, CrowdSec, console,
  SSH hardening), which is what lets `mgmt update` re-run it with `--yes`. `mgmt update` re-runs itself from a temp copy
  because the installer replaces the mgmt script.
- Open ideas: a Hetzner Cloud `IServerProvider`; a web setup wizard instead of the CLI install.

## Conventions

- Bash: `set -Eeuo pipefail`, shared helpers come from `node-bootstrap.sh`, validate every input, and never build a shell
  command from user input without a strict regex first.
- Python agent: stdlib only, argv lists (no shell=True), `audit()` for every change.
- C#: nullable enabled, small classes, no hand-rolled copies of NuGet packages.
- Run `bash -n` on every script after editing.
