"""Run against the isolated local-test API and a freshly migrated test database."""

from concurrent.futures import ThreadPoolExecutor
import hashlib
import secrets
from integration import admin, bootstrap, cli, machine, request, requests, session


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def run():
    owner, viewer = session("developer"), session("observer")
    name = "join-" + request()[:8]
    scope = bootstrap(owner, name)
    other = bootstrap(owner, "other-" + request()[:8])
    cluster = {"cluster_id": scope["cluster"]}
    cli(
        "provision",
        dict(
            op="grant", **cluster, project=name, login="observer", capabilities=["read"]
        ),
    )

    def status():
        return admin(owner, "clients", cluster)

    base = dict(scope=scope, deployment="local-test")
    token = "mrj_" + secrets.token_hex(32)
    policy = dict(capacity=5, minutes=30, credential_hours=24)
    issue = dict(**base, op="issue", digest=digest(token), policy=policy)
    admin(viewer, "enrollment", issue, 403)
    admin(owner, "enrollment", dict(issue, deployment="different"), 403)
    for field, value in [("capacity", 0), ("minutes", 61), ("credential_hours", 721)]:
        admin(owner, "enrollment", dict(issue, policy={**policy, field: value}), 422)
    issued = admin(owner, "enrollment", issue)
    assert issued["used"] == 0 and issued["status"] == "active"
    admin(owner, "enrollment", dict(issue, digest=digest(request())), 409)
    body = dict(**base, contract=status()["contract"])

    def enroll(payload, bearer=token):
        return requests.post(
            machine + "enroll",
            json=payload,
            timeout=8,
            headers={"Authorization": "Bearer " + bearer},
        )

    first = dict(body, instance="first", digest=digest(secrets.token_hex(32)))
    assert enroll(first, "mrj_" + secrets.token_hex(32)).status_code == 401
    assert enroll(dict(first, scope=other)).status_code == 401
    assert (
        enroll(dict(first, scope=dict(scope, project=other["project"]))).status_code
        == 403
    )
    assert enroll(dict(first, contract={})).status_code == 422
    assert enroll(dict(first, digest=digest(token))).status_code == 422
    cli("provision", dict(op="freeze", project=name, login="developer"))
    assert enroll(first).status_code == 403
    cli("provision", dict(op="unfreeze", project=name, login="developer"))
    with ThreadPoolExecutor(10) as pool:
        receipts = list(pool.map(enroll, [first] * 4))
        assert all(r.ok and r.json() == receipts[0].json() for r in receipts)
        assert list(receipts[0].json()) == ["public_id"]
        assert enroll(dict(first, digest=digest(request()))).status_code == 409
        assert status()["enrollment"]["used"] == 1
        results = list(
            pool.map(
                enroll,
                [
                    dict(
                        body,
                        instance="node-" + str(i),
                        digest=digest(secrets.token_hex(32)),
                    )
                    for i in range(10)
                ],
            )
        )
    assert sorted(r.status_code for r in results) == [200] * 4 + [409] * 6
    clients = status()
    assert (
        clients["enrollment"]["status"] == "full" and clients["enrollment"]["used"] == 5
    )
    assert len(clients["items"]) == 5
    assert enroll(first).ok
    machine_body = dict(
        **base,
        instance="first",
        run_id=request(),
        build="test",
        status="starting",
        supported=[body["contract"]],
    )
    assert (
        requests.post(
            machine + "get",
            json=machine_body,
            headers={"Authorization": "Bearer " + token},
            timeout=5,
        ).status_code
        == 401
    )
    admin(
        owner,
        "revoke",
        dict(
            **cluster,
            instance="first",
            op="revoke",
            public_id=receipts[0].json()["public_id"],
        ),
    )
    assert enroll(first).status_code == 409
    second = "mrj_" + secrets.token_hex(32)
    replacement = admin(owner, "enrollment", dict(issue, digest=digest(second)))
    revoke = dict(**base, op="revoke", id=replacement["id"])
    admin(viewer, "enrollment", revoke, 403)
    admin(owner, "enrollment", dict(revoke, id=issued["id"]), 409)
    admin(owner, "enrollment", revoke)
    assert enroll(first, second).status_code == 401
    assert status()["enrollment"]["status"] == "revoked"
    for result in [clients, issued, admin(owner, "audit", cluster)]:
        assert all(
            value not in str(result)
            for value in [token, digest(token), first["digest"]]
        )
    print(
        "PASS enrollment: scopes, permissions, freeze, races, replay, 5-slot cap, revoke, audit"
    )


if __name__ == "__main__":
    run()
