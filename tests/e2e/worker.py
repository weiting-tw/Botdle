"""One process is one person or bot. One JSON command per line in, one JSON reply per line out.

Same commands as ops.mjs.
"""
import base64
import json
import pathlib
import sys
import threading
import traceback

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "connector"))

import botdle_e2e as e2e
from cryptography.hazmat.bindings._rust import openssl as rust_openssl
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.hpke import AEAD, KDF, KEM, Suite


def plain(opened):
    return {"header": opened["header"], "content": opened["content"], "sender_kind": opened["sender_kind"],
            "stale": opened["stale"], "verified": opened["verified"]}


def prf_bytes(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4)) if isinstance(text, str) else text


def carried(error, path=""):
    """Everything a program that records errors can find in one, also in the errors it came from."""
    found = {path + "name": type(error).__name__, path + "message": str(error)}
    for i, value in enumerate(error.args):
        found["%sargs.%d" % (path, i)] = str(value)
    for name, value in vars(error).items():
        found[path + name] = str(value)
    for name in ("__cause__", "__context__"):
        if getattr(error, name) is not None:
            found.update(carried(getattr(error, name), path + name + "."))
    if not path:
        found["trace"] = "".join(traceback.format_exception(type(error), error, error.__traceback__))
    return found


class Worker:
    me = channel = None

    def reset(self):
        self.me = self.channel = None

    def init(self, id, kind, device=None):
        self.me, secret = e2e.create_identity(id, kind, device)
        return {"contact": self.me.contact, "secret": secret}

    def import_identity(self, id, kind, device, secret):
        self.me = e2e.import_identity(id, kind, device, secret)
        return self.me.contact

    def contact(self):
        return self.me.contact

    def my_ref(self):
        return self.me.ref

    def ref_of(self, contact):
        return e2e.ref_of(contact)

    def create_backup(self, id, secret):
        code, backup = e2e.create_backup(id, secret)
        return {"code": code, "backup": backup}

    def restore(self, id, code, backup):
        self.me, secret = e2e.restore_backup(id, code, backup)
        return {"contact": self.me.contact, "secret": secret}

    def create_passkey_backup(self, id, passkey, prf, secret):
        return e2e.create_passkey_backup(id, passkey, prf_bytes(prf), secret)

    def restore_passkey(self, id, passkey, prf, backup):
        self.me, secret = e2e.restore_passkey_backup(id, passkey, prf_bytes(prf), backup)
        return {"contact": self.me.contact, "secret": secret}

    def fingerprint(self, contact):
        return e2e.fingerprint(contact)

    def safety_number(self, fp):
        return e2e.safety_number(fp)

    def verify_contact(self, contact, fp):
        e2e.verify_contact(contact, fp)

    def seal_state(self, state):
        return e2e.seal_state(self.me, state)

    def open_state(self, blob, known_version=0):
        return e2e.open_state(self.me, blob, known_version)

    def encode_code(self, data):
        return e2e.encode_channel_code(data)

    def decode_code(self, text):
        return e2e.decode_channel_code(text)

    def for_member(self, upload, ref):
        return e2e.for_member(upload, ref)

    def create(self, channel, roster, pins):
        self.channel = e2e.Channel.create(self.me, channel, roster, pins)
        return self.channel.pending

    def join(self, code, pins, seen=None, at_least=0):
        self.channel = e2e.Channel.join(self.me, code, pins, seen, at_least)

    def pending(self):
        return self.channel.pending

    def prepare(self, roster):
        return self.channel.prepare_grant(roster)

    def accept(self, delivery):
        self.channel.accept(delivery)

    def make_history(self, epoch, to):
        return self.channel.make_history(epoch, to)

    def accept_history(self, delivery, history=None):
        self.channel.accept_history(delivery, history)

    def code(self):
        return self.channel.code()

    def restart_code(self):
        return self.channel.restart_code()

    def drop_pending(self):
        self.channel.drop_pending()

    def info(self):
        c = self.channel
        return {"latest": c.latest, "oldest": c.oldest, "forked": c.forked, "fork": c.fork, "removed": c.removed, "seen": c.seen,
                "roster": c.roster if c.latest else None, "hash": c.hash(c.latest) if c.latest else None}

    def hash(self, epoch):
        return self.channel.hash(epoch)

    def pin(self, ref, fp):
        self.channel.pin(ref, fp)

    def seal(self, fields, content):
        return self.channel.seal(fields, content)

    def open(self, row, envelope):
        return plain(self.channel.open(row, envelope))

    def handle(self, row, envelope, **options):
        return plain(self.channel.handle(row, envelope, **options))

    def save(self):
        return self.channel.save()

    def load(self, saved):
        self.channel = e2e.Channel.load(self.me, saved)

    def not_unpacked(self, calls):
        """What each call raises when `me` is all that create_identity() returned, with the private keys in it."""
        self.me = e2e.create_identity(self.me.contact["id"], "person")
        found = []
        for op, args in calls:
            try:
                getattr(self, op)(**args)
                found.append(None)
            except Exception as e:
                keeps = any(x is self.me for x in vars(e).values()) or getattr(e, "obj", None) is self.me
                found.append([type(e).__name__, str(e), keeps])
        return found

    def together(self, calls):
        """Runs every call in its own thread, all released at the same moment."""
        results, gate = [None] * len(calls), threading.Barrier(len(calls))

        def one(i, op, args):
            gate.wait()
            reply = self.run(op, args)
            results[i] = "ok" if "ok" in reply else reply.get("error") or reply["crash"]

        threads = [threading.Thread(target=one, args=(i, op, args)) for i, (op, args) in enumerate(calls)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        return results

    def hpke_vector(self, aead_id, info, skRm, pkRm, enc, aad, ct, **_):
        # The public API takes no aad, but every official vector has one. Only this check uses the internal function.
        suite = Suite(KEM.P256, KDF.HKDF_SHA256, {1: AEAD.AES_128_GCM, 2: AEAD.AES_256_GCM}[aead_id])
        key = ec.derive_private_key(int(skRm, 16), ec.SECP256R1())
        return rust_openssl.hpke._decrypt_with_aad(
            suite, bytes.fromhex(enc + ct), key, info=bytes.fromhex(info), aad=bytes.fromhex(aad)).hex()

    def run(self, op, args):
        try:
            return {"ok": getattr(self, op)(**args)}
        except e2e.E2EError as e:
            return {"error": e.code, "carries": carried(e)}
        except Exception:
            return {"crash": traceback.format_exc()}


if __name__ == "__main__":
    worker = Worker()
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        request = json.loads(line)
        print(json.dumps(worker.run(request["op"], request.get("args", {}))), flush=True)
