"""Restore a copy in a new, disposable database on the test container."""

from pathlib import Path
import json
import subprocess
import os
import secrets
import time
from integration import binary, request, cli

assert os.environ["MERIDIAN_DEPLOYMENT"].startswith("local-test")
os.umask(0o077)
lab = Path(".lab")
pg = [
    "docker",
    "exec",
    "-i",
    os.environ.get("MERIDIAN_TEST_POSTGRES", "meridian-local-pg"),
]


def db(*args, **kw):
    return subprocess.run(pg + list(args), check=True, **kw)


name = "restore_" + request()[:10]
cluster = json.loads((lab / "slots/dev-1.json").read_text())["client"]["scope"][
    "cluster"
]
payload = dict(cluster_id=cluster)
before = cli("current", payload)
original = Path(os.environ["MERIDIAN_DATABASE_FILE"]).read_text().strip()
assert original.endswith("/meridian")
url = lab / (name + ".url")
url.write_text(original[:-8] + name)


def read(**kw):
    return subprocess.run(
        [binary, "current", "developer"],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        env={**os.environ, "MERIDIAN_DATABASE_FILE": str(url), **kw},
    )


start = time.monotonic()
db("createdb", "-U", "postgres", name)
with (lab / "db.dump").open("wb") as f:
    db("pg_dump", "-U", "postgres", "-Fc", "meridian", stdout=f)
with (lab / "db.dump").open("rb") as f:
    db("pg_restore", "--exit-on-error", "-U", "postgres", "-d", name, stdin=f)
assert json.loads(read().stdout) == before
bad = lab / "wrong.key"
bad.write_text(secrets.token_hex(32))
assert read(MERIDIAN_KEY_FILE=str(bad)).returncode != 0
psql = ["psql", "-qAtX", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", name]
with open("deploy/recover.sql", "rb") as f:
    db(*psql, stdin=f)
assert (
    db(
        *psql,
        "-c",
        "select (select count(*) from client_credentials where revoked_at is null)+(select count(*) from projects where enabled)+(select count(*) from operator_sessions where revoked_at is null)+(select count(*) from project_grants where revoked_at is null)",
        stdout=subprocess.PIPE,
    ).stdout.strip()
    == b"0"
)
assert read().returncode != 0
print(
    "PASS isolated backup, read-back, wrong-key refusal, freeze, revoke all",
    round(time.monotonic() - start, 2),
    "s",
)
