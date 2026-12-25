#!/usr/bin/env bash
# Run as the account that owns the Compose files and has local Docker access.
set -euo pipefail
umask 077
origin=$1
engine=$2
[[ $origin =~ ^https://[a-zA-Z0-9.-]+(:[0-9]+)?$ || $origin =~ ^http://127\.0\.0\.1:[0-9]+$ ]]
[[ $engine == true || $engine == false ]]
dir=$HOME/.local/share/meridian-agent
unit=$HOME/.config/systemd/user/meridian-agent.service
[[ ! -e $unit && ! -e $dir ]] || { echo "Agent files already exist" >&2; exit 1; }
systemctl --user show-environment >/dev/null
if systemctl --user cat meridian-agent.service >/dev/null 2>&1; then
    echo "Agent already installed" >&2
    exit 1
fi
docker compose version >/dev/null
docker ps >/dev/null
read -rsp 'Meridian registration code: ' ticket </dev/tty
echo
[[ $ticket =~ ^[a-f0-9]{64}$ ]]
mkdir -p "$(dirname "$unit")" "$(dirname "$dir")"
mkdir "$dir"
trap 'rm -f "$dir/meridian" "$dir/token"; rmdir "$dir"' EXIT
request() {
    printf 'header = "Authorization: Bearer %s"\n' "$ticket" |
        curl -qfsS --max-time 120 -K - -X POST "$origin/internal/v1/compose/$1" "${@:2}"
}
request binary -o "$dir/meridian"
chmod 700 "$dir/meridian"
"$dir/meridian" --help >/dev/null
secret=$(openssl rand -hex 32)
hash=$(printf %s "$secret" | sha256sum)
{ if [[ $engine == true ]]; then printf engine:; fi; printf '%s\n' "$secret"; } >"$dir/token"
request register -H 'Content-Type: application/json' -d "{\"digest\":\"${hash%% *}\",\"engine\":$engine}" >/dev/null
trap - EXIT
set -C
cat >"$unit" <<UNIT
[Unit]
Description=Meridian Agent
[Service]
ExecStart="%h/.local/share/meridian-agent/meridian" agent $origin "%h/.local/share/meridian-agent/token"
Restart=on-failure
RestartSec=5
UMask=0077
[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable --now meridian-agent.service
echo "Agent installed. Enable user lingering for startup at boot."
