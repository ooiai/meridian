"""Run from the isolated lab with two freshly bound 24-hour dev slots."""

import json
import os
import time
from pathlib import Path
from integration import admin, session

assert os.environ["MERIDIAN_DEPLOYMENT"] == "local-test"
assert os.environ["MERIDIAN_ADMIN_BIND"] == "127.0.0.1:36621"
slots = Path(".lab/slots")
scope = json.loads((slots / "dev-1.json").read_text())["client"]["scope"]
assert scope["cluster"] == os.environ["MERIDIAN_E2E_CLUSTER"]
target = dict(cluster_id=scope["cluster"])
s = session("developer")


def installed():
    return {(slots / f"dev-{n}.id").read_text().strip() for n in (1, 2)}


old = installed()
initial = admin(s, "clients", target)
assert not initial["renewal"]["enabled"] and initial["renewal"]["revision"] == "1"
assert len(old) == 2 and old == {k["key"] for k in initial["items"]}
policy = dict(deployment="local-test", scope=scope, lead=25, hours=96)
admin(s, "renewal", dict(policy, enabled=True, revision="1"))
try:
    for _ in range(60):
        live = admin(s, "clients", target)["items"]
        if len(live) == 4 and all(not k["pending"] for k in live):
            break
        time.sleep(1)
    else:
        raise AssertionError("renewal timed out")
    assert old == {k["key"] for k in live if k["revoked"]}
    assert installed() == {k["key"] for k in live if not k["revoked"]}
    events = admin(s, "audit", target)["items"]
    assert sum(e["action"] == "auto-renew" for e in events) == 2
finally:
    admin(s, "renewal", dict(policy, enabled=False, revision="2"))
print("PASS both SDK replicas installed renewed credentials and retired the old pair")
