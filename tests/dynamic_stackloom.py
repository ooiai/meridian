"""Two SDK replicas. Set MERIDIAN_PROBE_PORTS to test 0.1.6+ readiness. Set MERIDIAN_LEGACY_DEV2=1 for a 0.1.0 second replica."""

import os
import time
from integration import admin, request, requests, session

assert os.environ["MERIDIAN_DEPLOYMENT"] == "local-test"
assert os.environ["MERIDIAN_ADMIN_BIND"] == "127.0.0.1:36621"
scope = dict(cluster_id=os.environ["MERIDIAN_E2E_CLUSTER"], managed=True)
s = session("developer")


def current():
    return admin(s, "current", scope)


def publish(previous, **payload):
    body = dict(
        **scope,
        expected_release_id=previous["current"],
        request_id=request(),
        reason="Isolated dynamic field test",
        **payload,
    )
    check = admin(s, "preview", body)
    assert check["mode"] != "coordinated"
    result = admin(s, "publish", dict(body, preview_token=check["preview_token"]))
    assert result["event"] == "activated"
    return current()


def wait_for(expected):
    for _ in range(100):
        items = admin(s, "instances", scope)["items"]
        state = {item["instance"]: (item["status"], item["applied"]) for item in items}
        if state == expected:
            for index, port in enumerate(os.getenv("MERIDIAN_PROBE_PORTS", "").split(), 1):
                base = f"http://127.0.0.1:{int(port)}/ready"
                assert requests.get(base, timeout=2).status_code == 200
                active = expected[f"dev-{index}"][0] == "active"
                probe = requests.get(base + "/config-watch", timeout=2)
                assert probe.status_code == (200 if active else 503)
            print("PASS", state, flush=True)
            return
        time.sleep(0.25)
    raise AssertionError((state, expected))


def both(status, applied):
    wait_for({name: (status, applied) for name in ("dev-1", "dev-2")})


first = current()
both("active", first["version"])
rules = first["rules"]
rules["messaging"]["fields"]["extra"] = dict(kind="integer", editable=True, mode="hot")
changed = publish(
    first,
    base_contract=first["contract"],
    structure=dict(rules=rules),
    strategy="merge",
    document={"messaging": {"extra": 42}},
)
both("active", changed["version"])
# The new type is valid for Meridian but violates the consumer's local mail settings.
rules["messaging"]["fields"]["subject_prefix"] = dict(
    kind="integer", editable=True, mode="hot"
)
bad = publish(
    changed,
    base_contract=changed["contract"],
    structure=dict(rules=rules),
    strategy="merge",
    document={"messaging": {"subject_prefix": 42}},
)
wait_for(
    {
        "dev-1": ("validation_failed", changed["version"]),
        "dev-2": (
            "incompatible" if os.getenv("MERIDIAN_LEGACY_DEV2") == "1" else "validation_failed",
            changed["version"],
        ),
    }
)
restored = publish(bad, rollback_of=changed["current"])
both("active", restored["version"])
count = restored["values"]["apalis"]["concurrency"]
restarting = publish(
    restored, changes={"apalis": {"concurrency": 1 if count != 1 else 2}}
)
both("pending_restart", restored["version"])
final = publish(restarting, rollback_of=first["current"])
both("active", final["version"])
assert final["values"] == first["values"] and final["contract"] == first["contract"]
