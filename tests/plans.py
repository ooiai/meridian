"""Isolated lab only, with dev-1 and dev-2 watching the same cluster."""

import os
import time
from integration import admin, session, request

assert os.environ["MERIDIAN_DEPLOYMENT"] == "local-test"
assert os.environ["MERIDIAN_ADMIN_BIND"] == "127.0.0.1:36621"
s = session("developer")
target = dict(cluster_id=os.environ["MERIDIAN_E2E_CLUSTER"])
scope = next(
    t["scope"]
    for t in admin(s, "directory", {})["clusters"]
    if t["scope"]["cluster"] == target["cluster_id"]
)
ctx = dict(scope=scope, deployment="local-test")


def current():
    return admin(s, "current", target)


def wait(a, b):
    for _ in range(100):
        page = admin(s, "instances", dict(target, paged=True))
        if {
            r["instance"]: r["applied"]
            for r in page["items"]
            if r["status"] == "active" and not r.get("alert")
        } == {"dev-1": str(a), "dev-2": str(b)}:
            assert page["stats"]["alerts"] == 0
            return
        time.sleep(0.4)
    raise AssertionError("replicas did not converge")


def submit(strategy, expected=200, context=ctx):
    change = dict(
        target,
        managed=True,
        request_id=request(),
        expected_release_id=current()["current"],
        reason="pilot verification",
        changes={"messaging": {"subject_prefix": "Check-" + request()[:6]}},
        delivery=dict(context, strategy=strategy),
    )
    preview = admin(s, "preview", change, expected)
    if expected != 200:
        return
    change["preview_token"] = preview["preview_token"]
    published = admin(s, "publish", change)
    assert published == admin(s, "publish", change) and published["event"] == "prepared"
    return published["release_id"]


def decision(op, state, expected=200, actor=s):
    p = current()
    return admin(
        actor,
        op,
        dict(
            target,
            **ctx,
            pending_id=p["pending"],
            expected_release_id=p["current"],
            request_id=request(),
            plan_state=state,
            comment="checked",
        ),
        expected,
    )


start = int(current()["version"])
wait(start, start)
pilot = dict(kind="canary", instances=["dev-1"])
submit(dict(pilot, instances=["dev-1", "dev-2"]), 422)
submit(pilot, 403, dict(ctx, scope=dict(scope, project="0")))
submit(dict(kind="schedule", at=int(time.time()) - 1), 422)
submit(pilot)
p = current()
v = int(p["proposed"]["version"])
wait(v, start)
assert p["plan"]["state"] == "canary" and int(p["version"]) == start
assert decision("cancel", "canary")["restored"] == current()["current"]
wait(v + 1, v + 1)
print(
    "PASS targeted SDK delivery and rollback without a version regression", flush=True
)


def review(enabled):
    info = admin(s, "directory", {})
    p = next(x for x in info["projects"] if x["id"] == scope["project"])
    admin(
        s,
        "resource",
        dict(
            **ctx,
            project_id=p["id"],
            expected_epoch=p["epoch"],
            kind="cluster",
            id=scope["cluster"],
            op="review",
            required=enabled,
        ),
    )


review(True)
other = session("observer")
info = admin(s, "directory", {})
pr = next(x for x in info["projects"] if x["id"] == scope["project"])
grant = dict(
    op="grant",
    project=pr["name"],
    project_id=pr["id"],
    login="observer",
    hours=1,
    **target,
)
admin(s, "provision", dict(grant, capabilities=["read", "activate"]))
submit(pilot)
assert current()["plan"]["state"] == "review"
decision("activate", "review", 422)
decision("activate", "review", actor=other)
decision("activate", "review", 409, actor=other)
wait(v + 2, v + 1)
decision("activate", "canary", actor=other)
wait(v + 2, v + 2)
print("PASS approval gate, stale decision denial and full promotion", flush=True)
submit(dict(kind="schedule", at=int(time.time()) + 6))
decision("activate", "review", actor=other)
admin(s, "provision", dict(grant, capabilities=[]))
time.sleep(9)
assert current()["plan"]["state"] == "failed" and int(current()["version"]) == v + 2
decision("cancel", "failed")
review(False)
scheduled = submit(dict(kind="schedule", at=int(time.time()) + 6))
assert current()["current"] != scheduled
wait(v + 4, v + 4)
assert current()["current"] == scheduled and not current()["pending"]
assert (
    len(
        [
            r
            for r in admin(s, "history", target)["items"]
            if r["id"] == scheduled and r["event"] == "activated"
        ]
    )
    == 1
)
print(
    "PASS revoked reviewer blocked on dispatch, scheduled publication on both replicas",
    flush=True,
)
