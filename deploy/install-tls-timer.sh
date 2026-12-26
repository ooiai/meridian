#!/bin/sh
# Run as the deployment owner. No CA material or Docker socket is mounted
# in the application containers. Do not install jobs for sandbox stacks.
set -eu
umask 077
test -z "${MERIDIAN_SANDBOX_DIR:-}"
cd "$(dirname "$0")/.."
case "${1:-local}" in
    local) dir="$PWD/.lab/mtls" ;;
    production) dir="${MERIDIAN_CONFIG_DIR:-/etc/meridian}/mtls" ;;
    *) exit 2 ;;
esac
test -d "$dir/issuers"
unit="meridian-tls-${1:-local}"
units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$units"
exec_line="/usr/bin/python3 \"$PWD/deploy/pki.py\" \"$dir\""
if [ -n "${2:-}" ]; then
    edge=$(realpath "$2")
    test -f "$edge/current/edge.pem"
    exec_line="$exec_line --edge \"$edge\""
fi
cat >"$units/$unit.service" <<UNIT
[Unit]
Description=Renew Meridian internal mTLS identities

[Service]
Type=oneshot
UMask=0077
ExecStart=$exec_line
UNIT
cat >"$units/$unit.timer" <<UNIT
[Unit]
Description=Check Meridian internal mTLS expiry daily

[Timer]
OnCalendar=daily
Persistent=true
RandomizedDelaySec=900

[Install]
WantedBy=timers.target
UNIT
systemctl --user daemon-reload
systemctl --user enable --now "$unit.timer"
systemctl --user start "$unit.service"
systemctl --user is-active "$unit.timer"
