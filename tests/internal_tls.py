"""Real TLS handshakes, restricted to the disposable Compose test stack."""

import os
from pathlib import Path
import socket
import ssl
import subprocess
import time

sandbox = Path(os.environ["MERIDIAN_SANDBOX_DIR"])
assert sandbox.name.startswith("meridian-test-") and str(sandbox).startswith(
    "/tmp/meridian-compose."
)
root = sandbox / "mtls"


def address(role):
    return subprocess.check_output(
        [
            "docker",
            "inspect",
            "-f",
            '{{(index .NetworkSettings.Networks "'
            + sandbox.name
            + '_default").IPAddress}}',
            sandbox.name + "-" + role + "-1",
        ],
        text=True,
    ).strip()


backend = address("server")
console = address("console")
targets = {
    "server": (backend, 7621),
    "meridian-machine": (backend, 7622),
    "meridian-console": (console, 9608),
}


def connect(host, role, path, *, sni=None, old=False):
    ctx = ssl.create_default_context(cafile=str(root / "edge/current/services-ca.pem"))
    if old:
        ctx.maximum_version = ssl.TLSVersion.TLSv1_2
    if role:
        key = root / role / "current" / role
        ctx.load_cert_chain(key.with_suffix(".pem"), key.with_suffix(".key"))
    with socket.create_connection(targets[host], timeout=4) as sock:
        with ctx.wrap_socket(sock, server_hostname=sni or host) as client:
            client.sendall(
                f"GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n".encode()
            )
            data = client.recv(500)
            if not data:
                raise ssl.SSLError("peer rejected client")
            assert client.version() == "TLSv1.3"
            return int(data.split()[1]), client.getpeercert()["serialNumber"]


def deny(*args, **kw):
    try:
        connect(*args, **kw)
    except (ssl.SSLError, ConnectionResetError, BrokenPipeError):
        return
    raise AssertionError("unexpected authorization")


def valid():
    serials = []
    for host, role, path in cases:
        status, serial = connect(host, role, path)
        assert status == 200 or (host == "meridian-console" and status == 307), (
            host,
            status,
        )
        serials.append(serial)
    return serials


cases = [
    ("server", "console", "/ready"),
    ("meridian-console", "edge", "/?tab=servers"),
    ("meridian-machine", "edge", "/internal/v1/compose/install"),
]
before = valid()
for host, role, path in cases:
    deny(host, None, path)
    deny(host, "console" if role == "edge" else "edge", path)
    deny(host, role, path, sni="mismatch.invalid")
    deny(host, role, path, old=True)
for path in (
    "/internal/v1/config/enroll",
    "/internal/v1/compose/other",
    "/ready",
    "/config/terminal",
):
    assert connect("meridian-machine", "edge", path)[0] == 404
assert connect("server", "console", "/internal/v1/compose/install")[0] == 404


def run(*args):
    subprocess.run(["python3", "deploy/pki.py", str(root), *args], check=True)


run()
assert valid() == before
run("--renew")
for _ in range(25):
    if all(x != y for x, y in zip(valid(), before)):
        break
    time.sleep(0.25)
else:
    raise AssertionError("TLS rotation did not apply")
print("PASS mTLS peers, certificate/role rejection, protocol, routes, hot renewal")
