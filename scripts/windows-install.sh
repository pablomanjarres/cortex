#!/usr/bin/env bash
# Builds Cortex for Windows on this Mac and installs it on a Windows computer over SSH.
#
#   CORTEX_WINDOWS_HOST=my-laptop npm run windows:install
#
# Needs: OpenSSH Server on the Windows computer with key sign-in, someone signed
# in to its desktop, and Tailscale on both computers. The first install pairs the
# Windows computer with this Mac.
#
#   CORTEX_WINDOWS_HOST   the name you use with ssh
#   CORTEX_SKIP_BUILD=1   install the build already in release/win-unpacked
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${CORTEX_WINDOWS_HOST:-}"
BUILD="$ROOT/release/win-unpacked"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

say() { printf 'windows-install: %s\n' "$*"; }
fail() { printf 'windows-install: %s\n' "$*" >&2; exit 1; }

[[ -n "$HOST" ]] || fail "set CORTEX_WINDOWS_HOST to the name you use with ssh"

tailscale_id() {
  local cli=/Applications/Tailscale.app/Contents/MacOS/Tailscale
  [[ -x "$cli" ]] || cli=tailscale
  "$cli" status --json | node -e 'let s = ""; process.stdin.on("data", d => s += d).on("end", () => process.stdout.write(JSON.parse(s).Self.ID))'
}

run() { ssh -o ConnectTimeout=15 "$HOST" "$@"; }

run "exit 0" || fail "$HOST does not answer. Wake it and try again."
if [[ -z "${CORTEX_SKIP_BUILD:-}" ]]; then
  say "building"
  (cd "$ROOT" && npm run electron:windows > "$WORK/build.log" 2>&1) || { tail -20 "$WORK/build.log" >&2; fail "the build failed"; }
fi
[[ -f "$BUILD/Cortex.exe" ]] || fail "no build in $BUILD"

say "copying to $HOST"
# Uploads land in the home folder, which is where SSH sessions start.
STAMP="cortex-install-$$"
COPYFILE_DISABLE=1 tar -czf "$WORK/$STAMP.tgz" -C "$BUILD" .
cp "$ROOT/scripts/windows-install.ps1" "$WORK/$STAMP.ps1"
scp -q "$WORK/$STAMP.tgz" "$WORK/$STAMP.ps1" "$HOST:"

# This Mac lets only the paired computer write synced records.
ADDRESSES="$(run "tailscale ip" | tr -d '\r' | awk 'NF { printf "%s\"%s\"", sep, $1; sep = "," }')"
[[ "$ADDRESSES" == *.* ]] || fail "$HOST has no Tailscale address. Open Tailscale there and try again."
PAIRING="$HOME/Library/Application Support/Cortex/desktop-peer.json"
mkdir -p "$(dirname "$PAIRING")"
printf '{"addresses":[%s]}\n' "$ADDRESSES" > "$PAIRING.tmp"
mv "$PAIRING.tmp" "$PAIRING"

say "installing"
STATUS=0
run "powershell -NoProfile -ExecutionPolicy Bypass -File $STAMP.ps1 -Archive $STAMP.tgz -Peer $(tailscale_id)" || STATUS=$?
run "powershell -NoProfile -Command Remove-Item $STAMP.ps1,$STAMP.tgz" || say "left $STAMP.* in the home folder on $HOST"
exit "$STATUS"
