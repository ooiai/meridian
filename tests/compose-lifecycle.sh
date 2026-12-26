#!/bin/sh
# Disposable Linux end-to-end suite. Never use an existing host or database.
set -eu
umask 077
unset MODE MERIDIAN_DOCKER_DIR MERIDIAN_DATA_NETWORK MERIDIAN_OPERATIONS_FILE
dir=$(mktemp -d /tmp/meridian-compose.XXXXXXXX)
suffix=$(openssl rand -hex 6)
stack=meridian-test-$suffix
export MERIDIAN_SANDBOX_DIR="$dir/$stack" MERIDIAN_COMPOSE_FIXTURE="mdnphase1$suffix"
export MERIDIAN_MACHINE_PORT=16622 MERIDIAN_ADMIN_PORT=16621 MERIDIAN_CONSOLE_PORT=18608
export MERIDIAN_DEPLOYMENT=local-test MERIDIAN_E2E_ORIGIN=http://meridian.localhost:18608
export MERIDIAN_ORIGIN="$MERIDIAN_E2E_ORIGIN" MERIDIAN_ADMIN_BIND=127.0.0.1:16621 MERIDIAN_MACHINE_BIND=127.0.0.1:16622
export MERIDIAN_COMPOSE_DIR="$dir/sample" MERIDIAN_PASSWORD_FILE="$MERIDIAN_SANDBOX_DIR/password"
export MERIDIAN_E2E_PASSWORD_FILE="$MERIDIAN_PASSWORD_FILE"
export MERIDIAN_CONFIG_FILE="$MERIDIAN_SANDBOX_DIR/config.yml" MERIDIAN_MASTER_FILE="$MERIDIAN_SANDBOX_DIR/key"
mkdir "$MERIDIAN_COMPOSE_DIR" "$MERIDIAN_SANDBOX_DIR"
sample() {
    docker compose -p "$MERIDIAN_COMPOSE_FIXTURE" -f "$MERIDIAN_COMPOSE_DIR/compose.yml" "$@"
}
cleanup() {
    if [ -n "${agent:-}" ]; then kill "$agent" 2>/dev/null || true; wait "$agent" || true; fi
    for suffix in new imported failed; do
        if [ -f "$dir/$suffix/compose.yml" ]; then
            docker compose -p "$MERIDIAN_COMPOSE_FIXTURE-$suffix" -f "$dir/$suffix/compose.yml" down -v >/dev/null 2>&1 || true
        fi
    done
    sample down -v >/dev/null 2>&1 || true
    if [ "$(docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}' "${MERIDIAN_COMPOSE_FIXTURE}_scratch" 2>/dev/null)" = "$MERIDIAN_COMPOSE_FIXTURE" ]; then
        docker volume rm "${MERIDIAN_COMPOSE_FIXTURE}_scratch" >/dev/null || true
    fi
    docker compose -p "$stack" -f deploy/compose.production.yml down -v >/dev/null 2>&1 || true
    docker rm -fv "$stack-pg" "$stack-redis" >/dev/null 2>&1 || true
    docker network rm "$stack-data" >/dev/null 2>&1 || true
    docker image rm "$stack-server:local" "$stack-ui:local" >/dev/null 2>&1 || true
    rm -rf "$dir"
}
trap cleanup EXIT
mkdir "$MERIDIAN_COMPOSE_DIR/data" "$dir/outside" "$dir/outside/next"
ln -s "$dir/outside/next" "$dir/outside/link"
printf "old" >"$MERIDIAN_COMPOSE_DIR/data/check"
printf "new" >"$dir/outside/next/check"
cat >"$MERIDIAN_COMPOSE_DIR/compose.yml" <<'YAML'
services:
  cache:
    image: redis:7-alpine
    environment:
      MODE: ${MODE}
      LOCAL_TOKEN: ${LOCAL_TOKEN}
    volumes:
      - ./data:/fixtures:ro
      - ./data:/remove-me:ro
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 1s
      timeout: 1s
      retries: 3
  unchanged:
    image: redis:7-alpine
YAML
printf 'MODE=base\nLOCAL_TOKEN=%s\nREMOVE_TOKEN=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" >"$MERIDIAN_COMPOSE_DIR/.env"
for file in key password agent second; do openssl rand -hex 32 >"$MERIDIAN_SANDBOX_DIR/$file"; done
cargo build --locked -p meridian
docker network create "$stack-data" >/dev/null
export POSTGRES_PASSWORD=$(openssl rand -hex 24)
docker run -d --name "$stack-pg" --network "$stack-data" --network-alias db -e POSTGRES_DB=meridian -e POSTGRES_PASSWORD postgres:16 >/dev/null
docker run -d --name "$stack-redis" --network "$stack-data" --network-alias cache redis:7-alpine >/dev/null
python3 - <<'PY'
import os
from pathlib import Path
cfg = Path("backend/config.example.yml").read_text().replace("localhost:8608","localhost:18608")
cfg = cfg.replace("postgres@127.0.0.1:35471","postgres:"+os.environ["POSTGRES_PASSWORD"]+"@db:5432")
Path(os.environ["MERIDIAN_CONFIG_FILE"]).write_text(cfg.replace("127.0.0.1:35472","cache:6379"))
PY
unset POSTGRES_PASSWORD
sample up -d --wait
make docker
python3 tests/internal_tls.py
cli() {
    docker run --rm --user "$(id -u):$(id -g)" --network "$stack-data" -e MERIDIAN_COMPOSE=1 -e MERIDIAN_LOCAL_DOCKER=1 \
        -e MERIDIAN_CONFIG_FILE=/etc/meridian/config.yml -v "$MERIDIAN_CONFIG_FILE:/etc/meridian/config.yml:ro" \
        -v "$MERIDIAN_SANDBOX_DIR:/etc/.lab:ro" "$stack-server:local" "$@"
}
cli migrate
{
    echo "BEGIN; ALTER TABLE compose_agents DROP COLUMN scan_requested; ALTER TABLE compose_jobs DROP COLUMN project_key, DROP COLUMN released_at;"
    cat backend/migrations/meridian/20261228000100_compose_discovery.sql
    echo "ALTER TABLE compose_agents DROP COLUMN directory_request, DROP COLUMN directory_reply;"
    cat backend/migrations/meridian/20261229000100_compose_directories.sql
    echo "ALTER TABLE docker_hosts DROP COLUMN join_digest, DROP COLUMN join_until, DROP CONSTRAINT docker_endpoint_pair, ALTER COLUMN address SET NOT NULL, ALTER COLUMN profile SET NOT NULL; ALTER TABLE compose_jobs DROP COLUMN service_changes;"
    cat backend/migrations/meridian/20261230000100_agent_enrollment.sql
    echo "ALTER TABLE docker_hosts DROP COLUMN ssh_ip, DROP COLUMN ssh_port, DROP COLUMN ssh_username, DROP COLUMN ssh_credential, DROP COLUMN ssh_pin, DROP COLUMN ssh_revision, DROP COLUMN ssh_checked_at, DROP COLUMN ssh_task, DROP COLUMN ssh_stage, DROP COLUMN ssh_managed;"
    echo "ALTER TABLE compose_agents DROP COLUMN agent_version; DROP TABLE agent_endpoints, ssh_credentials;"
    cat backend/migrations/meridian/20261231000100_ssh.sql
    echo "ROLLBACK;"
} | docker exec -i "$stack-pg" psql -U postgres -d meridian -v ON_ERROR_STOP=1
cli add-user observer
set -- $(PYTHONPATH=tests python3 - <<'PY'
from integration import admin, session
user=session("developer")
for name,port in [("Fixture",2376),("Second",2377)]:
    item = dict(name=name,address=f"127.0.0.1:{port}",profile="default")
    print(admin(user,"dockerhost",dict(deployment="local-test",op="create",item=item))["id"])
PY
)
cli bind-agent "$1" /etc/.lab/agent
cli bind-agent "$2" /etc/.lab/second
sample stop unchanged
MERIDIAN_CONFIG_FILE="$dir/no-server-config" target/debug/meridian agent "http://$MERIDIAN_MACHINE_BIND" "$MERIDIAN_SANDBOX_DIR/agent" &
agent=$!
# Same project name on a second host. Its agent must see only its own jobs.
PYTHONPATH=tests python3 - <<'PY'
from integration import admin, session
from pathlib import Path
import os, requests
base="http://"+os.environ["MERIDIAN_MACHINE_BIND"]+"/internal/v1/compose/"
token=Path(os.environ["MERIDIAN_SANDBOX_DIR"],"second").read_text().strip()
assert requests.post(base+"next", json={}, timeout=10).status_code==401
headers={"Authorization":"Bearer "+token}
name=os.environ["MERIDIAN_COMPOSE_FIXTURE"]
assert requests.post(base+"next", json={"projects":[name]}, headers=headers, timeout=10).ok
user=session("developer")
ctx=dict(deployment="local-test")
a,b=admin(user,"compose",ctx)["hosts"]
assert name in a["projects"] and b["projects"] == [name]
key=a["projects"][name]["key"]
assert a["projects"][name]["running"] == 1
probe=dict(ctx,host=a["id"],revision=a["revision"],op="browse",request=dict(path="/tmp"))
admin(session("observer"),"composeaction",probe,403)
admin(user,"composeaction",dict(probe,host=b["id"],revision=b["revision"]),409)
admin(user,"composeaction",dict(probe,op="launch",project=name),409)
admin(user,"composeaction",dict(probe,op="launch",project="openresty"),403)
admin(user,"composeaction",dict(probe,op="inspect",project=name+"-test",request=dict(path="/etc")),422)
admin(user,"compose",dict(ctx,host=a["id"],revision=a["revision"],scan=True))
admin(user,"compose",dict(ctx,host=a["id"],revision=a["revision"],project=name,key="wrong"),409)
admin(user,"compose",dict(ctx,host=a["id"],revision=a["revision"],project="meridian-local"),403)
job=admin(user,"composeaction",dict(ctx,op="import",host=a["id"],revision=a["revision"],project=name,key=key,base=None))
assert requests.post(base+"finish",json=job,headers=headers,timeout=10).status_code==409
other=dict(ctx,host=b["id"],revision=b["revision"],project=name)
assert admin(user,"compose",other)["document"] is None
admin(user,"composeaction",dict(other,op="preview",base=None,target=job["id"]),409)
assert admin(user,"compose",dict(ctx,host=a["id"],revision=a["revision"],project=name,key=key))["base"] == job["id"]
PY
test "$(docker inspect --format '{{.State.Status}}' "$MERIDIAN_COMPOSE_FIXTURE-unchanged-1")" = exited
sample start unchanged
python3 tests/agent_onboarding.py
if [ "${MERIDIAN_SSH_TEST:-0}" = 1 ]; then
    /usr/bin/python3 tests/ssh_onboarding.py
    if [ "${MERIDIAN_SSH_ONLY:-0}" = 1 ]; then exit 0; fi
fi
mkdir "$dir/new" "$dir/imported"
cat >"$dir/imported/compose.yml" <<'YAML'
services:
  cache:
    image: redis:7-alpine
    environment:
      MODE: ${MODE}
YAML
printf 'MODE=imported\nLOCAL_TOKEN=%s\n' "$(openssl rand -hex 32)" >"$dir/imported/.env"
(cd frontend/apps/console && node_modules/.bin/playwright test tests/compose.spec.ts --output="$dir/results" --reporter=list)
