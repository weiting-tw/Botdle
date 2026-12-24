"""端對端加密可行性原型（連接器端，Python 3.9 以上）。不可直接用於正式環境，見 README。

與 e2e.mjs 是同一份協定的兩個實作；改一邊就要改另一邊。
"""
import base64
import hashlib
import json
import math
import os
import re
import struct

from cryptography.exceptions import InvalidSignature, InvalidTag
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature, encode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hpke import AEAD, KDF, KEM, Suite
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

SUITE = Suite(KEM.P256, KDF.HKDF_SHA256, AEAD.AES_256_GCM)
ES256 = ec.ECDSA(hashes.SHA256())
WRAP_LEN = 65 + 32 + 16  # 封裝金鑰 + 32 位元組頻道金鑰 + GCM 標籤

# 每種用途一個標籤，避免某處的簽章或密文被搬到別處使用
LABEL_FINGERPRINT = "botdle-e2e/v1/fingerprint"
LABEL_KEY_ID = "botdle-e2e/v1/key-id"
LABEL_GRANT_SIG = "botdle-e2e/v1/grant-sig"
LABEL_GRANT_WRAP = "botdle-e2e/v1/grant-wrap"
LABEL_HISTORY_SIG = "botdle-e2e/v1/history-sig"
LABEL_HISTORY_WRAP = "botdle-e2e/v1/history-wrap"
LABEL_MESSAGE_SIG = "botdle-e2e/v1/message-sig"
LABEL_MESSAGE_AAD = "botdle-e2e/v1/message-aad"
LABEL_RECOVERY = "botdle-e2e/v1/recovery"
LABEL_STATE_SIG = "botdle-e2e/v1/state-sig"
LABEL_STATE_SEAL = "botdle-e2e/v1/state-seal"


class E2EError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


# ---- 位元組工具 ----


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def unb64(text, length=None):
    """只接受唯一的標準寫法，兩種語言的寬鬆解碼規則才不會有差異。有給 length 就連長度一起檢查。"""
    if not isinstance(text, str) or not re.fullmatch(r"[A-Za-z0-9_-]*", text) or len(text) % 4 == 1:
        raise E2EError("malformed")
    data = base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    if b64(data) != text:
        raise E2EError("malformed")
    if length is not None and len(data) != length:
        raise E2EError("malformed")
    return data


def framed(label, *parts):
    """標籤 + 0x00 + 每段前面加 4 位元組長度（big endian）。"""
    return label.encode("ascii") + b"\0" + b"".join(struct.pack(">I", len(p)) + p for p in parts)


def sha256(data):
    return hashlib.sha256(data).digest()


def hkdf(secret, salt, info, length):
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(secret)


def gcm_open(key, nonce, ct, code, aad=b""):
    try:
        return AESGCM(key).decrypt(nonce, ct, aad)
    except InvalidTag as e:
        raise E2EError(code) from e


# ---- 輸入檢查：兩種語言必須對同一份輸入給出同樣的結果 ----

MAX_SAFE = 2 ** 53 - 1  # JS 能精確表示的最大整數


def _need(ok):
    if not ok:
        raise E2EError("malformed")


def _is_text(x):
    return isinstance(x, str) and not re.search("[\ud800-\udfff]", x)  # 落單的 surrogate 無法編成 UTF-8


def _is_count(x):
    return type(x) is int and 1 <= x <= MAX_SAFE  # bool 是 int 的子類別，不能用 isinstance


def _fields(x, *names):
    """欄位必須剛好是這些，不多不少。"""
    _need(isinstance(x, dict) and set(x) == set(names))


def _check_json(x, depth=0):
    _need(depth <= 32)
    if isinstance(x, list):
        for v in x:
            _check_json(v, depth + 1)
    elif isinstance(x, dict):
        for k, v in x.items():
            _need(_is_text(k))
            _check_json(v, depth + 1)
    elif type(x) is int:
        _need(abs(x) <= MAX_SAFE)
    else:
        _need(x is None or isinstance(x, bool) or (isinstance(x, float) and math.isfinite(x)) or _is_text(x))


def _to_json(value):
    _check_json(value)
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def _number(text):
    """JS 的數字全是 double：1.0 就是 1，過大的整數會失去精確度。這裡照做。"""
    x = float(text)
    return int(x) if x.is_integer() and abs(x) <= MAX_SAFE else x


def _parse_json(data):
    try:
        x = json.loads(data.decode("utf-8"), parse_int=_number, parse_float=_number, parse_constant=lambda _: _need(False))
    except (ValueError, RecursionError) as e:
        raise E2EError("malformed") from e
    _need(isinstance(x, dict))
    _check_json(x)
    return x


def _check_contact(m):
    _need(isinstance(m, dict) and _is_text(m.get("id")) and m.get("kind") in ("person", "bot"))
    for name in ("enc", "sig"):
        _need(unb64(m.get(name), 65)[0] == 4)  # 未壓縮的 P-256 點


def _check_member(m):
    _fields(m, "id", "kind", "enc", "sig", "manage")
    _check_contact(m)
    _need(type(m["manage"]) is bool)


# ---- 身分 ----


def _raw_public(private_key):
    return private_key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def _import_public(text):
    try:
        return ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), unb64(text))
    except ValueError as e:
        raise E2EError("bad_key") from e


class Identity:
    def __init__(self, id, kind, enc=None, sig=None):
        self.enc = enc or ec.generate_private_key(ec.SECP256R1())
        self.sig = sig or ec.generate_private_key(ec.SECP256R1())
        self.pub = {"id": id, "kind": kind, "enc": b64(_raw_public(self.enc)), "sig": b64(_raw_public(self.sig))}

    def pkcs8(self):
        return {name: key.private_bytes(serialization.Encoding.DER, serialization.PrivateFormat.PKCS8,
                                        serialization.NoEncryption())
                for name, key in (("enc", self.enc), ("sig", self.sig))}


def fingerprint(pub):
    """連 id 與 kind 一起算，伺服器才不能把機器人說成人，或把甲的公鑰掛到乙名下。"""
    _check_contact(pub)
    return b64(sha256(framed(LABEL_FINGERPRINT, pub["id"].encode("utf-8"), pub["kind"].encode("utf-8"),
                             unb64(pub["enc"]), unb64(pub["sig"]))))


def verify_contact(pub, expected):
    """expected 必須來自伺服器以外的管道（當面掃碼、電話核對等）。"""
    if fingerprint(pub) != expected:
        raise E2EError("fingerprint_mismatch")


def sign(identity, label, *parts):
    """傳輸格式是 WebCrypto 用的 r||s 共 64 位元組，不是 Python 套件預設的 DER。"""
    r, s = decode_dss_signature(identity.sig.sign(framed(label, *parts), ES256))
    return b64(r.to_bytes(32, "big") + s.to_bytes(32, "big"))


def _verify(public_key, signature, label, *parts):
    raw = unb64(signature, 64)
    der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
    try:
        public_key.verify(der, framed(label, *parts), ES256)
    except InvalidSignature as e:
        raise E2EError("bad_signature") from e


# ---- 頻道金鑰 ----


def _key_id(key):
    return b64(hkdf(key, None, framed(LABEL_KEY_ID), 32))


def hpke_seal(enc, info, plaintext):
    return SUITE.encrypt(plaintext, _import_public(enc), info=info)


def _hpke_open(identity, info, raw):
    try:
        return SUITE.decrypt(raw, identity.enc, info=info)
    except InvalidTag as e:
        raise E2EError("unwrap_failed") from e


def _wrap_info(label, header_bytes, id):
    return framed(label, sha256(header_bytes), id.encode("utf-8"))


def wrap_key(label, header_bytes, recipient, key):
    return b64(hpke_seal(recipient["enc"], _wrap_info(label, header_bytes, recipient["id"]), key))


def unwrap_key(identity, label, header_bytes, wrapped, recipient_id=None):
    return _hpke_open(identity, _wrap_info(label, header_bytes, recipient_id or identity.pub["id"]), unb64(wrapped, WRAP_LEN))


def create_grant(identity, channel, epoch, prev, roster):
    """這裡不檢查發行者有沒有權限：伺服器與惡意成員本來就能產生任何內容，把關的是收件端的 accept()。"""
    key = os.urandom(32)
    data = _to_json({"v": 1, "channel": channel, "epoch": epoch, "prev": prev, "key_id": _key_id(key),
                    "roster": roster, "issuer": identity.pub["id"]})
    wraps = {m["id"]: wrap_key(LABEL_GRANT_WRAP, data, m, key) for m in roster}
    return {"h": b64(data), "s": sign(identity, LABEL_GRANT_SIG, data), "wraps": wraps}, key


def _parse_grant(grant):
    _fields(grant, "h", "s", "wraps")
    unb64(grant["s"], 64)
    _need(isinstance(grant["wraps"], dict))
    for w in grant["wraps"].values():
        unb64(w, WRAP_LEN)
    data = unb64(grant["h"])
    header = _parse_json(data)
    _fields(header, "v", "channel", "epoch", "prev", "key_id", "roster", "issuer")
    roster = header["roster"]
    _need(_is_count(header["v"]) and header["v"] == 1 and _is_text(header["channel"]) and _is_count(header["epoch"])
          and _is_text(header["issuer"]) and isinstance(roster, list))
    unb64(header["key_id"], 32)
    if header["prev"] is not None:
        unb64(header["prev"], 32)
    _need((header["epoch"] == 1) == (header["prev"] is None))
    for m in roster:
        _check_member(m)
    _need(len({m["id"] for m in roster}) == len(roster))
    return data, header


def grant_hash(grant):
    return b64(sha256(unb64(grant["h"])))


def _find(roster, id):
    return next((m for m in roster if m["id"] == id), None)


def _same_entry(a, b):
    return b is not None and all(a.get(f) == b.get(f) for f in ("id", "kind", "enc", "sig", "manage"))


def _issuer_in(roster, id):
    """只有名單裡能管理的人可以發通知或交出舊金鑰。"""
    issuer = _find(roster, id)
    if issuer is None:
        raise E2EError("issuer_not_in_roster")
    if issuer["kind"] != "person":
        raise E2EError("bot_cannot_issue")
    if not issuer["manage"]:
        raise E2EError("not_allowed")
    return issuer


# ---- 訊息 ----

ROW_FIELDS = ("channel", "id", "sender", "type", "reply_to", "mentions")


def _check_row_fields(x):
    _need(isinstance(x, dict) and all(_is_text(x.get(f)) for f in ("channel", "id", "sender", "type")))
    _need("reply_to" in x and (x["reply_to"] is None or _is_text(x["reply_to"])))
    _need(isinstance(x.get("mentions"), list) and all(map(_is_text, x["mentions"])))


def _parse_envelope(envelope):
    _fields(envelope, "h", "n", "ct", "s")
    unb64(envelope["n"], 12)
    unb64(envelope["s"], 64)
    _need(len(unb64(envelope["ct"])) >= 16)
    data = unb64(envelope["h"])
    header = _parse_json(data)
    _fields(header, "v", "epoch", "grant", *ROW_FIELDS, "sent_at")
    _check_row_fields(header)
    _need(_is_count(header["v"]) and header["v"] == 1 and _is_count(header["epoch"]) and _is_text(header["sent_at"]))
    unb64(header["grant"], 32)
    return data, header


def seal_envelope(identity, key, header, plaintext):
    h, n = _to_json(header), os.urandom(12)
    ct = AESGCM(key).encrypt(n, _to_json(plaintext), LABEL_MESSAGE_AAD.encode("ascii") + b"\0" + h)
    return {"h": b64(h), "n": b64(n), "ct": b64(ct), "s": sign(identity, LABEL_MESSAGE_SIG, h, n, ct)}


def decrypt_envelope(key, envelope):
    aad = LABEL_MESSAGE_AAD.encode("ascii") + b"\0" + unb64(envelope["h"])
    ct = unb64(envelope["ct"])
    return _parse_json(gcm_open(key, unb64(envelope["n"], 12), ct, "decrypt_failed", aad))


class Channel:
    """一個人在一個頻道裡已接受的狀態。

    anchor = {"epoch", "hash"}：從伺服器以外的管道取得，指定第一次要接受的是哪一份通知。
    pins = {id: 指紋}：核對過的成員；每份通知都會比對。
    發現名單分岔（forked）後就停用，要重新核對並用新的 anchor 建一個新的 Channel。
    原型只放記憶體；正式版必須把 latest、seen、forked 存下來，重開後才有效。
    重新核對後建新的 Channel 時，要帶入舊的 seen，否則做過的任務可以被重送。
    這個類別沒有鎖：連接器若用多執行緒，同一個頻道要自己排隊。
    """

    def __init__(self, identity, channel, pins=None, anchor=None, seen=()):
        self.me, self.channel, self.pins, self.anchor = identity, channel, dict(pins or {}), anchor
        self.latest, self.epochs, self.seen, self.forked = 0, {}, {tuple(x) for x in seen}, False

    def pin(self, id, value):
        self.pins[id] = value

    def snapshot(self):
        """存成 {id, anchor, pins}，放進個人狀態備份。"""
        self._assert_usable()
        anchor = {"epoch": self.latest, "hash": self.epochs[self.latest]["hash"]}
        return {"id": self.channel, "anchor": anchor, "pins": dict(self.pins)}

    def _assert_usable(self):
        if self.forked:
            raise E2EError("forked")
        if not self.latest:
            raise E2EError("unknown_epoch")

    def _store(self, data, header, wrapped, label):
        if wrapped is None:
            raise E2EError("no_wrap")
        key = unwrap_key(self.me, label, data, wrapped)
        if _key_id(key) != header["key_id"]:
            raise E2EError("key_id_mismatch")
        return {"hash": b64(sha256(data)), "header": header, "key": key,
                "sig_keys": {m["id"]: _import_public(m["sig"]) for m in header["roster"]}}

    def accept(self, grant):
        if self.forked:
            raise E2EError("forked")
        data, header = _parse_grant(grant)
        epoch, digest = header["epoch"], b64(sha256(data))
        if header["channel"] != self.channel:
            raise E2EError("wrong_channel")
        current, known = self.epochs.get(self.latest), self.epochs.get(epoch)
        # trusted：發行者的金鑰與權限只從這份名單取
        if not current:
            if not self.anchor:
                raise E2EError("no_anchor")
            if epoch != self.anchor["epoch"] or digest != self.anchor["hash"]:
                raise E2EError("anchor_mismatch")
            trusted = header["roster"]
        elif known:
            if digest == known["hash"]:
                raise E2EError("rollback")
            trusted = self.epochs.get(epoch - 1, known)["header"]["roster"]
        else:
            if epoch < self.latest:
                raise E2EError("rollback")
            if epoch != self.latest + 1:
                raise E2EError("epoch_gap")
            trusted = current["header"]["roster"]
        _verify(_import_public(_issuer_in(trusted, header["issuer"])["sig"]), grant["s"], LABEL_GRANT_SIG, data)
        # 走到這裡表示確實是管理者簽的；與手上的紀錄對不起來就是分岔。外人簽的不會讓頻道停用
        if known:
            self.forked = True
            raise E2EError("fork")
        if current and header["prev"] != current["hash"]:
            self.forked = True
            raise E2EError("prev_mismatch")
        for m in header["roster"]:
            if m["id"] in self.pins:
                verify_contact(m, self.pins[m["id"]])
        if _find(header["roster"], self.me.pub["id"]) is None:
            raise E2EError("not_in_roster")
        self.epochs[epoch] = self._store(data, header, grant["wraps"].get(self.me.pub["id"]), LABEL_GRANT_WRAP)
        self.latest = epoch

    def make_history(self, grant, recipient):
        """把某一代的金鑰另外交給新成員（預設不給）。recipient 必須與目前名單裡的那一筆完全相同。"""
        self._assert_usable()
        roster = self.epochs[self.latest]["header"]["roster"]
        _issuer_in(roster, self.me.pub["id"])
        _check_member(recipient)
        if not _same_entry(recipient, _find(roster, recipient["id"])):
            raise E2EError("not_in_roster")
        data, header = _parse_grant(grant)
        if self.epochs.get(header["epoch"], {}).get("hash") != b64(sha256(data)):
            raise E2EError("unknown_epoch")
        wrapped = grant["wraps"].get(self.me.pub["id"])
        if wrapped is None:
            raise E2EError("no_wrap")
        w = wrap_key(LABEL_HISTORY_WRAP, data, recipient, unwrap_key(self.me, LABEL_GRANT_WRAP, data, wrapped))
        s = sign(self.me, LABEL_HISTORY_SIG, sha256(data), recipient["id"].encode("utf-8"), unb64(w))
        return {"issuer": self.me.pub["id"], "w": w, "s": s}

    def accept_history(self, grant, blob=None):
        """只能從手上最舊的一代往前接一代：舊通知的真偽由下一代標頭裡的 prev 雜湊保證。

        不給 blob 時用舊通知裡原本就給自己的那份（例如換新裝置後從最新一代往回讀）。
        """
        self._assert_usable()
        data, header = _parse_grant(grant)
        if blob is not None:
            _fields(blob, "issuer", "w", "s")
            _need(_is_text(blob["issuer"]))
            unb64(blob["w"], WRAP_LEN)
            unb64(blob["s"], 64)
        digest = sha256(data)
        # prev 只證明「簽下一代的人指向這一份」。惡意管理者可以指向任何自己做的通知，頻道與代數也要接得上。
        if header["channel"] != self.channel:
            raise E2EError("wrong_channel")
        if header["epoch"] != min(self.epochs) - 1:
            raise E2EError("epoch_gap")
        if self.epochs[min(self.epochs)]["header"]["prev"] != b64(digest):
            raise E2EError("prev_mismatch")
        if blob is None:
            self.epochs[header["epoch"]] = self._store(
                data, header, grant["wraps"].get(self.me.pub["id"]), LABEL_GRANT_WRAP)
            return
        current = self.epochs[self.latest]
        issuer = _issuer_in(current["header"]["roster"], blob["issuer"])
        _verify(current["sig_keys"][issuer["id"]], blob["s"], LABEL_HISTORY_SIG,
                digest, self.me.pub["id"].encode("utf-8"), unb64(blob["w"]))
        self.epochs[header["epoch"]] = self._store(data, header, blob["w"], LABEL_HISTORY_WRAP)

    def seal(self, fields, plaintext):
        """回傳要交給伺服器的一列：明文欄位供伺服器路由，envelope 是加密內容。"""
        self._assert_usable()
        state = self.epochs[self.latest]
        row = {"channel": self.channel, "id": fields["id"], "sender": self.me.pub["id"], "type": fields["type"],
               "reply_to": fields.get("reply_to"), "mentions": fields.get("mentions", [])}
        header = {"v": 1, "epoch": self.latest, "grant": state["hash"], **row, "sent_at": fields["sent_at"]}
        return {**row, "envelope": seal_envelope(self.me, state["key"], header, plaintext)}

    def open(self, row, once=False):
        """once：機器人處理訊息時用。必須在簽過的 mentions 裡，同一個 id 只會成功一次，分岔後一律不處理。"""
        _check_row_fields(row)
        env = row.get("envelope")
        data, header = _parse_envelope(env)
        signed = (data, unb64(env["n"]), unb64(env["ct"]))
        if once and self.forked:
            raise E2EError("forked")
        if header["channel"] != self.channel:
            raise E2EError("wrong_channel")
        state = self.epochs.get(header["epoch"])
        if state is None:
            raise E2EError("unknown_epoch")
        if header["grant"] != state["hash"]:
            # 只有目前成員真的簽過才停用頻道；外人與已移除的人做不到
            key = self.epochs[self.latest]["sig_keys"].get(header["sender"])
            if key is not None:
                try:
                    _verify(key, env["s"], LABEL_MESSAGE_SIG, *signed)
                    self.forked = True
                except E2EError:
                    pass
            raise E2EError("grant_mismatch")
        if header["sender"] not in state["sig_keys"]:
            raise E2EError("sender_not_in_roster")
        _verify(state["sig_keys"][header["sender"]], env["s"], LABEL_MESSAGE_SIG, *signed)
        if any(header[f] != row[f] for f in ROW_FIELDS):
            raise E2EError("row_mismatch")
        plaintext = decrypt_envelope(state["key"], env)
        if once:
            if self.me.pub["id"] not in header["mentions"]:
                raise E2EError("not_addressed")
            handled = (header["sender"], header["id"])  # 只看 id 的話，別人可以先用掉同一個 id
            if handled in self.seen:
                raise E2EError("replay")
            self.seen.add(handled)
        return plaintext


# ---- 附件 ----


def seal_attachment(data, name, mime):
    """blob 給伺服器；meta 放進訊息明文。"""
    key, nonce = os.urandom(32), os.urandom(12)
    return AESGCM(key).encrypt(nonce, data, None), {"key": b64(key), "nonce": b64(nonce), "name": name, "mime": mime}


def open_attachment(blob, meta):
    _fields(meta, "key", "nonce", "name", "mime")
    _need(_is_text(meta["name"]) and _is_text(meta["mime"]))
    return gcm_open(unb64(meta["key"], 32), unb64(meta["nonce"], 12), blob, "attachment_failed")


# ---- 復原碼 ----


def _recovery_key(secret, salt, id):
    return hkdf(secret, salt, framed(LABEL_RECOVERY, id.encode("utf-8")), 32)


def create_backup(identity):
    secret, salt, n = os.urandom(20), os.urandom(16), os.urandom(12)
    body = _to_json({"pub": identity.pub, **{name: b64(der) for name, der in identity.pkcs8().items()}})
    ct = AESGCM(_recovery_key(secret, salt, identity.pub["id"])).encrypt(n, body, None)
    text = base64.b32encode(secret).decode("ascii")  # 20 位元組剛好是 32 個字，不需補位
    code = "-".join(text[i:i + 4] for i in range(0, 32, 4))
    return code, {"v": 1, "salt": b64(salt), "n": b64(n), "ct": b64(ct)}


def restore_identity(id, code, backup):
    _fields(backup, "v", "salt", "n", "ct")
    _need(_is_count(backup["v"]) and backup["v"] == 1)
    salt, n, ct = unb64(backup["salt"], 16), unb64(backup["n"], 12), unb64(backup["ct"])
    text = re.sub(r"[\s-]", "", code.upper())
    if not re.fullmatch(r"[A-Z2-7]{32}", text):
        raise E2EError("recovery_failed")
    body = _parse_json(gcm_open(_recovery_key(base64.b32decode(text), salt, id), n, ct, "recovery_failed"))
    enc, sig = (serialization.load_der_private_key(unb64(body[name]), None) for name in ("enc", "sig"))
    return Identity(id, body["pub"]["kind"], enc, sig)


# ---- 個人狀態備份 ----
# 內容用 HPKE 封給自己的公鑰，再用自己的簽章金鑰簽整份密文。
# 伺服器也能封給這把公鑰，所以真偽只看簽章。


def _state_info(id):
    return framed(LABEL_STATE_SEAL, id.encode("utf-8"))


def seal_state(identity, version, channels):
    """channels：各頻道 snapshot() 的清單；version 每次存檔加一。"""
    id = identity.pub["id"]
    body = _to_json({"v": 1, "user": id, "version": version, "channels": channels})
    sealed = hpke_seal(identity.pub["enc"], _state_info(id), body)
    return {"sealed": b64(sealed), "s": sign(identity, LABEL_STATE_SIG, id.encode("utf-8"), sealed)}


def open_state(identity, blob, known_version=0):
    """known_version：這台裝置看過的最新版本；全新裝置沒有這個資訊，無法發現伺服器給了舊的一份。"""
    _fields(blob, "sealed", "s")
    id, sealed = identity.pub["id"], unb64(blob["sealed"])
    _verify(identity.sig.public_key(), blob["s"], LABEL_STATE_SIG, id.encode("utf-8"), sealed)
    state = _parse_json(_hpke_open(identity, _state_info(id), sealed))
    _fields(state, "v", "user", "version", "channels")
    _need(_is_count(state["v"]) and state["v"] == 1 and state["user"] == id and _is_count(state["version"])
          and isinstance(state["channels"], list))
    for c in state["channels"]:
        _fields(c, "id", "anchor", "pins")
        _fields(c["anchor"], "epoch", "hash")
        _need(_is_text(c["id"]) and _is_count(c["anchor"]["epoch"]) and isinstance(c["pins"], dict))
        for value in (c["anchor"]["hash"], *c["pins"].values()):
            unb64(value, 32)
    if state["version"] < known_version:
        raise E2EError("rollback")
    return state
