"""Run against disposable infrastructure only. No secrets printed or committed."""

import os
import time
import uuid
import json
import subprocess
import concurrent.futures
from pathlib import Path
import requests

binary = os.environ.get("MERIDIAN_BIN", "target/debug/meridian")
origin = os.environ["MERIDIAN_ORIGIN"]
base = "http://" + os.environ["MERIDIAN_ADMIN_BIND"]
machine = "http://" + os.environ["MERIDIAN_MACHINE_BIND"] + "/internal/v1/config/"
assert os.environ["MERIDIAN_DEPLOYMENT"].startswith("local-test")


def cli(op, payload, login="developer"):
    p = subprocess.run(
        [binary, op, login], input=json.dumps(payload), text=True, capture_output=True
    )
    if p.returncode:
        raise RuntimeError((op, p.stderr))
    return json.loads(p.stdout)


def session(login):
    s = requests.Session()
    s.headers["Origin"] = origin
    r = s.post(
        base + "/auth/signin",
        json=dict(
            login=login,
            password=Path(os.environ["MERIDIAN_PASSWORD_FILE"]).read_text().strip(),
        ),
    )
    assert r.ok, r.status_code
    s.headers["x-csrf-token"] = r.json()["csrf"]
    return s


def admin(s, op, v, expected=200):
    r = s.post(base + "/config/" + op, json=v, timeout=10)
    assert r.status_code == expected, (op, r.status_code, r.text[:180])
    return r.json()


def request():
    return uuid.uuid4().hex


def create(name):
    schema = {
        "mail": dict(
            required=True,
            fields={
                "title": dict(kind="string", mode="hot", editable=True, max=40),
                "key": dict(kind="string", mode="restart"),
            },
        ),
        "db": dict(
            required=True, fields={"address": dict(kind="string", mode="coordinated")}
        ),
    }
    return cli(
        "provision",
        dict(
            op="create",
            project=name,
            login="developer",
            environment="dev",
            application="sample",
            cluster="default",
            production=False,
            version="1",
            schema=schema,
        ),
    )


def bootstrap(s, proj):
    scope = create(proj)["scope"]
    c = scope["cluster"]
    v = dict(
        cluster_id=c,
        request_id=request(),
        reason="initial",
        expected_release_id=None,
        sets={
            "mail": {"title": "Before", "key": request()},
            "db": {"address": request()},
        },
    )
    preview = cli("preview", v)
    assert v["sets"]["mail"]["key"] not in str(preview)
    v["preview_token"] = preview["preview_token"]
    pending = cli("publish", v)
    assert pending["event"] == "prepared"
    admin(
        s,
        "activate",
        dict(
            cluster_id=c,
            request_id=request(),
            pending_id=pending["release_id"],
            expected_release_id=None,
            drained=True,
        ),
    )
    return scope


def check_drafts(s, viewer, a, b):
    catalog = s.post(base + "/auth/session", json={}).json()

    def context(scope):
        item = next(item for item in catalog["items"] if item["scope"] == scope)
        current = admin(s, "current", dict(cluster_id=scope["cluster"]))
        return dict(
            cluster_id=scope["cluster"],
            deployment=catalog["deployment"],
            scope=scope,
            epoch=item["epoch"],
            expected_release_id=current["current"],
            op="load",
        )

    first, second = context(a), context(b)
    draft = dict(changes={"mail": {"title": "Unpublished"}}, reason="")
    admin(s, "draft", dict(first, op="save", **draft))
    assert admin(s, "draft", first) == draft
    assert admin(s, "draft", second) is None
    assert admin(session("developer"), "draft", first) is None
    admin(viewer, "draft", first, 403)
    admin(s, "draft", dict(first, scope=b), 403)
    admin(s, "draft", dict(first, epoch="0"), 409)
    admin(s, "draft", dict(first, expected_release_id=None, op="save", **draft), 409)
    assert admin(s, "current", dict(cluster_id=a["cluster"]))["values"]["mail"]["title"] == "Before"
    admin(s, "draft", dict(first, op="delete"))
    assert admin(s, "draft", first) is None
    admin(s, "draft", dict(first, op="save", **draft))
    return first


def run():
    s = session("developer")
    viewer = session("observer")
    name = "sample-" + request()[:7]
    a = bootstrap(s, name)
    b = bootstrap(s, "other-" + request()[:7])
    c = a["cluster"]
    print("PASS initial coordinated activation and two projects", name, c, flush=True)
    grant = dict(
        op="grant", login="observer", project=name, cluster_id=c, capabilities=["read"]
    )
    cli("provision", grant)
    assert "key" not in admin(viewer, "current", dict(cluster_id=c))["values"]["mail"]
    admin(viewer, "current", dict(cluster_id=b["cluster"]), 403)
    admin(viewer, "publish", dict(cluster_id=c), 403)
    admin(viewer, "audit", dict(cluster_id=c), 403)
    draft = check_drafts(s, viewer, a, b)
    cred = cli("credential", dict(op="issue", cluster_id=c, instance="test"))
    headers = {"Authorization": "Bearer " + cred["credential"]}
    req = dict(
        scope=a,
        deployment=cred["deployment"],
        supported=[cred["contract"]],
        instance="test",
        run_id=request(),
        build="demo",
        status="starting",
    )

    def get(op="get", body=req):
        return requests.post(machine + op, json=body, headers=headers, timeout=35)

    assert get(body=dict(req, scope=b)).status_code == 401
    assert get(body=dict(req, supported=[])).status_code == 422
    old = get().json()
    assert old["version"] == "1"

    def metrics():
        return admin(s, "operations", {"deployment": cred["deployment"]})["metrics"]

    baseline = metrics()
    assert 0 <= baseline["long_polls"] <= baseline["long_poll_limit"]
    # Redis adds its timestamp without changing escaped strings or empty arrays.
    build = 'test } "测试"'
    assert get("report", dict(req, build=build, supported=[])).ok
    first = admin(s, "instances", dict(cluster_id=c))["items"][0]
    assert first["build"] == build and first["supported"] == []
    assert isinstance(first["time"], int) and first["time"] > 0
    assert first["applied"] is None and first["observed"] is None
    assert get("report", dict(req, status="active", applied="1", observed="1")).ok
    assert metrics()["sync_delay_ms_count"] == baseline["sync_delay_ms_count"]

    def prepare(title):
        v = dict(
            cluster_id=c,
            request_id=request(),
            expected_release_id=old["release_id"],
            changes={"mail": {"title": title}},
            reason=title,
        )
        v["preview_token"] = admin(s, "preview", v)["preview_token"]
        return v

    pair = [prepare("First"), prepare("Second")]
    # Wake the same cluster with one legacy, one inline and one revoked reader.
    retiring = cli("credential", dict(op="issue", cluster_id=c, instance="retiring"))

    def inline_wait(client, instance):
        return requests.post(
            machine + "wait",
            headers={
                "Authorization": "Bearer " + client["credential"],
                "X-Meridian-Wait": "snapshot-v1",
                "X-Meridian-Fields": "dynamic",
            },
            json=dict(req, observed="1", instance=instance),
            timeout=35,
        )

    with concurrent.futures.ThreadPoolExecutor(5) as pool:
        wait = pool.submit(get, "wait", dict(req, observed="1"))
        inline = pool.submit(inline_wait, cred, "test")
        denied = pool.submit(inline_wait, retiring, "retiring")
        for _ in range(50):
            if metrics()["long_polls"] >= baseline["long_polls"] + 3:
                break
            time.sleep(0.05)
        else:
            raise AssertionError("readers did not enter long poll")
        cli("credential", dict(op="revoke", cluster_id=c, instance="retiring",
                               public_id=retiring["public_id"]))
        results = list(
            pool.map(lambda v: s.post(base + "/config/publish", json=v), pair)
        )
        assert sorted(r.status_code for r in results) == [200, 409], [
            (r.status_code, r.text[:150]) for r in results
        ]
        idx = next(i for i, r in enumerate(results) if r.ok)
        assert admin(s, "publish", pair[idx]) == results[idx].json()
        metadata = wait.result().json()
        assert metadata["version"] == "2" and "snapshot" not in metadata
        assert denied.result().status_code == 401 and "snapshot" not in denied.result().json()
        assert inline.result().json()["snapshot"] == get().json()
    print(
        "PASS scoped reads, auth denial, SDK mismatch, optimistic race, idempotency, long poll",
        flush=True,
    )
    new = get().json()
    admin(s, "draft", draft, 409)
    assert admin(s, "draft", dict(draft, expected_release_id=new["release_id"])) is None
    assert new["sets"]["db"] == old["sets"]["db"]
    # A current version must not authorize an unrelated observed or applied version.
    for observed, applied in [("2", "99"), ("99", "2"), ("99", "99")]:
        assert get("report", dict(req, applied=applied, observed=observed)).status_code == 422
    assert get("report", dict(req, applied="1", observed="2")).ok
    for _ in range(2):
        assert get("report", dict(req, status="active", applied="2", observed="2")).ok
    updated = metrics()
    assert updated["sync_delay_ms_count"] == baseline["sync_delay_ms_count"] + 1
    assert updated["sync_delay_ms_sum"] > baseline["sync_delay_ms_sum"]
    heartbeat = admin(s, "instances", dict(cluster_id=c))["items"][0]
    assert heartbeat["applied"] == "2" and heartbeat["key"] == cred["public_id"]
    cli("provision", dict(op="rotate-key", login="developer", project=name))
    v = dict(
        cluster_id=c,
        request_id=request(),
        expected_release_id=new["release_id"],
        rollback_of=old["release_id"],
        reason="rollback",
    )
    v["preview_token"] = admin(s, "preview", v)["preview_token"]
    admin(s, "publish", v)
    assert get().json()["sets"] == old["sets"]
    assert get().json()["version"] == "3"
    cli(
        "credential",
        dict(op="revoke", cluster_id=c, instance="test", public_id=cred["public_id"]),
    )
    assert get().status_code == 401
    cli("provision", dict(grant, capabilities=[]))
    admin(viewer, "current", dict(cluster_id=c), 403)
    print(
        "PASS heartbeat, key rotation, rollback, credential and permission revocation",
        flush=True,
    )


if __name__ == "__main__":
    run()
