"""Disposable SSH peer. Never bind externally or execute a client-supplied command."""

import base64
import hashlib
import http.server
import io
import json
import logging
import os
from pathlib import Path
import secrets
import shlex
import socket
import ssl
import subprocess
import threading
import time

import nacl.public
import paramiko
import requests
from integration import admin, session
from terminal_peer import Shell
from openssh_peer import openssh

logging.getLogger("paramiko").setLevel(logging.CRITICAL)
stack = Path(os.environ["MERIDIAN_SANDBOX_DIR"]).name
assert (
    stack.startswith("meridian-test-")
    and os.environ["MERIDIAN_MACHINE_BIND"] == "127.0.0.1:16622"
)
home = Path(os.environ["MERIDIAN_SANDBOX_DIR"]) / ("remote-" + secrets.token_hex(4))
home.mkdir(mode=0o700)
server = stack + "-server-1"


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True).strip()


bridge = json.loads(
    docker("inspect", "-f", "{{json .NetworkSettings.Networks}}", server)
)[stack + "_default"]
binary_hash = docker("exec", server, "sha256sum", "/usr/local/bin/meridian").split()[0]
passwd = secrets.token_hex()
key = paramiko.ECDSAKey.generate()
hostkey = paramiko.ECDSAKey.generate()
identity = io.StringIO()
key.write_private_key(identity)
commands = {}
for file in ("check.sh", "manage.sh"):
    text = Path("backend/crates/infra/src/ssh", file).read_text()
    commands["bash -c " + shlex.quote(text)] = file


class Peer(Shell, paramiko.ServerInterface):
    def get_allowed_auths(self, username):
        return "password,publickey"

    def check_auth_password(self, username, password):
        if username == "fixture" and password == passwd:
            return paramiko.AUTH_SUCCESSFUL
        return paramiko.AUTH_FAILED

    def check_auth_publickey(self, username, pub):
        if username == "fixture" and pub == key:
            return paramiko.AUTH_SUCCESSFUL
        return paramiko.AUTH_FAILED

    def check_channel_request(self, kind, chanid):
        return (
            paramiko.OPEN_SUCCEEDED
            if kind == "session"
            else paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED
        )

    def check_channel_exec_request(self, channel, command):
        file = commands.get(command.decode())
        if not file:
            print("Unexpected SSH command", flush=True)
            return False
        threading.Thread(target=run, args=(file, channel), daemon=True).start()
        return True


class Callback(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path not in (
            "/internal/v1/compose/" + op
            for op in ("install", "register", "next", "finish")
        ):
            self.send_error(404)
            return
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        r = requests.request(
            self.command,
            "http://127.0.0.1:16622" + self.path,
            data=body,
            headers={
                "Content-Type": "application/json",
                "Authorization": self.headers.get("Authorization", ""),
            },
            timeout=12,
        )
        self.send_response(r.status_code)
        self.send_header("Content-Length", str(len(r.content)))
        self.end_headers()
        try:
            self.wfile.write(r.content)
        except (BrokenPipeError, ssl.SSLEOFError, ConnectionResetError):
            pass

    do_POST = do_GET


cert = home / "tls.pem"
subprocess.run(
    [
        "openssl",
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
        "-addext",
        "basicConstraints=critical,CA:FALSE",
        "-keyout",
        str(home / "tls.key"),
        "-out",
        str(cert),
    ],
    stderr=subprocess.DEVNULL,
    check=True,
)
tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain(cert, home / "tls.key")
proxy = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Callback)
proxy.socket = tls.wrap_socket(proxy.socket, server_side=True)
url = "https://127.0.0.1:" + str(proxy.server_port)
threading.Thread(target=proxy.serve_forever, daemon=True).start()
# No changes to the operator's actual user service.
cmd = home / "systemctl"
cmd.write_text('#!/bin/sh\n[ "$2" != cat ]\n')
cmd.chmod(0o700)
linger = home / "loginctl"
linger.write_text("#!/bin/sh\necho yes\n")
linger.chmod(0o700)
env = dict(
    HOME=str(home),
    PATH=str(home) + ":/usr/local/bin:/usr/bin:/bin",
    CURL_CA_BUNDLE=str(cert),
    SSL_CERT_FILE=str(cert),
)
agent = None


def stop():
    global agent
    if agent:
        agent.terminate()
        agent.wait(8)
        agent = None


def run(file, channel):
    global agent
    payload = b"".join(iter(lambda: channel.recv(65536), b""))
    if file == "manage.sh":
        op = payload.split(b" ", 1)[0]
        if op in (b"install", b"update"):
            binary = payload.split(b"\n", 4 if op == b"install" else 1)[-1]
            assert hashlib.sha256(binary).hexdigest() == binary_hash
        stop()
    status = subprocess.run(
        ["bash", "backend/crates/infra/src/ssh/" + file],
        input=payload,
        env=env,
        timeout=40,
    ).returncode
    if file == "manage.sh" and status == 0 and op != b"uninstall":
        root = home / ".local/share/meridian-agent"
        assert url in (home / ".config/systemd/user/meridian-agent.service").read_text()
        agent = subprocess.Popen(
            [root / "meridian", "agent", url, root / "token"], env=env
        )
    channel.send_exit_status(status)
    channel.close()


def serve(listener):
    while True:
        conn, addr = listener.accept()
        if addr[0] != bridge["IPAddress"]:
            conn.close()
            continue
        threading.Thread(target=accept_peer, args=(conn,), daemon=True).start()


def accept_peer(conn):
    peer = paramiko.Transport(conn)
    peer.add_server_key(hostkey)
    try:
        peer.start_server(server=Peer())
        channels = []
        while peer.is_active():
            channel = peer.accept(0.2)
            if channel is not None:
                channels.append(channel)
    except (EOFError, paramiko.SSHException):
        pass
    finally:
        peer.close()


listener = socket.socket()
listener.bind((bridge["Gateway"], 0))
listener.listen()
threading.Thread(target=serve, args=(listener,), daemon=True).start()
ctx = {"deployment": "local-test"}
user = session("developer")


def catalog():
    return admin(user, "servers", ctx)


def ssh(op, expected=200, **kwargs):
    return admin(user, "ssh", dict(ctx, op=op, **kwargs), expected)


def encrypt(kind, secret):
    box = nacl.public.SealedBox(
        nacl.public.PublicKey(bytes.fromhex(catalog()["input_key"]))
    )
    return box.encrypt(
        json.dumps(dict(username="fixture", kind=kind, secret=secret)).encode()
    ).hex()


def step(op, params):
    result = ssh(op, **params)
    stage = result["stage"]
    for _ in range(40):
        if stage not in ("checking", "uploading", "discovering"):
            break
        stage = admin(
            user,
            "servers",
            dict(ctx, host=result["id"], wait=result["task"], stage=stage),
        )["stage"]
    assert stage == "done", (op, stage)
    return next(h for h in catalog()["hosts"] if h["id"] == result["id"])


target = dict(ip=bridge["Gateway"], port=listener.getsockname()[1])
admin(session("observer"), "servers", ctx, 403)
admin(session("observer"), "ssh", dict(ctx, op="fingerprint", **target), 403)
ssh("fingerprint", 422, ip="127.0.0.1", port=22)
ssh("settings", 422, origins=["http://example.com"])
ssh("settings", origins=["https://127.0.0.1:1", url])
pin = ssh("fingerprint", **target)["pin"]
assert pin == "SHA256:" + base64.b64encode(
    hashlib.sha256(hostkey.asbytes()).digest()
).decode().rstrip("=")
temporary = encrypt("password", passwd)
ssh("test", 422, **target, pin="untrusted", sealed=temporary)
assert ssh("test", **target, pin=pin, sealed=temporary)["shell"]
name = home.name
baseline = catalog()["credentials"]
ssh("save", 422, **target, pin=pin, name=name, save_credential=True,
    sealed=encrypt("password", secrets.token_hex()))
ssh("save", 422, **target, pin="untrusted", name=name, save_credential=True, sealed=temporary)
assert catalog()["credentials"] == baseline
credential = ssh("credential", name=name, sealed=encrypt("key", identity.getvalue()))[
    "id"
]
params = dict(
    target, pin=pin, name=name, credential=credential, credential_revision="1"
)
try:
    ssh("test", **params)
    if os.environ.get("MERIDIAN_SSH_BROWSER") == "1":
        fixture_password = home / "fixture-password"
        fixture_password.write_text(passwd)
        fixture_password.chmod(0o600)
        subprocess.run(
            [
                "node_modules/.bin/playwright",
                "test",
                "tests/ssh.spec.ts",
                "--output=" + str(home / "results"),
                "--reporter=list",
            ],
            cwd="frontend/apps/console",
            check=True,
            env=dict(
                os.environ,
                MERIDIAN_SSH_FIXTURE=name,
                MERIDIAN_SSH_PASSWORD_FILE=str(fixture_password),
                MERIDIAN_SSH_TEST_IP=target["ip"],
                MERIDIAN_SSH_TEST_PORT=str(target["port"]),
                MERIDIAN_SSH_TEST_PIN=pin,
            ),
        )
        snapshot = catalog()
        h = next(h for h in snapshot["hosts"] if h["name"] == name)
        linked = next(c for c in snapshot["credentials"] if c["id"] == h["credential"])
        assert linked["kind"] == "password" and linked["uses"] == 1
        assert len(snapshot["credentials"]) == len(baseline) + 2
        # Failed task creation must roll back both the new credential and the host update.
        current = dict(target, host=h["id"], revision=h["revision"], ssh_revision=h["ssh_revision"],
                       name=name, pin=pin, sealed=temporary, save_credential=True)
        ssh("install", 409, **current)
        assert catalog()["credentials"] == snapshot["credentials"]
        # Rebind to the original library key without changing it or deleting the saved password.
        ssh("save", **params, host=h["id"], revision=h["revision"], ssh_revision=h["ssh_revision"])
        h = next(host for host in catalog()["hosts"] if host["id"] == h["id"])
        assert h["credential"] == credential
        ssh("save", 409, **current)
        assert len(catalog()["credentials"]) == len(snapshot["credentials"])
        ssh("delete_credential", credential=linked["id"], revision=linked["revision"])
    else:
        h = step("install", params)
    assert h["online"] and h["managed"] and h["projects"] and h["version"]
    ref = dict(host=h["id"], revision=h["revision"])
    grant = dict(ctx, **ref, ssh_revision=h["ssh_revision"], credential_revision="1")
    admin(session("observer"), "terminal", grant, 403)
    admin(user,"terminal",grant,422)
    admin(user, "terminal", dict(grant, deployment="different"), 403)
    admin(user, "terminal", dict(grant, ssh_revision="999"), 409)
    if os.environ.get("MERIDIAN_SSH_BROWSER") == "1":
        with openssh(stack, home, docker) as (terminal, private):
            observed = ssh("fingerprint", ip=terminal["ip"], port=22)
            assert observed["pin"] == terminal["pin"]
            # The older console sent sealed inputs without a persistence flag.
            before = catalog()["credentials"]
            legacy = ssh("save", **terminal, sealed=encrypt("key", private))
            assert not legacy["credential"] and catalog()["credentials"] == before
            subprocess.run(
                [
                    "node_modules/.bin/playwright",
                    "test",
                    "tests/terminal.spec.ts",
                    "--output=" + str(home / "terminal-tests"),
                    "--reporter=list",
                ],
                cwd="frontend/apps/console",
                check=True,
                env=dict(os.environ, MERIDIAN_SSH_FIXTURE=terminal["name"],
                         MERIDIAN_SSH_KEY_FILE=str(home / "terminal")),
            )
            snapshot = catalog()
            linked = next(h["credential"] for h in snapshot["hosts"] if h["id"] == legacy["id"])
            assert len(snapshot["credentials"]) == len(before) + 1
            assert any(c["id"] == linked and c["kind"] == "key" and c["uses"] == 1
                       for c in snapshot["credentials"])
            assert "PRIVATE KEY" not in json.dumps(snapshot)
        # Audit must contain connection metadata only, never terminal I/O.
        events = docker(
            "exec",
            stack + "-pg",
            "psql",
            "-U",
            "postgres",
            "-d",
            "meridian",
            "-Atc",
            "SELECT action,metadata FROM audit_events WHERE action LIKE 'terminal.%'",
        )
        ssh_events = docker("exec", stack + "-pg", "psql", "-U", "postgres", "-d", "meridian",
                            "-Atc", "SELECT metadata FROM audit_events WHERE action LIKE 'ssh.%'")
        assert passwd not in ssh_events and "PRIVATE KEY" not in ssh_events and "sealed" not in ssh_events
        assert "terminal.open" in events and "terminal.close" in events
        assert (
            "stty size" not in events and passwd not in events and "20+37" not in events
        )
    assert admin(user, "docker", dict(ctx, **ref))["containers"]
    assert any(
        c["id"] == h["id"] and c["online"] for c in admin(user, "compose", ctx)["hosts"]
    )
    ssh("test", 409, **params, **ref, ssh_revision="999")
    ssh("delete_credential", 422, credential=credential, revision="1")
    ssh("credential", name=name, credential=credential, revision="1", sealed=temporary)
    ssh("test", 409, **params)
    params.update(ref, credential_revision="2")
    for op in ("restart", "update", "uninstall"):
        h = step(op, dict(params, ssh_revision=h["ssh_revision"]))
    assert not h["bound"] and not h["managed"]
    admin(user, "dockerhost", dict(ctx, op="delete", **ref))
    ssh("delete_credential", credential=credential, revision="2")
    assert passwd not in json.dumps(catalog())
    print(
        "SSH password/key, fingerprint, enrollment, TLS fallback, discovery and lifecycle passed"
    )
finally:
    stop()
    proxy.shutdown()
