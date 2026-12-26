"""Write display-only names beside a strict SDK profile. Never read its secret."""

import argparse
import json
import os
from pathlib import Path
import subprocess


def lookup(login, cluster):
    catalog = json.loads(
        subprocess.check_output(
            [os.environ.get("MERIDIAN_BIN", "meridian"), "catalog", login], input=b"{}"
        )
    )
    for item in catalog["items"]:
        if item["scope"]["cluster"] == cluster:
            return dict(
                deployment=catalog["deployment"],
                scope=item["scope"],
                names={
                    k: item[k]
                    for k in ("project", "environment", "application", "cluster")
                },
            )
    raise SystemExit("Cluster unavailable in authorized catalog")


def save(profile, client, target):
    if (
        client["scope"] != target["scope"]
        or client["deployment"] != target["deployment"]
    ):
        raise SystemExit("Binding scope or deployment mismatch")
    identity = dict(target, instance=client["instance"])
    with profile.with_suffix(".identity").open("x") as output:
        json.dump(identity, output, indent=2)
        output.write("\n")
    print(
        "Binding",
        " / ".join(identity["names"].values()),
        "·",
        identity["instance"],
        "· cluster ID",
        identity["scope"]["cluster"],
    )


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profile", type=Path)
    parser.add_argument("--login", required=True)
    args = parser.parse_args()
    client = json.loads(args.profile.read_text())["client"]
    save(args.profile, client, lookup(args.login, client["scope"]["cluster"]))
