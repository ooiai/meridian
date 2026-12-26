#!/bin/sh
# Run from the repo root after building both local images. Never use shared data.
set -eu
umask 077
dir=$(mktemp -d)
export project_id="meridian-test-$(openssl rand -hex 6)"
export MERIDIAN_DATA_NETWORK="$project_id-data" MERIDIAN_CONFIG_DIR="$dir"
export MERIDIAN_SERVER_IMAGE=meridian-server:local MERIDIAN_UI_IMAGE=meridian-ui:local
export MERIDIAN_OPERATIONS_FILE="$dir/operations.json"
export MERIDIAN_UID="$(id -u)" MERIDIAN_GID="$(id -g)"
export docker_bin="$(command -v docker)" test_path="$PATH"
cleanup() {
    docker compose -p "$project_id" -f deploy/compose.production.yml down -v >/dev/null 2>&1 || true
    docker rm -fv "$project_id-pg" "$project_id-redis" >/dev/null 2>&1 || true
    docker network rm "$MERIDIAN_DATA_NETWORK" >/dev/null 2>&1 || true
    rm -rf "$dir"
}
export MERIDIAN_CONFIG_FILE="$dir/config.yml" MERIDIAN_MASTER_FILE="$dir/master.key"
trap cleanup EXIT
# Restrict every deployment command to this test's unique Compose project.
cat >"$dir/docker" <<'SH'
#!/bin/sh
set -eu
test "$1 $2 $3" = "compose -p meridian-production"
shift 3
export PATH="$test_path"
exec "$docker_bin" compose -p "$project_id" "$@"
SH
chmod 700 "$dir/docker"
# Do not fall back to the host Docker executable if the wrapper cannot run.
for tool in stat curl openssl; do ln -s "$(command -v "$tool")" "$dir/$tool"; done
ln -s "$(python3 -c 'import sys; print(sys.executable)')" "$dir/python3"
deploy() { PATH="$dir" /bin/sh deploy/docker.sh production up; }
container() {
    docker ps -q --no-trunc --filter "label=com.docker.compose.project=$project_id" --filter "label=com.docker.compose.service=$1"
}
ports=$(python3 - <<'PY'
import socket
sockets = [socket.socket() for _ in range(3)]
for sock in sockets:
    sock.bind(("127.0.0.1", 0))
    print(sock.getsockname()[1])
PY
)
set -- $ports
export MERIDIAN_MACHINE_PORT=$1 MERIDIAN_CONSOLE_PORT=$2
docker network create "$MERIDIAN_DATA_NETWORK" >/dev/null
POSTGRES_PASSWORD=$(openssl rand -hex 24)
export POSTGRES_PASSWORD
docker run -d --name "$project_id-pg" --network "$MERIDIAN_DATA_NETWORK" --network-alias pg -e POSTGRES_PASSWORD -e POSTGRES_DB=meridian postgres:16 >/dev/null
docker run -d --name "$project_id-redis" --network "$MERIDIAN_DATA_NETWORK" --network-alias cache redis:7-alpine >/dev/null
openssl rand -hex 32 >"$MERIDIAN_MASTER_FILE"
echo '{}' >"$MERIDIAN_OPERATIONS_FILE"
python3 - <<'PY'
import os
from pathlib import Path
text = Path("backend/config.production.example.yml").read_text()
text = text.replace("meridian@db.example.invalid", "postgres:" + os.environ["POSTGRES_PASSWORD"] + "@pg")
Path(os.environ["MERIDIAN_CONFIG_FILE"]).write_text(text.replace("cache.example.invalid", "cache"))
PY
unset POSTGRES_PASSWORD
for i in $(seq 1 30); do
    docker exec "$project_id-pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null && break
    sleep 1
done
deploy
api=$(container server)
ui=$(container console)
test -n "$api" && test -n "$ui" || exit 1
deploy
test "$(container server)" = "$api"
test "$(container console)" = "$ui"
echo "PASS unchanged deployment"
export MERIDIAN_CONSOLE_PORT=$3
deploy
test "$(container server)" = "$api"
test "$(container console)" != "$ui"
ui=$(container console)
echo "PASS console-only deployment"
sed 's/level: info/level: warn/' "$dir/config.yml" >"$dir/new.yml"
mv "$dir/new.yml" "$dir/config.yml"
deploy
test "$(container server)" != "$api"
test "$(container console)" = "$ui"
api=$(container server)
echo "PASS atomic YAML replacement"
echo '{ }' >"$MERIDIAN_OPERATIONS_FILE"
deploy
test "$(container server)" != "$api"
test "$(container console)" = "$ui"
echo "PASS in-place operations file edit"
for id in "$(container server)" "$ui"; do
    docker stop -t 9 "$id" >/dev/null
    test "$(docker inspect -f '{{.State.ExitCode}}' "$id")" = 0
done
echo "PASS SIGTERM exits cleanly"
