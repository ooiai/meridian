"""Offline verification of the deployment owner's private CA lifecycle."""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class Pki(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name) / "pki"
        self.issue()

    def issue(self, *args, ok=True):
        result = subprocess.run(
            ["python3", ROOT / "deploy/pki.py", self.base, *args], capture_output=True
        )
        self.assertEqual(result.returncode == 0, ok)

    def test_renewal_and_permissions(self):
        cert = self.base / "backend/current/admin.pem"
        start = cert.read_bytes()
        ca = (self.base / "issuers/services.pem").read_bytes()
        self.issue()
        self.assertEqual(start, cert.read_bytes())
        self.issue("--renew")
        self.assertNotEqual(start, cert.read_bytes())
        self.assertEqual(ca, (self.base / "issuers/services.pem").read_bytes())
        for role in ("backend", "console", "edge"):
            for key in (self.base / role / "current").glob("*.key"):
                self.assertEqual(key.stat().st_mode & 0o077, 0)
                self.assertNotIn(
                    key.read_bytes(),
                    [p.read_bytes() for p in (self.base / "issuers").glob("*.key")],
                )
        os.chmod(self.base / "edge/current/edge.key", 0o644)
        self.issue(ok=False)

    def test_missing_issuer_cannot_reset_trust(self):
        (self.base / "issuers").rename(self.base / "offline")
        self.issue(ok=False)
        self.assertFalse((self.base / "issuers").exists())

    @unittest.skipUnless(shutil.which("systemd-analyze"), "requires systemd")
    def test_unattended_renewal(self):
        work = self.base.parent
        (work / "mtls").symlink_to(self.base)
        edge = work / "meridian"
        self.issue("--edge", edge)
        # Isolate the installer from the real system and user managers.
        for tool in (
            "dirname",
            "realpath",
            "stat",
            "mktemp",
            "cat",
            "rm",
            "systemd-analyze",
        ):
            (work / tool).symlink_to(shutil.which(tool))
        for tool, body in {
            "id": "echo 1000",
            "sudo": 'exec "$@"',
            "install": '/bin/cp "$3" "$4" "$PATH/"',
            "systemctl": 'echo "$*" >> "$PATH/actions"; [ "$1" != start ] || exit "$FAIL"',
        }.items():
            script = work / tool
            script.write_text("#!/bin/sh\n" + body + "\n")
            script.chmod(0o700)
        unit = "meridian-tls-production"
        for fail in (1, 0):
            result = subprocess.run(
                ["/bin/sh", ROOT / "deploy/install-tls-timer.sh", "production", edge],
                env={
                    "PATH": str(work),
                    "MERIDIAN_CONFIG_DIR": str(work),
                    "FAIL": str(fail),
                },
                capture_output=True,
            )
            self.assertEqual(result.returncode, fail, result.stderr)
            actions = (work / "actions").read_text()
            self.assertIn(f"enable --now {unit}.timer", actions)
            self.assertEqual(f"--user disable --now {unit}.timer" in actions, not fail)
            (work / "actions").unlink()
        timer = (work / f"{unit}.timer").read_text()
        for setting in (
            "OnBootSec=",
            "OnCalendar=daily",
            "Persistent=true",
            "WantedBy=timers.target",
        ):
            self.assertIn(setting, timer)
        service = (work / f"{unit}.service").read_text()
        self.assertIn(f"User={os.getuid()}\n", service)
        self.assertIn("Restart=on-failure", service)
        command = service.split("\nExecStart=")[1].splitlines()[0].split()
        self.assertEqual(command[-2:], ["--edge", str(edge)])
        # Run without HOME, a user bus, or a login shell.
        subprocess.run(command, env={"PATH": "/usr/bin:/bin"}, check=True)

    def test_mismatched_leaf_is_rejected(self):
        (self.base / "backend/current/agent.key").write_bytes(
            (self.base / "backend/current/admin.key").read_bytes()
        )
        self.issue(ok=False)


if __name__ == "__main__":
    unittest.main()
