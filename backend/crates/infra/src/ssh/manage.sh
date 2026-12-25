# All variable inputs arrive through the SSH channel, never the process arguments.
set -euo pipefail
umask 077
read -r op marker hash
dir=$HOME/.local/share/meridian-agent
unit=$HOME/.config/systemd/user/meridian-agent.service
service=meridian-agent.service
if [[ $op != install ]]; then
    [[ -f $dir/owner && $(cat "$dir/owner") == "$marker" && -f $unit ]] || exit 20
    case "$op" in
        restart) systemctl --user restart "$service"; exit ;;
        uninstall)
            systemctl --user disable --now "$service"
            rm -- "$unit" "$dir/meridian" "$dir/token" "$dir/owner"
            rmdir "$dir" || true
            systemctl --user daemon-reload
            exit ;;
        update)
            stage=$(mktemp "$dir/.update.XXXXXXXX")
            trap 'rm -f -- "$stage"' EXIT
            cat >"$stage"
            [[ $(sha256sum <"$stage") == "$hash  -" ]] || exit 23
            chmod 700 "$stage"
            "$stage" --help >/dev/null || exit 23
            mv "$stage" "$dir/meridian"
            systemctl --user restart "$service"
            exit ;;
        *) exit 1 ;;
    esac
fi
read -r ticket engine
read -r first
read -r second
[[ ! -e $unit && ! -L $unit && ! -e $dir && ! -L $dir ]] || exit 20
if systemctl --user cat "$service" >/dev/null 2>&1; then exit 20; fi
mkdir -p "$(dirname "$unit")" "$(dirname "$dir")"
mkdir "$dir"
trap 'rm -f -- "$dir/meridian" "$dir/token" "$dir/owner"; rmdir "$dir"' EXIT
cat >"$dir/meridian"
[[ $(sha256sum <"$dir/meridian") == "$hash  -" ]] || exit 23
chmod 700 "$dir/meridian"
"$dir/meridian" --help >/dev/null || exit 23
origin=
for candidate in "$first" "$second"; do
    [[ -n $candidate ]] || continue
    if curl -qfs --max-time 6 "$candidate/internal/v1/compose/install" | grep '^#!/usr/bin/env bash' >/dev/null; then
        origin=$candidate
        break
    fi
done
[[ -n $origin ]] || exit 21
if [[ $(loginctl show-user "$(id -u)" -p Linger --value) != yes ]]; then
    loginctl --no-ask-password enable-linger "$(id -u)" </dev/null || exit 24
fi
printf '%s\n' "$marker" >"$dir/owner"
secret=$(openssl rand -hex 32)
digest=$(printf %s "$secret" | sha256sum)
{ if [[ $engine == true ]]; then printf engine:; fi; printf '%s\n' "$secret"; } >"$dir/token"
printf 'header = "Authorization: Bearer %s"\n' "$ticket" |
    curl -qfsS --max-time 12 -K - -H 'Content-Type: application/json' -d "{\"digest\":\"${digest%% *}\",\"engine\":$engine}" "$origin/internal/v1/compose/register" >/dev/null || exit 22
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
trap - EXIT
systemctl --user daemon-reload
systemctl --user enable --now "$service"
