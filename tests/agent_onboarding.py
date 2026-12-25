"""Run only inside the disposable Compose lifecycle stack."""
import os
from pathlib import Path
import subprocess
import time

import requests
from integration import admin, session

assert os.environ["MERIDIAN_MACHINE_BIND"] == "127.0.0.1:16622"
root = Path(os.environ["MERIDIAN_SANDBOX_DIR"])
assert root.name.startswith("meridian-test-")
fixture = os.environ["MERIDIAN_COMPOSE_FIXTURE"]
endpoint = "http://127.0.0.1:16622"
url = endpoint + "/internal/v1/compose/"
user = session("developer")
context = dict(deployment="local-test")
new = dict(context, name="Test Agent", op="agent")
admin(session("observer"), "dockerhost", new, 403)
admin(user, "dockerhost", dict(new, deployment="other"), 403)
initial = admin(user, "dockerhost", new)
host = dict(context, host=initial["id"], revision="1")
renew = dict(host, name=new["name"], op="invite")
invite = admin(user, "dockerhost", renew)
assert invite["engine"]
def auth(inv):
    return {"Authorization": "Bearer " + inv["ticket"]}

assert requests.post(url+"binary", headers=auth(initial), timeout=5).status_code == 401
assert requests.post(url+"register", headers=auth(initial), json={"digest":"a"*64}, timeout=5).status_code == 401
assert requests.post(url+"register", headers=auth(invite), json={"digest":"a"*64, "engine":False}, timeout=5).status_code == 422
# Run the shipped installer with isolated HOME, stub systemd and a non-interactive input.
home = root / "home"
home.mkdir()
systemctl = home / "systemctl"
systemctl.write_text('#!/bin/sh\n[ "$2" != cat ]\n')
systemctl.chmod(0o700)
script = requests.get(url+"install", timeout=5)
script.raise_for_status()
installer = home / "install"
installer.write_text(script.text.replace(" </dev/tty",""))
subprocess.run(["bash",installer,endpoint,"true"], input=invite["ticket"]+"\n", text=True,
               env=dict(os.environ, HOME=str(home), PATH=str(home)+":"+os.environ["PATH"]),check=True)
folder = home / ".local/share/meridian-agent"
assert (folder / "token").stat().st_mode & 0o077 == 0
assert requests.post(url+"register", headers=auth(invite), json={"digest":"b"*64,"engine":True},timeout=5).status_code == 401
assert requests.post(url+"binary", headers=auth(invite),timeout=5).status_code == 401
admin(user,"dockerhost",renew,409)
proc = subprocess.Popen([folder/"meridian","agent",endpoint,folder/"token"])
try:
    for _ in range(60):
        hosts = admin(user, "compose", context)["hosts"]
        row = next(h for h in hosts if h["id"] == host["host"])
        if row["online"]:
            break
        time.sleep(0.25)
    assert row["agent"] and row["bound"] and fixture in row["projects"]
    def inventory():
        return admin(user,"docker",host)["containers"]
    rows=inventory()
    assert rows and all(set(c) == {"id","name","state","actions","image"} for c in rows)
    sample = next(c for c in rows if c["name"] == fixture+"-unchanged-1")
    action = dict(host, id=sample["id"], name=sample["name"], state="running", action="stop")
    admin(user,"dockeraction",dict(action,name="drift"),409)
    admin(user,"dockeraction",action)
    admin(user,"dockeraction",dict(action,state="exited",action="start"))
    assert next(c for c in inventory() if c["id"]==sample["id"])["state"]=="running"
    print("Agent installer, single-use enrollment, discovery, Docker list/stop/start passed")
finally:
    proc.terminate()
    proc.wait(timeout=10)
    admin(user,"dockerhost",dict(host,op="delete"))
