"""Private OpenSSH regression peer for the disposable Meridian test network."""

from contextlib import contextmanager
from pathlib import Path
import secrets
import subprocess
import time


@contextmanager
def openssh(stack, home, docker):
    assert stack.startswith("meridian-test-")
    root = home / "sshd"
    root.mkdir(mode=0o755)
    root.chmod(0o700)
    # Only host material and one public key enter the fixture. No host SSH files.
    client = home / "terminal"
    host = root / "host"
    for key in (host, client):
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(key)], check=True)
    allowed = root / "authorized_keys"
    allowed.write_text("restrict,pty " + client.with_suffix(".pub").read_text())
    allowed.chmod(0o644)
    pin = subprocess.check_output(
        ["ssh-keygen", "-lf", str(host.with_suffix(".pub"))], text=True
    ).split()[1]
    (root / "sshd_config").write_text(
        "HostKey /fixture/host\nAuthorizedKeysFile /etc/ssh/fixture.pub\n"
        "AllowUsers fixture\nAuthenticationMethods publickey\n"
        "PasswordAuthentication no\nPermitRootLogin no\nDisableForwarding yes\n"
    )
    tag = stack + "-sshd"
    with Path("tests/openssh.Dockerfile").open() as source:
        subprocess.run(["docker", "build", "-q", "-t", tag, "-"], stdin=source, check=True)
    container = None
    try:
        container = docker(
            "run", "-d", "--rm", "--network", stack + "_default", "--tmpfs", "/data",
            "--pids-limit", "256", "--memory", "384m", "-v", f"{root}:/fixture:ro", tag
        )
        for _ in range(50):
            if "Server listening" in subprocess.check_output(
                ["docker", "logs", container], text=True, stderr=subprocess.STDOUT
            ):
                break
            time.sleep(0.1)
        else:
            raise AssertionError("OpenSSH not ready")
        ip = docker("inspect", "-f", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", container)
        yield dict(ip=ip, port=22, pin=pin, name="openssh-" + secrets.token_hex(4)), client.read_text()
    finally:
        if container:
            subprocess.run(["docker", "rm", "-fv", container], capture_output=True)
        docker("image", "rm", tag)
