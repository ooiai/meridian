"""Revoke one inactive slot after the orchestrator has drained and stopped it."""

import argparse
import json
import os
import subprocess
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument("profile", type=Path)
p.add_argument("--login", required=True)
p.add_argument("--stopped", action="store_true", required=True)
args = p.parse_args()
client = json.loads(args.profile.read_text())["client"]
assert client["deployment"] == os.environ["MERIDIAN_DEPLOYMENT"]
sidecar = args.profile.with_suffix(".id")
if not sidecar.exists() and Path(client["credential_file"]).parent.name == "keys":
    sidecar = args.profile.parent / args.profile.stem / sidecar.name
data = dict(
    op="revoke",
    cluster_id=client["scope"]["cluster"],
    instance=client["instance"],
    public_id=sidecar.read_text().strip(),
)
subprocess.run(
    [os.environ.get("MERIDIAN_BIN", "meridian"), "credential", args.login],
    input=json.dumps(data).encode(),
    stdout=subprocess.DEVNULL,
    check=True,
)
print("Retired", client["instance"])
