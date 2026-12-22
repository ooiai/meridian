"""Phase two. Run against an isolated local-test deployment only."""

import os
import time
from integration import admin, bootstrap, cli, request, session

assert os.environ["MERIDIAN_DEPLOYMENT"] == "local-test"
assert os.environ["MERIDIAN_ADMIN_BIND"] == "127.0.0.1:36621"
s, reviewer = session("developer"), session("observer")
name = os.getenv("MERIDIAN_E2E_PHASE_PROJECT", "phase-" + request()[:7])
src = bootstrap(s, name)
other = bootstrap(s, "unrelated-" + request()[:7])
p = src["project"]
deployment = "local-test"


def directory():
    return admin(s, "directory", {})


def resource(kind, op, key, **values):
    project = next(x for x in directory()["projects"] if x["id"] == p)
    return dict(
        kind=kind,
        op=op,
        project_id=p,
        id=key,
        deployment=deployment,
        expected_epoch=project["epoch"],
        **values,
    )


def provision(kind, op, key, **values):
    return admin(s, "resource", resource(kind, op, key, **values))


meta = dict(display_name="Staging", description="Test releases")
env = provision("environment", "create", "", code="staging", production=False, **meta)
app = provision(
    "application", "create", "", code="sidecar", display_name="", description=""
)
stale = resource("application", "disable", app["id"], confirm_impact=True)
admin(s, "resource", stale)
admin(s, "resource", stale, 409)
provision("application", "enable", app["id"])
admin(s, "resource", resource("application", "edit", other["application"], **meta), 403)
template = dict(
    name="review-" + request()[:6],
    capabilities=["read", "activate"],
    deployment=deployment,
    op="create",
)
admin(reviewer, "template", template, 403)
key = admin(s, "template", template)["id"]
admin(s, "template", dict(template, op="edit", id=key, revision="1"))
admin(s, "template", dict(template, op="delete", id=key, revision="1"), 409)
admin(s, "template", dict(template, op="delete", id=key, revision="2"))
target = admin(
    s,
    "provision",
    dict(
        op="create",
        project=name,
        project_id=p,
        environment="staging",
        application="sample",
        cluster="default",
        production=False,
        template_cluster=src["cluster"],
        login="developer",
    ),
)["scope"]
assert target["environment"] == env["id"]
c = target["cluster"]
provision("cluster", "archive", c, scope=target, confirm_impact=True)
admin(s, "current", dict(cluster_id=c), 403)
provision("cluster", "restore", c, scope=target)
provision("project", "archive", p, confirm_impact=True)
admin(
    s,
    "provision",
    dict(
        op="unfreeze",
        login="developer",
        project=name,
        project_id=p,
        expected_epoch=resource("project", "restore", p)["expected_epoch"],
    ),
    422,
)
provision("project", "restore", p)
print(
    "PASS resource lifecycle, project boundaries, revision checks and role templates",
    flush=True,
)


def publish(change):
    preview = admin(s, "preview", change)
    return admin(s, "publish", dict(change, preview_token=preview["preview_token"]))


secret = request()
baseline = dict(
    cluster_id=c,
    expected_release_id=None,
    reason="initial",
    request_id=request(),
    sets={"mail": {"title": "Staging", "key": secret}, "db": {"address": request()}},
)
release = cli(
    "publish", dict(baseline, preview_token=cli("preview", baseline)["preview_token"])
)
admin(
    s,
    "activate",
    dict(
        cluster_id=c,
        expected_release_id=None,
        pending_id=release["release_id"],
        request_id=request(),
        drained=True,
    ),
)
grant = dict(
    op="grant",
    login="observer",
    project=name,
    cluster_id=c,
    capabilities=["read", "activate"],
)
cli("provision", grant)
members = {m["login"]: m["id"] for m in directory()["members"]}
provision("project", "owner", p, owner=members["observer"])
assert [x["id"] for x in admin(reviewer, "directory", {})["projects"]] == [p]
admin(reviewer, "resource", resource("project", "edit", p, **meta))
admin(
    reviewer,
    "resource",
    resource("project", "owner", p, owner=members["developer"]),
    403,
)
admin(
    reviewer,
    "resource",
    dict(resource("project", "edit", p, **meta), project_id=other["project"]),
    403,
)
provision("project", "owner", p, owner=None)
admin(reviewer, "directory", {}, 403)
provision("project", "owner", p, owner=members["developer"])
provision("cluster", "review", c, scope=target, required=True)
sync = dict(deployment=deployment, source=src, target=target)
compare = dict(cluster_id=c, sync=sync)
admin(reviewer, "sync", compare, 403)
admin(s, "sync", dict(compare, sync=dict(sync, source=other)), 403)
diff = admin(s, "sync", compare)
assert [i["path"] for i in diff["items"]] == ["mail.title"] and secret not in str(diff)
a = admin(s, "current", dict(cluster_id=src["cluster"], managed=True))
rules = a["rules"]
rules["mail"]["fields"]["count"] = dict(
    kind="integer", mode="hot", editable=True, optional=True
)
publish(
    dict(
        cluster_id=src["cluster"],
        managed=True,
        expected_release_id=a["current"],
        reason="add field",
        request_id=request(),
        document={"mail": {"count": 3}},
        base_contract=a["contract"],
        structure=dict(rules=rules),
        strategy="merge",
    )
)
change = dict(
    cluster_id=c,
    expected_release_id=diff["current"],
    request_id=request(),
    reason="sync count",
    managed=True,
    sync=dict(sync, paths=["mail.title"], release=diff["release"]),
)
admin(s, "preview", change, 409)
diff = admin(s, "sync", compare)
change["sync"].update(paths=["mail.count"], release=diff["release"])
assert len(diff["items"]) == 2
admin(s, "preview", dict(change, sync=dict(change["sync"], paths=["mail.key"])), 409)
for action in ["withdraw", "reject", "approve"]:
    submission = dict(change, request_id=request())
    result = publish(submission)
    assert result["event"] == "prepared"
    decision = dict(
        cluster_id=c,
        pending_id=result["release_id"],
        expected_release_id=change["expected_release_id"],
        request_id=request(),
        comment="verified",
    )
    admin(s, "activate", decision, 422)
    admin(
        s,
        "resource",
        resource("cluster", "review", c, scope=target, required=False),
        409,
    )
    if action == "withdraw":
        admin(s, "cancel", dict(decision, withdraw=True))
    else:
        admin(reviewer, "cancel" if action == "reject" else "activate", decision)
    assert admin(s, "publish", submission) == result
    admin(reviewer, "activate", dict(decision, request_id=request()), 409)
current = admin(s, "current", dict(cluster_id=c))
assert current["values"]["mail"] == {"title": "Staging", "count": 3}
assert (
    admin(s, "history", dict(cluster_id=c))["items"][0]["review"]["decision"]
    == "approved"
)
print(
    "PASS scoped ownership, protected fields, selective structure sync, stale source, withdrawal, rejection, independent approval and replay",
    flush=True,
)

ctx = dict(scope=target, deployment=deployment)
policy = dict(**ctx, enabled=True, lead=1, hours=48, revision="1")
admin(reviewer, "renewal", policy, 403)
admin(s, "renewal", dict(policy, hours=1), 422)
admin(s, "renewal", policy)
admin(s, "renewal", policy, 409)
probe = cli("credential", dict(cluster_id=c, instance="probe", op="issue", hours=1))
admin(
    s,
    "resource",
    resource("cluster", "archive", c, scope=target, confirm_impact=True),
    422,
)


def until(predicate):
    for _ in range(38):
        if predicate():
            return
        time.sleep(1)
    raise AssertionError("incident scan timeout")


def alerts(resolved=False):
    return admin(s, "alerts", dict(ctx, resolved=resolved))["items"]


until(lambda: {x["event"] for x in alerts()} >= {"renewal_failed", "urgent"})
event = next(x for x in alerts() if x["event"] == "urgent")
cmd = dict(ctx, id=event["id"], event=event["event"], op="ack")
admin(reviewer, "incident", cmd, 403)
admin(s, "incident", cmd)
admin(s, "incident", cmd, 409)
admin(s, "incident", dict(cmd, op="mute", minutes=60))
assert any(x["ack"] == "developer" and x["muted"] for x in alerts())
admin(s, "incident", dict(cmd, op="resume"))
cli(
    "credential",
    dict(cluster_id=c, instance="probe", op="revoke", public_id=probe["public_id"]),
)
until(lambda: len(alerts(True)) >= 2 and not alerts())
admin(s, "renewal", dict(policy, enabled=False, revision="2"))
cli("credential", dict(cluster_id=c, instance="screen", op="issue", hours=2))
print(
    "PASS renewal policy validation, offline renewal blocked, ack, mute, resume and recovery",
    flush=True,
)
