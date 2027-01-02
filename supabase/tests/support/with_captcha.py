"""Runs a command beside an Auth with CAPTCHA protection on, for the running local stack of a project:

    python3 supabase/tests/support/with_captcha.py botdle-flows node web/tests/flows.mjs chromium

The command has the address of that Auth in CAPTCHA_AUTH. Cloudflare is played (siteverify.py), without the network:
the tokens of web/tests/turnstile.mjs are good, each once.
"""
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

from auth_with_hook import SecondAuth
from siteverify import Siteverify


def unready():
    """The containers' network interfaces that have no IPv6 address in use yet."""
    table = Path("/proc/net/if_inet6")
    if not table.exists():
        return []
    rows = [line.split() for line in table.read_text().splitlines()]
    ready = {r[5] for r in rows if not int(r[4], 16) & 0x40}  # 0x40: still tentative
    return [n for n in os.listdir("/sys/class/net") if n.startswith("veth") and n not in ready
            and Path(f"/proc/sys/net/ipv6/conf/{n}/disable_ipv6").read_text().strip() == "0"]


def settled():
    """As in web/tests/files-r2.mjs: a new container brings a network interface, whose IPv6 address is ready a second or
    two later. At that moment Chromium drops what it is loading (ERR_NETWORK_CHANGED), so no page is opened before."""
    began, first = time.monotonic(), len(unready())
    while left := unready():
        if time.monotonic() - began > 10:
            raise RuntimeError(f"no IPv6 address yet: {left}")
        time.sleep(0.05)
    print(f"     {first} new network interfaces were not ready, all are after {(time.monotonic() - began) * 1000:.0f} ms", flush=True)


signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
project, *command = sys.argv[1:]
with Siteverify(good=lambda token: token.startswith("sample-")) as cloudflare, SecondAuth(project, mounts=cloudflare.mounts, **cloudflare.settings) as url:
    settled()
    status = subprocess.run(command, env={**os.environ, "CAPTCHA_AUTH": url}).returncode
sys.exit(status)
