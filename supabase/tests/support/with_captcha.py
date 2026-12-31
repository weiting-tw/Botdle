"""Runs a command beside an Auth with CAPTCHA protection on, for the running local stack of a project:

    python3 supabase/tests/support/with_captcha.py botdle-flows node web/tests/flows.mjs chromium

The command has the address of that Auth in CAPTCHA_AUTH. Cloudflare is played (siteverify.py), without the network:
the tokens of web/tests/turnstile.mjs are good, each once.
"""
import os
import signal
import subprocess
import sys

from auth_with_hook import SecondAuth
from siteverify import Siteverify

signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
project, *command = sys.argv[1:]
with Siteverify(good=lambda token: token.startswith("sample-")) as cloudflare, SecondAuth(project, mounts=cloudflare.mounts, **cloudflare.settings) as url:
    status = subprocess.run(command, env={**os.environ, "CAPTCHA_AUTH": url}).returncode
sys.exit(status)
