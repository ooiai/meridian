"""Meridian role-scoped mTLS. Only leaf directories are bind-mounted."""

import argparse
import fcntl
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile

# Independent client issuers prevent a gateway cert from authenticating as Console.
ROLES = {
    "backend": ({"admin": "server", "agent": "meridian-machine"}, ["console", "edge"]),
    "console": ({"ui": "meridian-console", "console": None}, ["services", "edge"]),
    "edge": ({"edge": None}, ["services"]),
}


def openssl(*args, data=None):
    return subprocess.run(
        ["openssl", *args], check=True, input=data, stdout=subprocess.PIPE
    ).stdout


def issue(directory, name, dns, issuer):
    key, cert = directory / (name + ".key"), directory / (name + ".pem")
    openssl(
        "genpkey",
        "-algorithm",
        "EC",
        "-pkeyopt",
        "ec_paramgen_curve:P-256",
        "-out",
        key,
    )
    args = ["req", "-new", "-key", key, "-subj", "/CN=" + (dns or name)]
    if issuer is None:
        openssl(
            *args,
            "-x509",
            "-days",
            "3650",
            "-out",
            cert,
            "-addext",
            "basicConstraints=critical,CA:TRUE,pathlen:0",
            "-addext",
            "keyUsage=critical,keyCertSign,cRLSign",
        )
        return
    ext = directory / "extensions"
    ext.write_text(
        "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\n"
        + (
            "extendedKeyUsage=serverAuth\nsubjectAltName=DNS:" + dns
            if dns
            else "extendedKeyUsage=clientAuth"
        )
    )
    openssl(
        "x509",
        "-req",
        "-days",
        "90",
        "-CA",
        issuer.with_suffix(".pem"),
        "-CAkey",
        issuer.with_suffix(".key"),
        "-set_serial",
        "0x" + secrets.token_hex(16),
        "-extfile",
        ext,
        "-out",
        cert,
        data=openssl(*args),
    )
    ext.unlink()


def verify(directory, leaves, authorities):
    due = False
    for name, dns in leaves.items():
        key = directory / (name + ".key")
        pem = directory / (name + ".pem")
        issuer = authorities / (("services" if dns else name) + ".pem")
        if key.stat().st_mode & 0o077 or openssl(
            "pkey", "-in", key, "-pubout"
        ) != openssl("x509", "-in", pem, "-noout", "-pubkey"):
            raise ValueError("invalid key or permissions " + name)
        openssl(
            "verify",
            "-no_check_time",
            "-purpose",
            "sslserver" if dns else "sslclient",
            "-CAfile",
            issuer,
            *(["-verify_hostname", dns] if dns else []),
            pem,
        )
        due |= (
            subprocess.run(
                ["openssl", "x509", "-checkend", "2592000", "-noout", "-in", pem],
                stdout=subprocess.DEVNULL,
            ).returncode
            != 0
        )
    return due


def activate(directory, version):
    link = directory / (".link-" + secrets.token_hex(6))
    link.symlink_to(version)
    link.replace(directory / "current")


def provision(root, force=False, edge=None):
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (root / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        authorities = root / "issuers"
        if not authorities.exists():
            if any((root / role).exists() for role in ROLES):
                raise ValueError("missing mTLS trust roots; restore backup")
            tmp = Path(tempfile.mkdtemp(dir=root))
            for name in ("services", "edge", "console"):
                issue(tmp, name, None, None)
            tmp.rename(authorities)
        for name in ("services", "edge", "console"):
            openssl(
                "x509",
                "-checkend",
                "7948800",
                "-noout",
                "-in",
                authorities / (name + ".pem"),
            )
        for role, (leaves, trust) in ROLES.items():
            directory = root / role
            directory.mkdir(mode=0o700, exist_ok=True)
            current = directory / "current"
            if current.is_symlink():
                due = verify(current, leaves, authorities)
                for ca in trust:
                    if (current / (ca + "-ca.pem")).read_bytes() != (
                        authorities / (ca + ".pem")
                    ).read_bytes():
                        raise ValueError("unexpected trust root")
                if not due and not force:
                    continue
            tmp = Path(tempfile.mkdtemp(dir=directory, prefix="cert-"))
            for name, dns in leaves.items():
                issue(tmp, name, dns, authorities / ("services" if dns else name))
            for ca in trust:
                shutil.copyfile(authorities / (ca + ".pem"), tmp / (ca + "-ca.pem"))
            if verify(tmp, leaves, authorities):
                raise ValueError("invalid validity period")
            activate(directory, tmp.name)
            print("Issued", role)
            prune(directory)
        if edge:
            sync_edge(root, edge)


def prune(directory):
    # Retain a previous generation for rollback. Never delete unmanaged paths.
    versions = sorted(
        (p for p in directory.glob("cert-*") if p.is_dir() and not p.is_symlink()),
        key=lambda p: p.stat().st_mtime_ns,
        reverse=True,
    )
    for old in versions[2:]:
        if old != (directory / "current").resolve():
            shutil.rmtree(old)


def sync_edge(root, edge):
    if edge.name != "meridian" or edge.is_symlink():
        raise ValueError("expected dedicated OpenResty certs/meridian")
    edge.mkdir(mode=0o700, exist_ok=True)
    (edge / ".gitignore").write_text("*\n")
    source = (root / "edge/current").resolve()
    current = edge / "current"
    if current.is_symlink() and current.readlink() == Path(source.name):
        return
    previous = current.readlink() if current.is_symlink() else None
    if not (edge / source.name).exists():
        shutil.copytree(source, edge / source.name)
    verify(edge / source.name, ROLES["edge"][0], root / "issuers")
    activate(edge, source.name)
    if previous:
        try:
            for action in (["-t"], ["-s", "reload"]):
                subprocess.run(
                    ["docker", "exec", "openresty", "openresty", *action], check=True
                )
        except Exception:
            activate(edge, previous)
            raise
    prune(edge)


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument("--edge", type=Path)
    parser.add_argument("--renew", action="store_true")
    args = parser.parse_args()
    provision(args.directory.resolve(), args.renew, args.edge)
