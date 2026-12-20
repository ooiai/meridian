#!/bin/sh
# Bootstrap only the development dependencies selected by backend/config.yml.
set -eu
umask 077
test "${1:-}" = --docker || test -x target/debug/meridian || { echo "Run cargo build --locked first" >&2; exit 1; }
/usr/bin/python3 deploy/config_init.py
services=$(/usr/bin/python3 deploy/config_init.py --services)
dir="$PWD/.lab"
mkdir -p "$dir"
if [ ! -e "$dir/env" ]; then
    for name in key password; do
        test ! -e "$dir/$name" || { echo "Refusing to replace .lab/$name" >&2; exit 1; }
    done
    if [ -n "$services" ]; then
        docker info >/dev/null
        case "$services" in
            *meridian-local-pg*)
                if docker volume inspect meridian-local-data >/dev/null 2>&1; then
                    echo "Existing PostgreSQL volume. Restore the matching .lab files." >&2; exit 1
                fi ;;
        esac
        for service in $services; do
            if docker container inspect "$service" >/dev/null 2>&1; then
                echo "Existing $service. Restore its matching .lab files." >&2
                exit 1
            fi
        done
    fi
    set -C
    for name in key password; do
        openssl rand -hex 32 >"$dir/$name"
    done
    cat >"$dir/env" <<'ENV'
export MERIDIAN_DEPLOYMENT=local-test
export MERIDIAN_CONFIG_FILE="$PWD/backend/config.yml"
export MERIDIAN_PASSWORD_FILE="$PWD/.lab/password" MERIDIAN_KEY_FILE="$PWD/.lab/key"
export MERIDIAN_BIN="$PWD/target/debug/meridian"
export MERIDIAN_ORIGIN=http://meridian.localhost:8608 MERIDIAN_ADMIN_BIND=127.0.0.1:6621 MERIDIAN_MACHINE_BIND=127.0.0.1:6622
export MERIDIAN_TEST_POSTGRES=meridian-local-pg
ENV
    set +C
fi
test -s "$dir/key" && test -s "$dir/password" || { echo 'Restore .lab/key and .lab/password' >&2; exit 1; }
if [ "${1:-}" = --docker ]; then
    docker network inspect meridian-local-data >/dev/null 2>&1 || docker network create meridian-local-data >/dev/null
fi
for service in $services; do
    fresh=false
    if docker container inspect "$service" >/dev/null 2>&1; then
        if [ "$service" = meridian-local-pg ]; then
            test "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$service")" = meridian-local-data || {
                echo 'Expected the local Meridian PostgreSQL volume' >&2; exit 1
            }
        fi
        docker start "$service" >/dev/null
    elif [ "$service" = meridian-local-pg ]; then
        if docker volume inspect meridian-local-data >/dev/null 2>&1; then
            echo "Existing PostgreSQL volume. Restore the matching container." >&2; exit 1
        fi
        POSTGRES_PASSWORD=$(/usr/bin/python3 deploy/config_init.py --local-password)
        export POSTGRES_PASSWORD
        docker run -d --name "$service" -e POSTGRES_PASSWORD -e POSTGRES_DB=meridian -v meridian-local-data:/var/lib/postgresql/data -p 127.0.0.1:35471:5432 postgres:16
        unset POSTGRES_PASSWORD
        fresh=true
    else
        docker run -d --name "$service" -p 127.0.0.1:35472:6379 redis:7-alpine
    fi
    if [ "${1:-}" = --docker ] && [ "$(docker inspect -f '{{with index .NetworkSettings.Networks "meridian-local-data"}}yes{{end}}' "$service")" != yes ]; then
        docker network connect meridian-local-data "$service"
    fi
    for i in $(seq 1 45); do
        if [ "$service" = meridian-local-pg ]; then
            docker exec "$service" pg_isready -h 127.0.0.1 -U postgres -d meridian >/dev/null && break
        else
            docker exec "$service" redis-cli ping | grep -q PONG && break
        fi
        test "$i" -lt 45 || { echo "$service unavailable" >&2; exit 1; }
        sleep 1
    done
    if [ "$fresh" = true ]; then docker exec "$service" createdb -U postgres stackloom_test; fi
done
if [ "${1:-}" = --docker ]; then exit 0; fi
. "$dir/env"
"$MERIDIAN_BIN" check
"$MERIDIAN_BIN" migrate
"$MERIDIAN_BIN" init-local
echo "Local environment prepared. Source .lab/env at the repository root."
