"""A device that makes and uses passkeys, for tests against a local Auth: the answers a browser would give to
navigator.credentials.create() and .get(), with a real key (openssl), and without a browser."""
import base64
import hashlib
import json
import os
import subprocess
import tempfile


def b64(raw):
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _raw(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _openssl(*args, given=None):
    return subprocess.run(["openssl", *args], input=given, capture_output=True, check=True).stdout


class Device:
    def __init__(self, rp_id="localhost", origin="http://localhost:3000"):
        self.rp_id, self.origin = rp_id, origin
        self.id, self.used, self.user = os.urandom(16), 0, None
        self.key = _openssl("genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256")

    def _client(self, kind, challenge):
        return json.dumps({"type": kind, "challenge": challenge, "origin": self.origin, "crossOrigin": False}).encode()

    def _about(self, flags):  # the person was there (1) and was recognized (4)
        self.used += 1
        return hashlib.sha256(self.rp_id.encode()).digest() + bytes([flags | 5]) + self.used.to_bytes(4, "big")

    def _answer(self, response):
        return {"id": b64(self.id), "rawId": b64(self.id), "type": "public-key", "clientExtensionResults": {}, "response": response}

    def create(self, options):
        point = _openssl("pkey", "-pubout", "-outform", "DER", given=self.key)[-64:]
        public = b"\xa5\x01\x02\x03\x26\x20\x01\x21\x58\x20" + point[:32] + b"\x22\x58\x20" + point[32:]  # COSE, ES256
        about = self._about(0x40) + bytes(16) + len(self.id).to_bytes(2, "big") + self.id + public
        self.user = options["user"]["id"]
        return self._answer({
            "clientDataJSON": b64(self._client("webauthn.create", options["challenge"])), "transports": ["internal"],
            "attestationObject": b64(b"\xa3\x63fmt\x64none\x67attStmt\xa0\x68authData\x58" + bytes([len(about)]) + about)})

    def get(self, options):
        client, about = self._client("webauthn.get", options["challenge"]), self._about(0)
        with tempfile.NamedTemporaryFile() as key:
            key.write(self.key)
            key.flush()
            signature = _openssl("dgst", "-sha256", "-sign", key.name, given=about + hashlib.sha256(client).digest())
        return self._answer({"clientDataJSON": b64(client), "authenticatorData": b64(about), "signature": b64(signature), "userHandle": self.user})
