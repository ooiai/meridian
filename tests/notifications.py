"""Disposable local-test only. Map all four DNS names to loopback in the API
container and set SSL_CERT_FILE to the throwaway fixture CA before startup.
"""

import base64
import email
import hashlib
import hmac
import json
import os
import socketserver
import ssl
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs
from integration import admin, bootstrap, cli, machine, request, requests, session

assert os.environ["MERIDIAN_DEPLOYMENT"] == "local-test"
assert os.environ["MERIDIAN_ADMIN_BIND"] == "127.0.0.1:36621"
tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain(os.environ["NOTIFY_CERT"], os.environ["NOTIFY_KEY"])
key, signing = request(), request()
received = []
reject = True


class Robot(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        path = urlsplit(self.path)
        query = parse_qs(path.query)
        data = json.loads(self.rfile.read(int(self.headers["content-length"])))
        if path.path == "/hook":
            assert query["token"] == [key]
            received.append(("webhook", data))
            code = 0
        else:
            assert data["msgtype"] == "text"
            text = data["text"]["content"]
            if path.path == "/robot/send":
                assert query["access_token"] == [key]
                stamp = query["timestamp"][0]
                digest = hmac.new(
                    signing.encode(), (stamp + "\n" + signing).encode(), hashlib.sha256
                )
                assert query["sign"] == [base64.b64encode(digest.digest()).decode()]
                received.append(("dingtalk", text))
                code = 0
            else:
                assert path.path == "/cgi-bin/webhook/send" and query["key"] == [key]
                received.append(("wecom", text))
                code = 1 if reject else 0
        self.send_response(200)
        self.send_header("Content-Length", str(len(json.dumps(dict(errcode=code)))))
        self.end_headers()
        self.wfile.write(json.dumps(dict(errcode=code)).encode())


class Mail(socketserver.StreamRequestHandler):
    def handle(self):
        self.wfile.write(b"220 test\r\n")
        while line := self.rfile.readline():
            if line.startswith(b"EHLO"):
                self.wfile.write(b"250-test\r\n250 AUTH PLAIN\r\n")
            elif line.startswith(b"AUTH PLAIN "):
                assert (
                    base64.b64decode(line.split()[2]).split(b"\0")[-1] == key.encode()
                )
                self.wfile.write(b"235 ok\r\n")
            elif line.startswith(b"DATA"):
                self.wfile.write(b"354 start\r\n")
                body = b""
                while (line := self.rfile.readline()) and line != b".\r\n":
                    body += line
                text = email.message_from_bytes(body).get_payload(decode=True).decode()
                received.append(("email", text))
                self.wfile.write(b"250 ok\r\n")
            elif line.startswith(b"QUIT"):
                self.wfile.write(b"221 bye\r\n")
                return
            else:
                self.wfile.write(b"250 ok\r\n")


socketserver.ThreadingTCPServer.allow_reuse_address = True
for server in (
    ThreadingHTTPServer(("127.0.0.1", 18443), Robot),
    socketserver.ThreadingTCPServer(("127.0.0.1", 18465), Mail),
):
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()

s = session("developer")
scope = bootstrap(s, "notify-" + request()[:8])
other = bootstrap(s, "notify-" + request()[:8])
args = dict(deployment="local-test", scope=scope)
cluster = dict(cluster_id=scope["cluster"])
admin(session("observer"), "notifications", args, 403)
admin(s, "notifications", dict(args, scope=dict(scope, project=other["project"])), 403)
admin(s, "notifications", dict(args, deployment="other"), 403)


def read():
    data = admin(s, "notifications", args)
    assert key not in json.dumps(data) and signing not in json.dumps(data)
    return data


def write(op, item, status=200):
    return admin(
        s, "notify", dict(args, revision=read()["revision"], op=op, item=item), status
    )


channels = dict(
    dingtalk=dict(
        url="https://oapi.dingtalk.com:18443/robot/send?access_token=" + key,
        secret=signing,
    ),
    wecom=dict(url="https://qyapi.weixin.qq.com:18443/cgi-bin/webhook/send?key=" + key),
    webhook=dict(url="https://hooks.test:18443/hook?token=" + key),
    email=dict(
        host="smtp.test",
        username="ops",
        port=18465,
        secret=key,
        sender="sender@example.org",
        recipient="recipient@example.org",
    ),
)
for url in ["http://hooks.test", "https://127.0.0.1", "https://user@hooks.test"]:
    write(
        "save-channel",
        dict(id="", kind="webhook", name="bad", enabled=True, url=url),
        422,
    )
ids = []
for kind, params in channels.items():
    item = dict(id="", name=kind, enabled=True, kind=kind, **params)
    cid = write("save-channel", item)["id"]
    ids.append(cid)
    write("save-channel", dict(item, id=cid, url="", secret=""))
    result = write("test-channel", dict(id=cid))
    assert result["result"] == ("rejected" if kind == "wecom" else "sent"), (
        kind,
        result,
    )
assert len(received) == 4 and all("Meridian" in str(data) for _, data in received)
admin(
    s,
    "notify",
    dict(args, revision="0", op="delete-channel", item=dict(id=ids[0])),
    409,
)
assert not admin(s, "notifications", dict(args, scope=other))["channels"]
audit = json.dumps(admin(s, "audit", cluster))
assert key not in audit and signing not in audit
print(
    "PASS TLS SMTP with auth, HTTPS webhook, signed DingTalk, WeCom error code, scope, redaction, revision",
    flush=True,
)
received.clear()
cred = cli("credential", dict(**cluster, instance="probe", op="issue", hours=1))
rule = dict(
    id="",
    name="Ops",
    channels=ids,
    events=["urgent"],
    enabled=True,
    recovery=True,
    minutes=0,
)
write("save-rule", dict(rule, channels=["other"]), 422)
paused = dict(id=ids[2], name="webhook", kind="webhook", enabled=False, url="")
write("save-channel", paused)
write("save-rule", dict(rule, channels=[ids[2]]), 422)
write("save-channel", dict(paused, enabled=True))
rule["id"] = write("save-rule", rule)["id"]
write("save-channel", paused, 422)
write("delete-channel", dict(id=ids[0]), 409)


def wait_for(event, count=4):
    for _ in range(170):
        rows = [
            r
            for r in read()["history"]
            if r["event"] == event and r["result"] == "sent"
        ]
        if len(rows) >= count:
            return
        time.sleep(0.5)
    raise AssertionError(event)


wait_for("alert", 3)
assert len(received) == 4 and any(
    r["event"] == "alert" and r["result"] == "rejected" for r in read()["history"]
)
reject = False
wait_for("alert")
assert len(received) == 5 and received[-1][0] == "wecom"
print("PASS only rejected receiver retried after 60s", flush=True)
hook = next(d for k, d in received if k == "webhook")
assert (
    hook["alerts"] == [dict(event="urgent", instance="probe")]
    and hook["scope"] == scope
)
cli(
    "credential",
    dict(**cluster, instance="probe", op="revoke", public_id=cred["public_id"]),
)
wait_for("recovery")
assert len(received) == 9
print(
    "PASS background alert, duplicate suppression, recovery across four channels",
    flush=True,
)
cred = cli("credential", dict(**cluster, instance="worker", op="issue", hours=240))
report = dict(
    scope=scope,
    deployment="local-test",
    instance="worker",
    run_id=request(),
    build="test",
    supported=[cred["contract"]],
    status="apply_failed",
    observed="1",
    applied="1",
)
assert requests.post(
    machine + "report",
    headers={"Authorization": "Bearer " + cred["credential"]},
    json=report,
    timeout=6,
).ok
write("save-rule", dict(rule, events=["apply_failed"], channels=[ids[2]]))
wait_for("alert", 5)
assert received[-1][1]["alerts"] == [dict(event="apply_failed", instance="worker")]
write("delete-rule", dict(id=rule["id"]))
for cid in ids:
    write("delete-channel", dict(id=cid))
assert not read()["rules"] and not read()["channels"]
print(
    "PASS instance failure, rule edit, referenced channel guard and cleanup", flush=True
)
