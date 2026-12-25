"""Disposable SSH PTY. Shell runs only in a new, unprivileged, offline container."""

import fcntl
import os
import pty
import secrets
import select
import struct
import subprocess
import termios
import threading

from paramiko import Message
from paramiko.common import cMSG_CHANNEL_WINDOW_ADJUST


class Shell:
    def check_channel_pty_request(self, channel, term, width, height, *args):
        if term != b"xterm-256color":
            return False
        channel.dimensions = (height, width)
        return True

    def check_channel_window_change_request(self, channel, width, height, *args):
        channel.dimensions = (height, width)
        return True

    def check_channel_shell_request(self, channel):
        if not hasattr(channel, "dimensions") or hasattr(channel, "running"):
            return False
        # OpenSSH can increase the channel window before acknowledging the shell.
        adjust = Message()
        adjust.add_byte(cMSG_CHANNEL_WINDOW_ADJUST)
        adjust.add_int(channel.remote_chanid)
        adjust.add_int(32768)
        channel.transport._send_user_message(adjust)
        channel.running = True
        threading.Thread(target=console, args=(channel,), daemon=True).start()
        return True


def console(channel):
    name = "meridian-test-pty-" + secrets.token_hex(8)
    master, slave = pty.openpty()
    size = channel.dimensions

    def resize():
        fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", *size, 0, 0))

    resize()
    process = subprocess.Popen(
        [
            "docker",
            "run",
            "--rm",
            "--name",
            name,
            "--network=none",
            "--read-only",
            "--cap-drop=ALL",
            "--user=65534:65534",
            "--security-opt=no-new-privileges",
            "--pids-limit=32",
            "--memory=64m",
            "--env=TERM=xterm-256color",
            "-it",
            "--entrypoint=/bin/sh",
            "redis:7-alpine",
            "-i",
        ],
        stdin=slave,
        stdout=slave,
        stderr=slave,
        start_new_session=True,
    )
    os.close(slave)
    try:
        while not channel.closed:
            if channel.dimensions != size:
                size = channel.dimensions
                resize()
            readable, _, _ = select.select([master, channel], [], [], 0.1)
            if channel in readable:
                chunk = channel.recv(8192)
                if not chunk:
                    break
                os.write(master, chunk)
            if master in readable:
                chunk = os.read(master, 8192)
                if not chunk:
                    break
                channel.sendall(chunk)
    except (OSError, EOFError):
        pass
    finally:
        os.close(master)
        channel.close()
        subprocess.run(["docker", "rm", "-f", name], capture_output=True, timeout=10)
        process.wait(10)
