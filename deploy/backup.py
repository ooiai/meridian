"""Trusted host backup worker. Restore only into a new, randomly named database."""

import argparse
import hashlib
import hmac
import os
import re
import secrets
import subprocess
import sys
import tempfile
import time
import threading
from pathlib import Path
from urllib.parse import unquote, urlsplit, parse_qsl

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

os.umask(0o077)
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("action", choices=["backup", "worker", "restore"])
parser.add_argument("--directory", type=Path, required=True)
parser.add_argument("--database-file", type=Path, required=True)
parser.add_argument("--key-file", type=Path, required=True)
parser.add_argument(
    "--tools-image",
    help="Use pg_dump and pg_restore in a matching PostgreSQL image",
)
parser.add_argument("--archive")
parser.add_argument("--interval-hours", type=int, default=24)
args = parser.parse_args()
directory = args.directory.resolve()
directory.mkdir(mode=0o700, parents=True, exist_ok=True)
if directory.stat().st_mode & 0o077 or directory.stat().st_uid != os.getuid():
    sys.exit("Use a private backup directory owned by this account")
url = urlsplit(args.database_file.read_text().strip())
if url.scheme not in ("postgres", "postgresql") or not url.hostname or not url.username:
    sys.exit("Invalid database address")
source = unquote(url.path[1:])
if not re.fullmatch(r"[a-zA-Z0-9_-]+", source):
    sys.exit("Invalid database name")
pg = dict(
    PGUSER=unquote(url.username),
    PGPASSWORD=unquote(url.password or ""),
    PGHOST=url.hostname,
    PGPORT=str(url.port or 5432),
    PGCONNECT_TIMEOUT="8",
)
for name, value in parse_qsl(url.query):
    if name not in ("sslmode", "sslrootcert", "sslkey", "sslcert"):
        sys.exit("Unsupported database parameter")
    pg["PG" + name.upper()] = value
key = args.key_file.read_bytes().strip()
if len(key) < 32:
    sys.exit("Use an independent random backup key of at least 32 bytes")
key = hmac.digest(key, b"meridian-backup-v1", hashlib.sha256)


def sql(statement, db=source):
    return (
        subprocess.run(
            ["psql", "-XqAtw", "-v", "ON_ERROR_STOP=1", "-d", db],
            env=dict(os.environ, **pg),
            input=statement.encode(),
            capture_output=True,
            check=True,
        )
        .stdout.decode()
        .strip()
    )


def tool(cmd, db, **pipes):
    prefix = []
    if args.tools_image:
        prefix = ["docker", "run", "--network", "host", "--rm", "--pull=never", "-i"]
        for name in pg:
            prefix += ["-e", name]
        prefix.append(args.tools_image)
    subprocess.run(
        prefix + cmd + ["-w", "-d", db],
        env=dict(os.environ, **pg),
        stderr=subprocess.DEVNULL,
        check=True,
        **pipes,
    )


def transform(src, dst, encrypt):
    nonce = secrets.token_bytes(12) if encrypt else src.read(12)
    if encrypt:
        dst.write(nonce)
        cipher = Cipher(algorithms.AES(key), modes.GCM(nonce)).encryptor()
        remaining = os.fstat(src.fileno()).st_size
    else:
        src.seek(-16, 2)
        remaining = src.tell() - 12
        cipher = Cipher(algorithms.AES(key), modes.GCM(nonce, src.read(16))).decryptor()
        src.seek(12)
    while remaining > 0:
        block = src.read(min(remaining, 1024 * 1024))
        if not block:
            raise ValueError("incomplete archive")
        dst.write(cipher.update(block))
        remaining -= len(block)
    dst.write(cipher.finalize())
    if encrypt:
        dst.write(cipher.tag)


def restore(path, drill):
    target = ("meridian_drill_" if drill else "meridian_restore_") + secrets.token_hex(
        10
    )
    with tempfile.TemporaryFile(dir=directory) as plain, path.open("rb") as archive:
        transform(archive, plain, False)
        plain.seek(0)
        sql(f"CREATE DATABASE {target} TEMPLATE template0;", "postgres")
        try:
            sql(f"REVOKE CONNECT ON DATABASE {target} FROM PUBLIC;", "postgres")
            tool(
                ["pg_restore", "--single-transaction", "--no-owner", "--no-acl"],
                target,
                stdin=plain,
            )
            sql(Path(__file__).with_name("recover.sql").read_text(), target)
            count = sql(
                """SELECT count(*) FROM config_releases HAVING
                NOT EXISTS(SELECT FROM projects WHERE enabled OR owner_id IS NOT NULL)
                AND NOT EXISTS(SELECT FROM client_credentials WHERE revoked_at IS NULL)
                AND NOT EXISTS(SELECT FROM operator_sessions WHERE revoked_at IS NULL)
                AND NOT EXISTS(SELECT FROM project_grants WHERE revoked_at IS NULL)
                AND NOT EXISTS(SELECT FROM cluster_notifications WHERE enabled)
                AND NOT EXISTS(SELECT FROM clusters WHERE renewal_actor IS NOT NULL)
                AND NOT EXISTS(SELECT FROM release_plans WHERE state='scheduled');""",
                target,
            )
            return target, int(count)
        finally:
            if drill:
                sql(f"DROP DATABASE {target};", "postgres")


def renew_lease(job, stop):
    while not stop.wait(15):
        sql(
            f"UPDATE backup_jobs SET lease_until=now()+interval '2 minutes' WHERE id={job} AND state='running'"
        )
        if args.action == "worker":
            sql("UPDATE backup_worker SET heartbeat=now()")


def backup(job):
    name = f"meridian-{job}-{secrets.token_hex(8)}.mrb"
    path = directory / name
    stop = threading.Event()
    thread = threading.Thread(target=renew_lease, args=(job, stop), daemon=True)
    thread.start()
    try:
        with (
            tempfile.TemporaryFile(dir=directory) as plain,
            path.open("xb") as encrypted,
        ):
            tool(
                [
                    "pg_dump",
                    "-Fc",
                    "--no-owner",
                    "--no-acl",
                    "--exclude-table-data=sso_attempts",
                    "--exclude-table-data=operator_sessions",
                ],
                source,
                stdout=plain,
            )
            plain.seek(0)
            transform(plain, encrypted, True)
            encrypted.flush()
            os.fsync(encrypted.fileno())
        _, count = restore(path, True)
        sql(
            f"""UPDATE backup_jobs SET state='verified',archive='{name}',bytes={path.stat().st_size},restored_releases={count},finished_at=now() WHERE id={job} AND state='running'"""
        )
        print("Verified", name, count, "releases", flush=True)
    except Exception:
        sql(f"UPDATE backup_jobs SET state='failed',finished_at=now() WHERE id={job}")
        raise
    finally:
        stop.set()
        thread.join()


def run():
    if args.action == "restore":
        if not re.fullmatch(r"meridian-[0-9]+-[a-f0-9]{16}\.mrb", args.archive or ""):
            sys.exit("Specify an archive name")
        print(
            "Frozen recovery database and release count",
            *restore(directory / args.archive, False),
        )
        return
    if args.interval_hours < 1:
        sys.exit("Interval must be positive")
    while True:
        sql(
            "UPDATE backup_jobs SET state='failed',finished_at=now() WHERE state='running' AND lease_until<now()"
        )
        if args.action == "worker":
            sql(
                "INSERT INTO backup_worker(heartbeat) VALUES(now()) ON CONFLICT(singleton) DO UPDATE SET heartbeat=now()"
            )
        due = (
            "true"
            if args.action == "backup"
            else f"NOT EXISTS(SELECT FROM backup_jobs WHERE created_at>now()-interval '{args.interval_hours} hours')"
        )
        sql(
            f"INSERT INTO backup_jobs(actor) SELECT NULL WHERE {due} ON CONFLICT DO NOTHING"
        )
        job = sql(
            """UPDATE backup_jobs SET state='running',lease_until=now()+interval '2 minutes' WHERE id=(SELECT id FROM backup_jobs WHERE state='queued' FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id"""
        )
        if job:
            try:
                backup(int(job))
            except Exception:
                if args.action == "backup":
                    raise
                print("Backup or recovery check failed", file=sys.stderr, flush=True)
        if args.action == "backup":
            if not job:
                sys.exit("Another backup is running")
            return
        time.sleep(10)


if __name__ == "__main__":
    try:
        run()
    except Exception:
        sys.exit("Backup or recovery failed. Check PostgreSQL access, archive and key.")
