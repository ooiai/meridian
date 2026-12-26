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

import binding_identity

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


def legacy_rules(bundle):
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
    return rules


def create(bundle):
    rules = bundle.get("schema") or legacy_rules(bundle)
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
            version="2" if "schema" in bundle else "1",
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


def bind(target, bundle, slot):
    cid = target["scope"]["cluster"]
    name = f"{args.instance}-{slot}"
    profile = args.directory / (name + ".json")
    slot_dir = args.directory / name if args.mount else args.directory
    secret = slot_dir / (name + ".secret")
    if (
        profile.exists()
        or profile.with_suffix(".identity").exists()
        or (args.mount and slot_dir.exists())
        or secret.exists()
        or (args.directory / (name + ".id")).exists()
    ):
        raise SystemExit("slot already exists")
    cred = command(
        "credential", dict(op="issue", cluster_id=cid, instance=name, hours=args.hours)
    )
    if (
        cred.pop("production") != args.production
        or cred["scope"] != target["scope"]
        or cred["deployment"] != target["deployment"]
        or cred["instance"] != name
    ):
        command(
            "credential",
            dict(
                op="revoke", cluster_id=cid, instance=name, public_id=cred["public_id"]
            ),
        )
        raise SystemExit("environment protection or binding mismatch")
    if args.mount:
        slot_dir.mkdir(mode=0o700)
    write(secret, cred.pop("credential"))
    public = cred.pop("public_id")
    write(secret.with_suffix(".id"), public)
    print("Issued", name, public, flush=True)
    contract = cred.pop("contract")
    cred.update(
        endpoint=args.endpoint,
        credential_file=str(
            (Path(args.mount) / "keys" if args.mount else args.directory.resolve())
            / secret.name
        ),
        supported=[contract],
    )
    deployment = json.loads(json.dumps(bundle["deployment"]))
    if deployment.get("observability", {}).get("metrics_bind") and not args.mount:
        address, port = deployment["observability"]["metrics_bind"].rsplit(":", 1)
        deployment["observability"]["metrics_bind"] = (
            f"{address}:{int(port) + slot - 1}"
        )
    if not args.preserve_server:
        deployment["server"].update(
            port=args.port + (slot - 1 if not args.mount else 0),
            host="0.0.0.0" if args.mount else "127.0.0.1",
        )
    if deployment.get("cluster_monitor"):
        deployment["cluster_monitor"]["instance_id"] = name
    overrides = {}
    if not args.preserve_server:
        overrides["server"] = deployment["server"]
    if deployment.get("cluster_monitor"):
        overrides["cluster_monitor"] = dict(instance_id=name)
    if slot > 1 and deployment.get("observability", {}).get("metrics_bind") and not args.mount:
        overrides["observability"] = dict(metrics_bind=deployment["observability"]["metrics_bind"])
    write(
        profile,
        json.dumps(
            dict(
                client=cred,
                deployment=deployment,
                **({"overrides": overrides} if contract["version"] == "2" else {}),
                resources_sha256=bundle["resources_sha256"],
            )
        ),
    )
    binding_identity.save(profile, cred, target)
    print("Profile", profile)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("bundle", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--login", required=True)
    parser.add_argument("--project", help="project code, required for new clusters")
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
    server = parser.add_mutually_exclusive_group()
    server.add_argument("--port", type=int)
    server.add_argument(
        "--preserve-server",
        action="store_true",
        help="prepare one local replacement with the original host and port before stopping it",
    )
    parser.add_argument("--count", type=int, default=1)
    parser.add_argument("--start", type=int, default=1)
    parser.add_argument("--instance", default="dev")
    parser.add_argument("--mount")
    parser.add_argument("--hours", type=int, default=24)
    args = parser.parse_args()
    if not args.existing and not args.project:
        parser.error("--project is required when creating a cluster")
    if args.project and not re.fullmatch("[a-z][a-z0-9-]{0,62}", args.project):
        parser.error("invalid project code")
    if args.preserve_server and (args.mount or args.production or args.count != 1):
        parser.error("--preserve-server requires one local development instance")
    if args.port is None:
        args.port = 6620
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
    if not args.mount and not args.preserve_server:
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
    target = binding_identity.lookup(args.login, args.existing or create(bundle))
    if args.project and target["names"]["project"] != args.project:
        parser.error("project does not match the selected cluster")
    for slot in range(args.start, args.start + args.count):
        bind(target, bundle, slot)
