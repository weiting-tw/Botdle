"""Tools for the end-to-end encryption tests: a third, independent reading of docs/e2e-format.md.

Neither module under test is used here. An Actor holds its own keys and can also build everything an attacker or a
faulty program could build: correctly signed grants and messages with any single thing wrong.
"""
import base64
import hashlib
import hmac
import json
import os
import pathlib
import queue
import re
import subprocess
import sys
import threading
import uuid

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature, encode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hpke import AEAD, KDF, KEM, Suite
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SUITE = Suite(KEM.P256, KDF.HKDF_SHA256, AEAD.AES_256_GCM)
ORDER = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
LABEL = "botdle-e2e/v1/"
SENT = "2030-01-02T03:04:05.678Z"
SENT_MS = 1893553445678
DAY = 24 * 60 * 60 * 1000

PASSKEY = base64.urlsafe_b64encode(b"botdle-e2e test passkey").rstrip(b"=").decode()  # a credential id
PRF = hashlib.sha256(b"botdle-e2e test only/passkey prf").digest()  # what that passkey gives

DOC = (ROOT / "docs/e2e-format.md").read_text(encoding="utf-8")
CODES = set(re.findall(r"`([a-z_]+)`", DOC.split("## 7.")[1].split("代碼是介面")[0]))


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def sha256(data):
    return hashlib.sha256(data).digest()


def framed(label, *parts):
    out = (LABEL + label).encode("ascii") + b"\0"
    for part in parts:
        part = part.encode("utf-8") if isinstance(part, str) else part
        out += len(part).to_bytes(4, "big") + part
    return out


def hkdf(secret, info, salt=b""):
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=salt or None, info=info).derive(secret)


def canon(value):
    """The canonical JSON bytes, as long as the fields are already in the order of the document."""
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def uid(name):
    """A fixed UUID for a readable name, shaped like a random one (version 4)."""
    return str(uuid.UUID(bytes=sha256(("botdle-e2e test id/" + name).encode())[:16], version=4))


def pad(content, size=None):
    if size is None:
        size = 256
        while size < len(content) + 1:
            size *= 2
    return content + b"\x80" + bytes(size - len(content) - 1)


def ref_of(contact):
    return contact["id"] if contact["device"] is None else contact["id"] + "/" + contact["device"]


def fingerprint(contact):
    return b64(sha256(framed("fingerprint", contact["id"], contact["kind"], contact["device"] or "",
                             unb64(contact["enc"]), unb64(contact["sig"]))))


def safety_number(fp):
    data = unb64(fp)
    return " ".join("%05d" % (int.from_bytes(data[i:i + 5], "big") % 100000) for i in range(0, 30, 5))


def key_id(key):
    return b64(hkdf(key, framed("key-id")))


def channel_code(channel, epoch, grant, prefix="bdc1_", checksum=None):
    data = uuid.UUID(channel).bytes + epoch.to_bytes(4, "big") + unb64(grant)
    return prefix + b64(data + (checksum or sha256(framed("channel-code", data))[:4]))


def public_key(text):
    return ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), unb64(text))


def test_scalar(name):
    """Test keys are never stored: they are SHA-256 of a clearly labelled text."""
    d = int.from_bytes(sha256(("botdle-e2e test only/" + name).encode()), "big")
    assert 0 < d < ORDER
    return d


test_scalar.__test__ = False


def pair_of(d):
    point = ec.derive_private_key(d, ec.SECP256R1()).public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return {"d": b64(d.to_bytes(32, "big")), "pub": b64(point)}


def test_secret(name):
    return {"enc": pair_of(test_scalar(name + "/enc")), "sig": pair_of(test_scalar(name + "/sig"))}


test_secret.__test__ = False


def raw_sign(d, data):
    r, s = decode_dss_signature(ec.derive_private_key(d, ec.SECP256R1()).sign(data, ec.ECDSA(hashes.SHA256())))
    return b64(r.to_bytes(32, "big") + s.to_bytes(32, "big"))


def verify(pub, signature, data):
    raw = unb64(signature)
    der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
    public_key(pub).verify(der, data, ec.ECDSA(hashes.SHA256()))


class Grant:
    """A grant with everything its maker knows."""

    def __init__(self, raw, s, wraps, key):
        self.raw, self.s, self.wraps, self.key = raw, s, wraps, key
        self.h, self.hash = b64(raw), b64(sha256(raw))
        try:
            self.header = json.loads(raw)
        except (ValueError, RecursionError):
            self.header = None

    @property
    def code(self):
        return channel_code(self.header["channel"], self.header["epoch"], self.hash)

    def to(self, ref, **changes):
        return {"h": self.h, "s": self.s, "w": self.wraps.get(ref), **changes}


class Actor:
    def __init__(self, name, kind="person", device=None, id=None, secret=None):
        self.id, self.kind = id or uid(name), kind
        self.device = device or (uid(name + "/device") if kind == "bot" else None)
        self.secret = secret or test_secret(name)
        self.contact = {"id": self.id, "kind": self.kind, "device": self.device,
                        "enc": self.secret["enc"]["pub"], "sig": self.secret["sig"]["pub"]}
        self.ref = ref_of(self.contact)
        self.fp = fingerprint(self.contact)

    def d(self, use):
        return int.from_bytes(unb64(self.secret[use]["d"]), "big")

    def entry(self, manage=False, **changes):
        return {**self.contact, "manage": manage, **changes}

    def sign(self, label, *parts):
        return raw_sign(self.d("sig"), framed(label, *parts))

    def unseal(self, data, info):
        return SUITE.decrypt(data, ec.derive_private_key(self.d("enc"), ec.SECP256R1()), info=info)

    def channel_key(self, delivery):
        return self.unseal(unb64(delivery["w"]), framed("grant-wrap", sha256(unb64(delivery["h"])), self.ref))

    # ---- what a manager, or somebody pretending to be one, can make ----

    def grant(self, roster, previous=None, /, *, channel=uid("channel"), key=None, sort=True, raw=None, wraps=None, **changes):
        """The next grant after `previous`. `changes` replaces header fields; `raw` edits the bytes before signing."""
        key = key or os.urandom(32)
        header = {"v": 1, "channel": channel, "epoch": previous.header["epoch"] + 1 if previous else 1,
                  "prev": previous.hash if previous else None, "key_id": key_id(key),
                  "roster": sorted(roster, key=ref_of) if sort else roster, "issuer": self.id, **changes}
        data = canon(header)
        data = raw(data) if raw else data
        if wraps is None:
            wraps = {}
            for member in roster:
                try:
                    wraps[ref_of(member)] = wrap(member, sha256(data), key)
                except Exception:  # a roster that is broken on purpose
                    pass
        return Grant(data, self.sign("grant-sig", data), wraps, key)

    def history(self, grant, to, /, *, key=None, **changes):
        """`to` is a contact; fields in `changes` are replaced before signing, except s."""
        fields = {"v": 1, "grant": grant.hash, "to": ref_of(to), "issuer": self.id, **changes}
        w = fields.pop("w", None) or b64(SUITE.encrypt(
            key or grant.key, public_key(to["enc"]), info=framed("history-wrap", unb64(fields["grant"]), fields["to"])))
        s = fields.pop("s", None) or self.sign("history-sig", unb64(fields["grant"]), fields["to"], fields["issuer"], unb64(w))
        return {**fields, "w": w, "s": s}

    # ---- messages ----

    def message(self, grant, content=None, /, *, key=None, header_raw=None, signer=None, envelope=None, row=None, aad=None,
                padded=None, **changes):
        """Returns {"row", "envelope"}. `content` may be a dict or JSON bytes; `padded` is the exact AES-GCM input."""
        header = {"v": 1, "channel": grant.header["channel"], "epoch": grant.header["epoch"], "grant": grant.hash,
                  "id": uid("message"), "sender": self.id, "device": self.device, "type": "text", "reply_to": None,
                  "mentions": [], "due_at": None, "reassigns": None, "sent_at": SENT, **changes}
        h = canon(header)
        h = header_raw(h) if header_raw else h
        if content is None:
            content = {"text": "hello", "task": None, "files": []}
        content = content if isinstance(content, bytes) else canon(content)
        n = os.urandom(12)
        ct = AESGCM(key or grant.key).encrypt(n, pad(content) if padded is None else padded, framed("message-aad", aad or h))
        s = (signer or self).sign("message-sig", h, n, ct)
        fields = ("channel", "id", "sender", "type", "reply_to", "mentions", "due_at", "reassigns")
        return {"row": {**{k: header[k] for k in fields}, "sender_kind": self.kind, **(row or {})},
                "envelope": {"h": b64(h), "n": b64(n), "ct": b64(ct), "s": s, **(envelope or {})}}

    # ---- backups ----

    def state_blob(self, body, *, signer=None, raw=None, sealed=None):
        """Seals exactly this content for this actor. Anybody can do that; only `signer` makes it real."""
        data = canon(body)
        data = raw(data) if raw else data
        sealed = sealed or SUITE.encrypt(data, public_key(self.contact["enc"]), info=framed("state-seal", self.id))
        return {"v": 1, "sealed": b64(sealed), "s": (signer or self).sign("state-sig", self.id, sealed)}

    def recovery(self, raw=None, outer=None, seed=b"botdle-test-only-20b", **changes):
        """Returns (code, backup) for a fixed recovery code; `changes` replaces fields of the encrypted content."""
        assert len(seed) == 20
        code = base64.b32encode(seed).decode()
        return ("-".join(code[i:i + 4] for i in range(0, 32, 4)),
                {"v": 1, "user": self.id, **self._locked(seed, framed("recovery", self.id), raw, changes), **(outer or {})})

    def passkey_copy(self, raw=None, outer=None, passkey=PASSKEY, prf=PRF, info=None, **changes):
        """The copy for a passkey; `info` replaces what goes into the key besides the PRF result."""
        info = info or framed("passkey", self.id, sha256(unb64(passkey)))
        return {"v": 1, "user": self.id, "passkey": passkey, **self._locked(prf, info, raw, changes), **(outer or {})}

    def _locked(self, seed, info, raw, changes):
        salt, n = sha256(b"salt" + seed)[:16], sha256(b"nonce" + seed)[:12]
        body = canon({"v": 1, "user": self.id, "enc": self.secret["enc"], "sig": self.secret["sig"], **changes})
        body = raw(body) if raw else body
        return {"salt": b64(salt), "n": b64(n), "ct": b64(AESGCM(hkdf(seed, info, salt)).encrypt(n, body, None))}


def wrap(contact, grant_hash, key):
    ref = ref_of(contact)
    return b64(SUITE.encrypt(key, public_key(contact["enc"]), info=framed("grant-wrap", grant_hash, ref)))


def hpke_seal(contact, info, plaintext, hybrid=False):
    """HPKE written out (RFC 9180, sections 4.1 and 5.1), which allows what no library does: with `hybrid` the point is
    06 or 07 ‖ x ‖ y, and everything is derived from those bytes, so that only a look at the first byte tells."""
    def extract(suite, salt, label, ikm):
        return hmac.digest(salt or bytes(32), b"HPKE-v1" + suite + label + ikm, "sha256")

    def expand(suite, secret, label, context, length):
        info_ = length.to_bytes(2, "big") + b"HPKE-v1" + suite + label + context
        return hmac.digest(secret, info_ + b"\1", "sha256")[:length]

    kem, suite = b"KEM\0\x10", b"HPKE\0\x10\0\1\0\2"
    mine = ec.generate_private_key(ec.SECP256R1())
    point = mine.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    if hybrid:
        point = bytes([6 + (point[-1] & 1)]) + point[1:]
    shared = mine.exchange(ec.ECDH(), public_key(contact["enc"]))
    secret = expand(kem, extract(kem, b"", b"eae_prk", shared), b"shared_secret", point + unb64(contact["enc"]), 32)
    context = b"\0" + extract(suite, b"", b"psk_id_hash", b"") + extract(suite, b"", b"info_hash", info)
    secret = extract(suite, secret, b"secret", b"")
    key, nonce = expand(suite, secret, b"key", context, 32), expand(suite, secret, b"base_nonce", context, 12)
    return point + AESGCM(key).encrypt(nonce, plaintext, None)


# ---- the programs under test ----

COMMAND = {"js": ["node", str(HERE / "worker.mjs")], "py": [sys.executable, str(HERE / "worker.py")]}
REFUSED = {"js": set(), "py": set()}  # every code each module gave in this run
REPLY_TIMEOUT = 60


def more_than_code(reply):
    """What the error of a refusal carries besides its code: other errors, or data."""
    return {k: v for k, v in reply["carries"].items() if k != "trace" and v not in (reply["error"], "E2EError")}


class Refused(Exception):
    """The module refused, with this code."""


class Worker:
    """One process. worker.op(...) sends a command. Only documented refusals become Refused; the rest breaks the test."""

    idle = {"js": [], "py": []}

    def __init__(self, lang):
        self.lang = lang
        self.proc = subprocess.Popen(COMMAND[lang], stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8")
        self.lines = queue.Queue()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for line in self.proc.stdout:
            self.lines.put(line)
        self.lines.put(None)

    @classmethod
    def lend(cls, test, lang):
        """Takes a process with nothing in it, and gives it back when the test is over."""
        worker = cls.idle[lang].pop() if cls.idle[lang] else cls(lang)
        test.addCleanup(worker.give_back)
        return worker

    def give_back(self):
        if self.proc.poll() is None:
            self.call("reset")
            self.idle[self.lang].append(self)

    @classmethod
    def close_all(cls):
        for workers in cls.idle.values():
            while workers:
                worker = workers.pop()
                worker.proc.stdin.close()
                worker.proc.wait(timeout=10)
                worker.proc.stdout.close()

    def reply(self, op, args):
        try:
            self.proc.stdin.write(json.dumps({"op": op, "args": args}) + "\n")
            self.proc.stdin.flush()
            line = self.lines.get(timeout=REPLY_TIMEOUT)
        except (OSError, queue.Empty):
            line = None
        if line is None:
            self.proc.kill()
            return {"crash": "%s worker died or hung in %s" % (self.lang, op)}
        return json.loads(line)

    def call(self, op, **args):
        reply = self.reply(op, args)
        if "crash" in reply:
            raise RuntimeError("%s: %s" % (self.lang, reply["crash"]))
        if "error" in reply:
            code = reply["error"]
            assert code in CODES, "%s gave a code that section 7 does not have: %s" % (self.lang, code)
            assert not more_than_code(reply), "%s: %s" % (self.lang, more_than_code(reply))
            REFUSED[self.lang].add(code)
            raise Refused(code)
        return reply["ok"]

    def __getattr__(self, op):
        if op.startswith("_"):
            raise AttributeError(op)
        return lambda **args: self.call(op, **args)
