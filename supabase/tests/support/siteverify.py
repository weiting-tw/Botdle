"""Cloudflare's siteverify as Auth meets it with CAPTCHA protection on, without the network: a token given out here is
good once, then it is `timeout-or-duplicate`, and one that nobody gave out is `invalid-input-response`.

    with Siteverify() as cloudflare, SecondAuth(project, mounts=cloudflare.mounts, **cloudflare.settings) as url:
        cloudflare.token()         # what the check on the page would give
        cloudflare.asked           # the tokens Auth has asked about
        cloudflare.state = "down"  # or "page", "slow": see STATES

Auth has the address of Cloudflare fixed. So it gets this as its HTTPS proxy, which answers in the name of that one
address, with a certificate made here that only this Auth trusts, and lets nothing else through.
Needs openssl. Standard library only.
"""
import json
import os
import ssl
import subprocess
import tempfile
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

NAME, PATH = "challenges.cloudflare.com", "/turnstile/v0/siteverify"
STATES = ("up", "down", "page", "slow")  # answers; no connection; an error page instead of JSON; no answer in time
HOST = "172.17.0.1"  # this machine as Linux containers see it
CERT = "/etc/siteverify.pem"


class Siteverify:
    def __init__(self, port=25593, good=lambda token: False):  # good: tokens that others give out and that count too
        self.good = good
        self.port, self.state, self.asked, self.secret = port, "up", [], "secret-" + os.urandom(6).hex()
        self.fresh, self.spent, self.lock = set(), set(), threading.Lock()
        self.settings = {"GOTRUE_SECURITY_CAPTCHA_ENABLED": "true", "GOTRUE_SECURITY_CAPTCHA_PROVIDER": "turnstile",
                         "GOTRUE_SECURITY_CAPTCHA_SECRET": self.secret, "GOTRUE_SECURITY_CAPTCHA_TIMEOUT": "2s",
                         "HTTPS_PROXY": f"http://{HOST}:{port}", "SSL_CERT_FILE": CERT}

    def token(self):
        token = "token-" + os.urandom(12).hex()
        self.fresh.add(token)
        return token

    def answer(self, form):
        token = form.get("response", "")
        with self.lock:
            self.asked.append(token)
            if form.get("secret") != self.secret:
                wrong = "invalid-input-secret"
            elif not token:
                wrong = "missing-input-response"
            elif token in self.spent:
                wrong = "timeout-or-duplicate"
            elif token not in self.fresh and not self.good(token):
                wrong = "invalid-input-response"
            else:
                self.fresh.discard(token)
                self.spent.add(token)
                return {"success": True, "error-codes": [], "hostname": "botdle.com"}
        return {"success": False, "error-codes": [wrong]}

    def __enter__(self):
        self.dir = tempfile.TemporaryDirectory()
        cert, key = (os.path.join(self.dir.name, x) for x in ("cert.pem", "key.pem"))
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", f"/CN={NAME}",
                        "-addext", f"subjectAltName=DNS:{NAME}", "-keyout", key, "-out", cert], capture_output=True, check=True)
        os.chmod(cert, 0o644)  # Auth is no root in its container
        self.mounts = [f"{cert}:{CERT}:ro"]
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, key)
        here = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_CONNECT(self):
                if self.path != f"{NAME}:443" or here.state == "down":
                    return self.send_error(502)
                self.send_response(200)
                self.end_headers()
                self.connection = tls.wrap_socket(self.connection, server_side=True)
                self.rfile, self.wfile = self.connection.makefile("rb"), self.connection.makefile("wb", 0)
                self.close_connection = False

            def do_POST(self):
                form = dict(urllib.parse.parse_qsl(self.rfile.read(int(self.headers["Content-Length"])).decode()))
                self.close_connection = True  # so that a change of state counts from the next question on
                if self.path != PATH:
                    return self.send_error(404)
                if here.state == "slow":
                    return time.sleep(3)
                page = here.state == "page"
                body = b"<h1>Bad gateway</h1>" if page else json.dumps(here.answer(form)).encode()
                self.send_response(502 if page else 200)
                self.send_header("Content-Type", "text/html" if page else "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        try:
            self.server = ThreadingHTTPServer((HOST, self.port), Handler)
        except BaseException:
            self.dir.cleanup()
            raise
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *_):
        self.server.shutdown()
        self.server.server_close()
        self.dir.cleanup()
