"""Two application generations. Enforce template and live contracts independently."""

from integration import admin, bootstrap, session, request, cli, machine, requests

s = session("developer")
name = "compat-" + request()[:7]
scope = bootstrap(s, name)
c = scope["cluster"]
first = cli("credential", dict(op="issue", cluster_id=c, instance="old"))
auth = {"Authorization": "Bearer " + first["credential"]}
one = first["contract"]
req = dict(
    scope=scope,
    deployment=first["deployment"],
    supported=[one],
    instance="old",
    run_id=request(),
    build="a",
    status="active",
    observed="1",
    applied="1",
)


def call(op):
    return requests.post(machine + op, headers=auth, json=req, timeout=10)


def provision(op, **kw):
    return cli("provision", dict(op=op, project=name, login="developer", **kw))


def denied(op, v):
    try:
        cli(op, v)
    except RuntimeError as error:
        assert "incompatible" in str(error)
    else:
        raise AssertionError("must reject incompatible deployment")


snap = call("get").json()
rules = admin(s, "schema", dict(cluster_id=c))["rules"]
rules["mail"]["fields"]["title"]["max"] = 45
two = provision(
    "schema",
    application="sample",
    environment="dev",
    production=False,
    cluster="default",
    version="2",
    schema=rules,
)["contract"]
v = dict(
    cluster_id=c,
    request_id=request(),
    reason="migration",
    expected_release_id=snap["release_id"],
    sets=snap["sets"],
)
denied("preview", v)
provision("inventory", cluster_id=c, builds=dict(a=[one], b=[one, two]), hours=1)
denied("preview", v)
assert call("report").ok
provision("inventory", cluster_id=c, builds=dict(b=[one, two]), hours=1)
denied("preview", v)
req.update(build="b", supported=[one, two])
assert call("report").ok
v["preview_token"] = cli("preview", v)["preview_token"]
candidate = cli("publish", v)
assert candidate["event"] == "prepared" and call("get").json()["contract"] == one
provision("inventory", cluster_id=c, builds=dict(a=[one]), hours=1)
activation = dict(
    cluster_id=c,
    pending_id=candidate["release_id"],
    expected_release_id=snap["release_id"],
    request_id=request(),
    drained=True,
)
denied("activate", activation)
provision("inventory", cluster_id=c, builds=dict(b=[one, two]), hours=1)
cli("activate", activation)
assert call("get").json()["contract"] == two
req.update(supported=[one])
assert call("get").status_code == 422
print("PASS offline template, live mismatch, double gate, old cold start")
