"""Render per-slot Docker Compose configuration to stdout. No secrets in the output."""

import argparse
import json
import re
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("directory", type=Path)
parser.add_argument("--instance", default="dev")
parser.add_argument("--count", type=int, required=True)
parser.add_argument("--image", required=True)
parser.add_argument("--port", type=int, default=6620)
args = parser.parse_args()
if (
    not re.fullmatch("[a-z][a-z0-9-]{0,55}", args.instance)
    or not 1 <= args.count <= 1000
    or not 0 < args.port <= 65536 - args.count
):
    parser.error("invalid range or instance")
services = {}
target = None
for i in range(args.count):
    name = f"{args.instance}-{i + 1}"
    path = args.directory.resolve() / (name + ".json")
    profile = json.loads(path.read_text())
    client = profile["client"]
    secret = path.with_suffix(".secret")
    directory = path.parent / name
    writable = client["credential_file"] == "/run/meridian/keys/" + secret.name
    if writable:
        if (
            directory.is_symlink()
            or not directory.is_dir()
            or directory.stat().st_uid != path.stat().st_uid
            or directory.stat().st_mode & 0o077
        ):
            parser.error("expected a private credential directory for this slot")
        secret = directory / secret.name
    if (
        secret.is_symlink()
        or not secret.is_file()
        or (
            not writable and client["credential_file"] != "/run/meridian/" + secret.name
        )
        or client["instance"] != name
        or not client["endpoint"].startswith("https://")
    ):
        parser.error(
            "expected a dedicated HTTPS profile generated with --mount /run/meridian"
        )
    scope = (
        client["deployment"],
        client["scope"],
        client["endpoint"],
        profile["resources_sha256"],
    )
    if target and target != scope:
        parser.error("mixed scopes or resources")
    target = scope
    port = profile["deployment"]["server"]["port"]
    if (
        path.stat().st_uid != secret.stat().st_uid
        or not path.stat().st_uid
        or any(f.stat().st_mode & 0o077 for f in (path, secret))
    ):
        parser.error(
            "profiles and credentials must be private and owned by the same non-root UID"
        )
    identity = path.with_suffix(".identity")
    services[name] = dict(
        image=args.image,
        user=f"{path.stat().st_uid}:{path.stat().st_gid}",
        restart="on-failure:5",
        environment=dict(
            STACKLOOM_CONFIG_SOURCE="meridian",
            STACKLOOM_CLIENT_BOOTSTRAP="/run/meridian/profile.json",
        ),
        volumes=[
            f"{path}:/run/meridian/profile.json:ro",
            *([f"{identity}:/run/meridian/profile.identity:ro"] if identity.is_file() and not identity.is_symlink() else []),
            f"{directory}:/run/meridian/keys:rw"
            if writable
            else f"{secret}:/run/meridian/{secret.name}:ro",
        ],
        ports=[f"127.0.0.1:{args.port + i}:{port}"],
        healthcheck=dict(
            test=["CMD", "curl", "-fsS", f"http://127.0.0.1:{port}/ready"],
            interval="15s",
            timeout="5s",
            retries=3,
            start_period="35s",
        ),
    )
print(json.dumps(dict(services=services), indent=2))
