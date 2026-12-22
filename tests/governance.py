"""Administrator boundary, expiring grants, credential overlap and cancellation."""

from integration import admin, base, origin, bootstrap, cli, request, session, machine, requests
from pathlib import Path
import concurrent.futures
import json
import os
import secrets

s = session("developer")
other = session("observer")
for path in (
    "config/import", "config/credential", "config/issue", "config/secret",
    "config/unknown", "auth/unknown", "internal/v1/config/get",
):
    assert s.post(base + "/" + path, json={}, timeout=5).status_code == 404, path
assert s.post(base + "/auth/callback", json={}, timeout=5).status_code == 405
assert s.get(base + "/config/operations", timeout=5).status_code == 405
print("PASS management router rejects unregistered, machine and wrong-method requests")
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
lifecycle = "lifecycle-" + request()[:6]
scope = bootstrap(s, lifecycle)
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
credentials = admin(s, "clients", dict(cluster_id=c))
assert not credentials["has_more"]
assert [item["key"] for item in credentials["items"]] == [candidate["public_id"], original["public_id"]]
older = admin(s, "clients", dict(cluster_id=c, before=candidate["public_id"]))
assert [item["key"] for item in older["items"]] == [original["public_id"]]
assert set(older["items"][0]) == {"instance", "key", "issued", "expires", "revoked", "overlap", "pending", "pickup_until", "next", "notice"}
assert all(item["overlap"] for item in credentials["items"])
credential("revoke", public_id=original["public_id"])
assert fetch(original).status_code == 401
snap = fetch(candidate).json()
snap["sets"]["db"]["address"] = request()
snap["sets"]["mail"]["title"] = "Candidate"
snap["sets"]["mail"]["key"] = request()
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
reviewer = dict(op="grant", project=lifecycle, cluster_id=c, login="observer")
cli("provision", dict(reviewer, capabilities=["read", "activate"]))
admin(s, "provision", dict(reviewer, hours=24, capabilities=["publish"]), 422)
review = admin(other, "current", dict(cluster_id=c))["proposed"]
assert review["reason"] == v["reason"] and review["author"] == "developer"
assert review["compatibility"] == "compatible"
assert "Candidate" in str(review["changes"])
assert snap["sets"]["db"]["address"] not in str(review)
assert snap["sets"]["mail"]["key"] not in str(review)
cli("provision", dict(reviewer, capabilities=[]))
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

# Directory metadata is platform administration data, independent of cluster read access.
admin(other, "directory", {}, 403)
directory = admin(s, "directory", {})
assert all(set(m) == {"id", "login", "admin", "enabled", "created", "epoch"} for m in directory["members"])
assert all("values" not in c and "secrets" not in c for c in directory["clusters"])
prod = next(p for p in directory["projects"] if p["name"] == name)
target = next(c for c in directory["clusters"] if c["scope"]["project"] == prod["id"])
assert not any(g["cluster"] == target["scope"]["cluster"] for g in directory["grants"])
principal = dict(project=name, project_id=prod["id"], expected_epoch=prod["epoch"])
grant = dict(**principal, op="grant", login="observer", hours=2, capabilities=["read"])
admin(s, "provision", dict(grant, cluster_id=scope["cluster"]), 422)
admin(s, "provision", dict(grant, cluster_id=target["scope"]["cluster"]))
admin(s, "provision", dict(grant, cluster_id=target["scope"]["cluster"]), 409)
admin(other, "directory", {}, 403)
admin(other, "schema", dict(cluster_id=target["scope"]["cluster"]))
admin(other, "schema", dict(cluster_id=scope["cluster"]), 403)
freeze = dict(**principal, op="freeze", login="developer")
admin(other, "provision", freeze, 403)
admin(s, "provision", freeze, 409)
def project_epoch():
    return next(p["epoch"] for p in admin(s, "directory", {})["projects"] if p["name"] == name)
admin(s, "provision", dict(freeze, expected_epoch=project_epoch()))
admin(other, "schema", dict(cluster_id=target["scope"]["cluster"]), 403)
admin(s, "provision", dict(freeze, op="unfreeze", expected_epoch=project_epoch()))
admin(other, "schema", dict(cluster_id=target["scope"]["cluster"]))
freeze_lifecycle = dict(op="freeze", project=lifecycle, login="developer")
cli("provision", freeze_lifecycle)
assert fetch(candidate).status_code == 423
assert fetch(original).status_code == 401
cli("provision", dict(freeze_lifecycle, op="unfreeze"))
assert fetch(candidate).ok
print("PASS platform-only directory, isolated grants, stale edits and project freeze/restore")

member = dict(login="member-" + request()[:8], password=secrets.token_hex(24))
url = base + "/auth/member"
assert other.post(url, json=member).status_code == 403
assert s.post(url, json=member, headers={"x-csrf-token": ""}).status_code == 403
for bad in (dict(admin=True), dict(login="Invalid"), dict(password=" " * 20), dict(password=request()[:7]), dict(password="x" * 73)):
    assert s.post(url, json=dict(member, **bad)).status_code == 422
created = s.post(url, json=member)
assert created.ok and set(created.json()) == {"id", "login"}
assert s.post(url, json=member).status_code == 409
directory = admin(s, "directory", {})
account = next(m for m in directory["members"] if m["id"] == created.json()["id"])
assert account["enabled"] and not account["admin"]
print("PASS member creation, CSRF, non-admin denial, invalid input and duplicate login")

registration = dict(
    op="issue", hours=1, deployment=os.environ["MERIDIAN_DEPLOYMENT"],
    scope=scope, instance="registered", digest=secrets.token_hex(32),
)
admin(other, "register", dict(registration, scope=target["scope"]), 403)
admin(s, "register", dict(registration, deployment="other"), 403)
admin(s, "register", dict(registration, scope=dict(scope, project=prod["id"])), 403)
admin(s, "revoke", registration, 403)
for bad in (dict(op="revoke"), dict(hours=0), dict(hours=721), dict(hours=1.5),
            dict(instance="Invalid"), dict(digest=request())):
    admin(s, "register", dict(registration, **bad), 422)


def issue(client):
    return client.post(base + "/config/register", json=dict(registration, digest=secrets.token_hex(32)), timeout=10)


with concurrent.futures.ThreadPoolExecutor(2) as pool:
    responses = list(pool.map(issue, [s, session("developer")]))
assert sorted(r.status_code for r in responses) == [200, 409]
issued = next(r.json() for r in responses if r.ok)
assert set(issued) == {"public_id"}
rotate = dict(registration, op="rotate", public_id=issued["public_id"])
admin(s, "register", dict(rotate, public_id=request()[:16]), 409)
assert set(admin(s, "register", rotate)) == {"public_id"}
admin(s, "register", dict(rotate, digest=secrets.token_hex(32)), 409)
admin(s, "register", dict(registration, instance="duplicate"), 409)
print("PASS digest-only registration, scope and permission checks, racing issuance and stale rotation")


def manage(client, account, op, status, **extra):
    body = dict(
        op=op,
        member_id=account["id"],
        login=account["login"],
        expected_epoch=account["epoch"],
        **extra,
    )
    response = client.post(base + "/auth/manage", json=body, timeout=8)
    assert response.status_code == status, (op, response.status_code)


def account_state():
    members = admin(s, "directory", {})["members"]
    return next(item for item in members if item["login"] == member["login"])


def sign_in(password, expected=200):
    client = requests.Session()
    client.headers["Origin"] = origin
    response = client.post(
        base + "/auth/signin", json=dict(login=member["login"], password=password)
    )
    assert response.status_code == expected
    if expected == 200:
        client.headers["x-csrf-token"] = response.json()["csrf"]
    return client


first = sign_in(member["password"])
second = sign_in(member["password"])
manage(other, account, "disable", 403)
manage(
    s,
    next(m for m in directory["members"] if m["login"] == "developer"),
    "disable",
    403,
)
password = secrets.token_hex(24)
assert (
    first.post(
        base + "/auth/password", json=dict(current=request(), password=password)
    ).status_code
    == 422
)
assert first.post(
    base + "/auth/password", json=dict(current=member["password"], password=password)
).ok
assert first.post(base + "/auth/session", json={}).ok
assert second.post(base + "/auth/session", json={}).status_code == 401
sign_in(member["password"], 401)
manage(s, account, "disable", 409)
account = account_state()
member_grant = dict(grant, login=member["login"], cluster_id=target["scope"]["cluster"])
admin(s, "provision", dict(member_grant, expected_epoch=project_epoch()))
admin(first, "schema", dict(cluster_id=member_grant["cluster_id"]))
manage(s, account, "disable", 200)
admin(s, "provision", dict(member_grant, expected_epoch=project_epoch()), 422)
admin(
    s, "provision", dict(member_grant, capabilities=[], expected_epoch=project_epoch())
)
assert first.post(base + "/auth/session", json={}).status_code == 401
sign_in(password, 401)
manage(s, account_state(), "enable", 200)
assert first.post(base + "/auth/session", json={}).status_code == 401
current = sign_in(password)
admin(current, "schema", dict(cluster_id=member_grant["cluster_id"]), 403)
replacement = secrets.token_hex(24)
manage(s, account_state(), "reset-password", 200, password=replacement)
assert current.post(base + "/auth/session", json={}).status_code == 401
sign_in(password, 401)
sign_in(replacement)
history = dict(member_id=account["id"])
admin(other, "accountactivity", history, 403)
events = admin(s, "accountactivity", history)["items"]
assert [event["action"] for event in events] == [
    "reset-password",
    "enable",
    "disable",
    "change-password",
    "create-member",
]
assert events[3]["actor"] == account["login"] and events[0]["actor"] == "developer"
assert all(set(e) == {"id", "action", "actor", "time"} for e in events)
print(
    "PASS administrator-only account history, isolated per member without password data"
)
print(
    "PASS account status, revision conflicts, self change, reset and session invalidation"
)
