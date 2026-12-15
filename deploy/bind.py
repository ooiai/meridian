#!/usr/bin/env python3
"""Trusted deployment command. Provision a new cluster and its first profile or add replicas."""

import os
import json
import uuid
import argparse
import subprocess
import socket
import re
from urllib.parse import urlsplit
from pathlib import Path

os.umask(0o077)


def command(action, payload):
    return json.loads(
        subprocess.check_output(
            [os.environ.get("MERIDIAN_BIN", "meridian"), action, args.login],
            input=json.dumps(payload).encode(),
        )
    )


def write(path, value):
    with path.open("x") as f:
        f.write(value)


def create(bundle):
    rules = {}
    for name, data in bundle["sets"].items():
        fields = {}
        for key, value in data.items():
            hot = name == "messaging" and key in ["from_name", "subject_prefix"]
            restart = name == "messaging" and key in ["sms_sign", "sms_template"]
            kind = (
                "string"
                if hot or restart
                else {list: "array", dict: "object"}[type(value)]
            )
            fields[key] = dict(
                kind=kind,
                nullable=hot,
                editable=hot or restart,
                mode="hot" if hot else "restart" if restart else "coordinated",
            )
            if restart:
                fields[key].update(min=1, max=128)
            if hot:
                fields[key]["max"] = 128
        rules[name] = dict(required=True, fields=fields)
    cluster = command(
        "provision",
        dict(
            login=args.login,
            op="create",
            project=args.project,
            application="monolith",
            environment=args.environment,
            cluster=args.cluster,
            production=args.production,
            version="1",
            schema=rules,
        ),
    )
    cid = cluster["scope"]["cluster"]
    print("Created cluster", cid, flush=True)
    if args.production:
        command(
            "provision",
            dict(
                op="grant",
                login=args.login,
                project=args.project,
                cluster_id=cid,
                hours=args.hours,
                capabilities=["read", "import", "activate", "issue", "audit"],
            ),
        )
        command(
            "provision",
            dict(
                op="inventory",
                login=args.login,
                project=args.project,
                cluster_id=cid,
                hours=args.hours,
                builds={args.build: [cluster["contract"]]},
            ),
        )
    req = dict(
        cluster_id=cid,
        request_id=uuid.uuid4().hex,
        expected_release_id=None,
        sets=bundle["sets"],
        reason="First isolated deployment",
    )
    req["preview_token"] = command("preview", req)["preview_token"]
    release = command("publish", req)
    if release["event"] == "prepared":
        command(
            "activate",
            dict(
                cluster_id=cid,
                pending_id=release["release_id"],
                expected_release_id=None,
                request_id=uuid.uuid4().hex,
                drained=True,
            ),
        )
    return cid


def bind(cid, bundle, slot):
    name = f"{args.instance}-{slot}"
    profile = args.directory / (name + ".json")
    secret = args.directory / (name + ".secret")
    if (
        profile.exists()
        or secret.exists()
        or (args.directory / (name + ".id")).exists()
    ):
        raise SystemExit("slot already exists")
    cred = command(
        "credential", dict(op="issue", cluster_id=cid, instance=name, hours=args.hours)
    )
    if cred.pop("production") != args.production:
        command(
            "credential",
            dict(
                op="revoke", cluster_id=cid, instance=name, public_id=cred["public_id"]
            ),
        )
        raise SystemExit("environment protection mismatch")
    write(secret, cred.pop("credential"))
    public = cred.pop("public_id")
    write(args.directory / (name + ".id"), public)
    print("Issued", name, public, flush=True)
    contract = cred.pop("contract")
    cred.update(
        endpoint=args.endpoint,
        credential_file=str(Path(args.mount or args.directory.resolve()) / secret.name),
        supported=[contract],
    )
    deployment = json.loads(json.dumps(bundle["deployment"]))
    if deployment.get("observability", {}).get("metrics_bind") and not args.mount:
        address, port = deployment["observability"]["metrics_bind"].rsplit(":", 1)
        deployment["observability"]["metrics_bind"] = (
            f"{address}:{int(port) + slot - 1}"
        )
    deployment["server"].update(
        port=args.port + (slot - 1 if not args.mount else 0),
        host="0.0.0.0" if args.mount else "127.0.0.1",
    )
    if deployment.get("cluster_monitor"):
        deployment["cluster_monitor"]["instance_id"] = name
    write(
        profile,
        json.dumps(
            dict(
                client=cred,
                deployment=deployment,
                resources_sha256=bundle["resources_sha256"],
            )
        ),
    )
    print("Profile", profile)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("bundle", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--login", required=True)
    parser.add_argument("--project", default="stackloom")
    parser.add_argument("--environment", default="development")
    parser.add_argument("--cluster", default="default")
    parser.add_argument("--production", action="store_true")
    parser.add_argument("--existing")
    parser.add_argument("--build", help="verified production build ID")
    parser.add_argument(
        "--template",
        type=Path,
        help="write a deployment-only template without the shared sets",
    )
    parser.add_argument("--endpoint", default="http://127.0.0.1:6622")
    parser.add_argument("--port", type=int, default=6620)
    parser.add_argument("--count", type=int, default=1)
    parser.add_argument("--start", type=int, default=1)
    parser.add_argument("--instance", default="dev")
    parser.add_argument("--mount")
    parser.add_argument("--hours", type=int, default=24)
    args = parser.parse_args()
    if args.production and not args.existing and not args.build:
        parser.error("production bootstrap requires --build")
    if (
        not re.fullmatch("[a-z][a-z0-9-]{0,55}", args.instance)
        or not 1 <= args.hours <= 720
    ):
        parser.error("invalid instance name or lifetime")
    url = urlsplit(args.endpoint)
    if (
        not url.hostname
        or url.username
        or url.password
        or url.query
        or url.fragment
        or url.path not in ("", "/")
    ):
        parser.error("expected machine origin without path, query or user information")
    if url.scheme != "https" and (
        url.scheme != "http"
        or url.hostname not in ("127.0.0.1", "localhost", "::1")
        or args.mount
    ):
        parser.error("remote and container endpoints require https")
    if args.production and not args.endpoint.startswith("https://"):
        parser.error("production requires TLS")
    if not 1 <= args.start or not 1 <= args.count <= 1000:
        parser.error("invalid slot range")
    if not args.mount:
        for i in range(args.start, args.start + args.count):
            port = args.port + i - 1
            try:
                with socket.socket() as probe:
                    probe.bind(("127.0.0.1", port))
            except (OSError, OverflowError):
                parser.error(
                    f"local port {port} unavailable, choose --port before issuing credentials"
                )
    args.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    bundle = json.loads(args.bundle.read_text())
    if args.template:
        write(
            args.template,
            json.dumps({k: bundle[k] for k in ("deployment", "resources_sha256")}),
        )
    cid = args.existing or create(bundle)
    for slot in range(args.start, args.start + args.count):
        bind(cid, bundle, slot)
