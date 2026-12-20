"""Linux, disposable Docker lab only. Mount built binary and one slot per container."""

import os
import json
import time
import subprocess
from pathlib import Path
from integration import cli, session, admin, request, requests

assert os.environ["MERIDIAN_DEPLOYMENT"].startswith("local-test")
lab = Path(".lab").resolve()
name = "scale-" + request()[:6]
folder = lab / name
mono = Path(os.environ["MONOLITH"]).resolve()
s = session("developer")
running = {}


def docker(*args):
    subprocess.run(["docker", *args], check=True, stdout=subprocess.DEVNULL, timeout=25)


def add(i):
    cmd = [
        "/usr/bin/python3",
        "deploy/bind.py",
        lab / "fixture.json",
        folder,
        "--instance",
        name,
        "--start",
        str(i),
        "--port",
        "36700",
        "--endpoint",
        "http://127.0.0.1:36622",
        "--login",
        "developer",
        "--project",
        name,
    ]
    if i != 1:
        cmd += ["--existing", c]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL)
    slot = f"{name}-{i}"
    profile = folder / (slot + ".json")
    key = folder / (slot + ".secret")
    docker(
        "run",
        "--rm",
        "-d",
        "--network",
        "host",
        "--user",
        f"{os.getuid()}:{os.getgid()}",
        "--name",
        slot,
        "-v",
        f"{mono}:/app/monolith:ro",
        "-v",
        "/etc/ssl/certs/ca-certificates.crt:/etc/ssl/certs/ca-certificates.crt:ro",
        "-e",
        "SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt",
        "-v",
        f"{profile}:/run/profile:ro",
        "-v",
        f"{key}:{key}:ro",
        "-e",
        "STACKLOOM_CONFIG_SOURCE=meridian",
        "-e",
        "STACKLOOM_CLIENT_BOOTSTRAP=/run/profile",
        "debian:bookworm-slim",
        "/app/monolith",
    )
    running[i] = slot
    for _ in range(100):
        try:
            if requests.get(f"http://127.0.0.1:{36699 + i}/ready", timeout=2).ok:
                return json.loads(profile.read_text())["client"]["scope"]["cluster"]
        except requests.RequestException:
            pass
        time.sleep(0.2)
    raise RuntimeError("readiness failed")


def remove(i):
    slot = running[i]
    subprocess.run(
        ["docker", "stop", "-t", "3", slot], timeout=10, stdout=subprocess.DEVNULL
    )
    running.pop(i)
    client = json.loads((folder / (slot + ".json")).read_text())["client"]
    cid = client["scope"]["cluster"]
    cli(
        "credential",
        dict(
            op="revoke",
            instance=slot,
            public_id=(folder / (slot + ".id")).read_text(),
            cluster_id=cid,
        ),
    )
    res = requests.post(
        client["endpoint"] + "/internal/v1/config/get",
        headers={
            "Authorization": "Bearer " + (folder / (slot + ".secret")).read_text()
        },
        json=dict(client, run_id=request(), build="sample", status="starting"),
        timeout=5,
    )
    assert res.status_code == 401


def change():
    current = admin(s, "current", dict(cluster_id=c))
    v = dict(
        cluster_id=c,
        changes={"messaging": {"subject_prefix": request()}},
        reason="scale",
        request_id=request(),
        expected_release_id=current["current"],
    )
    v["preview_token"] = admin(s, "preview", v)["preview_token"]
    admin(s, "publish", v)
    version = str(int(current["version"]) + 1)
    for _ in range(80):
        items = admin(s, "instances", dict(cluster_id=c))["items"]
        if items and {
            r["instance"]
            for r in items
            if r["status"] == "active" and r["applied"] == version
        } == set(running.values()):
            print(
                "PASS Docker replicas",
                len(running),
                "all applied v" + version,
                flush=True,
            )
            return
        time.sleep(0.25)
    raise AssertionError("replica convergence")


try:
    c = add(1)
    assert add(2) == c
    change()
    managed = "schema" in json.loads((lab / "fixture.json").read_text())

    def sign(value):
        if managed:
            return {"sms": {"aliyun_sign_name": value}}
        return {"messaging": {"sms_sign": value}}

    for patch in [sign("other"), {"messaging": {"subject_prefix": "defer"}}]:
        v = dict(
            cluster_id=c,
            request_id=request(),
            expected_release_id=admin(s, "current", dict(cluster_id=c))["current"],
            changes=patch,
            managed=managed,
            reason="restart gate",
        )
        v["preview_token"] = admin(s, "preview", v)["preview_token"]
        admin(s, "publish", v)
    for _ in range(60):
        items = admin(s, "instances", dict(cluster_id=c))["items"]
        if len(items) == 2 and all(
            item["status"] == "pending_restart"
            and item["applied"] == "2"
            and item["observed"] == "4"
            for item in items
        ):
            break
        time.sleep(0.25)
    else:
        raise AssertionError("restart skipped")
    print("PASS restart blocks later hot-only changes")
    v = dict(
        cluster_id=c,
        request_id=request(),
        expected_release_id=admin(s, "current", dict(cluster_id=c))["current"],
        changes=sign("test"),
        managed=managed,
        reason="return to original",
    )
    v["preview_token"] = admin(s, "preview", v)["preview_token"]
    admin(s, "publish", v)
    assert add(3) == c
    change()
    remove(3)
    remove(2)
    change()
finally:
    for i in list(running):
        remove(i)
print("PASS all retired credentials refused")
