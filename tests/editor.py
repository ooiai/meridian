"""Document editing and contract activation on the isolated integration stack."""

from integration import admin, bootstrap, cli, machine, request, requests, session


def run():
    s, other = session("developer"), session("observer")
    project = "editor-" + request()[:8]
    identity = bootstrap(s, project)
    c = identity["cluster"]
    second = bootstrap(s, "editor-" + request()[:8])["cluster"]
    scope = dict(cluster_id=c, managed=True)
    active = admin(s, "current", scope)
    change = dict(
        **scope,
        reason="Document update",
        expected_release_id=active["current"],
        base_contract=active["contract"],
        document={"mail": {"title": "After"}},
        strategy="replace",
        request_id=request(),
    )
    admin(other, "preview", change, 403)
    cli(
        "provision",
        dict(
            op="grant",
            login="observer",
            project=project,
            cluster_id=c,
            capabilities=["read", "import", "publish"],
        ),
    )
    admin(other, "preview", dict(change, cluster_id=second), 403)
    admin(s, "preview", dict(change, document={"mail": {"key": "blocked"}}), 422)
    admin(s, "preview", dict(change, document={}), 422)
    admin(s, "preview", dict(change, base_contract={}), 409)
    result = admin(other, "preview", change)
    assert result["after"] == change["document"]
    change["preview_token"] = result["preview_token"]
    admin(other, "publish", dict(change, strategy="merge"), 409)
    release = admin(other, "publish", change)
    assert release["event"] == "activated"
    rules = active["rules"]
    rules["mail"]["fields"]["count"] = dict(
        kind="integer", mode="restart", editable=True, optional=True
    )
    edit = dict(
        change,
        expected_release_id=release["release_id"],
        request_id=request(),
        structure=dict(rules=rules),
        document={"mail": {"title": "After", "count": 4}},
    )
    admin(other, "preview", edit, 403)
    preview = admin(s, "preview", edit)
    assert preview["mode"] == "restart"
    assert preview["structure"][0]["path"] == "mail.count"
    edit["preview_token"] = preview["preview_token"]
    assert admin(s, "publish", edit)["event"] == "activated"
    after = admin(s, "current", scope)
    assert after["pending"] is None
    assert after["contract"] == active["contract"] == preview["contract"]
    assert after["values"] == edit["document"]
    order = ["mail", "mail.title", "mail.count"]
    assert after["field_order"] == order
    reorder = dict(
        deployment="local-test",
        scope=identity,
        cluster_id=c,
        expected_order=order,
        field_order=["mail", "mail.count", "mail.title"],
    )
    admin(other, "reorder", reorder, 403)
    admin(s, "reorder", dict(reorder, cluster_id=second), 403)
    admin(s, "reorder", dict(reorder, field_order=["mail", "mail.title", "mail.title"]), 422)
    admin(s, "reorder", reorder)
    admin(s, "reorder", reorder, 409)
    shared = admin(other, "current", dict(cluster_id=c))
    assert shared["field_order"] == reorder["field_order"]
    assert shared["current"] == after["current"] and shared["values"] == after["values"]
    diff = admin(
        other, "compare", dict(**scope, from_version="2", to_version=after["version"])
    )
    assert diff["structure"][0]["path"] == "mail.count"
    assert diff["changes"] == [dict(path="mail.count", kind="added", after=4)]
    cred = cli("credential", dict(op="issue", cluster_id=c, instance="test"))
    assert cred["contract"] == active["contract"]
    headers = {"Authorization": "Bearer " + cred["credential"]}
    body = dict(
        scope=identity,
        deployment=cred["deployment"],
        supported=[active["contract"]],
        instance="test",
        run_id=request(),
        build="demo",
        status="starting",
    )

    def fetch(dynamic):
        response = requests.post(
            machine + "get",
            headers={**headers, "X-Meridian-Fields": dynamic},
            json=body,
            timeout=5,
        )
        assert response.status_code == 200
        assert response.json()["contract"] == active["contract"]
        return response.json()["sets"]["mail"]

    legacy, dynamic = fetch(""), fetch("dynamic")
    assert "count" not in legacy and dynamic.pop("count") == 4 and dynamic == legacy
    # Inline delivery must apply exactly the same scope, protocol and projection as get.
    wait = dict(body, observed="1")

    def changed(fields="", inline=True, **overrides):
        h = {**headers, "X-Meridian-Fields": fields}
        if inline:
            h["X-Meridian-Wait"] = "snapshot-v1"
        return requests.post(machine + "wait", headers=h, json={**wait, **overrides}, timeout=5)

    metadata = changed(inline=False).json()
    assert metadata["changed"] and "snapshot" not in metadata
    for fields in ("", "dynamic"):
        result = changed(fields).json()
        assert result["changed"] and result["snapshot"]["scope"] == identity
        assert result["snapshot"]["version"] == after["version"]
        assert result["snapshot"]["sets"]["mail"] == fetch(fields)
    assert changed("dynamic", supported=[]).status_code == 422
    assert changed("dynamic", scope=dict(identity, cluster=second)).status_code == 401
    assert changed("dynamic", scope=dict(identity, project="0")).status_code == 403
    remove = dict(
        change,
        request_id=request(),
        expected_release_id=after["current"],
        base_contract=after["contract"],
    )
    preview = admin(s, "preview", remove)
    assert preview["paths"] == ["mail.count"]
    admin(s, "publish", dict(remove, preview_token=preview["preview_token"]))
    final = admin(s, "current", scope)
    assert final["values"] == change["document"]
    assert final["field_order"] == reorder["field_order"]
    assert "count" in final["rules"]["mail"]["fields"]
    revert = dict(
        **scope,
        request_id=request(),
        expected_release_id=final["current"],
        rollback_of=release["release_id"],
        reason="Restore original fields",
    )
    check = admin(s, "preview", revert)
    assert check["structure"][0]["after"] is None
    assert (
        admin(s, "publish", dict(revert, preview_token=check["preview_token"]))["event"]
        == "activated"
    )
    restored = admin(s, "current", scope)
    assert (
        restored["contract"] == active["contract"]
        and restored["values"] == change["document"]
    )
    assert restored["field_order"] == ["mail", "mail.title"]
    # An explicit coordination policy still gets a cancellable candidate.
    rules["mail"]["fields"]["count"]["mode"] = "coordinated"
    for action in ["cancel", "activate"]:
        edit = dict(edit, request_id=request(), expected_release_id=restored["current"])
        check = admin(s, "preview", edit)
        assert check["mode"] == "coordinated"
        pending = admin(s, "publish", dict(edit, preview_token=check["preview_token"]))
        assert pending["event"] == "prepared"
        current = admin(s, "current", scope)
        assert current["field_order"] == restored["field_order"]
        assert current["proposed"]["structure"] == check["structure"]
        assert current["contract"] == active["contract"]
        admin(
            s,
            action,
            dict(
                cluster_id=c,
                pending_id=pending["release_id"],
                drained=True,
                expected_release_id=restored["current"],
                request_id=request(),
            ),
        )
    assert admin(s, "current", scope)["values"] == edit["document"]
    assert admin(s, "current", scope)["field_order"] == order
    print(
        "PASS dynamic and legacy reads, protected values, scope, rollback, cancel and coordination"
    )


if __name__ == "__main__":
    run()
