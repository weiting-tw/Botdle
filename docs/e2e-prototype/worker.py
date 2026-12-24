"""測試用：一個程序代表一個人。每行一個 JSON 指令，回一行 JSON。機密只走管線，不寫檔也不印出。"""
import json
import os
import sys
import traceback

from cryptography.hazmat.bindings._rust import openssl as rust_openssl
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.hpke import AEAD, KDF, KEM, Suite

import e2e


class Worker:
    def __init__(self):
        self.secrets_ = []  # 給「伺服器資料不含機密」測試比對用

    def init(self, id, kind):
        self.me = e2e.Identity(id, kind)
        self.secrets_ += [e2e.b64(der) for der in self.me.pkcs8().values()]
        return self.me.pub

    def secrets(self):
        return self.secrets_

    def fingerprint(self, pub):
        return e2e.fingerprint(pub)

    def verify_contact(self, pub, expected):
        e2e.verify_contact(pub, expected)

    def join(self, channel, pins, anchor=None, seen=()):
        self.channel = e2e.Channel(self.me, channel, pins, anchor, seen)

    def seen(self):
        return sorted(map(list, self.channel.seen))

    def pin(self, id, value):
        self.channel.pin(id, value)

    def create_grant(self, **args):
        grant, key = e2e.create_grant(self.me, **args)
        self.secrets_.append(e2e.b64(key))
        return grant

    def accept(self, grant):
        self.channel.accept(grant)

    def latest(self):
        return {"epoch": self.channel.latest, "hash": self.channel.epochs[self.channel.latest]["hash"]}

    def make_history(self, grant, recipient):
        return self.channel.make_history(grant, recipient)

    def accept_history(self, grant, blob=None):
        self.channel.accept_history(grant, blob)

    def seal(self, fields, plaintext):
        return self.channel.seal(fields, plaintext)

    def open(self, row, once=False):
        return self.channel.open(row, once)

    def snapshot(self):
        return self.channel.snapshot()

    def seal_state(self, version, channels):
        return e2e.seal_state(self.me, version, channels)

    def open_state(self, blob, known_version=0):
        return e2e.open_state(self.me, blob, known_version)

    # 以下是攻擊者會做的事

    def forge_state(self, victim, version):
        id = victim["id"].encode()
        body = json.dumps({"v": 1, "user": victim["id"], "version": version, "channels": []}).encode()
        sealed = e2e.hpke_seal(victim["enc"], e2e.framed(e2e.LABEL_STATE_SEAL, id), body)
        return {"sealed": e2e.b64(sealed), "s": e2e.sign(self.me, e2e.LABEL_STATE_SIG, id, sealed)}

    def forge(self, header, plaintext):
        return e2e.seal_envelope(self.me, self.channel.epochs[header["epoch"]]["key"], header, plaintext)

    def resign(self, h, n, ct):
        return {"h": h, "n": n, "ct": ct, "s": e2e.sign(self.me, e2e.LABEL_MESSAGE_SIG, *map(e2e.unb64, (h, n, ct)))}

    def random_wrap(self, h, recipient):
        return e2e.wrap_key(e2e.LABEL_GRANT_WRAP, e2e.unb64(h), recipient, os.urandom(32))

    def try_unwrap(self, grant, recipient_id):
        e2e.unwrap_key(self.me, e2e.LABEL_GRANT_WRAP, e2e.unb64(grant["h"]), grant["wraps"][recipient_id], recipient_id)

    def try_epoch_key(self, epoch, envelope):
        return e2e.decrypt_envelope(self.channel.epochs[epoch]["key"], envelope)

    # 附件、復原碼、官方測試向量

    def seal_attachment(self, data, name, mime):
        blob, meta = e2e.seal_attachment(e2e.unb64(data), name, mime)
        return {"blob": e2e.b64(blob), "meta": meta}

    def open_attachment(self, blob, meta):
        return e2e.b64(e2e.open_attachment(e2e.unb64(blob), meta))

    def backup(self):
        code, backup = e2e.create_backup(self.me)
        return {"code": code, "backup": backup}

    def restore(self, id, code, backup):
        self.me = e2e.restore_identity(id, code, backup)
        return self.me.pub

    def vector(self, aead_id, info, skRm, pkRm, enc, aad, ct):
        # 公開 API 不能帶 aad，但官方向量每一筆都有，所以只在這個測試借用套件內部函式（套件自己的測試也用它）
        suite = Suite(KEM.P256, KDF.HKDF_SHA256, {1: AEAD.AES_128_GCM, 2: AEAD.AES_256_GCM}[aead_id])
        key = ec.derive_private_key(int(skRm, 16), ec.SECP256R1())
        return rust_openssl.hpke._decrypt_with_aad(
            suite, bytes.fromhex(enc + ct), key, info=bytes.fromhex(info), aad=bytes.fromhex(aad)).hex()


worker = Worker()
sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")
for line in sys.stdin:
    request = json.loads(line)
    try:
        reply = {"ok": getattr(worker, request["op"])(**request.get("args", {}))}
    except e2e.E2EError as e:
        reply = {"error": e.code}
    except Exception:
        reply = {"crash": traceback.format_exc()}
    print(json.dumps(reply), flush=True)
