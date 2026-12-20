"""Create the private local YAML once. Never replace an existing configuration."""

import os
import secrets
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

os.umask(0o077)
config = Path("backend/config.yml")

if sys.argv[1:] in (["--local-password"], ["--services"]):
    import yaml

    def bundled(url, published, service, port):
        return (
            url.hostname in ("localhost", "127.0.0.1", "::1") and url.port == published
        ) or (url.hostname == service and url.port in (None, port))

    try:
        cfg = yaml.safe_load(config.read_text())
        db = urlsplit(cfg["database"]["url"])
        redis = urlsplit(cfg["redis"]["url"])
        if (
            cfg["server"]["deployment"] != "local-test"
            or db.scheme not in ("postgres", "postgresql")
            or redis.scheme not in ("redis", "rediss")
            or not db.hostname
            or not redis.hostname
        ):
            raise ValueError
        pg_local = bundled(db, 35471, "meridian-local-pg", 5432)
        if sys.argv[1] == "--services":
            if pg_local:
                print("meridian-local-pg")
            if bundled(redis, 35472, "meridian-local-redis", 6379):
                print("meridian-local-redis")
        elif (
            not pg_local
            or db.username != "postgres"
            or not db.password
            or db.path != "/meridian"
            or sys.stdout.isatty()
        ):
            sys.exit("Expected a private bundled PostgreSQL URL for local bootstrap")
        else:
            print(unquote(db.password))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, yaml.YAMLError):
        sys.exit(
            "Expected local-test and valid database and Redis URLs in backend/config.yml"
        )
elif not config.exists():
    if Path(".lab/key").exists():
        sys.exit("Existing installation: restore the matching backend/config.yml")
    template = Path("backend/config.example.yml").read_text()
    with config.open("x") as output:
        output.write(
            template.replace("postgres@127.", f"postgres:{secrets.token_hex(32)}@127.")
        )
elif not config.is_file() or not config.stat().st_size:
    sys.exit("Missing or empty backend/config.yml")
