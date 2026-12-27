"""End-to-end encryption for Botdle (Python 3.9+, needs `cryptography` 48.0.1 or newer).

docs/e2e-format.md is the specification; web/e2e/e2e.js does the same in the
browser. "Section" in the comments below means a section of that document.

    identity, secret = create_identity(user_id, "person")
    channel = Channel.create(identity, channel_id, roster, pins)   # a manager starts a channel
    upload = channel.pending                                       # save(), then send it to the hub
    channel.accept(for_member(upload, identity.ref))               # once the hub has it
    channel = Channel.join(identity, code, pins)                   # everyone else, then accept()
    envelope = channel.seal({"type": "text"}, {"text": "hello"})
    channel.open(row, envelope)                                    # to show it
    channel.handle(row, envelope)                                  # to act on it: save() before acting

Input that is refused raises E2EError; its `code` is one of section 7 and is
safe to report. No message contains keys or text.
"""
from __future__ import annotations

import base64
import functools
import hashlib
import json
import re
import secrets
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, NoReturn, Optional

from cryptography.exceptions import InvalidSignature, InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature, encode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hpke import AEAD, KDF, KEM, Suite
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

VERSION = 1

# Limits of section 1.5: bytes after decoding, characters or entries
MAX_ROSTER = 256
MAX_GRANT_HEADER = 131_072
MAX_MESSAGE_HEADER = 8_192
MIN_PADDED, MAX_PADDED = 256, 262_144
MAX_CIPHERTEXT = MAX_PADDED + 16    # with the tag
MAX_TEXT = 32_000
MAX_GOAL = 500
MAX_DONE_WHEN = 1_000
MAX_MENTIONS = 100
MAX_SHARED = 20                     # messages in one share record
MAX_SHARE_NAME = 100
MAX_STATE = 1_048_576
MAX_PASSKEY = 1_023                 # the id of a passkey
MAX_EPOCH = 2_147_483_647
MAX_DEPTH = 16                      # lists and objects inside one another
MAX_COUNTER = 2**53 - 1             # the largest integer JavaScript counts exactly

KEY_LEN, NONCE_LEN, TAG_LEN = 32, 12, 16
HASH_LEN, POINT_LEN, SIGNATURE_LEN = 32, 65, 64
WRAP_LEN = POINT_LEN + KEY_LEN + TAG_LEN
DAY_MS = 86_400_000
MAX_AGE_MS, MAX_AHEAD_MS = 7 * DAY_MS, DAY_MS

CONTACT_FIELDS = ("id", "kind", "device", "enc", "sig")
MEMBER_FIELDS = CONTACT_FIELDS + ("manage",)
GRANT_FIELDS = ("v", "channel", "epoch", "prev", "key_id", "roster", "issuer")
ANCHOR_FIELDS = ("channel", "epoch", "grant")
HISTORY_FIELDS = ("v", "grant", "to", "issuer", "w", "s")
MESSAGE_FIELDS = ("v", "channel", "epoch", "grant", "id", "sender", "device", "type",
                  "reply_to", "mentions", "due_at", "reassigns", "sent_at")
ROW_FIELDS = ("channel", "id", "sender", "type", "reply_to", "mentions", "due_at", "reassigns")
SAVED_FIELDS = ("v", "ref", "code", "epochs", "latest", "pending", "fork", "removed", "seen", "pins")
CONTENT_FIELDS = ("text", "task", "files")
SHARE_FIELDS = ("channel", "name", "messages", "key")
MESSAGE_TYPES = ("text", "task_request", "task_result")

_SUITE = Suite(KEM.P256, KDF.HKDF_SHA256, AEAD.AES_256_GCM)
_ES256 = ec.ECDSA(hashes.SHA256())
_EPOCH_START = datetime(1970, 1, 1, tzinfo=timezone.utc)

# Used with fullmatch only: `$` also matches before a final newline
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_TIME = re.compile(r"(20[0-9]{2})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})\.([0-9]{3})Z")
_BASE64URL = re.compile(r"[A-Za-z0-9_-]*")
_RECOVERY_CODE = re.compile(r"[A-Z2-7]{32}")
_TYPE_NAME = re.compile(r"[a-z0-9_]+")
# A whole string, or one bracket. A string without an end takes all that is left: starting
# again at every quote in it would take the square of its length.
_JSON_NESTING = re.compile(r'"(?:[^"\\]|\\.)*(?:"|\\?\Z)|[\[{\]}]', re.DOTALL)
_SURROGATE = re.compile("[\ud800-\udfff]")
_ASCII_SPACE = " \t\r\n"
_RECOVERY_INPUT = {**{ord(c): None for c in _ASCII_SPACE + "-"}, **{c: c - 32 for c in range(ord("a"), ord("z") + 1)}}


class E2EError(Exception):
    """Something was refused. `code` is one of section 7."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def _fail(code: str) -> NoReturn:
    raise E2EError(code)


def _need(ok: bool) -> None:
    if not ok:
        _fail("malformed")


# ---------------------------------------------------------------------------
# Encoding (sections 1.2 and 1.3)
# ---------------------------------------------------------------------------
def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _unb64(text: Any, length: Optional[int] = None, limit: Optional[int] = None) -> bytes:
    """Decode the one accepted spelling. The size is checked before decoding."""
    _need(isinstance(text, str))
    _need(bool(_BASE64URL.fullmatch(text)))
    size = len(text) * 3 // 4
    if limit is not None and size > limit:
        _fail("too_large")
    _need((length is None or size == length) and len(text) % 4 != 1)
    data = base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    _need(_b64(data) == text)
    return data


def _framed(label: str, *parts: bytes) -> bytes:
    """The input of a signature or key derivation: a label per use, a length before each part."""
    head = b"botdle-e2e/v1/" + label.encode("ascii") + b"\0"
    return head + b"".join(len(p).to_bytes(4, "big") + p for p in parts)


def _json_bytes(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def _json_number(text: str) -> Any:
    """Read a number the way JavaScript does, so that both sides see the same value."""
    value = float(text)
    return int(value) if value.is_integer() else value


def _json_constant(_name: str) -> NoReturn:
    raise ValueError("not JSON")    # NaN, Infinity


def _check_depth(text: str) -> None:
    """Parsers give up at different depths, so both languages count first and stop at the same one."""
    depth = 0
    for mark in _JSON_NESTING.findall(text):
        depth += {"[": 1, "{": 1, "]": -1, "}": -1}.get(mark, 0)
        _need(depth <= MAX_DEPTH)


def _parse_json(data: bytes) -> dict:
    try:
        text = data.decode("utf-8")
        _check_depth(text)
        value = json.loads(text, parse_int=_json_number, parse_float=_json_number,
                           parse_constant=_json_constant)
    except ValueError:
        value = None    # refused below: a chained decoding error would carry the text
    _need(isinstance(value, dict))
    return value


# ---------------------------------------------------------------------------
# Checks of single values
# ---------------------------------------------------------------------------
def _check_version(value: Any) -> None:
    """Comes before every other check of an object (section 1.4)."""
    _need(isinstance(value, dict))
    v = value.get("v")
    _need(type(v) in (int, float))
    try:
        v = float(v)                # every number is a double first (section 1.3)
    except OverflowError:
        v = float("inf")
    _need(v.is_integer() and v >= 1)
    if v > VERSION:
        _fail("unsupported_version")


def _fields(value: Any, names: tuple) -> dict:
    """A copy in the documented order. The fields have to be exactly these."""
    _need(isinstance(value, dict) and len(value) == len(names) and all(n in value for n in names))
    return {n: value[n] for n in names}


def _in_order(value: Any, names: tuple) -> dict:
    """The fields of an object with only one way to write it (section 1.3)."""
    fields = _fields(value, names)
    _need(tuple(value) == names)
    return fields


def _check_id(value: Any) -> None:
    _need(isinstance(value, str) and bool(_UUID.fullmatch(value)))


def _check_optional_id(value: Any) -> None:
    if value is not None:
        _check_id(value)


def _check_ref(value: Any) -> None:
    _need(isinstance(value, str))
    member, slash, device = value.partition("/")
    _check_id(member)
    if slash:
        _check_id(device)


def _check_epoch(value: Any) -> None:
    _need(type(value) is int and value >= 1)
    if value > MAX_EPOCH:
        _fail("too_large")


def _check_state_version(value: Any) -> None:
    _need(type(value) is int and 1 <= value <= MAX_COUNTER)


def _check_text(value: Any, limit: int) -> None:
    """`limit` counts code points. A lone surrogate cannot be written as UTF-8."""
    _need(isinstance(value, str) and not _SURROGATE.search(value))
    if len(value) > limit:
        _fail("too_large")


def _millis(value: Any) -> int:
    """Milliseconds since 1970 of a time as section 1.3 writes it."""
    match = _TIME.fullmatch(value) if isinstance(value, str) else None
    if not match:
        _fail("malformed")
    *parts, millis = (int(g) for g in match.groups())
    try:
        moment = datetime(*parts, tzinfo=timezone.utc)
    except ValueError:              # 30 February, 24:00, second 60
        moment = None
    if moment is None:
        _fail("malformed")
    return (moment - _EPOCH_START) // timedelta(seconds=1) * 1000 + millis


def _now_text() -> str:
    now = datetime.now(timezone.utc)
    return now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"


# ---------------------------------------------------------------------------
# Keys, signatures and locks (section 1.1)
# ---------------------------------------------------------------------------
def _sha256(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


def _hkdf(secret: bytes, salt: Optional[bytes], info: bytes) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=KEY_LEN, salt=salt, info=info).derive(secret)


def _key_id(key: bytes) -> str:
    return _b64(_hkdf(key, None, _framed("key-id")))


def _point(text: Any) -> bytes:
    """The bytes of a public key, which has to be written uncompressed."""
    point = _unb64(text, POINT_LEN)
    _need(point[0] == 4)
    return point


def _public_key(text: Any) -> ec.EllipticCurvePublicKey:
    point = _point(text)
    try:
        key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
    except ValueError:              # not on the curve
        key = None
    return key or _fail("bad_key")


def _public_text(key: ec.EllipticCurvePrivateKey) -> str:
    return _b64(key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint))


def _private_key(pair: dict) -> ec.EllipticCurvePrivateKey:
    scalar = int.from_bytes(_unb64(pair["d"], KEY_LEN), "big")
    try:
        key = ec.derive_private_key(scalar, ec.SECP256R1())
    except ValueError:              # 0, or not below the order of the curve
        key = None
    if key is None or _public_text(key) != pair["pub"]:
        _fail("bad_key")
    return key


def _secret_pair(key: ec.EllipticCurvePrivateKey) -> dict:
    return {"d": _b64(key.private_numbers().private_value.to_bytes(KEY_LEN, "big")), "pub": _public_text(key)}


def _verify(key: ec.EllipticCurvePublicKey, signature: str, data: bytes) -> None:
    raw = _unb64(signature, SIGNATURE_LEN)
    der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
    try:
        key.verify(der, data, _ES256)
        return
    except InvalidSignature:
        pass
    _fail("bad_signature")


def _hpke_seal(public_key: str, info: bytes, plaintext: bytes) -> bytes:
    return _SUITE.encrypt(plaintext, _public_key(public_key), info=info)


def _gcm_open(key: bytes, nonce: bytes, ciphertext: bytes, aad: Optional[bytes], code: str) -> bytes:
    try:
        return AESGCM(key).decrypt(nonce, ciphertext, aad)
    except InvalidTag:
        pass
    _fail(code)


# ---------------------------------------------------------------------------
# Identity and fingerprints (sections 2.1 and 2.2)
# ---------------------------------------------------------------------------
def _ref(member: dict) -> str:
    return member["id"] if member["device"] is None else f"{member['id']}/{member['device']}"


def _check_owner(member: dict) -> None:
    _check_id(member["id"])
    _need(member["kind"] in ("person", "bot"))
    if member["kind"] == "bot":
        _check_id(member["device"])
    else:
        _need(member["device"] is None)


def _check_contact(member: dict) -> None:
    _check_owner(member)
    _point(member["enc"])
    _point(member["sig"])


def _check_keys(member: dict) -> None:
    """Both on the curve, and not one key for both uses."""
    _public_key(member["enc"])
    _public_key(member["sig"])
    if member["enc"] == member["sig"]:
        _fail("bad_key")


def ref_of(contact: dict) -> str:
    """The unique name of a member: the id of a person, `id/device` for a bot."""
    _need(isinstance(contact, dict) and all(f in contact for f in ("id", "kind", "device")))
    _check_owner(contact)
    return _ref(contact)


class Identity:
    """The two private keys of a person or of a bot on one computer."""

    __slots__ = ("_contact", "_enc", "_sig")

    def __init__(self, contact: dict, enc: ec.EllipticCurvePrivateKey, sig: ec.EllipticCurvePrivateKey):
        self._contact, self._enc, self._sig = contact, enc, sig

    def __repr__(self) -> str:
        return f"<Identity {self.ref}>"

    @property
    def contact(self) -> dict:
        return dict(self._contact)

    @property
    def ref(self) -> str:
        return _ref(self._contact)

    def _sign(self, data: bytes) -> str:
        r, s = decode_dss_signature(self._sig.sign(data, _ES256))
        return _b64(r.to_bytes(32, "big") + s.to_bytes(32, "big"))

    def _hpke_open(self, info: bytes, sealed: bytes) -> bytes:
        if sealed[0] != 4:          # OpenSSL also takes the hybrid spelling of a point
            _fail("unwrap_failed")
        try:
            return _SUITE.decrypt(sealed, self._enc, info=info)
        except InvalidTag:
            pass
        _fail("unwrap_failed")


def _check_identity(identity: Any) -> None:
    """Whoever forgets to unpack create_identity() would get an AttributeError that holds the private keys."""
    if not isinstance(identity, Identity):
        raise TypeError("this is not an Identity")


def create_identity(id: str, kind: str, device: Optional[str] = None) -> tuple[Identity, dict]:
    """(identity, secret). `secret` holds the private keys: store or back it up, then drop it."""
    secret = {name: _secret_pair(ec.generate_private_key(ec.SECP256R1())) for name in ("enc", "sig")}
    return import_identity(id, kind, device, secret), secret


def import_identity(id: str, kind: str, device: Optional[str], secret: dict) -> Identity:
    contact = {"id": id, "kind": kind, "device": device}
    _check_owner(contact)
    pairs = {name: _fields(pair, ("d", "pub")) for name, pair in _fields(secret, ("enc", "sig")).items()}
    for pair in pairs.values():
        _unb64(pair["d"], KEY_LEN)
        _point(pair["pub"])
    enc, sig = _private_key(pairs["enc"]), _private_key(pairs["sig"])
    contact = {**contact, "enc": _public_text(enc), "sig": _public_text(sig)}
    _check_keys(contact)
    return Identity(contact, enc, sig)


def _fingerprint(member: dict) -> str:
    return _b64(_sha256(_framed(
        "fingerprint", member["id"].encode(), member["kind"].encode(), (member["device"] or "").encode(),
        _point(member["enc"]), _point(member["sig"]))))


def fingerprint(contact: dict) -> str:
    """Covers who it is as well as the keys."""
    contact = _fields(contact, CONTACT_FIELDS)
    _check_contact(contact)
    _check_keys(contact)
    return _fingerprint(contact)


def safety_number(fp: str) -> str:
    """The 30 digits two people read to each other."""
    data = _unb64(fp, HASH_LEN)
    return " ".join(f"{int.from_bytes(data[i:i + 5], 'big') % 100_000:05d}" for i in range(0, 30, 5))


def verify_contact(contact: dict, fp: str) -> None:
    if fingerprint(contact) != fp:
        _fail("fingerprint_mismatch")


# ---------------------------------------------------------------------------
# Recovery backup (section 2.3)
# ---------------------------------------------------------------------------
def _recovery_key(code_bytes: bytes, salt: bytes, user: str) -> bytes:
    return _hkdf(code_bytes, salt, _framed("recovery", user.encode()))


def _read_recovery_code(code: Any) -> bytes:
    text = code.translate(_RECOVERY_INPUT) if isinstance(code, str) else ""
    if not _RECOVERY_CODE.fullmatch(text):
        _fail("bad_recovery_code")
    return base64.b32decode(text)


def _lock_secret(id: str, secret: dict, key_for: Callable[[bytes], bytes]) -> dict:
    """The private keys, locked for their owner. key_for() gives the key for a new salt."""
    import_identity(id, "person", None, secret)     # never back up keys that do not belong together
    salt, nonce = secrets.token_bytes(16), secrets.token_bytes(NONCE_LEN)
    pairs = {name: _fields(secret[name], ("d", "pub")) for name in ("enc", "sig")}
    body = _json_bytes({"v": VERSION, "user": id, **pairs})
    ct = AESGCM(key_for(salt)).encrypt(nonce, body, None)
    return {"salt": _b64(salt), "n": _b64(nonce), "ct": _b64(ct)}


def create_backup(id: str, secret: dict) -> tuple[str, dict]:
    """(recovery code, backup). Only a person has one."""
    code_bytes = secrets.token_bytes(20)
    locked = _lock_secret(id, secret, lambda salt: _recovery_key(code_bytes, salt, id))
    text = base64.b32encode(code_bytes).decode("ascii")
    code = "-".join(text[i:i + 4] for i in range(0, len(text), 4))
    return code, {"v": VERSION, "user": id, **locked}


def restore_backup(id: str, code: str, backup: dict) -> tuple[Identity, dict]:
    """(identity, secret), as create_identity returned them."""
    backup, salt, nonce, ct = _read_backup(backup, ("v", "user", "salt", "n", "ct"))
    code_bytes = _read_recovery_code(code)
    if backup["user"] != id:
        _fail("recovery_failed")
    return _open_secret(id, _recovery_key(code_bytes, salt, id), nonce, ct)


def _read_backup(backup: Any, names: tuple) -> tuple[dict, bytes, bytes, bytes]:
    _check_version(backup)
    backup = _fields(backup, names)
    _check_id(backup["user"])
    return backup, _unb64(backup["salt"], 16), _unb64(backup["n"], NONCE_LEN), _unb64(backup["ct"])


def _open_secret(id: str, key: bytes, nonce: bytes, ct: bytes) -> tuple[Identity, dict]:
    secret = _parse_backup_body(_gcm_open(key, nonce, ct, None, "recovery_failed"), id)
    try:
        return import_identity(id, "person", None, secret), secret
    except E2EError as e:
        refused = e.code
    _fail("recovery_failed" if refused == "bad_key" else refused)


def _parse_backup_body(data: bytes, user: str) -> dict:
    body = _parse_json(data)
    _check_version(body)
    body = _fields(body, ("v", "user", "enc", "sig"))
    _check_id(body["user"])
    secret = {name: _fields(body[name], ("d", "pub")) for name in ("enc", "sig")}
    for pair in secret.values():
        _unb64(pair["d"], KEY_LEN)
        _point(pair["pub"])
    _need(_json_bytes({**body, **secret}) == data)
    if body["user"] != user:
        _fail("recovery_failed")
    return secret


# ---------------------------------------------------------------------------
# The same backup, locked for one passkey (section 2.6)
# ---------------------------------------------------------------------------
def _passkey_key(prf: bytes, salt: bytes, user: str, passkey: bytes) -> bytes:
    # The hash of the id: a long one would be more than some engines take here
    return _hkdf(prf, salt, _framed("passkey", user.encode(), _sha256(passkey)))


def _read_passkey(passkey: Any) -> bytes:
    data = _unb64(passkey, limit=MAX_PASSKEY)
    _need(len(data) > 0)
    return data


def _check_prf(prf: Any) -> None:
    _need(isinstance(prf, bytes) and len(prf) == KEY_LEN)


def create_passkey_backup(id: str, passkey: str, prf: bytes, secret: dict) -> dict:
    """`passkey` is the credential id in base64url, `prf` the 32 bytes this passkey gives."""
    data = _read_passkey(passkey)
    _check_prf(prf)
    locked = _lock_secret(id, secret, lambda salt: _passkey_key(prf, salt, id, data))
    return {"v": VERSION, "user": id, "passkey": passkey, **locked}


def restore_passkey_backup(id: str, passkey: str, prf: bytes, copy: dict) -> tuple[Identity, dict]:
    """(identity, secret), as create_identity returned them."""
    copy, salt, nonce, ct = _read_backup(copy, ("v", "user", "passkey", "salt", "n", "ct"))
    data = _read_passkey(copy["passkey"])
    _check_prf(prf)
    if copy["user"] != id or copy["passkey"] != passkey:
        _fail("recovery_failed")
    return _open_secret(id, _passkey_key(prf, salt, id, data), nonce, ct)


# ---------------------------------------------------------------------------
# Backup of the personal state (section 2.4)
# ---------------------------------------------------------------------------
def seal_state(identity: Identity, state: dict) -> dict:
    """`state` is {"version", "pins": {ref: fingerprint}, "channels": [{"channel", "epoch", "grant"}]}."""
    _check_identity(identity)
    state = _fields(state, ("version", "pins", "channels"))
    _check_state_version(state["version"])
    _check_pins(state["pins"])
    _need(isinstance(state["channels"], list))
    channels = [_check_anchor(c) for c in state["channels"]]
    user = identity.contact["id"]
    body = _json_bytes({
        "v": VERSION, "user": user, "version": state["version"],
        "pins": [{"ref": r, "fingerprint": fp} for r, fp in sorted(state["pins"].items())],
        "channels": sorted(channels, key=lambda c: c["channel"])})
    _parse_state(body, user)
    if len(body) + POINT_LEN + TAG_LEN > MAX_STATE:
        _fail("too_large")
    sealed = _hpke_seal(identity.contact["enc"], _framed("state-seal", user.encode()), body)
    return {"v": VERSION, "sealed": _b64(sealed), "s": identity._sign(_framed("state-sig", user.encode(), sealed))}


def open_state(identity: Identity, blob: dict, known_version: int = 0) -> dict:
    """The state as given to seal_state. `known_version` is the newest one this device has seen."""
    _check_identity(identity)
    _need(type(known_version) is int)
    _check_version(blob)
    blob = _fields(blob, ("v", "sealed", "s"))
    sealed = _unb64(blob["sealed"], limit=MAX_STATE)
    _need(len(sealed) >= POINT_LEN + TAG_LEN)
    _unb64(blob["s"], SIGNATURE_LEN)
    user = identity.contact["id"]
    # The hub can lock something to this public key too: only the signature proves who wrote it
    _verify(identity._sig.public_key(), blob["s"], _framed("state-sig", user.encode(), sealed))
    state = _parse_state(identity._hpke_open(_framed("state-seal", user.encode()), sealed), user)
    if state["version"] < known_version:
        _fail("rollback")
    return state


def _parse_state(data: bytes, user: str) -> dict:
    body = _parse_json(data)
    _check_version(body)
    body = _in_order(body, ("v", "user", "version", "pins", "channels"))
    _check_id(body["user"])
    _check_state_version(body["version"])
    _need(isinstance(body["pins"], list) and isinstance(body["channels"], list))
    body["pins"] = [_in_order(p, ("ref", "fingerprint")) for p in body["pins"]]
    for p in body["pins"]:
        _check_ref(p["ref"])
        _unb64(p["fingerprint"], HASH_LEN)
    for c in body["channels"]:
        _check_anchor(_in_order(c, ANCHOR_FIELDS))
    _need_ascending([p["ref"] for p in body["pins"]])
    _need_ascending([c["channel"] for c in body["channels"]])
    _need(_json_bytes(body) == data)
    _need(body["user"] == user)
    return {"version": body["version"], "pins": {p["ref"]: p["fingerprint"] for p in body["pins"]},
            "channels": body["channels"]}


def _need_ascending(names: list) -> None:
    """Sorted and without duplicates."""
    _need(all(a < b for a, b in zip(names, names[1:])))


def _check_pins(pins: Any) -> None:
    _need(isinstance(pins, dict))
    for ref, fp in pins.items():
        _check_ref(ref)
        _unb64(fp, HASH_LEN)


# ---------------------------------------------------------------------------
# Channel code (section 2.5)
# ---------------------------------------------------------------------------
def _check_anchor(value: Any) -> dict:
    anchor = _fields(value, ANCHOR_FIELDS)
    _check_id(anchor["channel"])
    _check_epoch(anchor["epoch"])
    _unb64(anchor["grant"], HASH_LEN)
    return anchor


def _code_checksum(data: bytes) -> bytes:
    return _sha256(_framed("channel-code", data))[:4]


def encode_channel_code(anchor: dict) -> str:
    """`anchor` is {"channel", "epoch", "grant"}."""
    anchor = _check_anchor(anchor)
    data = (uuid.UUID(anchor["channel"]).bytes + anchor["epoch"].to_bytes(4, "big")
            + _unb64(anchor["grant"], HASH_LEN))
    return "bdc1_" + _b64(data + _code_checksum(data))


def decode_channel_code(text: str) -> dict:
    text = text.strip(_ASCII_SPACE) if isinstance(text, str) else ""
    version = re.match(r"bdc([0-9]+)", text)
    if version and version.group(1) != "1":
        _fail("unsupported_version")
    try:
        raw = _unb64(text[5:], 56) if text.startswith("bdc1_") else b""
    except E2EError:
        raw = b""
    data, checksum = raw[:52], raw[52:]
    epoch = int.from_bytes(data[16:20], "big")
    if not raw or checksum != _code_checksum(data) or not 1 <= epoch <= MAX_EPOCH:
        _fail("bad_channel_code")
    return {"channel": str(uuid.UUID(bytes=data[:16])), "epoch": epoch, "grant": _b64(data[20:])}


# ---------------------------------------------------------------------------
# Grants: the roster and key of an epoch (section 3)
# ---------------------------------------------------------------------------
def _check_roster(value: Any, fields: Callable = _fields) -> list:
    _need(isinstance(value, list))
    if len(value) > MAX_ROSTER:
        _fail("too_large")
    roster = [fields(m, MEMBER_FIELDS) for m in value]
    for m in roster:
        _check_contact(m)
        _need(type(m["manage"]) is bool and not (m["kind"] == "bot" and m["manage"]))
    _need(any(m["manage"] for m in roster))
    return roster


def _parse_header(h: Any, limit: int) -> tuple[bytes, dict]:
    data = _unb64(h, limit=limit)
    header = _parse_json(data)
    _check_version(header)
    return data, header


def _parse_grant(h: Any) -> tuple[bytes, dict]:
    data, header = _parse_header(h, MAX_GRANT_HEADER)
    header = _in_order(header, GRANT_FIELDS)
    _check_id(header["channel"])
    _check_id(header["issuer"])
    _check_epoch(header["epoch"])
    _need((header["prev"] is None) == (header["epoch"] == 1))
    if header["prev"] is not None:
        _unb64(header["prev"], HASH_LEN)
    _unb64(header["key_id"], KEY_LEN)
    header["roster"] = _check_roster(header["roster"], _in_order)
    _need_ascending([_ref(m) for m in header["roster"]])
    _need(_json_bytes(header) == data)
    for m in header["roster"]:
        _check_keys(m)
    return data, header


def _parse_delivery(delivery: Any) -> tuple[bytes, dict]:
    delivery = _fields(delivery, ("h", "s", "w"))
    data, header = _parse_grant(delivery["h"])      # first, since a later version may change the rest
    _unb64(delivery["s"], SIGNATURE_LEN)
    if delivery["w"] is not None:
        _unb64(delivery["w"], WRAP_LEN)
    return data, header


def _parse_upload(upload: Any) -> tuple[bytes, dict]:
    upload = _fields(upload, ("h", "s", "wraps"))
    data, header = _parse_grant(upload["h"])
    _unb64(upload["s"], SIGNATURE_LEN)
    _fields(upload["wraps"], tuple(_ref(m) for m in header["roster"]))
    for wrap in upload["wraps"].values():
        _unb64(wrap, WRAP_LEN)
    return data, header


def _parse_history(history: Any) -> dict:
    _check_version(history)
    history = _fields(history, HISTORY_FIELDS)
    _unb64(history["grant"], HASH_LEN)
    _check_ref(history["to"])
    _check_id(history["issuer"])
    _unb64(history["w"], WRAP_LEN)
    _unb64(history["s"], SIGNATURE_LEN)
    return history


def for_member(upload: dict, ref: str) -> dict:
    """What the hub delivers to one member of an uploaded grant."""
    upload = _fields(upload, ("h", "s", "wraps"))
    _need(isinstance(upload["wraps"], dict))
    return {"h": upload["h"], "s": upload["s"], "w": upload["wraps"].get(ref)}


def _wrap_info(label: str, grant: str, ref: str) -> bytes:
    return _framed(label, _unb64(grant, HASH_LEN), ref.encode())


def _history_signed(history: dict) -> bytes:
    return _framed("history-sig", _unb64(history["grant"], HASH_LEN), history["to"].encode(),
                   history["issuer"].encode(), _unb64(history["w"], WRAP_LEN))


def _find(roster: list, ref: str) -> Optional[dict]:
    return next((m for m in roster if _ref(m) == ref), None)


def _issuer_key(roster: list, issuer: str) -> ec.EllipticCurvePublicKey:
    """The signing key of a manager. Who may manage comes from a roster that is already trusted."""
    person = _find(roster, issuer)      # the ref of a person is the id
    if person is None:
        _fail("bot_cannot_issue" if any(m["id"] == issuer for m in roster) else "issuer_not_in_roster")
    if not person["manage"]:
        _fail("not_allowed")
    return _public_key(person["sig"])


# ---------------------------------------------------------------------------
# Messages (section 4)
# ---------------------------------------------------------------------------
def _check_type(value: Any) -> None:
    _need(isinstance(value, str) and bool(_TYPE_NAME.fullmatch(value)))
    if value not in MESSAGE_TYPES:
        _fail("unsupported_type")


def _check_mentions(value: Any) -> None:
    _need(isinstance(value, list))
    if len(value) > MAX_MENTIONS:
        _fail("too_large")
    for bot in value:
        _check_id(bot)
    _need(len(set(value)) == len(value))


def _check_message_header(header: dict) -> dict:
    header = _fields(header, MESSAGE_FIELDS)
    for name in ("channel", "id", "sender"):
        _check_id(header[name])
    for name in ("device", "reply_to", "reassigns"):
        _check_optional_id(header[name])
    if header["due_at"] is not None:
        _millis(header["due_at"])
    _millis(header["sent_at"])
    _check_epoch(header["epoch"])
    _unb64(header["grant"], HASH_LEN)
    _check_type(header["type"])
    _check_mentions(header["mentions"])
    _need(header["type"] == "task_request" or (header["due_at"] is None and header["reassigns"] is None))
    return header


def _parse_envelope(envelope: Any) -> tuple[bytes, dict, bytes, bytes]:
    """(header bytes, header, nonce, ciphertext)"""
    envelope = _fields(envelope, ("h", "n", "ct", "s"))
    data, header = _parse_header(envelope["h"], MAX_MESSAGE_HEADER)
    header = _check_message_header(_in_order(header, MESSAGE_FIELDS))
    _need(_json_bytes(header) == data)
    nonce, ct = _unb64(envelope["n"], NONCE_LEN), _unb64(envelope["ct"], limit=MAX_CIPHERTEXT)
    _need(len(ct) >= TAG_LEN)
    _unb64(envelope["s"], SIGNATURE_LEN)
    return data, header, nonce, ct


def _pad(data: bytes) -> bytes:
    """Fill up to a power of two, so that the size tells little about the text (section 4.3)."""
    size = MIN_PADDED
    while size <= len(data):        # the mark takes one byte
        size *= 2
    if size > MAX_PADDED:
        _fail("too_large")
    return (data + b"\x80").ljust(size, b"\0")


def _unpad(padded: bytes) -> bytes:
    data = padded.rstrip(b"\0")[:-1]
    _need(len(padded) <= MAX_PADDED and _pad(data) == padded)
    return data


def _check_content(value: Any, header: dict) -> dict:
    share = isinstance(value, dict) and "share" in value
    content = _fields(value, CONTENT_FIELDS + ("share",) if share else CONTENT_FIELDS)
    if content["files"] != []:
        _fail("unsupported_files")
    _check_text(content["text"], MAX_TEXT)
    if header["type"] == "task_request":
        content["task"] = _fields(content["task"], ("goal", "done_when"))
        _check_text(content["task"]["goal"], MAX_GOAL)
        _check_text(content["task"]["done_when"], MAX_DONE_WHEN)
    else:
        _need(content["task"] is None)
    if share:
        content["share"] = _check_share(content["share"], header)
    return content


def _check_share(value: Any, header: dict) -> dict:
    """The record of what a person sent to an ordinary channel (section 4.3). A bot has none, and is woken by none."""
    _need(header["type"] == "text" and header["device"] is None and not header["mentions"])
    share = _fields(value, SHARE_FIELDS)
    _check_id(share["channel"])
    _check_id(share["key"])
    _check_text(share["name"], MAX_SHARE_NAME)
    _need(isinstance(share["messages"], list) and bool(share["messages"]))
    if len(share["messages"]) > MAX_SHARED:
        _fail("too_large")
    for message in share["messages"]:
        _check_id(message)
    _need(len(set(share["messages"])) == len(share["messages"]))
    return share


def _with_defaults(value: Any, defaults: dict) -> dict:
    _need(isinstance(value, dict) and all(name in defaults for name in value))
    return {**defaults, **value}


class _Epoch:
    """An accepted grant with its channel key."""

    __slots__ = ("h", "header", "hash", "key", "wrap", "history")

    def __init__(self, data: bytes, header: dict, key: bytes, wrap: str, history: bool):
        self.h, self.header, self.hash = _b64(data), header, _b64(_sha256(data))
        self.key, self.wrap, self.history = key, wrap, history


def _locked(method: Callable) -> Callable:
    @functools.wraps(method)
    def run(self: "Channel", *args: Any, **kwargs: Any) -> Any:
        with self._lock:
            return method(self, *args, **kwargs)
    return run


class Channel:
    """What one identity knows about one channel. Start with create(), join() or load().

    save() after every call that changes something, also when it raised: a fork
    or a removal is recorded and then reported as an error.
    """

    def __init__(self, identity: Identity, anchor: dict, pins: Optional[dict], seen: Optional[list]):
        _check_identity(identity)
        self._lock = threading.RLock()
        self._me = identity
        self._anchor = _check_anchor(anchor)    # the only grant that is accepted as the first one
        pins = {} if pins is None else pins
        _check_pins(pins)
        self._pins = dict(pins)
        self._seen = self._read_seen([] if seen is None else seen)
        self._epochs: dict[int, _Epoch] = {}
        self._pending: Optional[dict] = None
        self._fork: Optional[dict] = None       # {"epoch", "issuer"} of the roster that goes against ours
        self._removed = False

    @staticmethod
    def _read_seen(seen: Any) -> dict:
        _need(isinstance(seen, (list, tuple)))
        for entry in seen:
            _need(isinstance(entry, (list, tuple)) and len(entry) == 3)
            _check_ref(entry[0])
            _check_id(entry[1])
            _millis(entry[2])
        return {(ref, message_id): sent_at for ref, message_id, sent_at in seen}

    @classmethod
    def create(cls, identity: Identity, channel: str, roster: list, pins: Optional[dict]) -> "Channel":
        """A new channel. Its first grant is `pending` until accept() gets it back."""
        _check_identity(identity)
        _check_id(channel)
        pins = {} if pins is None else pins
        _check_pins(pins)
        upload = _sign_grant(identity, channel, _next_roster(identity, roster, None, pins), None)
        grant = _b64(_sha256(_unb64(upload["h"])))
        self = cls(identity, {"channel": channel, "epoch": 1, "grant": grant}, pins, None)
        self._pending = upload
        return self

    @classmethod
    def join(cls, identity: Identity, code: str, pins: Optional[dict], seen: Optional[list] = None,
             at_least: int = 0) -> "Channel":
        """A channel known by its code. When joining again, pass the old `seen`, and as
        `at_least` the newest epoch seen here: an older code would go back."""
        if code is None:
            _fail("no_anchor")
        _need(type(at_least) is int)
        anchor = decode_channel_code(code)
        if anchor["epoch"] < at_least:
            _fail("rollback")
        return cls(identity, anchor, pins, seen)

    # -- state ---------------------------------------------------------------
    @property
    def channel(self) -> str:
        return self._anchor["channel"]

    @property
    def pending(self) -> Optional[dict]:
        """The signed grant to upload, the same one on every retry."""
        return self._pending

    @property
    def forked(self) -> bool:
        return self._fork is not None

    @property
    def fork(self) -> Optional[dict]:
        """{"epoch", "issuer"} of the roster that goes against the one here."""
        return self._fork and dict(self._fork)

    @property
    def removed(self) -> bool:
        return self._removed

    @property
    @_locked
    def latest(self) -> int:
        return max(self._epochs, default=0)

    @property
    @_locked
    def oldest(self) -> int:
        return min(self._epochs, default=0)

    @property
    @_locked
    def roster(self) -> list:
        return [dict(m) for m in self._current_roster()]

    @property
    @_locked
    def pins(self) -> dict:
        """A copy; pin() adds to it."""
        return dict(self._pins)

    @property
    @_locked
    def seen(self) -> list:
        """[[ref of the sender, id, sent_at]…] of the messages handle() let through."""
        return [[ref, message_id, sent_at] for (ref, message_id), sent_at in self._seen.items()]

    @_locked
    def pin(self, ref: str, fp: str) -> None:
        """Remember a fingerprint that was compared outside of Botdle."""
        _check_ref(ref)
        _unb64(fp, HASH_LEN)
        self._pins[ref] = fp

    @_locked
    def hash(self, epoch: int) -> str:
        return self._epoch(epoch).hash

    @_locked
    def code(self) -> str:
        """The channel code of the newest epoch, for someone new."""
        self._need_usable()
        return self.restart_code()

    @_locked
    def restart_code(self) -> str:
        """The code to start again with after a fork: everyone joins with it, this device too.

        Which of the rosters is right cannot be told here. Compare first, outside Botdle.
        """
        if self._removed:
            _fail("removed")
        if not self._epochs:
            _fail("no_epoch")
        return encode_channel_code({"channel": self.channel, "epoch": self.latest, "grant": self.hash(self.latest)})

    def _epoch(self, epoch: Any) -> _Epoch:
        known = self._epochs.get(epoch) if type(epoch) is int else None
        return known or _fail("unknown_epoch")

    def _current_roster(self) -> list:
        return self._epochs[self.latest].header["roster"] if self._epochs else []

    def _need_not_stopped(self) -> None:
        if self._fork:
            _fail("forked")
        if self._removed:
            _fail("removed")

    def _need_usable(self) -> None:
        self._need_not_stopped()
        if not self._epochs:
            _fail("no_epoch")

    def _need_manager(self) -> None:
        me = _find(self._current_roster(), self._me.ref)
        if me is None or not me["manage"]:
            _fail("not_allowed")

    def _stop(self, code: str, header: dict) -> NoReturn:
        self._fork, self._pending = {"epoch": header["epoch"], "issuer": header["issuer"]}, None
        _fail(code)

    # -- grants --------------------------------------------------------------
    @_locked
    def prepare_grant(self, roster: list) -> dict:
        """Sign the next epoch for `roster`. An epoch is signed once: save() before uploading."""
        self._need_not_stopped()
        roster = _sorted_roster(roster)
        if self._pending is not None:
            _, header = _parse_grant(self._pending["h"])
            if roster != header["roster"]:
                _fail("grant_pending")
            return self._pending
        self._need_usable()
        self._need_manager()
        current = self._epochs[self.latest]
        members = _next_roster(self._me, roster, current.header["roster"], self._pins)
        self._pending = _sign_grant(self._me, self.channel, members, current)
        return self._pending

    @_locked
    def drop_pending(self) -> None:
        """Only when the hub has said that it won't take the pending grant.

        Two signed rosters for one epoch are then around, and a hub that kept the
        first can stop the channel with it.
        """
        self._need_usable()             # without an epoch it is the start of the channel: create another
        self._pending = None

    @_locked
    def accept(self, delivery: dict) -> None:
        """Take over a grant from the hub. The checks are in the order of section 3.3."""
        data, header = _parse_delivery(delivery)
        self._need_not_stopped()
        if header["channel"] != self.channel:
            _fail("wrong_channel")
        grant, epoch = _b64(_sha256(data)), header["epoch"]
        trusted = self._trusted_roster(header, grant)
        if trusted is not None:
            _verify(_issuer_key(trusted, header["issuer"]), delivery["s"], _framed("grant-sig", data))
        # Someone who managed then really signed this. Contradicting what is known means there are two rosters
        if epoch in self._epochs:
            issuer = _find(self._current_roster(), header["issuer"])
            if not (issuer and issuer["manage"]):
                # Someone who has left can't stop the channel, but this may also be the half
                # that the roster here left out
                _fail("other_roster")
            self._stop("fork", header)
        if trusted is not None and header["prev"] != self._epochs[self.latest].hash:
            self._stop("prev_mismatch", header)
        self._check_members(header["roster"])
        self._epochs[epoch] = self._unlock(data, header, delivery["w"], history=False)
        self._pending = None        # it was this one, or the hub took somebody else's first

    def _trusted_roster(self, header: dict, grant: str) -> Optional[list]:
        """The roster that says who may have signed this grant (steps 4 and 5).

        None for the first one: the channel code vouches for all of it, and
        whoever signed it may have left with it.
        """
        epoch, latest = header["epoch"], self.latest
        if not latest:
            if epoch != self._anchor["epoch"] or grant != self._anchor["grant"]:
                _fail("anchor_mismatch")
            return None
        if epoch > latest + 1:
            _fail("epoch_gap")
        if epoch <= latest:
            # Another roster for an epoch that is over. The channel code has settled everything up
            # to its own epoch, or a channel that has split could never be started again
            if epoch <= self._anchor["epoch"] or self._epochs[epoch].hash == grant:
                _fail("rollback")
        return self._epochs[epoch - 1].header["roster"]

    def _check_members(self, roster: list) -> None:
        for m in roster:
            if _ref(m) in self._pins and self._pins[_ref(m)] != _fingerprint(m):
                _fail("fingerprint_mismatch")
        me = _find(roster, self._me.ref)
        if me is None:
            self._removed, self._pending = True, None
            _fail("removed")
        _check_own_keys(self._me, me)

    def _unlock(self, data: bytes, header: dict, wrap: Optional[str], history: bool) -> _Epoch:
        if wrap is None:
            _fail("no_wrap")
        label = "history-wrap" if history else "grant-wrap"
        info = _wrap_info(label, _b64(_sha256(data)), self._me.ref)
        key = self._me._hpke_open(info, _unb64(wrap, WRAP_LEN))
        # The signature does not cover the wraps: only this tells that the hub did not swap one
        if _key_id(key) != header["key_id"]:
            _fail("key_id_mismatch")
        return _Epoch(data, header, key, wrap, history)

    # -- older epochs --------------------------------------------------------
    @_locked
    def make_history(self, epoch: int, to_ref: str) -> dict:
        """Give the key of an older epoch to a person in the current roster (section 3.5)."""
        self._need_usable()
        self._need_manager()
        member = _find(self._current_roster(), to_ref)
        if member is None:
            _fail("not_in_roster")
        if member["kind"] == "bot":
            _fail("not_allowed")
        known = self._epoch(epoch)
        wrap = _hpke_seal(member["enc"], _wrap_info("history-wrap", known.hash, to_ref), known.key)
        history = {"v": VERSION, "grant": known.hash, "to": to_ref, "issuer": self._me.contact["id"], "w": _b64(wrap)}
        return {**history, "s": self._me._sign(_history_signed(history))}

    @_locked
    def accept_history(self, delivery: dict, history: Optional[dict] = None) -> None:
        """Add the epoch before the oldest one, with the key from `history` or the member's own wrap."""
        data, header = _parse_delivery(delivery)
        if history is not None:
            history = _parse_history(history)
        self._need_usable()
        if header["channel"] != self.channel:
            _fail("wrong_channel")
        # A manager can sign a `prev` that leads to any header, so its epoch is checked as well:
        # an epoch that is already here must never be replaced
        if header["epoch"] != self.oldest - 1:
            _fail("epoch_gap")
        # The hash in the next header vouches for the old roster, so its signature is not needed
        grant = _b64(_sha256(data))
        if self._epochs[self.oldest].header["prev"] != grant:
            _fail("prev_mismatch")
        if history is not None:
            self._check_history(history, grant)
        wrap = delivery["w"] if history is None else history["w"]
        self._epochs[header["epoch"]] = self._unlock(data, header, wrap, history=history is not None)

    def _check_history(self, history: dict, grant: str) -> None:
        if history["grant"] != grant or history["to"] != self._me.ref:
            _fail("wrong_history")
        _verify(_issuer_key(self._current_roster(), history["issuer"]), history["s"], _history_signed(history))

    # -- messages ------------------------------------------------------------
    @_locked
    def seal(self, fields: dict, content: dict) -> dict:
        """Encrypt a message with the newest key. `fields` go into the header, which the hub can read."""
        self._need_usable()
        me, current = self._me.contact, self._epochs[self.latest]
        fields = _with_defaults(fields, {"id": None, "type": None, "reply_to": None, "mentions": [],
                                         "due_at": None, "reassigns": None, "sent_at": None})
        if fields["id"] is None:
            fields["id"] = str(uuid.uuid4())
        if fields["sent_at"] is None:
            fields["sent_at"] = _now_text()
        header = _check_message_header({"v": VERSION, "channel": self.channel, "epoch": self.latest,
                                        "grant": current.hash, "sender": me["id"], "device": me["device"], **fields})
        # Left out, not null: a message without a share is written as it always was
        more = {"share": None} if isinstance(content, dict) and "share" in content else {}
        content = _check_content(_with_defaults(content, {"text": None, "task": None, "files": [], **more}), header)
        bots = {m["id"] for m in self._current_roster() if m["kind"] == "bot"}
        if not bots.issuperset(header["mentions"]):
            _fail("mention_not_in_roster")
        data, nonce = _json_bytes(header), secrets.token_bytes(NONCE_LEN)
        ct = AESGCM(current.key).encrypt(nonce, _pad(_json_bytes(content)), _framed("message-aad", data))
        envelope = {"h": _b64(data), "n": _b64(nonce), "ct": _b64(ct),
                    "s": self._me._sign(_framed("message-sig", data, nonce, ct))}
        _parse_envelope(envelope)
        return envelope

    @_locked
    def open(self, row: dict, envelope: dict) -> dict:
        """Check and decrypt a message to show it. `row` is what the database says about it (section 4.5).

        `stale`: from an epoch before the newest one. `verified`: whether the sender's keys in
        that epoch are the ones pinned here, None if none are.
        """
        data, header, nonce, ct = _parse_envelope(envelope)
        if header["channel"] != self.channel:
            _fail("wrong_channel")
        epoch = self._epoch(header["epoch"])
        sender = _ref({"id": header["sender"], "device": header["device"]})
        signed = _framed("message-sig", data, nonce, ct)
        member = _find(epoch.header["roster"], sender)
        if member is None:
            _fail("sender_not_in_roster")
        _verify(_public_key(member["sig"]), envelope["s"], signed)
        # After the signature: so this really is a member who goes by another roster
        if header["grant"] != epoch.hash:
            _fail("grant_mismatch")
        expected = {**{f: header[f] for f in ROW_FIELDS}, "sender_kind": member["kind"]}
        if not isinstance(row, dict) or any(f not in row or row[f] != value for f, value in expected.items()):
            _fail("row_mismatch")
        plaintext = _gcm_open(epoch.key, nonce, ct, _framed("message-aad", data), "decrypt_failed")
        content = _check_content(_parse_json(_unpad(plaintext)), header)
        pinned = self._pins.get(sender)
        return {"header": header, "content": content, "sender_kind": member["kind"],
                "stale": header["epoch"] != self.latest,
                "verified": None if pinned is None else pinned == _fingerprint(member)}

    @_locked
    def handle(self, row: dict, envelope: dict, now: Optional[int] = None, human_only: bool = False) -> dict:
        """open() for a bot that is about to act on the message: each one passes once.

        `now` is in milliseconds since 1970. save() before acting, or a restart
        could run the same message again.
        """
        now = time.time_ns() // 1_000_000 if now is None else now
        _need(type(now) is int)         # NaN would pass as neither too old nor from the future
        self._need_not_stopped()
        message = self.open(row, envelope)
        header = message["header"]
        if message["stale"]:
            _fail("stale_epoch")
        if self._me.contact["id"] not in header["mentions"]:
            _fail("not_addressed")
        if human_only and message["sender_kind"] == "bot":
            _fail("human_only")
        age = now - _millis(header["sent_at"])
        if age >= MAX_AGE_MS:
            _fail("too_old")
        if -age >= MAX_AHEAD_MS:
            _fail("from_future")
        # With the sender: another member could use the id first, to have the real message refused
        handled = (_ref({"id": header["sender"], "device": header["device"]}), header["id"])
        if handled in self._seen:
            _fail("replay")
        # Older ones are refused by their time, so they need not be kept
        self._seen = {k: sent_at for k, sent_at in self._seen.items() if now - _millis(sent_at) <= MAX_AGE_MS}
        self._seen[handled] = header["sent_at"]
        return message

    # -- storage -------------------------------------------------------------
    @_locked
    def save(self) -> dict:
        """The state as JSON-able data, without private or channel keys in the clear."""
        epochs = [{"h": e.h, "w": e.wrap, "history": e.history} for _, e in sorted(self._epochs.items())]
        pending = self._pending and {**self._pending, "wraps": dict(self._pending["wraps"])}
        return {"v": VERSION, "ref": self._me.ref, "code": encode_channel_code(self._anchor), "epochs": epochs,
                "latest": self.latest, "pending": pending, "fork": self.fork, "removed": self._removed,
                "seen": self.seen, "pins": self.pins}

    @classmethod
    def load(cls, identity: Identity, saved: dict) -> "Channel":
        """The channel save() described. Raises if the chain, a wrap or a key does not fit."""
        _check_identity(identity)
        _check_version(saved)
        saved = _fields(saved, SAVED_FIELDS)
        _need(isinstance(saved["epochs"], list) and type(saved["latest"]) is int)
        _need(type(saved["removed"]) is bool)
        if saved["fork"] is not None:
            fork = _fields(saved["fork"], ("epoch", "issuer"))
            _check_epoch(fork["epoch"])
            _check_id(fork["issuer"])
        if saved["ref"] != identity.ref:
            _fail("own_key_mismatch")
        self = cls(identity, decode_channel_code(saved["code"]), saved["pins"], saved["seen"])
        for entry in saved["epochs"]:
            self._load_epoch(entry)
        _need(self.latest == saved["latest"])
        first = self._epochs.get(self._anchor["epoch"])
        if self._epochs and (first is None or first.hash != self._anchor["grant"]):
            _fail("anchor_mismatch")
        self._fork, self._removed = saved["fork"] and dict(saved["fork"]), saved["removed"]
        if saved["pending"] is not None:
            self._load_pending(saved["pending"])
        return self

    def _load_epoch(self, entry: Any) -> None:
        entry = _fields(entry, ("h", "w", "history"))
        _need(type(entry["history"]) is bool)
        data, header = _parse_grant(entry["h"])
        if header["channel"] != self.channel:
            _fail("wrong_channel")
        if self._epochs:
            if header["epoch"] != self.latest + 1:
                _fail("epoch_gap")
            if header["prev"] != self._epochs[self.latest].hash:
                _fail("prev_mismatch")
        self._epochs[header["epoch"]] = self._unlock(data, header, entry["w"], entry["history"])

    def _load_pending(self, upload: Any) -> None:
        data, header = _parse_upload(upload)
        _need(not self._fork and not self._removed)
        _need(header["channel"] == self.channel and header["epoch"] == self.latest + 1)
        if self._epochs:
            _need(header["prev"] == self._epochs[self.latest].hash)
        else:
            _need(_b64(_sha256(data)) == self._anchor["grant"])
        _need(header["issuer"] == self._me.contact["id"])
        _verify(self._me._sig.public_key(), upload["s"], _framed("grant-sig", data))
        self._pending = upload


# ---------------------------------------------------------------------------
# Signing a grant (section 3.4)
# ---------------------------------------------------------------------------
def _check_own_keys(identity: Identity, member: dict) -> None:
    if any(member[f] != value for f, value in identity.contact.items()):
        _fail("own_key_mismatch")


def _sorted_roster(roster: Any) -> list:
    members = sorted(_check_roster(roster), key=_ref)
    _need_ascending([_ref(m) for m in members])
    return members


def _next_roster(identity: Identity, roster: Any, current: Optional[list], pins: dict) -> list:
    """The sorted roster, if this identity may sign it. `current` is None for the first epoch."""
    members = _sorted_roster(roster)
    for m in members:
        _check_keys(m)
    me = _find(members, identity.ref)
    if current is None and (me is None or not me["manage"]):
        _fail("not_allowed")
    if me is not None:
        _check_own_keys(identity, me)
    before = {_ref(m): _fingerprint(m) for m in ([me] if current is None else current)}
    for m in members:
        ref, fp = _ref(m), _fingerprint(m)
        unchanged, pinned = before.get(ref) == fp, pins.get(ref)
        if pinned != fp and not (unchanged and pinned is None):
            # An unchanged member against a pin: accept() would refuse it after everybody else has it
            _fail("fingerprint_mismatch" if unchanged else "not_verified")
    return members


def _sign_grant(identity: Identity, channel: str, roster: list, previous: Optional[_Epoch]) -> dict:
    """Make the upload form with a fresh channel key, locked to each member."""
    key = secrets.token_bytes(KEY_LEN)
    header = {"v": VERSION, "channel": channel, "epoch": previous.header["epoch"] + 1 if previous else 1,
              "prev": previous.hash if previous else None, "key_id": _key_id(key), "roster": roster,
              "issuer": identity.contact["id"]}
    data = _json_bytes(header)
    grant = _b64(_sha256(data))
    wraps = {_ref(m): _b64(_hpke_seal(m["enc"], _wrap_info("grant-wrap", grant, _ref(m)), key)) for m in roster}
    upload = {"h": _b64(data), "s": identity._sign(_framed("grant-sig", data)), "wraps": wraps}
    _parse_upload(upload)
    return upload
