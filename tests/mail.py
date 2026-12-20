"""End-to-end isolated StackLoom SMTP acceptance. Only generated .test recipients."""

import email
import email.policy
import os
import socketserver
import ssl
import subprocess
import threading
import time
import uuid
import json
import requests
from pathlib import Path
from urllib.parse import unquote, urlsplit
from integration import admin, session, request

assert os.environ["MERIDIAN_DEPLOYMENT"].startswith("local-test")
lab = Path(".lab").resolve()
records = []


class Mail(socketserver.StreamRequestHandler):
    def handle(self):
        self.wfile.write(b"220 localhost ESMTP\r\n")
        while line := self.rfile.readline():
            op = line.split()[0].upper()
            if op == b"EHLO":
                self.wfile.write(b"250-localhost\r\n250 STARTTLS\r\n")
            elif op == b"STARTTLS":
                self.wfile.write(b"220 ready\r\n")
                stream = tls.wrap_socket(self.connection, server_side=True)
                self.rfile = stream.makefile("rb")
                self.wfile = stream.makefile("wb", buffering=0)
            elif op == b"DATA":
                self.wfile.write(b"354 data\r\n")
                data = []
                while part := self.rfile.readline():
                    if part == b".\r\n":
                        break
                    data.append(part)
                msg = email.message_from_bytes(
                    b"".join(data), policy=email.policy.default
                )
                records.append((str(msg["from"]), str(msg["subject"])))
                self.wfile.write(b"250 ok\r\n")
            elif op == b"QUIT":
                self.wfile.write(b"221 bye\r\n")
                break
            else:
                self.wfile.write(b"250 ok\r\n")


def send(base, tag, i):
    calls = [
        ("/auth/signup/send_code", "contact"),
        ("/auth/signin/recover/send_code", "account"),
        ("/sys/email/captcha", "email"),
    ]
    for j, (path, key) in enumerate(calls):
        account = f"test{uuid.uuid4().hex[:12]}@example.test"
        if j == 1:
            sql = f"INSERT INTO users(id,username,email,password_hash) VALUES({uuid.uuid4().int % 2**62},'{account}','{account}','fixture-only')"
            subprocess.run(
                [
                    "psql",
                    "-X",
                    "-h",
                    "127.0.0.1",
                    "-p",
                    str(database.port),
                    "-d",
                    "stackloom_test",
                    "-U",
                    "postgres",
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-c",
                    sql,
                ],
                env={**os.environ, "PGPASSWORD": unquote(database.password)},
                check=True,
                stdout=subprocess.DEVNULL,
            )
        headers = {
            "x-real-ip": "127.0.0.1",
            "x-client-id": profile["client_id"],
            "Authorization": "Basic " + profile["basic_tag"],
        }
        code = request()
        for url, payload in [
            ("/sys/captcha/slider", dict(code=code, account=account)),
            (path, {key: account, "channel": "email", "code": code}),
        ]:
            r = requests.post(base + url, json=payload, headers=headers, timeout=8)
            if not r.ok:
                raise RuntimeError((url, r.status_code))
        assert len(records) == i * 3 + j + 1, (
            path,
            len(records),
            list(r.json()) if r.content else None,
        )
        sender, subject = records[-1]
        assert tag in subject and tag in sender
        print("PASS", path, "actual From and Subject", tag, flush=True)


tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain(lab / "server.pem", lab / "server.key")
os.umask(0o077)
with socketserver.ThreadingTCPServer(("127.0.0.1", 0), Mail) as smtp:
    threading.Thread(target=smtp.serve_forever, daemon=True).start()
    import yaml

    cfg = yaml.safe_load((lab / "fixture.yml").read_text())
    database = urlsplit(cfg["base-database"]["url"])
    assert database.hostname == "127.0.0.1" and database.path == "/stackloom_test"
    center = urlsplit(Path(os.environ["MERIDIAN_DATABASE_FILE"]).read_text().strip())
    assert database.port and database.port == center.port and database.password
    profile = cfg["auth-clients"][0]
    cfg["email"].update(
        debug=False,
        smtp_host="localhost",
        smtp_port=smtp.server_address[1],
        from_name="Before",
        subject_prefix="Before",
    )
    cfg["server"]["prefix"] = "kme-mail"
    (lab / "mail.yml").write_text(yaml.safe_dump(cfg))
    binary = os.environ["MONOLITH"]
    bundle = lab / ("mail-" + request() + ".json")
    subprocess.run([binary, "meridian-import", lab / "mail.yml", bundle], check=True)
    folder = lab / request()
    subprocess.run(
        [
            "/usr/bin/python3",
            "deploy/bind.py",
            bundle,
            folder,
            "--project",
            "smtp-" + request()[:8],
            "--login",
            "developer",
            "--endpoint",
            "http://127.0.0.1:36622",
            "--port",
            "36624",
        ],
        check=True,
    )
    path = folder / "dev-1.json"
    cid = json.loads(path.read_text())["client"]["scope"]["cluster"]
    proc = subprocess.Popen(
        [binary],
        env={
            **os.environ,
            "SSL_CERT_FILE": str(lab / "ca.pem"),
            "STACKLOOM_CONFIG_SOURCE": "meridian",
            "STACKLOOM_CLIENT_BOOTSTRAP": str(path),
        },
        stdout=(lab / "mail.log").open("w"),
        stderr=subprocess.STDOUT,
    )
    try:
        base = "http://127.0.0.1:36624"
        for _ in range(80):
            if proc.poll() is not None:
                raise RuntimeError("startup")
            try:
                if requests.get(base + "/ping", timeout=0.5).ok:
                    break
            except requests.RequestException:
                pass
            time.sleep(0.1)
        s = session("developer")
        send(base, "Before", 0)
        payload = dict(
            cluster_id=cid,
            request_id=request(),
            reason="SMTP acceptance",
            expected_release_id=admin(s, "current", dict(cluster_id=cid))["current"],
            changes={"messaging": {"from_name": "After", "subject_prefix": "After"}},
        )
        payload["preview_token"] = admin(s, "preview", payload)["preview_token"]
        admin(s, "publish", payload)
        for _ in range(100):
            items = admin(s, "instances", dict(cluster_id=cid))["items"]
            if items and items[0]["applied"] == "2":
                break
            time.sleep(0.1)
        send(base, "After", 1)
    finally:
        proc.terminate()
        proc.wait(timeout=10)
        smtp.shutdown()
