"""Exercise the machine handoff on a disposable local-test deployment."""

import concurrent.futures
import hashlib
import secrets
from integration import admin, base, bootstrap, cli, machine, request, requests, session


def run():
    s = session("developer")
    project = "rotation-" + request()[:8]
    scope = bootstrap(s, project)
    cluster = scope["cluster"]
    instance = "worker"
    old = cli("credential", dict(op="issue", instance=instance, cluster_id=cluster))
    command = dict(
        scope=scope,
        deployment=old["deployment"],
        hours=2,
        instance=instance,
        public_id=old["public_id"],
    )
    body = dict(
        scope=scope,
        deployment=old["deployment"],
        instance=instance,
        build="rotation",
        status="active",
        run_id=request(),
        supported=[old["contract"]],
    )

    def call(op, key=old["credential"], header="v1", **changes):
        return requests.post(
            machine + op,
            json=dict(body, **changes),
            timeout=8,
            headers={"Authorization": "Bearer " + key, "X-Meridian-Rotation": header},
        )

    admin(session("observer"), "rotate", command, 403)
    admin(s, "rotate", command, 409)
    assert call("report", header="").ok
    admin(s, "rotate", command, 409)
    assert call("report").ok
    admin(s, "rotate", dict(command, scope=dict(scope, project="0")), 403)
    admin(s, "rotate", dict(command, public_id=request()[:16]), 409)

    pending = admin(s, "rotate", command)["public_id"]
    cancel = dict(command, next=pending)
    admin(session("observer"), "cancelrotation", cancel, 403)
    admin(s, "cancelrotation", dict(cancel, next=request()[:16]), 409)
    admin(s, "cancelrotation", cancel)
    assert call("get").ok and call("report").json()["rotation"] is None

    def failures():
        return admin(s, "operations", {"deployment": old["deployment"]})["metrics"][
            "rotation_failures_total"
        ]

    before = failures()
    assert call("rotate", header=pending + ":" + secrets.token_hex(32)).status_code == 409
    assert failures() == before + 1

    def submit(client):
        return client.post(base + "/config/rotate", json=command, timeout=8)

    with concurrent.futures.ThreadPoolExecutor(2) as pool:
        results = list(pool.map(submit, [s, session("developer")]))
    assert sorted(r.status_code for r in results) == [200, 409]
    target = next(r.json()["public_id"] for r in results if r.ok)
    admin(s, "cancelrotation", cancel, 409)
    offer = call("report").json()
    assert offer["rotation"] == target and not offer["rotation_staged"]
    candidate = secrets.token_hex(32)
    proposal = target + ":" + hashlib.sha256(candidate.encode()).hexdigest()
    assert call("rotate", header=proposal, run_id=request()).status_code == 409
    assert call("rotate", header=proposal, instance="other").status_code == 401
    assert call("rotate", header=proposal).ok
    # Freezing an in-progress handoff must not acknowledge or revoke either key.
    cli("provision", dict(op="freeze", project=project, login="developer"))
    try:
        assert call("report", candidate).status_code == 423
        assert call("rotate", header=proposal).status_code == 423
    finally:
        cli("provision", dict(op="unfreeze", project=project, login="developer"))
    # A crash after registration may replace the run ID but not the staged digest.
    resumed = call("report").json()
    assert resumed["rotation"] == target and resumed["rotation_staged"]
    assert call("rotate", header=proposal, run_id=request()).ok
    admin(s, "cancelrotation", dict(command, next=target), 409)
    assert call("rotate", header=proposal).ok
    assert (
        call("rotate", header=target + ":" + secrets.token_hex(32)).status_code == 409
    )
    assert call("get", candidate).ok and call("get").ok
    assert call("report", candidate, status="invalid").status_code == 422
    assert call("get").ok
    assert call("report", candidate).ok and call("report", candidate).ok
    assert call("get").status_code == 401 and call("get", candidate).ok
    admin(s, "rotate", command, 409)
    audit = admin(s, "audit", dict(cluster_id=cluster))["items"]
    assert sum(r["action"] == "cancel-rotation" for r in audit) == 1
    assert sum(r["action"] == "rotate" for r in audit) == 1
    assert sum(r["action"] == "revoke" for r in audit) == 1
    assert candidate not in str(audit) and proposal.split(":")[1] not in str(audit)
    # A revoked identity must not leave an unconfirmed successor usable.
    second = admin(s, "rotate", dict(command, public_id=target))["public_id"]
    next_key = secrets.token_hex(32)
    proposal = second + ":" + hashlib.sha256(next_key.encode()).hexdigest()
    assert call("rotate", candidate, proposal).ok
    admin(
        s,
        "revoke",
        dict(cluster_id=cluster, instance=instance, op="revoke", public_id=target),
    )
    assert call("get", candidate).status_code == 401
    assert call("get", next_key).status_code == 401
    print(
        "PASS automatic rotation approval race, capability, digest replay, delayed acknowledgement and revocation"
    )


if __name__ == "__main__":
    run()
