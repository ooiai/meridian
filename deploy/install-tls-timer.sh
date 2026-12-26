#!/bin/sh
# Run from a trusted checkout as the deployment owner. Only installation
# requires administrator privileges. Never install jobs for sandbox stacks.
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
dir=$(realpath "$dir")
owner=$(stat -c %u "$dir")
unit="meridian-tls-${1:-local}"
edge=
if [ -n "${2:-}" ]; then
    edge=$(realpath "$2")
    test -f "$edge/current/edge.pem"
fi
# Unit specifiers, variable expansion and line breaks must not alter ExecStart.
case "$PWD$dir$edge" in
    *[!a-zA-Z0-9_./-]*) echo "Unsupported systemd deployment path" >&2; exit 2 ;;
esac
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat >"$tmp/$unit.service" <<UNIT
[Unit]
Description=Renew Meridian internal mTLS identities
RequiresMountsFor=$PWD $dir $edge
After=docker.service

[Service]
Type=oneshot
User=$owner
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ExecStartPre=/usr/bin/test -d $dir/issuers
ExecStart=/usr/bin/python3 -I $PWD/deploy/pki.py $dir${edge:+ --edge $edge}
Restart=on-failure
RestartSec=15min
UNIT
cat >"$tmp/$unit.timer" <<UNIT
[Unit]
Description=Check Meridian internal mTLS expiry after boot and daily

[Timer]
OnBootSec=2min
OnCalendar=daily
Persistent=true
RandomizedDelaySec=2min

[Install]
WantedBy=timers.target
UNIT
systemd-analyze verify "$tmp/$unit.service" "$tmp/$unit.timer"
admin() {
    if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi
}
admin install -m 0644 "$tmp/$unit.service" "$tmp/$unit.timer" /etc/systemd/system/
admin systemctl daemon-reload
admin systemctl enable --now "$unit.timer"
admin systemctl start "$unit.service"
systemctl is-active "$unit.timer"
if systemctl --user is-enabled --quiet "$unit.timer" 2>/dev/null; then
    systemctl --user disable --now "$unit.timer"
fi
