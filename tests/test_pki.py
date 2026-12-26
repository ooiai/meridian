"""Offline verification of the deployment owner's private CA lifecycle."""

import os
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

    def test_mismatched_leaf_is_rejected(self):
        (self.base / "backend/current/agent.key").write_bytes(
            (self.base / "backend/current/admin.key").read_bytes()
        )
        self.issue(ok=False)


if __name__ == "__main__":
    unittest.main()
