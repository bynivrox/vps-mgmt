#!/usr/bin/env bash
# =============================================================================
# get.sh — one-line install of the management VPS straight from GitHub:
#
#   curl -fsSL https://raw.githubusercontent.com/OWNER/REPO/main/get.sh | sudo bash -s -- \
#        --domain example.com --email you@example.com --with-ncc
#
# Downloads the whole repository (install.sh needs its sibling files), unpacks it in
# /opt/vps-mgmt-src/<ref> and runs install.sh with the arguments you pass.
#
#   NIVROX_REPO=owner/repo   repository to download (default below — set it once after you fork/push)
#   NIVROX_REF=v1.0.0        branch, tag or commit to install (default: main). Pin a tag for repeatable installs.
#   GITHUB_TOKEN=...         only for a private repository (a fine-grained token with read access to it)
#   NIVROX_SCRIPT=install.sh which script to run (install.sh, install-siem.sh, node-bootstrap.sh…)
# =============================================================================
set -euo pipefail

REPO="${NIVROX_REPO:-OWNER/REPO}"          # ← change to your GitHub owner/repo
REF="${NIVROX_REF:-main}"
SCRIPT="${NIVROX_SCRIPT:-install.sh}"
DEST="/opt/vps-mgmt-src"

die() { echo "get.sh: $*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "run as root (… | sudo bash -s -- …)"
[[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] && [ "$REPO" != "OWNER/REPO" ] \
  || die "set NIVROX_REPO=owner/repo (or edit REPO in get.sh)"
[[ "$REF" =~ ^[A-Za-z0-9_./-]+$ ]] || die "bad NIVROX_REF"
[[ "$SCRIPT" =~ ^[A-Za-z0-9_.-]+\.sh$ ]] || die "bad NIVROX_SCRIPT"
command -v curl >/dev/null || { apt-get update -q && apt-get install -y -q curl ca-certificates; }
command -v tar >/dev/null || apt-get install -y -q tar

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
echo "==> Downloading ${REPO}@${REF}"
if [ -n "${GITHUB_TOKEN:-}" ]; then
  curl -fsSL -H "Authorization: Bearer ${GITHUB_TOKEN}" -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/${REPO}/tarball/${REF}" -o "$tmp/src.tar.gz"
else
  curl -fsSL "https://codeload.github.com/${REPO}/tar.gz/${REF}" -o "$tmp/src.tar.gz"
fi
mkdir -p "$tmp/x"
tar -xzf "$tmp/src.tar.gz" -C "$tmp/x"
top=$(find "$tmp/x" -mindepth 1 -maxdepth 1 -type d | head -1)
[ -f "$top/$SCRIPT" ] || die "$SCRIPT not found at the top of ${REPO}@${REF}"

target="$DEST/$(tr '/' '-' <<< "$REF")"
rm -rf "$target"; mkdir -p "$DEST"
mv "$top" "$target"
chmod 700 "$DEST"
echo "==> Source in $target — running $SCRIPT"
cd "$target"
exec bash "./$SCRIPT" "$@"
