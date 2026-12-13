#!/usr/bin/env python3
"""
nivrox-agent — the only bridge between the cloud console (a container) and
the management VPS. It listens on a unix socket that only the console's group can
open, checks a bearer token, and runs a short allow-list of actions:

  GET    /nodes                       servers + WireGuard handshakes
  POST   /nodes/provision             add + bootstrap a new VPS over SSH (async job)
  GET    /jobs/<id>                   job status + log
  DELETE /nodes/<name>                revoke a server (WireGuard peer)
  GET    /firewall/<name>             extra public ports of a server (mgmt or node)
  PUT    /firewall/<name>             replace the extra public ports
  GET    /crowdsec/decisions          active bans
  POST   /crowdsec/decisions          ban an IP
  DELETE /crowdsec/decisions?ip=…     unban an IP
  GET    /provisioning-key            public key to register at your VPS provider
  GET    /status                      output of 'mgmt status'

No shell is ever invoked with user input: every command is an argv list, and
every input is validated against a strict pattern first. Python stdlib only.
"""
import base64
import grp
import hmac
import ipaddress
import json
import os
import re
import socket
import socketserver
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse, parse_qs

STATE = Path("/etc/vps-mgmt")
LIB = Path("/var/lib/nivrox")
SOCK_DIR = LIB / "sock"
SOCK = SOCK_DIR / "agent.sock"
JOBS = LIB / "jobs"
MANAGED = LIB / "managed"           # nodes this console can reach with the provisioning key
KNOWN_HOSTS = LIB / "known_hosts"
PROV_KEY = STATE / "provision_ed25519"
TOKEN_FILE = STATE / "nivrox-agent.token"
NODE_SCRIPT = Path("/opt/vps-mgmt/node-bootstrap.sh")
GROUP = "nivrox"
AUDIT = Path("/var/log/nivrox-agent.log")

NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,30}$")
HOST_RE = re.compile(r"^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$")
PORT_LIST_RE = re.compile(r"^[0-9 ]{0,200}$")
DURATION_RE = re.compile(r"^[0-9]{1,4}[smhd]$")
NEWT_RE = re.compile(r"^[A-Za-z0-9_-]{4,128}$")
OPEN_PORT_RE = re.compile(r"^[0-9]{1,5}(/(tcp|udp))?$")
ALLOW_ON_RE = re.compile(r"^[A-Za-z0-9_.-]{1,15}:[0-9]{1,5}(/(tcp|udp))?$")

jobs = {}
jobs_lock = threading.Lock()


# ----------------------------------------------------------------- helpers --
def load_env(path):
    env = {}
    if path.exists():
        for line in path.read_text().splitlines():
            if "=" in line and not line.startswith("#"):
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip("'\"")
    return env


def mgmt_env():
    return load_env(STATE / "mgmt.env")


def audit(action, detail, ok=True):
    line = json.dumps({"time": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "action": action,
                       "detail": detail, "ok": ok})
    with open(AUDIT, "a") as f:
        f.write(line + "\n")


def run(argv, timeout=60, input_text=None, env=None):
    p = subprocess.run(argv, capture_output=True, text=True, timeout=timeout,
                       input=input_text, env=env)
    return p.returncode, p.stdout, p.stderr


def ssh_base(host, port=22, password=False):
    opts = ["-o", "StrictHostKeyChecking=accept-new",
            "-o", f"UserKnownHostsFile={KNOWN_HOSTS}",
            "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15",
            "-o", "LogLevel=ERROR", "-p", str(port)]
    if password:
        # password only for the very first connection; sshpass reads SSHPASS from env
        return ["sshpass", "-e", "ssh", "-o", "PubkeyAuthentication=no",
                "-o", "PreferredAuthentications=password,keyboard-interactive"] + opts + [f"root@{host}"]
    return ["ssh", "-i", str(PROV_KEY), "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes"] + opts + [f"root@{host}"]


def node_conf(name):
    f = STATE / "nodes" / f"{name}.conf"
    return load_env(f) if f.exists() else None


def valid_ip(s):
    try:
        ipaddress.ip_address(s)
        return True
    except ValueError:
        return False


# ------------------------------------------------------------------- nodes --
def list_nodes():
    env = mgmt_env()
    hs = {}
    code, out, _ = run(["wg", "show", "wg-mgmt", "latest-handshakes"])
    if code == 0:
        for line in out.splitlines():
            parts = line.split()
            if len(parts) == 2:
                hs[parts[0]] = int(parts[1])
    now = int(time.time())
    siem_ip = load_env(STATE / "siem.env").get("SIEM_IP", "")
    host = socket.gethostname().split(".")[0]
    nodes = [{"name": f"mgmt-{host}", "wgIp": f"{env.get('WG_NET', '10.88.0')}.1", "role": "management",
              "handshakeAgeSeconds": 0, "managed": True, "created": None}]
    for f in sorted((STATE / "nodes").glob("*.conf")):
        c = load_env(f)
        t = hs.get(c.get("PUBKEY", ""), 0)
        nodes.append({
            "name": c.get("NAME"), "wgIp": c.get("IP"),
            "role": "siem" if c.get("IP") == siem_ip else "node",
            "handshakeAgeSeconds": (now - t) if t else None,
            "managed": (MANAGED / c.get("NAME", "-")).exists(),
            "created": c.get("CREATED"),
        })
    return nodes


def remove_node(name):
    code, out, err = run(["mgmt", "remove-node", name])
    (MANAGED / name).unlink(missing_ok=True)
    audit("remove-node", {"name": name}, code == 0)
    return code == 0, (out + err).strip()


# ---------------------------------------------------------- provisioning ----
class Job:
    def __init__(self, kind, target):
        self.id = uuid.uuid4().hex[:12]
        self.kind, self.target = kind, target
        self.status = "running"
        self.started = time.time()
        self.log_path = JOBS / f"{self.id}.log"
        self.lines = []

    def log(self, msg):
        msg = msg.rstrip("\n")
        self.lines.append(msg)
        if len(self.lines) > 2000:
            self.lines = self.lines[-2000:]
        with open(self.log_path, "a") as f:
            f.write(msg + "\n")

    def to_dict(self):
        return {"id": self.id, "kind": self.kind, "target": self.target, "status": self.status,
                "startedUnix": int(self.started), "log": "\n".join(self.lines[-400:])}


def stream(job, argv, input_text=None, env=None, timeout=1800):
    """Run argv, streaming combined output into the job log. Returns exit code."""
    p = subprocess.Popen(argv, stdin=subprocess.PIPE if input_text is not None else subprocess.DEVNULL,
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env)
    if input_text is not None:
        p.stdin.write(input_text)
        p.stdin.close()
    deadline = time.time() + timeout
    for line in p.stdout:
        # drop terminal colour codes from the bootstrap output
        job.log(re.sub(r"\x1b\[[0-9;]*m", "", line))
        if time.time() > deadline:
            p.kill()
            job.log("!! timed out")
            break
    return p.wait()


def provision(job, req):
    name, host, port = req["name"], req["host"], req["port"]
    use_pw = bool(req.get("password"))
    env = dict(os.environ)
    if use_pw:
        env["SSHPASS"] = req["password"]
    try:
        job.log(f"==> Registering '{name}' on the WireGuard network")
        code, out, err = run(["mgmt", "add-node", name])
        if code != 0:
            raise RuntimeError((out + err).strip())
        m = re.search(r"--token '([^']+)'", out)
        wg_ip = re.search(r"WireGuard IP ([0-9.]+)", out)
        if not m or not wg_ip:
            raise RuntimeError("could not read the token from 'mgmt add-node'")
        token, wg_ip = m.group(1), wg_ip.group(1)
        job.log(f" ✓ WireGuard IP {wg_ip}")

        pub = (PROV_KEY.with_suffix(".pub")).read_text().strip()
        if use_pw:
            job.log("==> Installing the provisioning key (first login with the root password)")
            code = stream(job, ssh_base(host, port, password=True) + [
                "umask 077; mkdir -p /root/.ssh; cat >> /root/.ssh/authorized_keys; chmod 600 /root/.ssh/authorized_keys"],
                input_text=pub + "\n", env=env, timeout=60)
            if code != 0:
                raise RuntimeError("password login failed (wrong password, or the provider disabled root passwords)")

        base = ssh_base(host, port)
        job.log("==> Checking SSH access with the provisioning key")
        wait_until = time.time() + int(req.get("waitSeconds", 0))   # a provider-created VPS needs time to boot
        while True:
            if stream(job, base + ["echo connected: $(hostname) / $(. /etc/os-release; echo $PRETTY_NAME)"], timeout=60) == 0:
                break
            if time.time() >= wait_until:
                raise RuntimeError("SSH with the provisioning key failed — add its public key at your provider, or use the root password")
            job.log("   not reachable yet, retrying in 10s")
            time.sleep(10)

        if req.get("copyAdminKeys", True):
            admin_keys = [l for l in Path("/root/.ssh/authorized_keys").read_text().splitlines()
                          if re.match(r"^(ssh-|ecdsa-|sk-)", l)] if Path("/root/.ssh/authorized_keys").exists() else []
            if admin_keys:
                job.log(f"==> Copying {len(admin_keys)} admin SSH key(s) from the management VPS")
                stream(job, base + ["umask 077; f=/root/.ssh/authorized_keys; touch $f; "
                                    "while IFS= read -r k; do grep -qF \"$k\" $f || echo \"$k\" >> $f; done"],
                       input_text="\n".join(admin_keys) + "\n", timeout=60)

        job.log("==> Uploading bootstrap script and token")
        if stream(job, base + ["cat > /root/node-bootstrap.sh"], input_text=NODE_SCRIPT.read_text(), timeout=120) != 0:
            raise RuntimeError("upload failed")
        if stream(job, base + ["umask 077; cat > /root/node.token"], input_text=token + "\n", timeout=60) != 0:
            raise RuntimeError("token upload failed")

        args = ["bash", "/root/node-bootstrap.sh", "--token-file", "/root/node.token"]
        if not req.get("publicSsh", True):
            args.append("--no-public-ssh")
        if not req.get("publicWeb", True):
            args.append("--no-public-web")
        if not req.get("crowdsec", True):
            args.append("--no-crowdsec")
        for p in req.get("openPorts", []):
            args += ["--open-port", p]
        for a in req.get("allowOn", []):
            args += ["--allow-on", a]
        if req.get("newtId") and req.get("newtSecret"):
            args += ["--newt-id", req["newtId"], "--newt-secret", req["newtSecret"]]
        job.log("==> Running node bootstrap (5-10 minutes)")
        # args are validated against strict patterns; joined for the remote shell
        if stream(job, base + [" ".join(args)], timeout=3600) != 0:
            raise RuntimeError("bootstrap failed — see the log above")

        mgmt_ip = f"{mgmt_env().get('WG_NET', '10.88.0')}.1"
        job.log(f"==> Locking the provisioning key to the WireGuard network ({mgmt_ip})")
        body = pub.split()[1]
        lock = (f"f=/root/.ssh/authorized_keys; grep -vF '{body}' $f > $f.tmp; "
                f"echo 'from=\"{mgmt_ip}\",no-agent-forwarding,no-X11-forwarding {pub}' >> $f.tmp; "
                f"chmod 600 $f.tmp; mv $f.tmp $f")
        if stream(job, ssh_base(wg_ip) + [lock], timeout=60) != 0:
            raise RuntimeError(f"bootstrap finished, but {wg_ip} isn't reachable over WireGuard yet")
        MANAGED.mkdir(parents=True, exist_ok=True)
        (MANAGED / name).write_text(wg_ip + "\n")
        job.log(f" ✓ '{name}' is ready at {wg_ip}. Add it in Dokploy with IP {wg_ip} if you want to deploy apps to it.")
        job.status = "succeeded"
        audit("provision", {"name": name, "host": host, "wgIp": wg_ip}, True)
    except Exception as e:  # noqa: BLE001 — every failure ends up in the job log
        job.log(f"!! {e}")
        job.status = "failed"
        audit("provision", {"name": name, "host": host, "error": str(e)}, False)


def start_provision(req):
    name = str(req.get("name", ""))
    host = str(req.get("host", ""))
    port = int(req.get("port", 22))
    if not NAME_RE.match(name):
        raise ValueError("name: lowercase letters, digits and dashes, max 31")
    if not (valid_ip(host) or HOST_RE.match(host)):
        raise ValueError("host: an IP address or hostname")
    if not 1 <= port <= 65535:
        raise ValueError("port out of range")
    if node_conf(name):
        raise ValueError(f"a server named '{name}' already exists — remove it first to re-provision")
    for p in req.get("openPorts", []):
        if not OPEN_PORT_RE.match(p):
            raise ValueError(f"bad open port {p}")
    for a in req.get("allowOn", []):
        if not ALLOW_ON_RE.match(a):
            raise ValueError(f"bad allow-on {a}")
    if req.get("newtId") and not (NEWT_RE.match(req["newtId"]) and NEWT_RE.match(req.get("newtSecret", ""))):
        raise ValueError("bad Newt id/secret")
    req["waitSeconds"] = max(0, min(int(req.get("waitSeconds", 0)), 900))
    if req.get("password") and len(req["password"]) > 256:
        raise ValueError("password too long")
    req.update({"name": name, "host": host, "port": port})
    job = Job("provision", name)
    with jobs_lock:
        jobs[job.id] = job
    threading.Thread(target=provision, args=(job, req), daemon=True).start()
    return job


# --------------------------------------------------------------- firewall ---
def firewall_target(name):
    """Return argv prefix to run vps-firewall on a server, or raise."""
    if name.startswith("mgmt-"):
        return []
    c = node_conf(name)
    if not c:
        raise ValueError("unknown server")
    if not (MANAGED / name).exists():
        raise PermissionError("this server wasn't provisioned by the console: add the provisioning key "
                              "(GET /provisioning-key) to its /root/.ssh/authorized_keys as "
                              f"from=\"{mgmt_env().get('WG_NET', '10.88.0')}.1\" <key>, then "
                              f"touch /var/lib/nivrox/managed/{name} on the management VPS")
    return ssh_base(c["IP"])


def firewall_get(name):
    prefix = firewall_target(name)
    code, out, err = run(prefix + (["vps-firewall get"] if prefix else ["/usr/local/sbin/vps-firewall", "get"]), timeout=60)
    if code != 0:
        raise RuntimeError((err or out).strip() or "vps-firewall failed")
    return json.loads(out)


def firewall_set(name, tcp, udp):
    for ports in (tcp, udp):
        if not PORT_LIST_RE.match(ports):
            raise ValueError("ports: numbers separated by spaces")
    prefix = firewall_target(name)
    cmd = ([f"vps-firewall set '{tcp}' '{udp}'"] if prefix
           else ["/usr/local/sbin/vps-firewall", "set", tcp, udp])
    code, out, err = run(prefix + cmd, timeout=120)
    audit("firewall-set", {"server": name, "tcp": tcp, "udp": udp}, code == 0)
    if code != 0:
        raise RuntimeError((err or out).strip())
    return firewall_get(name)


# --------------------------------------------------------------- crowdsec ---
def decisions():
    code, out, err = run(["cscli", "decisions", "list", "-o", "json"], timeout=30)
    if code != 0:
        raise RuntimeError(err.strip() or "cscli failed")
    data = json.loads(out or "null") or []
    rows = []
    for alert in data:
        for d in alert.get("decisions") or []:
            rows.append({"id": d.get("id"), "ip": d.get("value"), "scenario": d.get("scenario") or alert.get("scenario"),
                         "origin": d.get("origin"), "duration": d.get("duration"), "type": d.get("type"),
                         "country": (alert.get("source") or {}).get("cn")})
    return rows


def ban(ip, duration, reason):
    if not valid_ip(ip) or ipaddress.ip_address(ip).is_private:
        raise ValueError("a public IP address is required")
    if not DURATION_RE.match(duration):
        raise ValueError("duration like 4h, 7d")
    reason = re.sub(r"[^A-Za-z0-9 .,:_-]", "", reason)[:100] or "manual ban from console"
    code, out, err = run(["cscli", "decisions", "add", "--ip", ip, "--duration", duration, "--reason", reason])
    audit("ban", {"ip": ip, "duration": duration, "reason": reason}, code == 0)
    if code != 0:
        raise RuntimeError(err.strip())


def unban(ip):
    if not valid_ip(ip):
        raise ValueError("bad IP")
    code, out, err = run(["cscli", "decisions", "delete", "--ip", ip])
    audit("unban", {"ip": ip}, code == 0)
    if code != 0:
        raise RuntimeError(err.strip())


# ------------------------------------------------------------ HTTP server ---
class Handler(BaseHTTPRequestHandler):
    server_version = "nivrox-agent"

    def address_string(self):          # unix sockets have no client address
        return "console"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.command, self.path.split("?")[0]))

    def reply(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 65536:
            raise ValueError("request too large")
        return json.loads(self.rfile.read(n) or b"{}")

    def authorised(self):
        expected = TOKEN_FILE.read_text().strip()
        got = (self.headers.get("Authorization") or "").removeprefix("Bearer ").strip()
        return hmac.compare_digest(expected, got)

    def handle_any(self):
        if not self.authorised():
            return self.reply(401, {"error": "unauthorised"})
        url = urlparse(self.path)
        parts = [p for p in url.path.split("/") if p]
        q = parse_qs(url.query)
        m = self.command
        try:
            if m == "GET" and parts == ["nodes"]:
                return self.reply(200, list_nodes())
            if m == "POST" and parts == ["nodes", "provision"]:
                return self.reply(202, start_provision(self.body()).to_dict())
            if m == "GET" and len(parts) == 2 and parts[0] == "jobs":
                job = jobs.get(parts[1])
                return self.reply(200, job.to_dict()) if job else self.reply(404, {"error": "no such job"})
            if m == "DELETE" and len(parts) == 2 and parts[0] == "nodes":
                if not NAME_RE.match(parts[1]):
                    raise ValueError("bad name")
                ok, msg = remove_node(parts[1])
                return self.reply(200 if ok else 500, {"ok": ok, "message": msg})
            if len(parts) == 2 and parts[0] == "firewall":
                name = parts[1]
                if not (NAME_RE.match(name) or re.match(r"^mgmt-[A-Za-z0-9-]{1,60}$", name)):
                    raise ValueError("bad name")
                if m == "GET":
                    return self.reply(200, firewall_get(name))
                if m == "PUT":
                    b = self.body()
                    return self.reply(200, firewall_set(name, str(b.get("tcp", "")).strip(), str(b.get("udp", "")).strip()))
            if parts == ["crowdsec", "decisions"]:
                if m == "GET":
                    return self.reply(200, decisions())
                if m == "POST":
                    b = self.body()
                    ban(str(b.get("ip", "")), str(b.get("duration", "24h")), str(b.get("reason", "")))
                    return self.reply(200, {"ok": True})
                if m == "DELETE":
                    unban((q.get("ip") or [""])[0])
                    return self.reply(200, {"ok": True})
            if m == "GET" and parts == ["provisioning-key"]:
                return self.reply(200, {"publicKey": PROV_KEY.with_suffix(".pub").read_text().strip()})
            if m == "GET" and parts == ["status"]:
                code, out, err = run(["mgmt", "status"], timeout=60)
                return self.reply(200, {"text": out + err})
            return self.reply(404, {"error": "not found"})
        except PermissionError as e:
            return self.reply(409, {"error": str(e)})
        except ValueError as e:
            return self.reply(400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            return self.reply(500, {"error": str(e)})

    do_GET = do_POST = do_PUT = do_DELETE = handle_any


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def main():
    for d in (SOCK_DIR, JOBS, MANAGED):
        d.mkdir(parents=True, exist_ok=True)
    gid = grp.getgrnam(GROUP).gr_gid
    os.chown(SOCK_DIR, 0, gid)
    os.chmod(SOCK_DIR, 0o750)
    os.chmod(LIB, 0o755)
    SOCK.unlink(missing_ok=True)
    srv = Server(str(SOCK), Handler)
    os.chown(SOCK, 0, gid)
    os.chmod(SOCK, 0o660)
    print(f"nivrox-agent listening on {SOCK}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
