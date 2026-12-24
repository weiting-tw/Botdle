"""A signature like the one a FIDO security key makes, without the hardware.

ssh-keygen can only sign with such a key when one is plugged in, so the tests
build the signature themselves (PROTOCOL.sshsig and PROTOCOL.u2f in OpenSSH).
The P-256 key is a throwaway one from the `openssl` command.
"""
import base64
import hashlib
import re
import struct
import subprocess
from pathlib import Path

TYPE = b"sk-ecdsa-sha2-nistp256@openssh.com"
APPLICATION = b"ssh:botdle-test"


def _string(b: bytes) -> bytes:
    return struct.pack(">I", len(b)) + b


def _openssl(*args, data: bytes = b"") -> bytes:
    return subprocess.run(["openssl", *map(str, args)], input=data, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, check=True).stdout


def _blob(pem: Path) -> bytes:
    point = _openssl("ec", "-in", pem, "-pubout", "-outform", "DER")[-65:]      # uncompressed, at the end
    return _string(TYPE) + _string(b"nistp256") + _string(point) + _string(APPLICATION)


def new_key(pem: Path) -> str:
    """Make a key and return its public half, as in RELEASE_KEYS."""
    _openssl("ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", pem)
    return f"{TYPE.decode()} {base64.b64encode(_blob(pem)).decode()}"


def sign(pem: Path, data: bytes, namespace: str = "botdle-connector", touched: bool = True) -> bytes:
    """The armored signature that `ssh-keygen -Y sign` would write."""
    ns = _string(namespace.encode()) + _string(b"") + _string(b"sha512")
    message = b"SSHSIG" + ns + _string(hashlib.sha512(data).digest())
    tail = struct.pack(">BI", int(touched), 7)      # flags and the key's counter
    der = _openssl("dgst", "-sha256", "-sign", pem,
                   data=hashlib.sha256(APPLICATION).digest() + tail + hashlib.sha256(message).digest())
    # SEQUENCE { INTEGER r, INTEGER s }: both are encoded as SSH wants them.
    r_end = 4 + der[3]
    r, s = der[4:r_end], der[r_end + 2:]
    sig = _string(TYPE) + _string(_string(r) + _string(s)) + tail
    text = base64.b64encode(b"SSHSIG" + struct.pack(">I", 1) + _string(_blob(pem)) + ns + _string(sig)).decode()
    return ("-----BEGIN SSH SIGNATURE-----\n" + "\n".join(re.findall(".{1,70}", text))
            + "\n-----END SSH SIGNATURE-----\n").encode()
