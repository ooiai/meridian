"""Document editing and contract activation on the isolated integration stack."""

from integration import admin, bootstrap, cli, request, session


def run():
    s, other = session("developer"), session("observer")
    project = "editor-" + request()[:8]
    c = bootstrap(s, project)["cluster"]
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
    cli("provision", dict(
        op="grant", login="observer", project=project, cluster_id=c,
        capabilities=["read", "import", "publish"],
    ))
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
        change, expected_release_id=release["release_id"], request_id=request(),
        structure=dict(version="2", rules=rules),
        document={"mail": {"title": "After", "count": 4}},
    )
    admin(other, "preview", edit, 403)
    preview = admin(s, "preview", edit)
    assert not preview["compatible"]
    assert preview["structure"][0]["path"] == "mail.count"
    edit["preview_token"] = preview["preview_token"]
    admin(s, "publish", edit, 422)
    cli("provision", dict(
        op="inventory", project=project, login="developer", cluster_id=c,
        hours=1, builds={"fixture": [preview["contract"], active["contract"]]},
    ))
    for action in ["cancel", "activate"]:
        edit["request_id"] = request()
        preview = admin(s, "preview", edit)
        assert preview["compatible"]
        edit["preview_token"] = preview["preview_token"]
        candidate = admin(s, "publish", edit)
        assert candidate["event"] == "prepared"
        pending = admin(s, "current", scope)
        assert pending["contract"] == active["contract"]
        assert pending["proposed"]["structure"] == preview["structure"]
        assert pending["values"] == change["document"]
        admin(s, action, dict(
            cluster_id=c, pending_id=candidate["release_id"], drained=True,
            expected_release_id=release["release_id"], request_id=request(),
        ))
        after = admin(s, "current", scope)
        assert after["pending"] is None
        if action == "cancel":
            assert after["contract"] == active["contract"]
    assert after["contract"] == preview["contract"]
    assert after["values"] == edit["document"]
    remove = dict(change, request_id=request(), expected_release_id=after["current"],
                  base_contract=after["contract"])
    preview = admin(s, "preview", remove)
    assert preview["paths"] == ["mail.count"]
    admin(s, "publish", dict(remove, preview_token=preview["preview_token"]))
    final = admin(s, "current", scope)
    assert final["values"] == change["document"]
    assert "count" in final["rules"]["mail"]["fields"]
    print("PASS documents, protected values, scope, compatibility, cancel, activate, removal")


if __name__ == "__main__":
    run()
