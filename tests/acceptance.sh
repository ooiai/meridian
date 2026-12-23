#!/bin/sh
# Run only inside an isolated local-test deployment. Existing production settings are not used.
set -eu
umask 077
test "$MERIDIAN_DEPLOYMENT" = local-test
test "$MERIDIAN_MACHINE_BIND" = 127.0.0.1:36622
test "$MERIDIAN_ADMIN_BIND" = 127.0.0.1:36621
test "$MERIDIAN_ORIGIN" = http://meridian.localhost:18608
test -n "$MERIDIAN_TEST_POSTGRES"
test -x "$MONOLITH"
test -x "$MERIDIAN_BIN"
# The failure and recovery tests deliberately override individual legacy inputs.
# Derive ephemeral copies from the isolated YAML so these overrides remain effective.
inputs=$(mktemp -d)
export MERIDIAN_DATABASE_FILE="$inputs/database" MERIDIAN_REDIS_FILE="$inputs/redis"
ulimit -n 8192
pids=""
finish() {
    rm -f "$inputs/database" "$inputs/redis"
    rmdir "$inputs"
    for pid in $pids; do kill "$pid" 2>/dev/null || true; done
}
trap finish EXIT
/usr/bin/python3 - <<'PYTHON'
import os
from pathlib import Path
from urllib.parse import urlsplit
import yaml

cfg = yaml.safe_load(Path(os.environ["MERIDIAN_CONFIG_FILE"]).read_text())
assert cfg["server"]["deployment"] == "local-test"
for key, port in [("database", 35471), ("redis", 35472)]:
    value = cfg[key]["url"]
    url = urlsplit(value)
    assert url.hostname == "127.0.0.1" and url.port == port
    Path(os.environ["MERIDIAN_" + key.upper() + "_FILE"]).write_text(value)
PYTHON
unset MERIDIAN_CONFIG_FILE
"$MERIDIAN_BIN" migrate
"$MERIDIAN_BIN" serve >.lab/service.log 2>&1 &
pids=$!
sleep 1
curl -fsS http://127.0.0.1:36621/ready
/usr/bin/python3 tests/integration.py
/usr/bin/python3 tests/editor.py
/usr/bin/python3 tests/compatibility.py
/usr/bin/python3 tests/governance.py
/usr/bin/python3 tests/rotation.py
/usr/bin/python3 tests/enrollment.py
export MERIDIAN_E2E_OPS_PROJECT="ops-$(openssl rand -hex 6)"
/usr/bin/python3 tests/operations.py
docker exec -i "${MERIDIAN_TEST_POSTGRES:?test container required}" psql -X -U postgres -d meridian -v ON_ERROR_STOP=1 < tests/invariants.sql
if [ ! -e .lab/fixture.json ]; then /usr/bin/python3 tests/fixture.py; fi
if [ ! -e .lab/ca.key ]; then sh tests/tls.sh >.lab/tls.log 2>&1; fi
if [ ! -e .lab/slots/dev-1.json ]; then
    /usr/bin/python3 deploy/bind.py .lab/fixture.json .lab/slots --count 2 --project browser-test --login developer --port 36618 --endpoint http://127.0.0.1:36622
fi
for i in 1 2; do
    STACKLOOM_CONFIG_SOURCE=meridian STACKLOOM_CLIENT_BOOTSTRAP="$PWD/.lab/slots/dev-$i.json" "$MONOLITH" >".lab/replica-$i.log" 2>&1 &
    pids="$! $pids"
done
export MERIDIAN_E2E_PASSWORD_FILE="$(realpath "$MERIDIAN_PASSWORD_FILE")" MERIDIAN_E2E_ORIGIN="$MERIDIAN_ORIGIN"
MERIDIAN_E2E_CLUSTER=$(python3 -c 'import json;print(json.load(open(".lab/slots/dev-1.json"))["client"]["scope"]["cluster"])')
export MERIDIAN_E2E_CLUSTER
(cd frontend/apps/console && PORT=18608 MERIDIAN_ADMIN=http://127.0.0.1:36621 exec node scripts/serve.mjs) >.lab/console.log 2>&1 &
pids="$! $pids"
sleep 2
curl -fsS http://127.0.0.1:36618/ready
(cd frontend/apps/console && node_modules/.bin/playwright test --reporter=list)
/usr/bin/python3 tests/mail.py
/usr/bin/python3 tests/scale.py
/usr/bin/python3 tests/recovery.py
/usr/bin/python3 tests/faults.py
node tests/capacity.mjs
