"""Handshake-only peer for Agent tests. The real OpenSSH fixture runs shells."""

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
        return True
