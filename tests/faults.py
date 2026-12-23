"""Second node without Redis, loss of coordinator and cold-start denial."""

import os
import time
import subprocess
import json
from pathlib import Path
from integration import binary, admin, session, request, requests

assert os.environ["MERIDIAN_DEPLOYMENT"].startswith("local-test")
lab = Path(".lab")
os.umask(0o077)
bad = lab / "offline.redis"
bad.write_text("redis://127.0.0.1:1/0")
admin2 = "http://127.0.0.1:36631"
endpoint = "http://127.0.0.1:36632"
profile = json.loads((lab / "slots/dev-1.json").read_text())
profile["client"].update(endpoint=endpoint)
server = profile.get("overrides", profile["deployment"])["server"]
server["port"] = 36627
path = lab / "faults.json"
path.write_text(json.dumps(profile))
cid = profile["client"]["scope"]["cluster"]
env = {
    **os.environ,
    "STACKLOOM_CONFIG_SOURCE": "meridian",
    "STACKLOOM_CLIENT_BOOTSTRAP": str(path.resolve()),
}


def start(redis_file=bad):
    return subprocess.Popen(
        [binary, "serve"],
        env={
            **os.environ,
            "MERIDIAN_REDIS_FILE": str(redis_file),
            "MERIDIAN_ADMIN_BIND": "127.0.0.1:36631",
            "MERIDIAN_MACHINE_BIND": "127.0.0.1:36632",
        },
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def ready(url):
    for _ in range(60):
        try:
            if requests.get(url + "/ready", timeout=2).ok:
                return
        except requests.RequestException:
            pass
        time.sleep(0.2)
    raise RuntimeError("readiness")


def stop(process):
    if process:
        process.terminate()
        process.wait(timeout=5)


proc = None
node = start()
try:
    ready(admin2)
    s = session("developer")

    def remote(op, v):
        r = s.post(admin2 + "/config/" + op, json=v, timeout=5)
        assert r.ok, r.status_code
        return r.json()

    assert remote("instances", dict(cluster_id=cid))["items"] is None
    current = remote("current", dict(cluster_id=cid))
    v = dict(
        cluster_id=cid,
        request_id=request(),
        reason="fault drill",
        expected_release_id=current["current"],
        changes={"messaging": {"subject_prefix": request()}},
    )
    v["preview_token"] = remote("preview", v)["preview_token"]
    remote("publish", v)
    assert (
        admin(s, "current", dict(cluster_id=cid))["values"]["messaging"][
            "subject_prefix"
        ]
        == v["changes"]["messaging"]["subject_prefix"]
    )
    print("PASS Redis unavailable, unknown heartbeat, cross-node publish", flush=True)
    proc = subprocess.Popen(
        [os.environ["MONOLITH"]],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    live = "http://127.0.0.1:36627"
    ready(live)
    assert requests.get(live + "/ready/config-watch", timeout=2).status_code == 503
    stop(node)
    server["port"] = 36628
    path.write_text(json.dumps(profile))
    start_time = time.monotonic()
    cold = subprocess.run(
        [os.environ["MONOLITH"]], env=env, timeout=38, capture_output=True
    )
    assert cold.returncode and b"startup_timeout" in cold.stderr
    ready(live)
    assert requests.get(live + "/ready/config-watch", timeout=2).status_code == 503
    print(
        "PASS running process ready after",
        round(time.monotonic() - start_time, 1),
        "s offline, cold start refused",
    )
    node = start(os.environ["MERIDIAN_REDIS_FILE"])
    ready(admin2)
    # The next successful wait may include both reconnect backoff and a full poll.
    for _ in range(150):
        ready(live)
        if requests.get(live + "/ready/config-watch", timeout=2).status_code == 200:
            break
        time.sleep(0.5)
    else:
        raise AssertionError("configuration watch did not recover")
    print("PASS heartbeat and long poll recovered in the running process")
finally:
    stop(proc)
    stop(node)
