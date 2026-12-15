"""Administrator boundary, expiring grants, credential overlap and cancellation."""

from integration import admin, bootstrap, cli, request, session, machine, requests
from pathlib import Path
import json

s = session("developer")
other = session("observer")
name = "production-" + request()[:6]
project = json.loads(Path("examples/project.json").read_text())
project.update(
    project=name, login="observer", production=True, environment="production"
)
admin(other, "provision", project, 403)
scope = admin(s, "provision", project)["scope"]
c = scope["cluster"]
admin(other, "preview", dict(cluster_id=c), 403)
try:
    cli("credential", dict(op="issue", instance="test", cluster_id=c), "observer")
except RuntimeError as err:
    assert "forbidden" in str(err)
else:
    raise AssertionError("unapproved production credentials")
admin(
    s,
    "provision",
    dict(
        op="grant",
        login="observer",
        project=name,
        cluster_id=c,
        hours=1,
        capabilities=[],
    ),
)
admin(other, "current", dict(cluster_id=c), 403)
print("PASS production read-only owner, admin boundary and grant cancellation")
scope = bootstrap(s, "lifecycle-" + request()[:6])
c = scope["cluster"]


def credential(op, **kw):
    return cli("credential", dict(op=op, instance="rotate", cluster_id=c, **kw))


original = credential("issue")
candidate = credential("rotate")


def fetch(key):
    return requests.post(
        machine + "get",
        headers={"Authorization": "Bearer " + key["credential"]},
        json=dict(
            instance="rotate",
            run_id=request(),
            status="starting",
            build="sample",
            supported=[key["contract"]],
            scope=scope,
            deployment=key["deployment"],
        ),
        timeout=8,
    )


assert fetch(original).ok and fetch(candidate).ok
credential("revoke", public_id=original["public_id"])
assert fetch(original).status_code == 401
snap = fetch(candidate).json()
snap["sets"]["db"]["address"] = request()
v = dict(
    expected_release_id=snap["release_id"],
    cluster_id=c,
    sets=snap["sets"],
    reason="withdraw",
    request_id=request(),
)
v["preview_token"] = cli("preview", v)["preview_token"]
pending = cli("publish", v)
assert pending["event"] == "prepared"
assert fetch(candidate).json()["sets"] != snap["sets"]
decision = dict(
    cluster_id=c,
    pending_id=pending["release_id"],
    request_id=request(),
    expected_release_id=snap["release_id"],
    drained=True,
)
admin(s, "cancel", decision)
admin(s, "activate", decision, 409)
assert fetch(candidate).json()["release_id"] == snap["release_id"]
print(
    "PASS overlapping credentials, revoke old only, cancel candidate and reject activation"
)
