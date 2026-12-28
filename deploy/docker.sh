#!/bin/sh
# Run from the Meridian root. Never source the local environment for external deployments.
set -eu
umask 077
unset MERIDIAN_TEST_HTTP MERIDIAN_CONSOLE_TARGET MERIDIAN_ADMIN_TARGET
mode=${1:-local}
action=${2:-up}
export MERIDIAN_UID="${MERIDIAN_UID:-$(id -u)}" MERIDIAN_GID="${MERIDIAN_GID:-$(id -g)}"
if [ "$mode" = local ]; then
    export MERIDIAN_CONFIG_FILE="$PWD/backend/config.yml" MERIDIAN_MASTER_FILE="$PWD/.lab/key"
    export MERIDIAN_MASTER_TARGET=/etc/.lab/key
    project=meridian-local
    export MERIDIAN_PKI="$PWD/.lab/mtls"
    password="$PWD/.lab/password"
    if [ -n "${MERIDIAN_SANDBOX_DIR:-}" ]; then
        unset MERIDIAN_LOCAL_SERVER_IP
        dir=$MERIDIAN_SANDBOX_DIR
        project=$(basename "$dir")
        case "$project" in meridian-test-?*) ;; *) exit 1;; esac
        export MERIDIAN_CONFIG_FILE="$dir/config.yml" MERIDIAN_MASTER_FILE="$dir/key"
        export MERIDIAN_SERVER_IMAGE="$project-server:local" MERIDIAN_UI_IMAGE="$project-ui:local"
        export MERIDIAN_LOCAL_NETWORK="$project-data"
        password="$dir/password"
        export MERIDIAN_TEST_HTTP=1 MERIDIAN_CONSOLE_TARGET=8608 MERIDIAN_ADMIN_TARGET=6621 MERIDIAN_PKI="$dir/mtls"
        : "${MERIDIAN_ADMIN_PORT:?}" "${MERIDIAN_CONSOLE_PORT:?}" "${MERIDIAN_MACHINE_PORT:?}"
    elif [ -z "${MERIDIAN_LOCAL_SERVER_IP:-}" ] && [ -s .lab/server-ip ]; then
        # Keep the source IP pinned for SSH authorized_keys on this host only.
        MERIDIAN_LOCAL_SERVER_IP=$(cat .lab/server-ip)
        export MERIDIAN_LOCAL_SERVER_IP
    fi
else
    test "$mode" = production
    dir=${MERIDIAN_CONFIG_DIR:-/etc/meridian}
    case "$dir" in /*) ;; *) echo 'Use an absolute MERIDIAN_CONFIG_DIR' >&2; exit 1;; esac
    export MERIDIAN_CONFIG_FILE="$dir/config.yml" MERIDIAN_MASTER_FILE="$dir/master.key" MERIDIAN_PKI="$dir/mtls"
    unset MERIDIAN_MASTER_TARGET
    project=meridian-production
    if [ "$action" = config-init ]; then
        # Never mix a newly generated key with files from a previous deployment.
        if [ -e "$dir" ]; then
            echo "Directory exists. Restore or reuse its matching files: $dir" >&2
            exit 1
        fi
        command -v openssl >/dev/null
        mkdir -m 700 "$dir"
        set -C
        cat backend/config.production.example.yml >"$MERIDIAN_CONFIG_FILE"
        openssl rand -hex 32 >"$MERIDIAN_MASTER_FILE"
        openssl rand -hex 32 >"$dir/admin.secret"
        echo "Edit $MERIDIAN_CONFIG_FILE before running make docker-prod-check"
        exit 0
    fi
fi
compose() {
    # One-off checks, migrations and initialization run alongside the live server.
    ip=${MERIDIAN_LOCAL_SERVER_IP:-}
    if [ "$1" = run ]; then ip=; fi
    if [ -n "${MERIDIAN_DOCKER_DIR:-}" ]; then
        set -- -f deploy/compose.docker-hosts.yml "$@"
    fi
    if [ -n "${MERIDIAN_OPERATIONS_FILE:-}" ]; then
        set -- -f deploy/compose.operations.yml "$@"
    fi
    if [ -n "${MERIDIAN_DATA_NETWORK:-}" ]; then
        set -- -f deploy/compose.network.yml "$@"
    fi
    if [ "$mode" = local ]; then
        set -- -f deploy/compose.local.yml "$@"
    fi
    MERIDIAN_LOCAL_SERVER_IP="$ip" docker compose -p "$project" -f deploy/compose.production.yml "$@"
}
case "$action" in
    stop) compose stop; exit ;;
    logs) compose logs --tail 100; exit ;;
    images) sh frontend/apps/console/scripts/terminal-wasm.sh; compose build; exit ;;
esac
if [ "$project" = meridian-local ]; then
    sh deploy/local.sh --docker
    export MERIDIAN_DOCKER_DIR="${MERIDIAN_DOCKER_DIR:-$PWD/.lab/docker-hosts}"
    if [ "$MERIDIAN_DOCKER_DIR" = "$PWD/.lab/docker-hosts" ]; then
        mkdir -p -m 700 "$MERIDIAN_DOCKER_DIR"
    fi
fi
for file in "$MERIDIAN_CONFIG_FILE" "$MERIDIAN_MASTER_FILE"; do
    test -f "$file" && test -s "$file" || { echo "Missing or empty $file" >&2; exit 1; }
done
# Compose tracks bind paths, not edits or atomic replacements. Only expose
# file metadata in the server label. Never put configuration values in it.
set -- "$MERIDIAN_CONFIG_FILE" "$MERIDIAN_MASTER_FILE"
if [ -n "${MERIDIAN_OPERATIONS_FILE:-}" ]; then
    set -- "$@" "$MERIDIAN_OPERATIONS_FILE"
fi
if [ -n "${MERIDIAN_DOCKER_DIR:-}" ]; then
    test -d "$MERIDIAN_DOCKER_DIR" || { echo "Docker certificate directory missing" >&2; exit 1; }
fi
MERIDIAN_BIND_REVISION=$(stat -Lc '%d:%i:%s:%y:%z' "$@" 2>/dev/null || stat -Lf '%d:%i:%z:%Fm:%Fc' "$@")
export MERIDIAN_BIND_REVISION
python3 deploy/pki.py "$MERIDIAN_PKI"
compose config -q
if [ "$mode" = production ] && [ "$action" = init ] && [ ! -s "$dir/admin.secret" ]; then
    echo 'Missing admin.secret' >&2
    exit 1
fi
# Use the same freshly built server for checks, migrations and startup.
case "$mode:$action" in
    local:up|local:build)
        sh frontend/apps/console/scripts/terminal-wasm.sh
        if [ "$action" = build ]; then compose build --no-cache; else compose build; fi ;;
esac
compose run --rm --no-deps -T server check
test "$action" != check || exit 0
compose run --rm --no-deps -T server migrate
if [ "$mode" = local ]; then
    compose run --rm --no-deps -T -v "$password:/etc/.lab/password:ro" server init-local
elif [ "$action" = init ]; then
    compose run --rm --no-deps -T -v "$dir/admin.secret:/etc/meridian/admin.secret:ro" server init-admin
    exit 0
fi
# After a daemon restart the console can acquire the server's pinned address.
# Release it before Compose starts the server, then its dependent console.
if [ "$project" = meridian-local ] && [ -n "${MERIDIAN_LOCAL_SERVER_IP:-}" ]; then
    console=$(compose ps -q console)
    if [ -n "$console" ]; then
        address=$(docker inspect -f '{{with index .NetworkSettings.Networks "meridian-local_default"}}{{.IPAddress}}{{end}}' "$console")
        if [ "$address" = "$MERIDIAN_LOCAL_SERVER_IP" ]; then
            echo "Releasing the server's pinned IP from the local console"
            compose stop console
        fi
    fi
fi
compose up -d --no-build --wait
# Restore the private DNS aliases used by the console and Agent gateway after recreation.
if [ "$project" = meridian-local ] && docker network inspect openresty-meridian-edge >/dev/null 2>&1; then
    connect_edge() {
        container=$(compose ps -q "$1")
        if [ "$(docker inspect -f '{{with index .NetworkSettings.Networks "openresty-meridian-edge"}}yes{{end}}' "$container")" != yes ]; then
            docker network connect --alias "$2" openresty-meridian-edge "$container"
        fi
    }
    connect_edge console meridian-console
    connect_edge server meridian-machine
fi
probe() {
    curl --noproxy '*' --retry 12 --retry-all-errors --retry-delay 1 --max-time 4 -fsS "$@" >/dev/null
}
probe "http://127.0.0.1:${MERIDIAN_MACHINE_PORT:-6622}/ready"
ui=${MERIDIAN_CONSOLE_PORT:-8608}
admin=${MERIDIAN_ADMIN_PORT:-6621}
if [ "${MERIDIAN_TEST_HTTP:-0}" = 1 ]; then
    probe "http://127.0.0.1:$ui/"
    probe "http://127.0.0.1:$admin/ready"
else
    edge="$MERIDIAN_PKI/edge/current"
    probe --resolve "meridian-console:$ui:127.0.0.1" --cacert "$edge/services-ca.pem" \
        --cert "$edge/edge.pem" --key "$edge/edge.key" "https://meridian-console:$ui/"
    if [ "$mode" = local ]; then
        client="$MERIDIAN_PKI/console/current"
        probe --resolve "server:$admin:127.0.0.1" --cacert "$client/services-ca.pem" \
            --cert "$client/console.pem" --key "$client/console.key" "https://server:$admin/ready"
    fi
fi
echo "Meridian ready (internal mTLS)"
