"""Initialize a non-production sample and issue a profile for the independent SDK example."""

import os
import json
import subprocess
import uuid
from pathlib import Path

os.umask(0o077)
if os.environ["MERIDIAN_DEPLOYMENT"] != "local-test":
    raise SystemExit("local-test only")


def call(action, v):
    return json.loads(
        subprocess.check_output(
            [os.environ["MERIDIAN_BIN"], action, "developer"],
            input=json.dumps(v).encode(),
        )
    )


lab = Path(".lab").resolve()
sample = json.loads(Path("examples/project.json").read_text())
scope = call("provision", sample)["scope"]
cid = scope["cluster"]
v = dict(
    cluster_id=cid,
    expected_release_id=None,
    request_id=uuid.uuid4().hex,
    reason="Sample",
    sets={"runtime": {"parallelism": 2, "label": "Hello"}},
)
v["preview_token"] = call("preview", v)["preview_token"]
pending = call("publish", v)
call(
    "activate",
    dict(
        cluster_id=cid,
        pending_id=pending["release_id"],
        request_id=uuid.uuid4().hex,
        expected_release_id=None,
        drained=True,
    ),
)
cred = call("credential", dict(op="issue", cluster_id=cid, instance="example"))
key = lab / "worker.secret"
with key.open("x") as f:
    f.write(cred.pop("credential"))
cred.pop("production")
cred.pop("public_id")
cred.update(
    credential_file=str(key),
    endpoint="http://" + os.environ["MERIDIAN_MACHINE_BIND"],
    supported=[cred.pop("contract")],
)
with (lab / "worker.json").open("x") as f:
    json.dump(cred, f)
print("Sample cluster", cid)
