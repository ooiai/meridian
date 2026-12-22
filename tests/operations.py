"""Run only on disposable local-test. No shared credentials or configuration."""

import os
import time
from integration import admin, bootstrap, cli, machine, request, requests, session

assert os.environ["MERIDIAN_DEPLOYMENT"] == "local-test"
s, other = session("developer"), session("observer")
name = os.environ.get("MERIDIAN_E2E_OPS_PROJECT", "ops-" + request()[:8])
a = bootstrap(s, name)
b = bootstrap(s, "ops-" + request()[:8])
cluster = dict(cluster_id=a["cluster"])
second = cli(
    "provision",
    dict(
        op="create",
        project=name,
        login="developer",
        application="sample",
        environment="dev",
        cluster="second",
        production=False,
        template_cluster=a["cluster"],
        project_id=a["project"],
    ),
)["scope"]


def epoch():
    projects = admin(s, "directory", {})["projects"]
    return next(p["epoch"] for p in projects if p["name"] == name)


batch = dict(
    op="batch-grant",
    mode="replace",
    project_id=a["project"],
    project=name,
    deployment="local-test",
    expected_epoch=epoch(),
    scopes=[a, second],
    logins=["developer", "observer"],
    capabilities=["read", "publish", "issue", "audit", "import"],
    hours=4,
)
admin(other, "provision", batch, 403)
for bad in (
    dict(scopes=[a, b]),
    dict(scopes=[a, a]),
    dict(logins=["observer", "observer"]),
    dict(scopes=[dict(a, environment=b["environment"])]),
    dict(capabilities=[]),
    dict(capabilities=["publish"]),
    dict(capabilities=["read", "rollback"]),
    dict(hours=721),
    dict(logins=["observer", "nonexistent"]),
):
    admin(s, "provision", dict(batch, **bad), 422)
admin(s, "provision", dict(batch, deployment="other"), 403)
assert epoch() == batch["expected_epoch"]
admin(other, "current", cluster, 403)
assert admin(s, "provision", batch) == dict(members=2, clusters=2)
admin(s, "provision", batch, 409)
admin(other, "schema", dict(cluster_id=second["cluster"]))
admin(other, "schema", dict(cluster_id=b["cluster"]), 403)
print(
    "PASS batch atomic replace, cross-project scope, duplicate and stale rejection",
    flush=True,
)

snap = admin(s, "current", cluster)
edit = dict(
    **cluster,
    changes={"mail": {"title": "Compared"}},
    expected_release_id=snap["current"],
    reason="Comparison",
    request_id=request(),
)
edit["preview_token"] = admin(s, "preview", edit)["preview_token"]
admin(s, "publish", edit)
pair = dict(**cluster, from_version="1", to_version="2")
assert admin(other, "compare", pair)["changes"] == [
    dict(path="mail.title", kind="changed", before="Before", after="Compared")
]
admin(other, "compare", dict(pair, cluster_id=b["cluster"]), 403)
admin(s, "compare", dict(pair, to_version="1"), 422)
admin(s, "compare", dict(pair, to_version="9999"), 422)

filtered = dict(
    action="publish",
    actor="develop",
    keyword="mail.title",
    start=1,
    end=int(time.time() * 1000) + 60000,
)
events = admin(s, "audit", dict(**cluster, filters=filtered))["items"]
assert len(events) == 2 and all(
    e["action"] == "publish" and "mail.title" in e["metadata"]["paths"] for e in events
)
for f in (
    dict(actor="observer"),
    dict(keyword="%"),
    dict(start=filtered["end"]),
    dict(end=1),
):
    assert not admin(s, "audit", dict(**cluster, filters=f))["items"]
admin(s, "audit", dict(**cluster, filters=dict(start=3, end=2)), 422)
admin(
    s,
    "provision",
    dict(
        batch,
        expected_epoch=epoch(),
        logins=["observer"],
        mode="revoke",
        capabilities=[],
        hours=None,
    ),
)
for scope in (a, second):
    admin(other, "schema", dict(cluster_id=scope["cluster"]), 403)
    history = admin(
        s, "audit", dict(cluster_id=scope["cluster"], filters={"action": "batch-grant"})
    )["items"]
    assert len(history) == 2 and history[0]["metadata"]["members"] == ["observer"]
print(
    "PASS version comparison, combined audit filters, batch revoke and audit",
    flush=True,
)

for i, hours in enumerate([1, 48, 240]):
    cred = cli(
        "credential",
        dict(**cluster, instance="probe-" + str(i), op="issue", hours=hours),
    )
    body = dict(
        scope=a,
        deployment="local-test",
        instance="probe-" + str(i),
        run_id=request(),
        build="test",
        supported=[cred["contract"]],
        status=["validation_failed", "active", "active"][i],
        observed="2",
        applied="2" if i == 2 else "1",
    )
    assert requests.post(
        machine + "report",
        headers={"Authorization": "Bearer " + cred["credential"]},
        json=body,
        timeout=6,
    ).ok
    if i == 0:
        notices = admin(s, "clients", dict(**cluster, attention=True))
        assert notices["notices"] == dict(total=1, urgent=1)
        assert notices["items"][0]["notice"] == "urgent"
        cli(
            "credential",
            dict(
                **cluster,
                instance=body["instance"],
                op="revoke",
                public_id=cred["public_id"],
            ),
        )
alerts = admin(s, "clients", dict(**cluster, attention=True))
assert (
    alerts["notices"] == dict(total=1, urgent=0)
    and alerts["items"][0]["notice"] == "soon"
)
assert {r.get("alert") for r in admin(s, "instances", cluster)["items"]} == {
    "validation_failed",
    "out_of_sync",
    None,
}
print(
    "PASS credential expiry, revoked exclusion, unhealthy and lagging instance alerts",
    flush=True,
)
