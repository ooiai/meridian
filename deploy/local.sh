#!/bin/sh
# Local only. Run at the root of a clean Meridian checkout.
set -eu
umask 077
test -x target/debug/meridian || { echo "Run cargo build --locked first" >&2; exit 1; }
docker info >/dev/null
for service in meridian-local-pg meridian-local-redis; do
    if docker container inspect "$service" >/dev/null 2>&1; then echo "Existing container $service" >&2; exit 1; fi
done
if docker volume inspect meridian-local-data >/dev/null 2>&1; then echo "Existing meridian-local-data volume. Restore its matching .lab files." >&2; exit 1; fi
dir="$PWD/.lab"
mkdir -p "$dir"
test ! -e "$dir/env" || { echo "Existing .lab directory. Reuse . .lab/env" >&2; exit 1; }
for name in key password db; do
    test ! -e "$dir/$name" || exit 1
    openssl rand -hex 32 >"$dir/$name"
done
printf 'POSTGRES_PASSWORD=%s\n' "$(cat "$dir/db")" >"$dir/postgres.env"
printf 'postgres://postgres:%s@127.0.0.1:35471/meridian\n' "$(cat "$dir/db")" >"$dir/url"
echo 'redis://127.0.0.1:35472/0' >"$dir/redis"
cat >"$dir/env" <<'ENV'
export MERIDIAN_DEPLOYMENT=local-test
export MERIDIAN_DATABASE_FILE="$PWD/.lab/url" MERIDIAN_REDIS_FILE="$PWD/.lab/redis"
export MERIDIAN_PASSWORD_FILE="$PWD/.lab/password" MERIDIAN_KEY_FILE="$PWD/.lab/key"
export MERIDIAN_BIN="$PWD/target/debug/meridian"
export MERIDIAN_ORIGIN=http://meridian.localhost:8608 MERIDIAN_ADMIN_BIND=127.0.0.1:6621 MERIDIAN_MACHINE_BIND=127.0.0.1:6622
export MERIDIAN_TEST_POSTGRES=meridian-local-pg
ENV
. "$dir/env"
docker run -d --name meridian-local-pg --env-file "$dir/postgres.env" -e POSTGRES_DB=meridian -v meridian-local-data:/var/lib/postgresql/data -p 127.0.0.1:35471:5432 postgres:16
docker run -d --name meridian-local-redis -p 127.0.0.1:35472:6379 redis:7-alpine
for i in $(seq 1 45); do
    if docker exec meridian-local-pg pg_isready -h 127.0.0.1 -U postgres -d meridian >/dev/null; then break; fi
    sleep 1
done
docker exec meridian-local-pg pg_isready -h 127.0.0.1 -U postgres -d meridian
docker exec meridian-local-pg createdb -U postgres stackloom_test
"$MERIDIAN_BIN" migrate
"$MERIDIAN_BIN" init-admin developer
echo "Local environment prepared. Source .lab/env at the repository root. Login as developer with the local password file."
