"""Tests for web/e2e/e2e.js and connector/botdle_e2e.py, written from docs/e2e-format.md.

Rules        both modules hold the same identity and get the same input: same answer, or the same exact code
Messages     the same for sections 4 and 6
IssuerJs     whole stories between separate processes, the manager in JS and everybody else in Python
IssuerPython the same stories the other way round
Vectors      vectors.json and the official RFC 9180 vectors

Every refusal is compared with one exact code. `same` is only for input the document gives no single code for.
"""
import atexit
import binascii
import json
import os
import pathlib
import re
import sys
import time
import unittest

from kit import (AESGCM, CODES, DAY, HERE, PASSKEY, PRF, REFUSED, SENT, SENT_MS, SUITE, Actor, Refused, Worker, b64, canon,
                 channel_code, fingerprint, framed, hpke_seal, more_than_code, pad, pair_of, public_key, ref_of,
                 safety_number, sha256, uid, unb64, wrap)
import base64

atexit.register(Worker.close_all)

TEXT = "明天下午三點開會，請先看附件 🐻‍❄️🎉"
CHANNEL, OTHER = uid("channel"), uid("other channel")
ZERO = b64(bytes(32))
ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
NOT_A_POINT = b64(b"\x04" + bytes(63) + b"\x01")


def flip(text, at=0):
    """Changes one byte and stays valid base64url."""
    data = bytearray(unb64(text))
    data[at] ^= 1
    return b64(bytes(data))


def bad_base64(text):
    """The same bytes written in another way, and text that is not base64url at all."""
    bad = {"padding": text + "=" * (-len(text) % 4 or 4), "newline": text + "\n", "space": " " + text,
           "plus": "+" + text[1:], "slash": "/" + text[1:], "not ascii": "é" + text[1:], "wide digit": "１" + text[1:],
           "not text": 1, "null": None, "list": [text]}
    if len(text) % 4 in (2, 3):
        bad["trailing bits"] = text[:-1] + ALPHABET[ALPHABET.index(text[-1]) + 1]
    return bad


def swap(old, new):
    old, new = [x.encode() if isinstance(x, str) else x for x in (old, new)]

    def change(data):
        assert old in data, old
        return data.replace(old, new, 1)
    return change


def other_spellings(first_key="v"):
    """Ways to change canonical JSON that starts with {"v":1,…: same meaning or broken, never the one legal form."""
    v = '"v":1'
    return {
        "space after colon": swap(v, '"v": 1'), "space after comma": swap('1,"', '1, "'),
        "space at the end": lambda d: d + b" ", "newline at the end": lambda d: d + b"\n",
        "space in front": lambda d: b" " + d, "tab": swap("{", "{\t"),
        "byte order mark": lambda d: b"\xef\xbb\xbf" + d,
        "other order": lambda d: canon(dict(sorted(json.loads(d).items(), reverse=True))),
        "v first is not last": lambda d: canon({**{k: x for k, x in json.loads(d).items() if k != "v"}, "v": 1}),
        "duplicate field": swap(v, '"v":1,"v":1'), "duplicate, last one right": swap(v, '"v":9,"v":1'),
        "1.0": swap(v, '"v":1.0'), "1e0": swap(v, '"v":1e0'), "10e-1": swap(v, '"v":10e-1'),
        "leading zero": swap(v, '"v":01'), "plus": swap(v, '"v":+1'),
        "escaped name": swap('"v"', '"\\u0076"'), "escaped slash": swap('":"', '":"\\/'),
        "extra field": lambda d: d[:-1] + b',"extra":1}', "extra null": lambda d: d[:-1] + b',"extra":null}',
        "surrogate name": swap(v, '"v":1,"\\ud800":1'), "not UTF-8": swap(v, b'"v":1,"\xff":1'),
        "encoded surrogate": swap(v, b'"v":1,"\xed\xa0\x80":1'), "overlong": swap(v, b'"v":1,"\xc0\xaf":1'),
        "comma too many": swap(v, v + ","), "trailing comma": lambda d: d[:-1] + b",}",
        "text after": lambda d: d + b"{}", "zero byte after": lambda d: d + b"\0", "cut": lambda d: d[:-1],
        "single quotes": lambda d: d.replace(b'"', b"'"), "comment": lambda d: b"/**/" + d,
        "nothing": lambda d: b"", "null": lambda d: b"null", "list": lambda d: b"[]", "text": lambda d: b'"x"',
        "number": lambda d: b"1", "true": lambda d: b"true", "in a list": lambda d: b"[" + d + b"]",
        "deep": lambda d: b"[" * 4000 + b"]" * 4000, "NaN": lambda d: b"NaN",
    }


def backwards(data):
    return canon(dict(reversed(list(json.loads(data).items()))))


def too_long(size):
    """1.5: the characters are looked at before the length."""
    return (("A" * size, "too_large"), ("*" * size, "malformed"), ("A" * (size - 1) + "=", "malformed"),
            ("+" + "A" * (size - 1), "malformed"), ("A" * (size - 1) + "\n", "malformed"), ("A" * (size - 1) + "é", "malformed"))


NOT_VERSIONS = ("0", "-1", '"1"', '"2"', "null", "true", "false", "1.5", "[1]", "[2]", "{}", "NaN", "Infinity", "-2", "-0")
NEWER = ("2", "3", "10", "2147483648", "9007199254740993", "1" + "0" * 30)
NOT_IDS = ("", "x", 1, None, True, [], {}, uid("x").upper(), uid("x").replace("-", ""), "{" + uid("x") + "}",
           uid("x") + "\n", uid("x")[:-1], uid("x") + "0", " " + uid("x"), uid("x")[:-1] + "g", uid("x")[:-1] + "１",
           [uid("x")])
NOT_TIMES = ("", "x", 1, None, True, "2030-01-02T03:04:05Z", "2030-01-02T03:04:05.6Z", "2030-01-02T03:04:05.678901Z",
             "2030-01-02 03:04:05.678Z", "2030-01-02t03:04:05.678z", "2030-01-02T03:04:05.678+00:00", "2030-01-02T03:04:05.678",
             "2030-02-30T03:04:05.678Z", "2030-02-29T03:04:05.678Z", "2100-02-28T03:04:05.678Z", "1999-12-31T23:59:59.999Z",
             "2030-04-31T03:04:05.678Z", "2030-00-02T03:04:05.678Z", "2030-13-02T03:04:05.678Z", "2030-01-00T03:04:05.678Z",
             "2030-01-02T24:00:00.000Z", "2030-01-02T03:60:05.678Z", "2030-01-02T03:04:60.000Z", "2030-01-02T03:04:05.678Z\n",
             "２０３０-01-02T03:04:05.678Z", "2030-1-2T03:04:05.678Z", "02030-01-02T03:04:05.678Z")
NOT_EPOCHS = (0, -1, "1", None, True, [], 1.5)


class Case(unittest.TestCase):
    def refused(self, code, call, /, **args):
        with self.assertRaises(Refused) as caught:
            call(**args)
        self.assertEqual(str(caught.exception), code)


class Pair:
    """One person or bot that lives in both modules at once and gets the same input in both."""

    def __init__(self, test, actor):
        self.test, self.actor, self.ref = test, actor, actor.ref
        self.workers = [Worker.lend(test, lang) for lang in ("js", "py")]
        who = {"id": actor.id, "kind": actor.kind, "device": actor.device, "secret": actor.secret}
        for w in self.workers:
            test.assertEqual(w.import_identity(**who), actor.contact)

    def outcomes(self, op, args):
        out = []
        for w in self.workers:
            try:
                out.append(("ok", w.call(op, **args)))
            except Refused as e:
                out.append(("refused", str(e)))
        return out

    def no(self, code, op, /, **args):
        for w, (kind, got) in zip(self.workers, self.outcomes(op, args)):
            self.test.assertEqual((w.lang, kind, got if kind == "refused" else "(accepted)"), (w.lang, "refused", code))

    def ok(self, op, /, **args):
        """Both accept. Returns the JS answer and the Python answer."""
        out = self.outcomes(op, args)
        self.test.assertEqual([(w.lang, kind, got if kind == "refused" else "") for w, (kind, got) in zip(self.workers, out)],
                              [("js", "ok", ""), ("py", "ok", "")])
        return [got for _, got in out]

    def equal(self, value, op, /, **args):
        for got in self.ok(op, **args):
            self.test.assertEqual(got, value)

    def same(self, op, /, codes=None, **args):
        """For input without one documented code: both refuse, with the same code."""
        js, py = self.outcomes(op, args)
        self.test.assertEqual((js[0], py[0]), ("refused", "refused"), "both have to refuse")
        self.test.assertEqual(js[1], py[1], "js and py give different codes")
        if codes:
            self.test.assertIn(js[1], codes)
        return js[1]

    # ---- a channel ----

    def join(self, grant, pins=None, seen=None, accept=True):
        self.ok("join", code=grant.code, pins=pins or {}, seen=seen)
        if accept:
            self.accept(grant)

    def accept(self, grant):
        self.ok("accept", delivery=grant.to(self.ref))

    def refuse(self, code, grant, **changes):
        self.no(code, "accept", delivery=grant.to(self.ref, **changes))

    def state(self, **expected):
        for info in self.ok("info"):
            self.test.assertEqual({k: info[k] for k in expected}, expected)

    def reads(self, message, text="hello"):
        for got in self.ok("open", **message):
            self.test.assertEqual(got["content"]["text"], text)

    def restart(self):
        for w in self.workers:
            w.load(saved=w.save())


class Receiver(Case):
    """The people of a channel, and one of them in both modules at once."""

    def setUp(self):
        self.alice, self.bob, self.carol = Actor("alice"), Actor("bob"), Actor("carol")
        self.bot, self.helper = Actor("bot", "bot"), Actor("helper", "bot")
        self.eve = Actor("eve")
        self.roster = [self.alice.entry(True), self.bob.entry(), self.carol.entry(True), self.bot.entry(), self.helper.entry()]
        self.pins = {a.ref: a.fp for a in (self.alice, self.bob, self.carol, self.bot, self.helper)}

    def room(self, me, epochs=1, pins=None):
        """`me` in both modules, having accepted epoch 1 … n. The grants are in self.g[1], self.g[2] …"""
        self.g = {1: self.alice.grant(self.roster)}
        pair = Pair(self, me)
        pair.join(self.g[1], pins)
        for epoch in range(2, epochs + 1):
            self.g[epoch] = self.alice.grant(self.roster, self.g[epoch - 1])
            pair.accept(self.g[epoch])
        return pair

    def halted(self, pair, message=None):
        """Section 3.3: forked and removed channels only read old messages. Survives a restart."""
        for _ in range(2):
            info = pair.workers[0].info()
            code = "forked" if info["forked"] else "removed"
            pair.state(**{code: True})
            pair.no(code, "seal", fields={"type": "text"}, content={"text": "x"})
            pair.no(code, "prepare", roster=self.roster)
            pair.no(code, "handle", now=SENT_MS, **self.task(self.g[1]))
            pair.no(code, "accept", delivery=self.alice.grant(self.roster, self.g[max(self.g)]).to(pair.ref))
            pair.reads(message or self.alice.message(self.g[1]))
            pair.restart()

    def task(self, grant, sender=None, mentions=None, content=None, **changes):
        return (sender or self.alice).message(
            grant, content or {"text": "", "task": {"goal": "g", "done_when": ""}, "files": []}, type="task_request",
            mentions=[a.id for a in (self.bot, self.helper)] if mentions is None else mentions, **changes)

    def manager(self, pins=None):
        return self.room(self.alice, pins=self.pins if pins is None else pins)

    STATE = {"v": 1, "user": uid("bob"), "version": 3, "pins": [], "channels": []}


class Rules(Receiver):
    # ==== 1.3–1.5, 2.1, 2.2: encodings, versions, sizes, contacts ====

    def test_fingerprint_and_safety_number(self):
        pair = Pair(self, self.eve)
        for actor in (self.alice, self.bot, Actor("bot", "bot", device=uid("second computer"))):
            pair.equal(actor.fp, "fingerprint", contact=actor.contact)
            pair.equal(safety_number(actor.fp), "safety_number", fp=actor.fp)
            pair.equal(actor.ref, "ref_of", contact=actor.contact)
            pair.ok("verify_contact", contact=actor.contact, fp=actor.fp)
        self.assertRegex(safety_number(self.alice.fp), r"^\d{5}( \d{5}){5}$")
        small = b64(bytes([0, 0, 0, 0, 7]) * 6 + b"\xff\xff")
        pair.equal("00007 " * 5 + "00007", "safety_number", fp=small)
        for fp in (b64(bytes(31)), b64(bytes(33)), "", None, 1, [], self.bob.fp + "="):
            pair.no("malformed", "safety_number", fp=fp)

    def test_fingerprint_covers_every_field(self):
        pair = Pair(self, self.eve)
        swapped = [(self.bot, {"id": self.bob.id}), (self.bot, {"device": uid("other")}),
                   (self.bot, {"kind": "person", "device": None}), (self.alice, {"enc": self.eve.contact["enc"]}),
                   (self.alice, {"sig": self.eve.contact["sig"]}),
                   (self.alice, {"enc": self.alice.contact["sig"], "sig": self.alice.contact["enc"]})]
        for actor, change in swapped:
            with self.subTest(change=list(change)):
                pair.no("fingerprint_mismatch", "verify_contact", contact={**actor.contact, **change}, fp=actor.fp)

    def broken_contacts(self):
        """(name, code, the broken contact)"""
        good, bot = self.bob.contact, self.bot.contact
        out = [("not an object: %r" % (x,), "malformed", x) for x in (None, [], "x", 1, True)]
        for field in good:
            out.append(("without " + field, "malformed", {k: v for k, v in good.items() if k != field}))
        out += [("id %r" % (x,), "malformed", {**good, "id": x}) for x in NOT_IDS]
        out += [("device %r" % (x,), "malformed", {**bot, "device": x}) for x in NOT_IDS]
        out += [("kind %r" % (x,), "malformed", {**good, "kind": x}) for x in ("admin", "Person", "", None, 1, [], {})]
        out += [("bot of kind %r" % (x,), "malformed", {**bot, "kind": x}) for x in ("admin", "Bot", None)]
        out += [("person with device", "malformed", {**good, "device": uid("d")}),
                ("extra field", "malformed", {**good, "extra": 1}), ("an entry of a roster", "malformed", self.bob.entry())]
        for field in ("enc", "sig"):
            raw = unb64(good[field])
            out += [("%s: %s" % (field, name), "malformed", {**good, field: text})
                    for name, text in bad_base64(good[field]).items()]
            off = bytearray(raw)
            off[-1] ^= 1
            p = 2 ** 256 - 2 ** 224 + 2 ** 192 + 2 ** 96 - 1
            for name, point in {"off the curve": bytes(off), "zero": b"\x04" + bytes(64),
                                "x too large": b"\x04" + p.to_bytes(32, "big") + raw[33:],
                                "all ones": b"\x04" + b"\xff" * 64}.items():
                out.append((field + " " + name, "bad_key", {**good, field: b64(point)}))
        return out

    def odd_keys(self):
        """Not 65 bytes that start with 04."""
        raw = unb64(self.bob.contact["enc"])
        compressed = bytes([2 + (raw[64] & 1)]) + raw[1:33]
        hybrid = bytes([6 + (raw[64] & 1)]) + raw[1:]
        return {"empty": b"", "short": raw[:-1], "long": raw + b"\0", "compressed": compressed, "hybrid": hybrid,
                "02 and 64 bytes": b"\x02" + raw[1:], "infinity": b"\0", "65 zero bytes": bytes(65), "no prefix": raw[1:]}

    def test_contact_format(self):
        pair = Pair(self, self.eve)
        for name, code, contact in self.broken_contacts():
            with self.subTest(contact=name):
                pair.no(code, "fingerprint", contact=contact)
                pair.no(code, "verify_contact", contact=contact, fp=self.bob.fp)
                if name.startswith(("not an object", "id ", "device ", "kind ", "bot of", "person with")):
                    pair.no("malformed", "ref_of", contact=contact)
        one_key = {**self.bob.contact, "sig": self.bob.contact["enc"]}
        pair.no("bad_key", "fingerprint", contact=one_key)
        pair.no("bad_key", "verify_contact", contact=one_key, fp=fingerprint(one_key))
        for name, point in self.odd_keys().items():
            for field in ("enc", "sig"):
                with self.subTest(key=name, field=field):
                    pair.no("malformed", "fingerprint", contact={**self.bob.contact, field: b64(point)})

    def test_import_identity(self):
        pair = Pair(self, self.eve)
        who = {"id": self.bob.id, "kind": "person", "device": None}
        good, other = self.bob.secret, self.eve.secret
        pair.equal(self.bob.contact, "import_identity", **who, secret=good)
        pair.no("bad_key", "import_identity", **who, secret={"enc": good["enc"], "sig": good["enc"]})
        for use in ("enc", "sig"):
            for name, half in {"public key of somebody else": {**good[use], "pub": other[use]["pub"]},
                               "off the curve": {**good[use], "pub": NOT_A_POINT}}.items():
                with self.subTest(use=use, half=name):
                    pair.no("bad_key", "import_identity", **who, secret={**good, use: half})
            for name, d in {"zero": bytes(32), "order": b"\xff\xff\xff\xff" + bytes(28), "too large": b"\xff" * 32}.items():
                if name == "order":
                    d = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551.to_bytes(32, "big")
                with self.subTest(use=use, d=name):
                    pair.no("bad_key", "import_identity", **who, secret={**good, use: {**good[use], "d": b64(d)}})
            pair.same("import_identity", codes={"malformed", "bad_key"}, **who,
                      secret={**good, use: {**good[use], "d": good[use]["d"][:-2]}})

    def test_import_format(self):
        pair, good = Pair(self, self.eve), self.bob.secret
        who = {"id": self.bob.id, "kind": "person", "device": None}
        for name, secret in {"null": None, "list": [], "no sig": {"enc": good["enc"]}, "extra": {**good, "x": 1}, "null pair": {**good, "enc": None},
                             "extra in a pair": {**good, "sig": {**good["sig"], "x": 1}}, "no d": {**good, "sig": {"pub": good["sig"]["pub"]}},
                             "zero in front of d": {**good, "sig": {**good["sig"], "d": b64(b"\0" + unb64(good["sig"]["d"]))}},
                             "short pub": {**good, "sig": {**good["sig"], "pub": b64(bytes(64))}},
                             "impossible d and a short d": {"enc": {**good["enc"], "d": ZERO}, "sig": {**good["sig"], "d": b64(bytes(31))}}}.items():
            with self.subTest(secret=name):
                pair.no("malformed", "import_identity", **who, secret=secret)
        for name, change in {"id": {"id": "x"}, "no id": {"id": None}, "kind": {"kind": "admin"}, "person with device": {"device": uid("d")},
                             "bot without device": {"kind": "bot"}, "bot with a strange device": {"kind": "bot", "device": "x"}}.items():
            with self.subTest(who=name):
                pair.no("malformed", "import_identity", **{**who, **change}, secret=good)
        pair.equal(self.bob.contact, "import_identity", **who, secret=dict(reversed(list(good.items()))))

    def test_js_private_keys_cannot_be_exported(self):
        js = Pair(self, self.eve).workers[0]
        self.assertIs(js.private_extractable(), False)
        js.init(id=self.eve.id, kind="person", device=None)
        self.assertIs(js.private_extractable(), False)
        code, backup = self.eve.recovery()
        js.restore(id=self.eve.id, code=code, backup=backup)
        self.assertIs(js.private_extractable(), False)

    # ==== 2.3 recovery ====

    def test_recovery_code_spelling(self):
        pair = Pair(self, self.bob)
        code, backup = self.bob.recovery()
        want = {"contact": self.bob.contact, "secret": self.bob.secret}
        for text in (code, code.lower(), code.replace("-", ""), " " + code.replace("-", " ") + "\r\n", "\t".join(code),
                     code.replace("-", "--"), "-" + code + "-", code.replace("-", "\n")):
            pair.equal(want, "restore", id=self.bob.id, code=text, backup=backup)
        for text in ("", code[:-1], code + "A", code[:-1] + "1", code[:-1] + "0", code[:-1] + "8", code[:-1] + "9", code[:-1] + "=",
                     code[:-1] + "ſ", code[:-1] + "ı", code[:-1] + "Ａ", code[:-1] + "２", code + "\u00a0", code + "\u3000",
                     "\ufeff" + code, code + "\v", code + "\f", code + "\0", code.replace("-", "–"), code.replace("-", "_"), code + "."):
            with self.subTest(code=text.replace(code[:-1], "…")):
                pair.no("bad_recovery_code", "restore", id=self.bob.id, code=text, backup=backup)

    def refuses_like_a_backup(self, no, create, make, backup):
        """2.3, and 2.6 the same: everything about the user, the lock and the content. `make` gives the backup, `create` asks for one."""
        bob = self.bob
        no("recovery_failed", "somebody else's", id=uid("somebody"))
        no("recovery_failed", "outer user changed", {**backup, "user": uid("somebody")})
        no("recovery_failed", "outer user changed, same as asked", {**backup, "user": uid("somebody")}, id=uid("somebody"))
        no("recovery_failed", "inner user is another", make(user=uid("somebody")))
        for field in ("salt", "n", "ct"):
            no("recovery_failed", "changed " + field, {**backup, field: flip(backup[field])})
            no("malformed", "without " + field, {k: v for k, v in backup.items() if k != field})
            for name, text in bad_base64(backup[field]).items():
                no("malformed", field + " " + name, {**backup, field: text})
        no("recovery_failed", "changed tag", {**backup, "ct": flip(backup["ct"], -1)})
        no("recovery_failed", "ct is empty", {**backup, "ct": ""})
        no("malformed", "salt too short", {**backup, "salt": b64(bytes(15))})
        no("malformed", "salt too long", {**backup, "salt": b64(bytes(17))})
        no("malformed", "nonce too short", {**backup, "n": b64(bytes(11))})
        no("malformed", "nonce too long", {**backup, "n": b64(bytes(13))})
        no("malformed", "extra", {**backup, "extra": 1})
        no("malformed", "no user", {k: v for k, v in backup.items() if k != "user"})
        no("malformed", "no version", {k: v for k, v in backup.items() if k != "v"})
        for x in (None, [], "x", 1):
            no("malformed", repr(x), x)
        for x in (0, -1, "1", None, True, 1.5):
            no("malformed", "v %r" % (x,), {**backup, "v": x})
        for use in ("enc", "sig"):
            half, eve = bob.secret[use], self.eve.secret[use]
            no("recovery_failed", use + " pub of another d", make(**{use: {**half, "pub": eve["pub"]}}))
            no("recovery_failed", use + " d is zero", make(**{use: {**half, "d": ZERO}}))
            no("recovery_failed", use + " d too large", make(**{use: {**half, "d": b64(b"\xff" * 32)}}))
            for field, value in (("d", b64(bytes(31))), ("d", None), ("d", half["d"] + "="), ("pub", b64(b"\x06" + unb64(half["pub"])[1:])),
                                 ("pub", b64(unb64(half["pub"])[:33])), ("pub", None)):
                no("malformed", "%s %s: %s" % (use, field, value), make(**{use: {**half, field: value}}))
            for name, value in {"other order": dict(reversed(list(half.items()))), "extra": {**half, "x": 1}, "no pub": {"d": half["d"]},
                                "null": None, "list": []}.items():
                no("malformed", use + " " + name, make(**{use: value}))
            for name, value in {"no pub": {"d": half["d"]}, "d too short": {**half, "d": b64(bytes(31))},
                                "pub too short": {**half, "pub": half["pub"][:44]}, "null": None}.items():
                with self.subTest(create=use + " " + name):
                    create("malformed", id=bob.id, secret={**bob.secret, use: value})
        # 2.3: such a backup could never be restored
        eve, order = self.eve.secret, 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551
        for name, secret in {"enc of somebody else": {**bob.secret, "enc": {**bob.secret["enc"], "pub": eve["enc"]["pub"]}},
                             "sig of somebody else": {**bob.secret, "sig": {**bob.secret["sig"], "pub": eve["sig"]["pub"]}},
                             "changed places": {"enc": {**bob.secret["enc"], "pub": bob.secret["sig"]["pub"]}, "sig": bob.secret["sig"]},
                             "one pair for both": {"enc": bob.secret["enc"], "sig": bob.secret["enc"]},
                             "d is zero": {**bob.secret, "enc": {**bob.secret["enc"], "d": ZERO}},
                             "d too large": {**bob.secret, "sig": {**bob.secret["sig"], "d": b64(order.to_bytes(32, "big"))}}}.items():
            with self.subTest(create=name):
                create("bad_key", id=bob.id, secret=secret)
        for name, secret in {"null": None, "extra": {**bob.secret, "x": 1}, "no sig": {"enc": bob.secret["enc"]}}.items():
            with self.subTest(create=name):
                create("malformed", id=bob.id, secret=secret)
        for user in ("x", None, bob.id.upper(), 1):
            no("malformed", "inner user %r" % (user,), make(user=user))
            no("malformed", "outer user %r" % (user,), {**backup, "user": user})
            with self.subTest(create=user):
                create("malformed", id=user, secret=bob.secret)
        no("recovery_failed", "one key for both", make(sig=bob.secret["enc"]))
        for name, change in other_spellings().items():
            no("malformed", "content: " + name, make(raw=change))

    def test_recovery_refusals(self):
        pair = Pair(self, self.eve)
        bob = self.bob
        code, backup = bob.recovery()

        def no(expected, name, backup=backup, code=code, id=bob.id):
            with self.subTest(backup=name):
                pair.no(expected, "restore", id=id, code=code, backup=backup)

        self.refuses_like_a_backup(no, lambda expected, **args: pair.no(expected, "create_backup", **args),
                                   lambda **changes: bob.recovery(**changes)[1], backup)
        no("recovery_failed", "wrong code", code=("B" if code[0] == "A" else "A") + code[1:])
        # Made for another account, with bob's keys and name inside: only the outer name tells.
        no("recovery_failed", "outer user is another", self.eve.recovery(user=bob.id, enc=bob.secret["enc"], sig=bob.secret["sig"])[1])
        for x in (None, 5, [], ""):
            no("bad_recovery_code", "code %r" % (x,), code=x)
        pair.ok("restore", id=bob.id, code=code, backup=dict(reversed(list(backup.items()))))

    # ==== 2.6 the copy for a passkey ====

    def test_passkey_copy_opens(self):
        """What the document describes opens in both, and what each makes opens in the other, with the shortest and longest id."""
        pair, bob = Pair(self, self.eve), self.bob
        want = {"contact": bob.contact, "secret": bob.secret}
        for passkey in (PASSKEY, b64(b"\0"), b64(b"\xff" * 1023)):
            with self.subTest(length=len(unb64(passkey))):
                who = {"id": bob.id, "passkey": passkey, "prf": b64(PRF)}
                copy = bob.passkey_copy(passkey=passkey)
                pair.equal(want, "restore_passkey", **who, backup=copy)
                pair.equal(want, "restore_passkey", **who, backup=dict(reversed(list(copy.items()))))
                for made in pair.ok("create_passkey_backup", **who, secret=bob.secret):
                    self.assertEqual([made["v"], made["user"], made["passkey"], list(made)],
                                     [1, bob.id, passkey, ["v", "user", "passkey", "salt", "n", "ct"]])
                    pair.equal(want, "restore_passkey", **who, backup=made)

    def test_passkey_refusals(self):
        pair, bob = Pair(self, self.eve), self.bob
        copy, other = bob.passkey_copy(), b64(b"another passkey")
        prf = b64(PRF)

        def no(expected, name, backup=copy, id=bob.id, passkey=PASSKEY, prf=prf):
            with self.subTest(copy=name):
                pair.no(expected, "restore_passkey", id=id, passkey=passkey, prf=prf, backup=backup)

        def create(expected, passkey=PASSKEY, prf=prf, **args):
            pair.no(expected, "create_passkey_backup", passkey=passkey, prf=prf, **args)

        self.refuses_like_a_backup(no, create, bob.passkey_copy, copy)
        for at in (0, 31):
            no("recovery_failed", "another PRF result, byte %d" % at, prf=flip(prf, at))
        no("recovery_failed", "another passkey asked", passkey=other)
        no("recovery_failed", "outer passkey changed", {**copy, "passkey": other})
        no("recovery_failed", "outer passkey changed, same as asked", {**copy, "passkey": other}, passkey=other)
        # Each opens with what it says itself: only the comparison with who and what was asked for tells.
        no("recovery_failed", "outer user is another", self.eve.passkey_copy(user=bob.id, enc=bob.secret["enc"], sig=bob.secret["sig"]))
        no("recovery_failed", "outer passkey is another", bob.passkey_copy(passkey=other))
        no("malformed", "without passkey", {k: v for k, v in copy.items() if k != "passkey"})
        long = b64(bytes(1024))
        for name, text, expected in [("empty", "", "malformed"), ("too long", long, "too_large"), ("too long, no base64url", long[:-1] + "=", "malformed"),
                                     *((name, text, "malformed") for name, text in bad_base64(PASSKEY).items())]:
            no(expected, "passkey " + name, {**copy, "passkey": text}, passkey=text)
            with self.subTest(create="passkey " + name):
                create(expected, id=bob.id, secret=bob.secret, passkey=text)
        for name, bad in {"31 byte": b64(PRF[:31]), "33 byte": b64(PRF + b"\0"), "64 byte": b64(PRF * 2), "nothing": "", "null": None, "number": 1}.items():
            no("malformed", "PRF result of " + name, prf=bad)
            with self.subTest(create="PRF result of " + name):
                create("malformed", id=bob.id, secret=bob.secret, prf=bad)

    def test_passkey_copy_and_recovery_backup_are_not_the_same(self):
        """Neither opens as the other, also when the fields fit and the key comes from the same bytes."""
        pair, bob = Pair(self, self.eve), self.bob
        code, backup = bob.recovery()
        copy, who = bob.passkey_copy(), {"id": bob.id, "passkey": PASSKEY, "prf": b64(PRF)}
        pair.no("malformed", "restore_passkey", **who, backup=backup)
        pair.no("malformed", "restore", id=bob.id, code=code, backup=copy)
        pair.no("recovery_failed", "restore_passkey", **who, backup={**backup, "passkey": PASSKEY})
        pair.no("recovery_failed", "restore", id=bob.id, code=code, backup={k: v for k, v in copy.items() if k != "passkey"})
        for name, info in {"label of the recovery backup": framed("recovery", bob.id), "that label with the passkey": framed("recovery", bob.id, sha256(unb64(PASSKEY))),
                           "no passkey": framed("passkey", bob.id), "no user": framed("passkey", sha256(unb64(PASSKEY))),
                           "changed places": framed("passkey", sha256(unb64(PASSKEY)), bob.id), "id as text": framed("passkey", bob.id, PASSKEY),
                           "id not hashed": framed("passkey", bob.id, unb64(PASSKEY)), "hash of the text": framed("passkey", bob.id, sha256(PASSKEY.encode()))}.items():
            with self.subTest(key=name):
                pair.no("recovery_failed", "restore_passkey", **who, backup=bob.passkey_copy(info=info))

    # ==== 7 a refusal is a code and nothing else ====

    def test_refusals_show_no_secret(self):
        """Somebody who is allowed to write can send content that is signed, encrypted and broken. The error may end up
        in a log, so nothing of the content may be in it: not in the message, the errors it came from or the trace."""
        pair, bob = self.room(self.bob), self.bob
        grant, code = self.g[1], bob.recovery()[0]
        text = "qzxv-7413-wkjp-9026-hbnf"
        body = canon({"text": text, "task": None, "files": []})
        state = {**self.STATE, "pins": [{"ref": self.alice.ref, "fingerprint": self.alice.fp}]}
        d = {use: bob.secret[use]["d"] for use in ("enc", "sig")}
        key = b64(grant.key)
        secrets = {"text": text, "fingerprint": self.alice.fp, "enc": d["enc"], "sig": d["sig"], "channel key": key, "recovery code": code,
                   "PRF result": b64(PRF)}
        needles = {name: unb64(x) if len(x) == 43 else x.encode() for name, x in secrets.items()}
        needles["recovery bytes"] = base64.b32decode(code.replace("-", ""))

        def quiet(name, op, /, **args):
            for w in pair.workers:
                with self.subTest(name, lang=w.lang):
                    reply = w.reply(op, args)
                    self.assertIn("error", reply)
                    self.assertGreater(len(reply["carries"]["trace"]), 50)
                    self.assertEqual(find_leaks(reply, needles), set())
                    shown = json.dumps(reply, ensure_ascii=False)
                    # Parsers quote about ten characters around the place they stopped at.
                    self.assertEqual([n for n, x in secrets.items() if any(x[i:i + 6] in shown for i in range(len(x) - 5))], [])
                    self.assertEqual(more_than_code(reply), {})

        def broken(secret):
            """Edits that stop a parser in the middle of this secret, right before it and right after it."""
            secret = secret.encode()
            half = len(secret) // 2
            yield "alone", lambda raw: secret
            yield "without quotes", lambda raw: raw.replace(b'"' + secret + b'"', secret)
            yield "cut", lambda raw: raw[:raw.index(secret) + half]
            yield "text after", lambda raw: raw + secret
            yield "extra field", lambda raw: raw[:-1] + b',"' + secret + b'":1}'
            for what, bad in {"quote": b'"', "not UTF-8": b"\xff", "escape": b"\\x", "line end": b"\n", "surrogate": b"\\ud800"}.items():
                yield what, lambda raw, bad=bad: raw.replace(secret, secret[:half] + bad + secret[half:])

        for name, edit in broken(text):
            quiet("message, " + name, "open", **self.alice.message(grant, edit(body)))
            quiet("task, " + name, "handle", now=SENT_MS, **self.alice.message(grant, edit(body), type="task_request"))
        quiet("message, no padding", "open", **self.alice.message(grant, padded=body.ljust(256)))
        quiet("message, other key", "open", **self.alice.message(grant, body, key=bytes(32)))
        quiet("message, text is a list", "open", **self.alice.message(grant, {"text": [text], "task": None, "files": []}))
        quiet("own message", "seal", fields={"type": "text"}, content={"text": text + "\ud800"})
        quiet("own message, files", "seal", fields={"type": "text"}, content={"text": text, "files": [text]})

        for name, edit in broken(self.alice.fp):
            quiet("state, " + name, "open_state", blob=bob.state_blob(state, raw=edit))
        for use in d:
            for name, edit in broken(d[use]):
                quiet("backup, %s, %s" % (use, name), "restore", id=bob.id, code=code, backup=bob.recovery(raw=edit)[1])
            for name, change in {"pub of another": {"pub": self.eve.secret[use]["pub"]}, "too long": {"d": d[use] + "A"},
                                 "with =": {"d": d[use] + "="}, "in a list": {"d": [d[use]]}}.items():
                half = {**bob.secret[use], **change}
                quiet("backup, %s, %s" % (use, name), "restore", id=bob.id, code=code, backup=bob.recovery(**{use: half})[1])
                quiet("new backup, %s, %s" % (use, name), "create_backup", id=bob.id, secret={**bob.secret, use: half})
                quiet("import, %s, %s" % (use, name), "import_identity", id=bob.id, kind="person", device=None, secret={**bob.secret, use: half})
                asked = {"id": bob.id, "passkey": PASSKEY, "prf": b64(PRF)}
                quiet("passkey copy, %s, %s" % (use, name), "restore_passkey", **asked, backup=bob.passkey_copy(**{use: half}))
                quiet("new passkey copy, %s, %s" % (use, name), "create_passkey_backup", **asked, secret={**bob.secret, use: half})
        for name, args in {"changed ct": {"backup": {**bob.passkey_copy(), "ct": flip(bob.passkey_copy()["ct"])}}, "other user": {"id": self.eve.id},
                           "other passkey": {"passkey": b64(b"another passkey")}, "one byte more": {"prf": b64(PRF + b"\0")}}.items():
            quiet("PRF result, " + name, "restore_passkey", **{**asked, "backup": bob.passkey_copy(), **args})
        for name, wrong in {"cut": code[:-1], "changed": flip(code), "no base32": code + "1", "not ASCII": code + "é",
                            "surrogate": code + "\ud800", "in a list": [code]}.items():
            quiet("recovery code, " + name, "restore", id=bob.id, code=wrong, backup=bob.recovery()[1])

        two = self.alice.grant(self.roster, grant, key=grant.key)
        good = two.wraps[bob.ref]
        for name, w in {"changed": flip(good, -1), "for another epoch": grant.wraps[bob.ref], "cut": b64(unb64(good)[:-1]), "not locked": key,
                        "other key": wrap(bob.contact, sha256(two.raw), needles["enc"])}.items():
            quiet("grant, " + name, "accept", delivery=two.to(bob.ref, w=w))
        quiet("grant, key_id of another key", "accept",
              delivery=self.alice.grant(self.roster, grant, key=grant.key, key_id=ZERO).to(bob.ref))
        pair.ok("join", code=two.code, pins={})
        pair.accept(two)
        for name, w in {"changed": flip(good, -1), "cut": b64(unb64(good)[:-1]), "not locked": key}.items():
            quiet("history, " + name, "accept_history", delivery=grant.to(bob.ref, w=None), history=self.alice.history(grant, bob.contact, w=w))
        quiet("history, other key", "accept_history", delivery=grant.to(bob.ref, w=None),
              history=self.alice.history(grant, bob.contact, key=needles["enc"]))

    def test_wrong_identity_is_not_kept_in_the_error(self):
        """AttributeError holds the object that was asked, and here that has the private keys in it. Python only."""
        pair, alice = self.manager(), self.alice
        _, w = pair.workers
        calls = [("seal_state", {"state": {"version": 1, "pins": {}, "channels": []}}), ("open_state", {"blob": alice.state_blob(self.STATE)}),
                 ("create", {"channel": CHANNEL, "roster": self.roster, "pins": self.pins}), ("join", {"code": self.g[1].code, "pins": {}}),
                 ("load", {"saved": w.save()})]
        self.assertEqual(w.not_unpacked(calls=calls), [["TypeError", "this is not an Identity", False]] * len(calls))

    def test_every_backup_is_new(self):
        for w in Pair(self, self.bob).workers:
            one, two = [w.create_backup(id=self.bob.id, secret=self.bob.secret) for _ in range(2)]
            self.assertRegex(one["code"], r"^[A-Z2-7]{4}(-[A-Z2-7]{4}){7}$")
            self.assertNotEqual(one["code"], two["code"])
            for field in ("salt", "n", "ct"):
                self.assertNotEqual(one["backup"][field], two["backup"][field])
            self.assertEqual((len(unb64(one["backup"]["salt"])), len(unb64(one["backup"]["n"]))), (16, 12))
            one, two = [w.create_passkey_backup(id=self.bob.id, passkey=PASSKEY, prf=b64(PRF), secret=self.bob.secret) for _ in range(2)]
            for field in ("salt", "n", "ct"):
                self.assertNotEqual(one[field], two[field])
            self.assertEqual((len(unb64(one["salt"])), len(unb64(one["n"]))), (16, 12))

    # ==== 2.4 state ====

    def test_state_round_trip_and_order(self):
        pair = Pair(self, self.bob)
        a, b = sorted([CHANNEL, OTHER])
        state = {"version": 3, "pins": {x.ref: x.fp for x in (self.helper, self.alice, self.bot)},
                 "channels": [{"channel": c, "epoch": 2147483647, "grant": ZERO} for c in (b, a)]}
        want = {**state, "channels": state["channels"][::-1]}
        for w in pair.workers:
            blob = w.seal_state(state=state)
            self.assertEqual(set(blob), {"v", "sealed", "s"})
            body = self.bob.unseal(unb64(blob["sealed"]), framed("state-seal", self.bob.id))
            self.assertEqual(body, canon({"v": 1, "user": self.bob.id, "version": 3, "pins": [
                {"ref": ref, "fingerprint": state["pins"][ref]} for ref in sorted(state["pins"])], "channels": want["channels"]}))
            for known in (0, 1, 3):
                pair.equal(want, "open_state", blob=blob, known_version=known)
            pair.no("rollback", "open_state", blob=blob, known_version=4)

    def test_only_own_signature_makes_a_state(self):
        pair, body = Pair(self, self.bob), self.STATE
        good = self.bob.state_blob(body)
        pair.equal({"version": 3, "pins": {}, "channels": []}, "open_state", blob=good)
        pair.no("bad_signature", "open_state", blob=self.bob.state_blob(body, signer=self.eve))
        pair.no("bad_signature", "open_state", blob={**good, "s": flip(good["s"])})
        for at in (0, 40, 70, -1):
            pair.no("bad_signature", "open_state", blob={**good, "sealed": flip(good["sealed"], at)})
        pair.no("bad_signature", "open_state", blob=self.alice.state_blob({**body, "user": self.alice.id}))
        # The signature comes before opening: wrong signature and unreadable content at once.
        pair.no("bad_signature", "open_state", blob=self.bob.state_blob(body, signer=self.eve, sealed=bytes(200)))
        # Signed by this person, but sealed so that it cannot be opened.
        for at in (3, 70, -1):
            pair.no("unwrap_failed", "open_state", blob=self.bob.state_blob(body, sealed=unb64(flip(good["sealed"], at))))
        other = SUITE.encrypt(canon(body), public_key(self.bob.contact["enc"]), info=framed("state-seal", self.alice.id))
        pair.no("unwrap_failed", "open_state", blob=self.bob.state_blob(body, sealed=other))
        pair.no("malformed", "open_state", blob=self.bob.state_blob({**body, "user": self.alice.id}))

    def test_state_format(self):
        pair, body = Pair(self, self.bob), self.STATE
        good = self.bob.state_blob(body)
        pin = {"ref": self.alice.ref, "fingerprint": self.alice.fp}
        pin2 = {"ref": self.bot.ref, "fingerprint": self.bot.fp}
        room, room2 = [{"channel": c, "epoch": 1, "grant": ZERO} for c in sorted([CHANNEL, OTHER])]
        pins, rooms = sorted([pin, pin2], key=lambda p: p["ref"]), [room, room2]
        pair.ok("open_state", blob=self.bob.state_blob({**body, "pins": pins, "channels": rooms}))
        bad = {"pins not sorted": {"pins": pins[::-1]}, "pin twice": {"pins": [pin, pin]},
               "pin twice, other value": {"pins": [pin, {**pin, "fingerprint": ZERO}]},
               "channels not sorted": {"channels": rooms[::-1]}, "channel twice": {"channels": [room, room]},
               "channel twice, other epoch": {"channels": [room, {**room, "epoch": 2}]},
               "pin extra": {"pins": [{**pin, "x": 1}]}, "pin order": {"pins": [dict(reversed(list(pin.items())))]},
               "pin short": {"pins": [{**pin, "fingerprint": b64(bytes(31))}]}, "pin missing": {"pins": [{"ref": pin["ref"]}]},
               "pin null": {"pins": [None]}, "pins null": {"pins": None}, "pins map": {"pins": {pin["ref"]: pin["fingerprint"]}},
               "channels null": {"channels": None}, "channel extra": {"channels": [{**room, "x": 1}]},
               "channel order": {"channels": [dict(reversed(list(room.items())))]}, "channel null": {"channels": [None]},
               "channel id": {"channels": [{**room, "channel": CHANNEL.upper()}]},
               "grant short": {"channels": [{**room, "grant": b64(bytes(31))}]},
               "no version": {"version": None}, "user": {"user": "bob"}}
        bad.update({"pin ref %r" % (x,): {"pins": [{**pin, "ref": x}]} for x in (
            "x", None, 1, uid("a") + "/", uid("a") + "/" + uid("b") + "/" + uid("c"), uid("a").upper(), "/" + uid("b"))})
        bad.update({"channel epoch %r" % (x,): {"channels": [{**room, "epoch": x}]} for x in NOT_EPOCHS})
        bad.update({"version %r" % (x,): {"version": x} for x in (0, -1, "1", True, 1.5)})
        for name, change in bad.items():
            with self.subTest(content=name):
                pair.no("malformed", "open_state", blob=self.bob.state_blob({**body, **change}))
        pair.no("too_large", "open_state", blob=self.bob.state_blob({**body, "channels": [{**room, "epoch": 2147483648}]}))
        for version, fine in ((2 ** 53 - 1, True), (2 ** 53, False), (2 ** 53 + 1, False)):
            blob = self.bob.state_blob({**body, "version": version})
            with self.subTest(version=version):
                pair.ok("open_state", blob=blob) if fine else pair.no("malformed", "open_state", blob=blob)
        for name, change in other_spellings().items():
            with self.subTest(content=name):
                pair.no("malformed", "open_state", blob=self.bob.state_blob(body, raw=change))
        # Rightly signed by bob himself, and too short to have a point and a tag in it.
        for length, code in ((0, "malformed"), (1, "malformed"), (80, "malformed"), (81, "unwrap_failed")):
            sealed = (b"\x04" + bytes(length))[:length]
            blob = {"v": 1, "sealed": b64(sealed), "s": self.bob.sign("state-sig", self.bob.id, sealed)}
            with self.subTest(length=length):
                pair.no(code, "open_state", blob=blob)
        to_seal = {"version": 1, "pins": {}, "channels": [room]}
        pair.ok("seal_state", state=to_seal)
        for name, change in {"version 0": {"version": 0}, "version": {"version": 2 ** 53}, "ref": {"pins": {"x": ZERO}},
                             "fingerprint": {"pins": {self.alice.ref: "x"}}, "twice": {"channels": [room, {**room, "epoch": 2}]},
                             "channel": {"channels": [{**room, "channel": "x"}]}, "epoch": {"channels": [{**room, "epoch": 0}]},
                             "grant": {"channels": [{**room, "grant": "x"}]}}.items():
            with self.subTest(seal=name):
                pair.no("malformed", "seal_state", state={**to_seal, **change})
        outer = {"extra": {**good, "extra": 1}, "no s": {"v": 1, "sealed": good["sealed"]}, "no sealed": {"v": 1, "s": good["s"]},
                 "s short": {**good, "s": b64(bytes(63))}, "s long": {**good, "s": b64(bytes(65))},
                 "null": None, "list": [], "text": "x", "number": 1}
        outer.update({"s " + n: {**good, "s": x} for n, x in bad_base64(good["s"]).items()})
        outer.update({"sealed " + n: {**good, "sealed": x} for n, x in bad_base64(good["sealed"]).items()})
        for name, blob in outer.items():
            with self.subTest(blob=name):
                pair.no("malformed", "open_state", blob=blob)
        pair.ok("open_state", blob=dict(reversed(list(good.items()))))

    def test_state_size_limit(self):
        """1,048,576 bytes sealed is fine, one more is not; the length is looked at before anything else."""
        pair, limit = Pair(self, self.bob), 1048576
        overhead = 65 + 16
        pins = [{"ref": ref, "fingerprint": ZERO} for ref in sorted(uid("p%d" % i) + "/" + uid("d%d" % i) for i in range(7100))]

        def body(channels, digits):
            rooms = [{"channel": c, "epoch": 1, "grant": ZERO} for c in sorted(uid("c%d" % i) for i in range(channels))]
            for i in range(digits):
                rooms[i // 9]["epoch"] *= 10
            return {**self.STATE, "pins": pins, "channels": rooms}

        def filled(size):
            base, one = len(canon(body(0, 0))), len(canon(body(2, 0))) - len(canon(body(1, 0)))
            count = (size - overhead - base) // one
            while len(canon(body(count, 0))) > size - overhead:
                count -= 1
            blob = self.bob.state_blob(body(count, size - overhead - len(canon(body(count, 0)))))
            self.assertEqual(len(unb64(blob["sealed"])), size)
            return blob

        pair.ok("open_state", blob=filled(limit))
        pair.no("too_large", "open_state", blob=filled(limit + 1))
        for text, code in too_long(1398104):
            with self.subTest(sealed=text[:1] + text[-1:]):
                pair.no(code, "open_state", blob={"v": 1, "sealed": text, "s": "x"})
        state = {"version": 1, "pins": {uid("p%d" % i) + "/" + uid("d"): ZERO for i in range(8000)}, "channels": []}
        pair.no("too_large", "seal_state", state=state)

    # ==== 2.5 channel code ====

    def test_channel_code(self):
        pair = Pair(self, self.eve)
        for epoch in (1, 7, 2147483647):
            data = {"channel": CHANNEL, "epoch": epoch, "grant": b64(sha256(b"x"))}
            text = channel_code(**data)
            pair.equal(text, "encode_code", data=data)
            for around in (text, " " + text, text + "\n", "\t\r\n " + text + " \r\n"):
                pair.equal(data, "decode_code", text=around)
        for name, change, code in (("channel", {"channel": "x"}, "malformed"), ("upper case", {"channel": CHANNEL.upper()}, "malformed"),
                                   ("epoch 0", {"epoch": 0}, "malformed"), ("epoch", {"epoch": 2147483648}, "too_large"),
                                   ("grant", {"grant": b64(bytes(31))}, "malformed"), ("no grant", {"grant": None}, "malformed")):
            with self.subTest(encode=name):
                pair.no(code, "encode_code", data={"channel": CHANNEL, "epoch": 1, "grant": ZERO, **change})

    def test_channel_code_refusals(self):
        pair = Pair(self, self.eve)
        good = channel_code(CHANNEL, 1, ZERO)
        body = good[5:]
        for text in ("bdc2_" + body, "bdc0_" + body, "bdc9_", "bdc12_" + body, "bdc10_" + body, " bdc2_" + body, "bdc2", "bdc34"):
            with self.subTest(text=text):
                pair.no("unsupported_version", "decode_code", text=text)
        bad = ["", "x", body, "bdc", "bdc_" + body, "bdc1" + body, "bdc1-" + body, "BDC1_" + body, "Bdc2_" + body, "bdc２_" + body,
               "bdcx_" + body, "bdc1_", "abdc1_" + body, "abdc2_" + body, good[:-1], good + "A", good + "AAAA", good[:30] + "\n" + good[30:],
               good[:30] + " " + good[30:], "bdc1_" + flip(body), "bdc1_" + flip(body, 18), "bdc1_" + flip(body, 30),
               "bdc1_" + flip(body, -1), "\u00a0" + good, good + "\u3000", "\ufeff" + good, "«" + good + "»",
               channel_code(CHANNEL, 0, ZERO), channel_code(CHANNEL, 2147483648, ZERO), channel_code(CHANNEL, 4294967295, ZERO),
               channel_code(CHANNEL, 1, ZERO, checksum=bytes(4)), channel_code(CHANNEL, 1, b64(bytes(31))),
               channel_code(CHANNEL, 1, b64(bytes(33)))]
        bad += ["bdc1_" + x for x in bad_base64(body).values() if isinstance(x, str) and x.strip(" \t\r\n") != body and x[0] != " "]
        for text in bad:
            with self.subTest(text=text):
                pair.no("bad_channel_code", "decode_code", text=text)
        for text in (None, 1, True, [], [good], {}):
            with self.subTest(text=text):
                pair.no("bad_channel_code", "decode_code", text=text)
        for text in ("bdc01_" + body, "bdc11_" + body, good + "\v", good + "\f", "\x1c" + good, "bdc1２_" + body):
            with self.subTest(text=text):
                kinds = [kind for kind, _ in pair.outcomes("decode_code", {"text": text})]
                self.assertEqual(kinds[0], kinds[1])
                if kinds[0] == "refused":
                    pair.same("decode_code", codes={"bad_channel_code", "unsupported_version"}, text=text)

    # ==== 3.1, 3.2 grant format ====

    def test_grant_header_bytes(self):
        """Signed by the manager and exactly the next one, but not written in the one legal way."""
        pair = self.room(self.bob)
        cases = dict(other_spellings())
        cases.update({"epoch 2.0": swap('"epoch":2', '"epoch":2.0'), "epoch 2e0": swap('"epoch":2', '"epoch":2e0'),
                      "epoch 02": swap('"epoch":2', '"epoch":02'), "epoch twice": swap('"epoch":2', '"epoch":7,"epoch":2'),
                      "epoch NaN": swap('"epoch":2', '"epoch":NaN'), "epoch Infinity": swap('"epoch":2', '"epoch":Infinity'),
                      "epoch 1e400": swap('"epoch":2', '"epoch":1e400'), "space in roster": swap('"manage":', '"manage": '),
                      "manage twice": swap('"manage":', '"manage":true,"manage":'),
                      "channel escaped": swap('"channel":"' + CHANNEL[0], '"channel":"\\u00%02x' % ord(CHANNEL[0])),
                      "channel surrogate": swap('"channel":"', '"channel":"\\ud800'),
                      "line break in text": swap('"channel":"', '"channel":"\n')})
        for name, change in cases.items():
            with self.subTest(header=name):
                pair.refuse("malformed", self.alice.grant(self.roster, self.g[1], raw=change))
        pair.state(latest=1, forked=False)
        pair.accept(self.alice.grant(self.roster, self.g[1]))

    def test_version_comes_first(self):
        """1.4: a newer version is reported as such, whatever else is in the object; and a wrong v is malformed."""
        pair = self.room(self.bot)
        code, backup = self.bot.recovery()
        asked = {"id": self.bot.id, "passkey": PASSKEY, "prf": b64(PRF)}
        good_state = self.bot.state_blob({**self.STATE, "user": self.bot.id})
        old = self.alice.grant(self.roster)
        latest = self.alice.grant(self.roster, old)
        late = Pair(self, self.bob)
        late.join(latest)
        history = self.alice.history(old, self.bob.contact)

        def everywhere(expected, v, strange):
            """v is JSON text; strange also changes the rest of the object."""
            def raw(data):
                return b'{"v": %s, "news": [1.5], "epoch": "x"}' % v.encode() if strange else data.replace(b'"v":1', b'"v":' + v.encode(), 1)

            with self.subTest(object="grant"):
                pair.refuse(expected, self.alice.grant(self.roster, self.g[1], raw=raw))
            with self.subTest(object="message"):
                pair.no(expected, "open", **self.alice.message(self.g[1], header_raw=raw))
                pair.no(expected, "handle", now=SENT_MS, **self.task(self.g[1], header_raw=raw))
            with self.subTest(object="state content"):
                pair.no(expected, "open_state", blob=self.bot.state_blob(self.STATE, raw=raw))
            with self.subTest(object="recovery content"):
                pair.no(expected, "restore", id=self.bot.id, code=code, backup=self.bot.recovery(raw=raw)[1])
            with self.subTest(object="content of a passkey copy"):
                pair.no(expected, "restore_passkey", **asked, backup=self.bot.passkey_copy(raw=raw))
            if "NaN" in v or "Inf" in v:
                return
            for name, op, args, key, target in (
                ("state", "open_state", {}, "blob", good_state), ("recovery", "restore", {"id": self.bot.id, "code": code}, "backup", backup),
                ("passkey copy", "restore_passkey", asked, "backup", self.bot.passkey_copy())):
                with self.subTest(object=name):
                    pair.no(expected, op, **args, **{key: {**({} if strange else target), "v": json.loads(v), **({"news": 1} if strange else {})}})
            with self.subTest(object="history"):
                changed = {**({"news": 1} if strange else history), "v": json.loads(v)}
                late.no(expected, "accept_history", delivery=old.to(self.bob.ref), history=changed)

        for v in NEWER:
            for strange in (False, True):
                with self.subTest(v=v, strange=strange):
                    everywhere("unsupported_version", v, strange)
        for v in NOT_VERSIONS:
            with self.subTest(v=v):
                everywhere("malformed", v, False)
        # Whatever else is in it, as long as it is JSON.
        for rest, expected in ((b'"x":1e400', "unsupported_version"), (b'"x":-1e400', "unsupported_version"), (b'"x":"\\ud800"', "unsupported_version"),
                               (b'"\\udc00":1', "unsupported_version"), (b'"x":NaN', "malformed"), (b'"x":Infinity', "malformed"), (b'"x":\xff', "malformed"),
                               (b'"x":"\xff"', "malformed"), (b'"x":1,', "malformed")):
            for data in (b'{"v":2,' + rest + b"}", b"{" + rest + b',"v":2}'):
                with self.subTest(newer=data):
                    grant = self.alice.grant(self.roster, self.g[1], raw=lambda _: data)
                    pair.refuse(expected, grant)
                    pair.no(expected, "open", **self.alice.message(self.g[1], header_raw=lambda _: data))
                    pair.no(expected, "open_state", blob=self.bot.state_blob(self.STATE, raw=lambda _: data))
        for v in (10 ** 400, -10 ** 400):  # more than a double can hold
            pair.no("malformed", "open_state", blob={**good_state, "v": v})
        # A newer grant does not change anything: the channel goes on with the epoch it has.
        pair.state(latest=1, forked=False, removed=False)
        for name, (code, change) in {
            "none": ("malformed", lambda d: d.replace(b'"v":1,', b"", 1)), "2.0": ("unsupported_version", swap('"v":1', '"v":2.0')),
            "2e0": ("unsupported_version", swap('"v":1', '"v":2e0')), "1e30": ("unsupported_version", swap('"v":1', '"v":1e30')),
            "1e400": ("malformed", swap('"v":1', '"v":1e400')), "rounds to 1": ("malformed", swap('"v":1', '"v":1.00000000000000000001')),
            "rounds to 2": ("unsupported_version", swap('"v":1', '"v":1.99999999999999999999')),
            "300 digits": ("unsupported_version", swap('"v":1', '"v":' + "9" * 300)),
            "5000 digits": ("malformed", swap('"v":1', '"v":' + "9" * 5000))}.items():
            with self.subTest(v=name):
                pair.refuse(code, self.alice.grant(self.roster, self.g[1], raw=change))
                pair.no(code, "open", **self.alice.message(self.g[1], header_raw=change))

    def test_grant_fields(self):
        pair = self.room(self.bob)
        a, b, c = [ZERO] + [self.alice.grant(self.roster, self.g[1]).header["key_id"]] * 2
        bad = {"prev null": {"prev": None}, "prev short": {"prev": b64(bytes(31))}, "prev long": {"prev": b64(bytes(33))},
               "prev number": {"prev": 1}, "prev empty": {"prev": ""},
               "key_id 31 bytes": {"key_id": b64(bytes(31))}, "key_id 33 bytes": {"key_id": b64(bytes(33))},
               "key_id null": {"key_id": None}, "roster null": {"roster": None}, "roster {}": {"roster": {}},
               "roster empty": {"roster": []}, "roster with null": {"roster": [None]}}
        for field in ("channel", "issuer"):
            bad.update({"%s %r" % (field, x): {field: x} for x in NOT_IDS})
        bad.update({"epoch %r" % (x,): {"epoch": x} for x in NOT_EPOCHS})
        bad.update({"prev " + name: {"prev": x} for name, x in bad_base64(self.g[1].hash).items()})
        bad.update({"key_id " + name: {"key_id": x} for name, x in bad_base64(c).items()})
        for name, change in bad.items():
            with self.subTest(header=name):
                pair.refuse("malformed", self.alice.grant(self.roster, self.g[1], **change))
        for field in self.g[1].header:
            with self.subTest(without=field):
                pair.refuse("malformed", self.alice.grant(self.roster, self.g[1], raw=lambda d: canon(
                    {k: v for k, v in json.loads(d).items() if k != field})))
        pair.state(latest=1, forked=False)

    def test_grant_roster_rules(self):
        """3.1: also when the signature is right and it is exactly the grant the channel code names."""
        pair = Pair(self, self.bob)
        rest = sorted(self.roster, key=ref_of)
        i = next(i for i, m in enumerate(rest) if m["id"] == self.carol.id)
        first = lambda **change: rest[:i] + [{**rest[i], **change}] + rest[i + 1:]
        bad = {"not sorted": rest[::-1], "two swapped": rest[:1] + [rest[2], rest[1]] + rest[3:],
               "member twice": sorted(rest + [rest[1]], key=ref_of),
               "member twice, one may manage": sorted(rest + [self.bob.entry(True)], key=ref_of),
               "bot may manage": sorted([m for m in rest if m["id"] != self.bot.id] + [self.bot.entry(True)], key=ref_of),
               "nobody manages": [{**m, "manage": False} for m in rest],
               "only a bot manages": sorted([{**m, "manage": m["id"] == self.bot.id} for m in rest], key=ref_of),
               "field order": rest[:i] + [dict(reversed(list(rest[i].items())))] + rest[i + 1:],
               "without manage": rest[:i] + [self.carol.contact] + rest[i + 1:], "bot without device": sorted(
                   [m for m in rest if m["id"] != self.bot.id] + [self.bot.entry(device=None)], key=ref_of)}
        bad.update({"manage %r" % (x,): first(manage=x) for x in (1, 0, "true", None)})
        for name, roster in bad.items():
            with self.subTest(roster=name):
                grant = self.alice.grant(roster, sort=False)
                pair.join(grant, accept=False)
                pair.refuse("malformed", grant)
        for name, code, contact in self.broken_contacts():
            if isinstance(contact, dict) and "manage" not in contact:
                with self.subTest(member=name):
                    roster = [{**contact, "manage": contact.get("kind") != "bot"} if m["id"] == self.bob.id else m for m in rest]
                    grant = self.alice.grant(roster, sort=False)
                    pair.join(grant, accept=False)
                    pair.refuse(code, grant)
        for name, point in self.odd_keys().items():
            for field in ("enc", "sig"):
                with self.subTest(member=name, field=field):
                    grant = self.alice.grant(first(**{field: b64(point)}), sort=False)
                    pair.join(grant, accept=False)
                    pair.refuse("malformed", grant)
        for actor in (self.bob, self.carol):  # me, and somebody else
            same = [{**m, "sig": m["enc"]} if m["id"] == actor.id else m for m in rest]
            grant = self.alice.grant(same, sort=False)
            pair.join(grant, accept=False)
            pair.refuse("bad_key", grant)
        first_with_prev = self.alice.grant(self.roster, prev=ZERO)
        pair.join(first_with_prev, accept=False)
        pair.refuse("malformed", first_with_prev)
        third = self.alice.grant(self.roster, epoch=3)
        pair.join(third, accept=False)
        pair.refuse("malformed", third)

    def test_delivery_format(self):
        pair = self.room(self.bob)
        grant = self.alice.grant(self.roster, self.g[1])
        good = grant.to(pair.ref)
        bad = {"null": None, "list": [], "text": "x", "number": 1, "extra": {**good, "extra": 1}, "upload form": {
            "h": grant.h, "s": grant.s, "wraps": grant.wraps}}
        for field in good:
            bad["without " + field] = {k: v for k, v in good.items() if k != field}
            bad.update({"%s %s" % (field, n): {**good, field: x} for n, x in bad_base64(good[field]).items()
                        if not (field == "w" and x is None)})
        bad["s 63 bytes"], bad["s 65 bytes"] = {**good, "s": b64(bytes(63))}, {**good, "s": b64(bytes(65))}
        bad["w 112 bytes"], bad["w 114 bytes"] = [{**good, "w": b64((unb64(good["w"]) + b"\0")[:n])} for n in (112, 114)]
        bad["w empty"] = {**good, "w": ""}
        bad["h of 5 characters"], bad["h of 1 character"] = {**good, "h": "AAAAA"}, {**good, "h": "A"}
        for name, delivery in bad.items():
            with self.subTest(delivery=name):
                pair.no("malformed", "accept", delivery=delivery)
        # 1.4: a later version may have other signatures and locks, and still has to be recognised.
        newer = self.alice.grant(self.roster, self.g[1], v=2)
        for change in ({"s": b64(bytes(80))}, {"w": b64(bytes(200))}, {"s": None}):
            with self.subTest(newer=change):
                pair.no("unsupported_version", "accept", delivery=newer.to(pair.ref, **change))
                pair.no("unsupported_version", "accept_history", delivery=newer.to(pair.ref, **change))
        pair.ok("accept", delivery=dict(reversed(list(good.items()))))

    def test_order_of_fields_comes_before_values(self):
        """1.3: names and order, then the values with their limits, then the comparison of the bytes."""
        pair = self.room(self.bob)
        many = [Actor("m%d" % i, "bot", id=uid("m%d" % i), secret=self.eve.secret).entry() for i in range(252)]
        spaced = lambda data: data.replace(b":", b": ", 1)
        for name, roster, change in (("epoch", self.roster, {"epoch": 2147483648}), ("257 members", self.roster + many, {})):
            for raw, code in ((None, "too_large"), (backwards, "malformed"), (spaced, "too_large"),
                              (lambda d: d[:-1] + b',"x":1}', "malformed")):
                with self.subTest(grant=name, code=code):
                    pair.refuse(code, self.alice.grant(roster, self.g[1], raw=raw, **change))
        room = {"channel": CHANNEL, "epoch": 2147483648, "grant": ZERO}
        for name, raw, change, code in (
                ("values only", None, {"channels": [room]}, "too_large"), ("order", backwards, {"channels": [room]}, "malformed"),
                ("order of a channel", None, {"channels": [dict(reversed(list(room.items())))]}, "malformed"),
                ("a space", spaced, {"channels": [room]}, "too_large"),
                ("order of a pin", None, {"pins": [{"fingerprint": ZERO, "ref": self.bob.id}], "channels": [room]}, "malformed")):
            with self.subTest(state=name):
                pair.no(code, "open_state", blob=self.bob.state_blob({**self.STATE, **change}, raw=raw))

    def test_grant_sizes(self):
        pair = self.room(self.bob)
        many = [Actor("m%d" % i, "bot", id=uid("m%d" % i), secret=self.eve.secret).entry() for i in range(252)]
        full = self.alice.grant(self.roster[:4] + many, self.g[1])
        self.assertEqual(len(full.header["roster"]), 256)
        pair.refuse("too_large", self.alice.grant(self.roster + many, self.g[1]))
        pair.accept(full)
        pair.refuse("too_large", self.alice.grant(self.roster, full, epoch=2147483648))
        pair.refuse("epoch_gap", self.alice.grant(self.roster, full, epoch=2147483647))
        good = full.to(pair.ref)
        for size, code in ((131072, "malformed"), (131073, "too_large"), (131074, "too_large"), (131075, "too_large")):
            with self.subTest(size=size):
                pair.no(code, "accept", delivery={**good, "h": b64(b" " * size)})
                pair.no(code, "accept", delivery={**good, "h": b64(b'{"v":2}' + b" " * (size - 7))} if code == "too_large" else
                        {**good, "h": b64(b"[" * size)})
        for text, code in too_long(200000):
            with self.subTest(h=text[:1] + text[-1:]):
                pair.no(code, "accept", delivery={**good, "h": text})

    def test_for_member(self):
        pair, grant = Pair(self, self.eve), self.alice.grant(self.roster)
        upload = {"h": grant.h, "s": grant.s, "wraps": grant.wraps}
        pair.equal(grant.to(self.bot.ref), "for_member", upload=upload, ref=self.bot.ref)
        pair.equal({"h": grant.h, "s": grant.s, "w": None}, "for_member", upload=upload, ref=self.eve.ref)
        for ref in ("toString", "__proto__", "constructor"):
            pair.equal({"h": grant.h, "s": grant.s, "w": None}, "for_member", upload=upload, ref=ref)
        for bad in (None, {}, {**upload, "wraps": None}, {**upload, "wraps": []}, {**upload, "x": 1}):
            pair.no("malformed", "for_member", upload=bad, ref=self.bot.ref)

    # ==== 3.3 accepting ====

    def test_first_grant_needs_the_code(self):
        pair = Pair(self, self.bob)
        real = self.alice.grant(self.roster, epoch=2, prev=ZERO)
        same_epoch = self.alice.grant(self.roster, epoch=2, prev=ZERO)
        pair.no("no_anchor", "join", code=None, pins={})
        for name, code in {"other hash": channel_code(CHANNEL, 2, same_epoch.hash), "other epoch": channel_code(CHANNEL, 1, real.hash),
                           "both": channel_code(CHANNEL, 1, same_epoch.hash)}.items():
            with self.subTest(code=name):
                pair.ok("join", code=code, pins={})
                pair.refuse("anchor_mismatch", real)
                pair.state(latest=0)
        pair.ok("join", code=channel_code(OTHER, 2, real.hash), pins={})
        pair.refuse("wrong_channel", real)
        for text, code in (("bdc2_x", "unsupported_version"), ("bdc1_x", "bad_channel_code")):
            pair.no(code, "join", code=text, pins={})
        pair.join(real)
        pair.state(latest=2, oldest=2, hash=real.hash, forked=False, removed=False)

    def test_channel_code_alone_decides_the_first_grant(self):
        """The hash covers the whole header. Whoever signed it may have left or stepped down with that very grant."""
        others = [m for m in self.roster if m["id"] != self.alice.id]
        cases = {"the issuer left": self.alice.grant(others, epoch=4, prev=ZERO),
                 "the issuer stepped down": self.alice.grant(others + [self.alice.entry()], epoch=4, prev=ZERO)}
        for name, grant in cases.items():
            for changes in ({}, {"s": flip(grant.s)}):  # the signature counts for nothing here
                with self.subTest(case=name, changes=len(changes)):
                    pair = Pair(self, self.bob)
                    pair.join(grant, accept=False)
                    pair.refuse("malformed", grant, s=b64(bytes(63)))  # but it has to look like one
                    pair.ok("accept", delivery=grant.to(pair.ref, **changes))
                    pair.restart()
                    pair.reads(self.carol.message(grant))
                    pair.refuse("issuer_not_in_roster" if name == "the issuer left" else "not_allowed", self.alice.grant(self.roster, grant))
                    pair.accept(self.carol.grant(self.roster, grant))
        pair, grant = Pair(self, self.bob), self.alice.grant(self.roster)
        for pins, code in (({self.carol.ref: self.eve.fp}, "fingerprint_mismatch"), ({self.eve.ref: self.eve.fp}, None)):
            pair.join(grant, pins, accept=False)
            pair.refuse(code, grant) if code else pair.accept(grant)
        without = self.alice.grant([m for m in self.roster if m["id"] != self.bob.id])
        pair.join(without, accept=False)
        pair.refuse("removed", without)
        pair.state(latest=0, removed=True)
        pair.no("removed", "restart_code")

    def test_repeat_older_and_gap(self):
        self.g = {1: self.alice.grant(self.roster)}
        for epoch in (2, 3, 4, 5):
            self.g[epoch] = self.alice.grant(self.roster, self.g[epoch - 1])
        pair = Pair(self, self.bob)
        pair.join(self.g[3])
        pair.refuse("rollback", self.g[3])
        pair.refuse("rollback", self.g[2])  # older, not held
        pair.refuse("rollback", self.g[1])
        pair.refuse("epoch_gap", self.g[5])
        pair.accept(self.g[4])
        pair.refuse("rollback", self.g[3])  # older, held
        pair.refuse("rollback", self.g[4])
        pair.state(latest=4, forked=False)
        pair.accept(self.g[5])

    def test_second_grant_for_an_epoch_is_a_fork(self):
        for name, target, latest in (("newest epoch", 3, 3), ("older epoch", 2, 3)):
            for how in ({}, {"prev": ZERO}):  # which previous grant it names does not matter
                with self.subTest(fork=name, how=how):
                    pair = self.room(self.bob, 3)
                    other = self.alice.grant(self.roster, self.g[target - 1], **how)
                    before = self.alice.message(self.g[3])
                    pair.refuse("fork", other)
                    pair.state(forked=True, fork={"epoch": target, "issuer": self.alice.id}, latest=latest, hash=self.g[latest].hash)
                    self.halted(pair, before)
                    pair.ok("join", code=self.g[3].code, pins={})  # only a new channel code gets it going again
                    pair.accept(self.g[3])
                    pair.state(forked=False, fork=None)

    def test_second_grant_that_proves_nothing_does_not_halt(self):
        """Only somebody who manages now can halt, and only with a signature that the epoch before allows."""
        pair = self.room(self.bob, 2)
        for code, issuer in (("issuer_not_in_roster", self.eve), ("bot_cannot_issue", self.bot), ("not_allowed", self.bob)):
            pair.refuse(code, issuer.grant(self.roster, self.g[1]))
        pair.refuse("bad_signature", self.eve.grant(self.roster, self.g[1], issuer=self.alice.id))
        for code, issuer, extra in (("issuer_not_in_roster", self.eve, {}), ("bot_cannot_issue", self.bot, {}),
                                    ("not_allowed", self.bob, {}), ("bad_signature", self.eve, {"issuer": self.alice.id})):
            with self.subTest(code=code):
                pair.refuse(code, issuer.grant(self.roster, self.g[2], prev=ZERO, **extra))  # the next one, wrong prev
        pair.state(forked=False, fork=None, latest=2)

    def test_channel_code_settles_the_past(self):
        """Up to the epoch of the code, a second roster is only old news, or a restart after a fork could not last."""
        self.g = {1: self.alice.grant(self.roster)}
        for epoch in (2, 3, 4):
            self.g[epoch] = self.alice.grant(self.roster, self.g[epoch - 1])
        pair = Pair(self, self.bob)
        pair.join(self.g[3])
        for step in ("only the epoch of the code", "with older ones", "and a newer one"):
            if step == "with older ones":
                for epoch in (2, 1):
                    pair.ok("accept_history", delivery=self.g[epoch].to(pair.ref))
            elif step == "and a newer one":
                pair.accept(self.g[4])
            for epoch in (1, 2, 3):
                with self.subTest(held=step, epoch=epoch):
                    pair.refuse("rollback", self.alice.grant(self.roster, self.g.get(epoch - 1)))
                    pair.state(forked=False)
        pair.refuse("fork", self.alice.grant(self.roster, self.g[3]))
        pair.state(fork={"epoch": 4, "issuer": self.alice.id})

    def test_fork_needs_a_manager_then_and_now(self):
        """carol managed in epoch 1 only, bob manages since epoch 2. Neither can halt with another epoch 2, but carol's is told apart."""
        pair = self.room(self.bot)
        changed = [self.carol.entry() if m["id"] == self.carol.id else self.bob.entry(True) if m["id"] == self.bob.id else m
                   for m in self.roster]
        second = self.alice.grant(changed, self.g[1])
        pair.accept(second)
        pair.refuse("not_allowed", self.carol.grant(self.roster, second))
        pair.refuse("other_roster", self.carol.grant(self.roster, self.g[1]))
        pair.refuse("bad_signature", self.eve.grant(self.roster, self.g[1], issuer=self.carol.id))
        pair.refuse("not_allowed", self.bob.grant(self.roster, self.g[1]))
        pair.accept(self.alice.grant([m for m in changed if m["id"] != self.carol.id], second))
        pair.refuse("other_roster", self.carol.grant(self.roster, self.g[1]))
        pair.state(forked=False, latest=3)
        pair.refuse("rollback", second)  # what is here already is only a repeat
        pair.refuse("fork", self.alice.grant(self.roster, self.g[1]))

    def test_two_managers_who_remove_each_other(self):
        """The server gives each half its own roster. Either half learns of the other one, and starts again beyond both."""
        first = self.alice.grant(self.roster)
        without = lambda gone: [m for m in self.roster if m["id"] != gone.id]
        by_alice, by_carol = self.alice.grant(without(self.carol), first), self.carol.grant(without(self.alice), first)
        for mine, other in ((by_alice, by_carol), (by_carol, by_alice)):
            pair = Pair(self, self.bob)
            pair.join(first)
            pair.accept(mine)
            pair.refuse("other_roster", other)
            pair.state(forked=False, latest=2)
        # carol's half went on to epoch 4. alice signs past that, and only then gives out the code.
        theirs = [by_carol, self.carol.grant(without(self.alice), by_carol)]
        theirs.append(self.carol.grant(without(self.alice), theirs[1]))
        ours = [by_alice]
        for _ in range(3):
            ours.append(self.alice.grant(without(self.carol), ours[-1]))
        pair = Pair(self, self.bob)
        pair.ok("join", code=ours[-1].code, pins={}, at_least=4)
        pair.accept(ours[-1])
        for old in theirs:
            pair.refuse("rollback", old)
        pair.state(forked=False, latest=5)

    def test_other_parent_halts(self):
        pair = self.room(self.bob)
        self.g[2] = self.g[1]
        pair.refuse("prev_mismatch", self.carol.grant(self.roster, self.g[1], prev=ZERO))
        pair.state(fork={"epoch": 2, "issuer": self.carol.id})
        self.halted(pair)

    def test_pins_are_checked_on_every_grant(self):
        pair = self.room(self.bob, pins=self.pins)
        new_bot = Actor("bot", "bot", secret=self.eve.secret)
        roster = [new_bot.entry() if m["id"] == self.bot.id else m for m in self.roster]
        grant = self.alice.grant(roster, self.g[1])
        pair.refuse("fingerprint_mismatch", grant)
        pair.state(latest=1, forked=False)
        pair.ok("pin", ref=self.bot.ref, fp=new_bot.fp)
        pair.restart()
        pair.accept(grant)
        other_device = Actor("bot", "bot", device=uid("second computer"), secret=self.eve.secret)
        pair.accept(self.alice.grant(roster + [other_device.entry()], grant))  # another ref, never checked: fine

    def test_removed(self):
        for me in (self.bob, self.bot):
            with self.subTest(me=me.kind):
                pair = self.room(me)
                second = Actor("bot", "bot", device=uid("second computer"), secret=self.eve.secret)
                roster = [m for m in self.roster if m["id"] != me.id] + ([second.entry()] if me is self.bot else [])
                gone = self.alice.grant(roster, self.g[1])
                pair.refuse("removed", gone)
                pair.state(removed=True, forked=False, latest=1)
                self.halted(pair)
                back = self.alice.grant(self.roster, gone)
                pair.refuse("removed", back)
                pair.join(back)  # let in again with a new channel code
                pair.state(removed=False, latest=3)

    def test_own_key_mismatch(self):
        for field in ("enc", "sig"):
            with self.subTest(field=field):
                pair = self.room(self.bob)
                swapped = self.bob.entry(**{field: self.eve.contact[field]})
                roster = [swapped if m["id"] == self.bob.id else m for m in self.roster]
                pair.refuse("own_key_mismatch", self.alice.grant(roster, self.g[1]))
                pair.state(latest=1, forked=False, removed=False)
                pair.accept(self.alice.grant(self.roster, self.g[1]))

    def test_wrap(self):
        pair = self.room(self.bob)
        grant = self.alice.grant(self.roster, self.g[1])
        good = grant.wraps[pair.ref]
        pair.refuse("no_wrap", grant, w=None)
        for name, w in {"changed enc": flip(good, 10), "changed ct": flip(good, 70), "changed tag": flip(good, -1),
                        "from the last epoch": self.g[1].wraps[pair.ref], "of somebody else": grant.wraps[self.carol.ref],
                        "zeros": b64(bytes(113)), "for another ref": wrap({**self.bob.contact, "id": uid("x")}, sha256(grant.raw), grant.key),
                        "other label": b64(SUITE.encrypt(grant.key, public_key(self.bob.contact["enc"]), info=framed(
                            "history-wrap", sha256(grant.raw), pair.ref)))}.items():
            with self.subTest(wrap=name):
                pair.refuse("unwrap_failed", grant, w=w)
        # Anybody can wrap a key of their own for a member. Only key_id tells.
        pair.refuse("key_id_mismatch", grant, w=wrap(self.bob.contact, sha256(grant.raw), bytes(32)))
        # A lock with another spelling of the point, where everything else is right. OpenSSL would take it.
        info = framed("grant-wrap", sha256(grant.raw), pair.ref)
        for _ in range(4):
            pair.refuse("unwrap_failed", grant, w=b64(hpke_seal(self.bob.contact, info, grant.key, hybrid=True)))
        pair.state(latest=1, forked=False)
        pair.ok("accept", delivery=grant.to(pair.ref, w=b64(hpke_seal(self.bob.contact, info, grant.key))))

    def test_order_of_grant_checks(self):
        """Two things wrong at once: the earlier step decides, and later steps leave no trace."""
        pair = self.room(self.bob, 2, pins=self.pins)
        g, roster = self.g[2], self.roster
        swapped = [Actor("bot", "bot", secret=self.eve.secret).entry() if m["id"] == self.bot.id else m for m in roster]
        without_me = [m for m in swapped if m["id"] != self.bob.id]
        other_key = [self.bob.entry(enc=self.eve.contact["enc"]) if m["id"] == self.bob.id else m for m in roster]
        no = pair.refuse
        no("malformed", self.alice.grant(roster[::-1] + roster, g, channel=OTHER))
        no("wrong_channel", self.alice.grant(roster, g, channel=OTHER, epoch=9))
        no("wrong_channel", self.eve.grant(roster, g, channel=OTHER, epoch=2))
        no("epoch_gap", self.eve.grant(roster, g, epoch=4))
        no("issuer_not_in_roster", self.eve.grant(roster, g, prev=ZERO))
        no("bot_cannot_issue", self.eve.grant(roster, g, issuer=self.bot.id, prev=ZERO))
        no("not_allowed", self.eve.grant(roster, g, issuer=self.bob.id, prev=ZERO))
        no("bad_signature", self.eve.grant(without_me, g, issuer=self.alice.id, prev=ZERO))
        no("bad_signature", self.eve.grant(without_me, g, issuer=self.alice.id))
        pair.state(forked=False)
        no("fingerprint_mismatch", self.alice.grant(without_me, g))
        pair.state(removed=False)
        unpinned = Pair(self, self.bob)
        unpinned.join(g)
        unpinned.refuse("own_key_mismatch", self.alice.grant(other_key, g), w=None)
        unpinned.refuse("removed", self.alice.grant(without_me, g), w=None)
        no("prev_mismatch", self.alice.grant(without_me, g, prev=ZERO))
        # Forked now: format still comes first, then forked before everything else.
        no("malformed", self.alice.grant(roster, g, epoch=0))
        no("unsupported_version", self.alice.grant(roster, g, v=2))
        no("forked", self.alice.grant(roster, g, channel=OTHER))
        no("forked", self.alice.grant(without_me, g))
        unpinned.refuse("malformed", self.alice.grant(roster, g, epoch=0))
        unpinned.refuse("removed", self.alice.grant(roster, g, channel=OTHER))

    def test_first_grant_order(self):
        pair = Pair(self, self.bob)
        real = self.alice.grant(self.roster)
        pair.join(real, accept=False)
        pair.refuse("wrong_channel", self.alice.grant(self.roster, channel=OTHER))
        pair.refuse("anchor_mismatch", self.eve.grant(self.roster))
        pair.refuse("no_wrap", real, s=flip(real.s), w=None)

    def test_accept_at_the_same_time(self):
        """Many at once: exactly one wins and the others are judged against the new state."""
        pair = self.room(self.bob)
        second = self.alice.grant(self.roster, self.g[1])
        third, other = [self.alice.grant(self.roster, second) for _ in range(2)]
        for w in pair.workers:
            with self.subTest(lang=w.lang):
                same = ["accept", {"delivery": second.to(pair.ref)}]
                self.assertEqual(sorted(w.together(calls=[same] * 4)), ["ok"] + ["rollback"] * 3)
                got = w.together(calls=[["accept", {"delivery": x.to(pair.ref)}] for x in (third, other)])
                self.assertEqual(sorted(got), ["fork", "ok"])
                info = w.info()
                self.assertEqual((info["latest"], info["forked"]), (3, True))

    # ==== 3.4 issuing ====

    def parsed(self, upload):
        self.assertEqual(set(upload), {"h", "s", "wraps"})
        return json.loads(unb64(upload["h"]))

    def test_issue(self):
        pair = self.manager()
        for w in pair.workers:
            shuffled = self.roster[::-1]
            upload = w.prepare(roster=shuffled)
            header = self.parsed(upload)
            self.assertEqual(canon(header), unb64(upload["h"]))
            self.assertEqual(header, {"v": 1, "channel": CHANNEL, "epoch": 2, "prev": self.g[1].hash, "key_id": header["key_id"],
                                      "roster": sorted(self.roster, key=ref_of), "issuer": self.alice.id})
            self.assertEqual(list(header), list(self.g[1].header))
            self.assertEqual(set(upload["wraps"]), {ref_of(m) for m in self.roster})
            self.assertEqual({len(unb64(x)) for x in upload["wraps"].values()}, {113})
            keys = {a.channel_key({**upload, "w": upload["wraps"][a.ref]}) for a in (self.alice, self.bob, self.carol, self.bot, self.helper)}
            self.assertEqual(len(keys), 1)
            self.assertNotEqual(keys, {self.g[1].key})
            self.assertEqual(len(unb64(header["key_id"])), 32)
            # Not in use before the server confirmed it.
            info = w.info()
            self.assertEqual((info["latest"], info["hash"]), (1, self.g[1].hash))
            w.accept(delivery=w.for_member(upload=upload, ref=self.alice.ref))
            self.assertEqual((w.info()["latest"], w.pending()), (2, None))

    def test_one_grant_per_epoch(self):
        pair = self.manager()
        smaller = [m for m in self.roster if m["id"] != self.bot.id]
        for w in pair.workers:
            with self.subTest(lang=w.lang):
                self.assertIsNone(w.pending())
                first = w.prepare(roster=self.roster)
                for _ in range(2):  # a retry sends the same one, also after a restart
                    self.assertEqual(w.pending(), first)
                    self.assertEqual(w.prepare(roster=self.roster[::-1]), first)
                    for changed in (smaller, [self.carol.entry() if m["id"] == self.carol.id else m for m in self.roster]):
                        self.refused("grant_pending", w.prepare, roster=changed)
                    self.assertEqual(w.pending(), first)
                    w.load(saved=w.save())
                got = w.together(calls=[["prepare", {"roster": smaller}], ["prepare", {"roster": self.roster}]])
                self.assertEqual(sorted(got), ["grant_pending", "ok"])
        # The server took somebody else's grant first: ours is void, and the next one follows theirs.
        theirs = self.carol.grant(self.roster, self.g[1])
        pair.accept(theirs)
        for w in pair.workers:
            self.assertIsNone(w.pending())
            header = self.parsed(w.prepare(roster=smaller))
            self.assertEqual((header["epoch"], header["prev"]), (3, theirs.hash))

    def test_two_different_rosters_at_once(self):
        smaller = [m for m in self.roster if m["id"] != self.bot.id]
        for w in self.manager().workers:
            got = w.together(calls=[["prepare", {"roster": r}] for r in (smaller, self.roster, smaller, self.roster)])
            self.assertEqual(sorted(got), ["grant_pending"] * 2 + ["ok"] * 2)

    def test_no_grant_from_a_stopped_channel(self):
        """What was signed but not uploaded yet must not be sent any more."""
        fired = [m for m in self.roster if m["id"] != self.carol.id]
        for code, grant in (("prev_mismatch", {"prev": ZERO}), ("removed", None)):
            pair = self.room(self.carol, pins=self.pins)
            for w in pair.workers:
                w.prepare(roster=self.roster)
            pair.refuse(code, self.alice.grant(self.roster, self.g[1], **grant) if grant else self.alice.grant(fired, self.g[1]))
            pair.equal(None, "pending")
            pair.restart()
            pair.equal(None, "pending")

    def test_highest_epoch(self):
        """There is no epoch after 2147483647."""
        last = self.alice.grant(self.roster, epoch=2147483647, prev=ZERO)
        pair = Pair(self, self.alice)
        pair.join(last)
        pair.no("too_large", "prepare", roster=self.roster)
        pair.equal(None, "pending")

    def test_calls_take_turns(self):
        """In JS every call can pause for the crypto. What accept() has replaced must not be used after it is done."""
        second = self.alice.grant(self.roster, self.g_of_room()[1])
        accept = ["accept", {"delivery": second.to(self.alice.ref)}]
        seal = ["seal", {"fields": {"type": "text"}, "content": {"text": "x"}}]
        epoch = lambda envelope: json.loads(unb64(envelope["h"]))["epoch"]
        got = self.js.meanwhile(first=seal, at="sign", second=accept)
        self.assertEqual((got["order"], epoch(got["answers"][0])), (["first", "second"], 1))
        got = self.js.meanwhile(first=["make_history", {"epoch": 1, "to": self.bob.ref}], at="sign",
                                second=["accept", {"delivery": self.alice.grant(self.roster, second).to(self.alice.ref)}])
        self.assertEqual(got["order"], ["first", "second"])
        self.g_of_room()
        accept = ["accept", {"delivery": self.alice.grant(self.roster, self.g[1]).to(self.alice.ref)}]
        got = self.js.meanwhile(first=accept, at="deriveBits", second=seal)
        self.assertEqual((got["order"], epoch(got["answers"][1])), (["first", "second"], 2))
        self.g_of_room()
        got = self.js.meanwhile(first=["prepare", {"roster": self.roster}], at="sign", second=["drop_pending", {}])
        self.assertEqual((got["order"], self.js.pending()), (["first", "second"], None))
        # A bot must not act on a message when the channel stops before it has decided.
        self.g_of_room()
        got = self.js.meanwhile(first=["handle", {**self.task(self.g[1], self.carol, [self.alice.id]), "now": SENT_MS}], at="decrypt",
                                second=["together", {"calls": [["accept", {"delivery": self.carol.grant(self.roster, self.g[1], prev=ZERO).to(self.alice.ref)}]]}])
        self.assertEqual((got["order"], got["answers"][1]), (["first", "second"], ["prev_mismatch"]))

    def g_of_room(self):
        self.js = self.manager().workers[0]
        return self.g

    def test_drop_pending(self):
        """3.4: the server refused it for good. Then another roster can be signed, and the first one stays dangerous."""
        smaller = [m for m in self.roster if m["id"] != self.bot.id]
        pair = self.manager()
        for w in pair.workers:
            w.drop_pending()  # nothing there: nothing happens
            first = w.prepare(roster=self.roster)
            self.refused("grant_pending", w.prepare, roster=smaller)
            w.drop_pending()
            self.assertIsNone(w.pending())
            w.load(saved=w.save())
            second = w.prepare(roster=smaller)
            self.assertEqual(self.parsed(second)["epoch"], 2)
            w.accept(delivery=w.for_member(upload=second, ref=self.alice.ref))
            self.refused("fork", w.accept, delivery=w.for_member(upload=first, ref=self.alice.ref))
            self.refused("forked", w.drop_pending)
        pair = Pair(self, self.alice)
        pair.ok("create", channel=CHANNEL, roster=self.roster, pins=self.pins)
        pair.no("no_epoch", "drop_pending")
        for pending in pair.ok("pending"):
            self.assertIsNotNone(pending)
        pair = self.room(self.bob)
        pair.refuse("removed", self.alice.grant([m for m in self.roster if m["id"] != self.bob.id], self.g[1]))
        pair.no("removed", "drop_pending")

    def test_form_of_the_roster_comes_first(self):
        """Before who may sign, and before what is pending."""
        broken = [{**m, "manage": 1} for m in self.roster]
        self.room(self.bob).no("malformed", "prepare", roster=broken)
        pair = self.manager()
        pair.ok("prepare", roster=self.roster)
        short = [[self.bob.entry(**{use: b64(bytes(64))}) if m["id"] == self.bob.id else m for m in self.roster] for use in ("enc", "sig")]
        for roster in (broken, *short, self.roster + self.roster[:1], "x", None, [m for m in self.roster if not m["manage"]]):
            pair.no("malformed", "prepare", roster=roster)
        pair.no("grant_pending", "prepare", roster=self.roster[:-1])
        # Another key for somebody, also a broken one, is another roster.
        pair.no("grant_pending", "prepare", roster=[self.bob.entry(enc=NOT_A_POINT) if m["id"] == self.bob.id else m for m in self.roster])
        pair.refuse("prev_mismatch", self.carol.grant(self.roster, self.g[1], prev=ZERO))
        pair.no("forked", "prepare", roster=broken)  # but not before whether the channel goes on

    def test_who_may_issue(self):
        for me in (self.bob, self.bot):
            pair = self.room(me, pins=self.pins)
            pair.no("not_allowed", "prepare", roster=self.roster)
            pair.equal(None, "pending")
        # Allowed until the current epoch says otherwise.
        pair = self.room(self.carol, pins=self.pins)
        demoted = [self.carol.entry() if m["id"] == self.carol.id else m for m in self.roster]
        pair.accept(self.alice.grant(demoted, self.g[1]))
        pair.no("not_allowed", "prepare", roster=self.roster)

    def test_new_members_have_to_be_verified(self):
        pair = self.manager(pins={})
        new = self.roster + [self.eve.entry()]
        new_key = [self.bob.entry(sig=self.eve.contact["sig"]) if m["id"] == self.bob.id else m for m in self.roster]
        second = Actor("bot", "bot", device=uid("second computer"))
        for name, roster in {"new person": new, "changed key": new_key, "second computer": self.roster + [second.entry()]}.items():
            with self.subTest(change=name):
                pair.no("not_verified", "prepare", roster=roster)
                pair.equal(None, "pending")
        pair.ok("pin", ref=self.eve.ref, fp=self.bob.fp)
        pair.no("not_verified", "prepare", roster=new)
        pair.ok("pin", ref=self.eve.ref, fp=self.eve.fp)
        pair.ok("prepare", roster=new)
        # Members that stay as they are need nothing, also when only `manage` changes.
        pair = self.manager(pins={})
        pair.ok("prepare", roster=[self.bob.entry(True) if m["id"] == self.bob.id else m for m in self.roster])

    def test_changed_key_against_old_pin(self):
        pair = self.manager()
        new_key = [self.bob.entry(sig=self.eve.contact["sig"]) if m["id"] == self.bob.id else m for m in self.roster]
        pair.no("not_verified", "prepare", roster=new_key)

    def test_unchanged_members_still_have_to_fit_the_pins(self):
        pair = self.manager(pins={self.bob.ref: self.bob.fp})
        pair.ok("pin", ref=self.bob.ref, fp=self.eve.fp)
        pair.no("fingerprint_mismatch", "prepare", roster=self.roster)
        pair.ok("pin", ref=self.bob.ref, fp=self.bob.fp)
        for field in ("enc", "sig"):
            swapped = [self.alice.entry(True, **{field: self.eve.contact[field]}) if m["id"] == self.alice.id else m for m in self.roster]
            pair.no("own_key_mismatch", "prepare", roster=swapped)
        pair.equal(None, "pending")
        pair.ok("prepare", roster=self.roster)

    def test_create(self):
        pair = Pair(self, self.alice)
        others = {r: fp for r, fp in self.pins.items() if r != self.alice.ref}
        for missing in others:
            pair.no("not_verified", "create", channel=CHANNEL, roster=self.roster, pins={r: f for r, f in others.items() if r != missing})
            pair.no("not_verified", "create", channel=CHANNEL, roster=self.roster, pins={**others, missing: self.eve.fp})
        pair.no("not_allowed", "create", channel=CHANNEL, roster=[{**m, "manage": m["id"] == self.carol.id} for m in self.roster], pins=self.pins)
        pair.no("not_allowed", "create", channel=CHANNEL, roster=self.roster[1:], pins=self.pins)
        for pins in ("x", [], {"x": ZERO}, {self.bob.ref: "x"}):
            pair.no("malformed", "create", channel=CHANNEL, roster=self.roster, pins=pins)
        for channel in ("", "x", None, CHANNEL.upper()):
            pair.no("malformed", "create", channel=channel, roster=self.roster, pins=self.pins)
        for w in pair.workers:
            upload = w.create(channel=CHANNEL, roster=self.roster[::-1], pins=others)
            self.assertEqual(w.pending(), upload)
            header = self.parsed(upload)
            self.assertEqual((header["epoch"], header["prev"], header["roster"]), (1, None, sorted(self.roster, key=ref_of)))
            self.assertEqual(w.info()["latest"], 0)
            self.refused("no_epoch", w.seal, fields={"type": "text"}, content={"text": "x"})
            self.assertEqual(w.prepare(roster=self.roster), upload)
            self.refused("grant_pending", w.prepare, roster=self.roster[:2])
            w.load(saved=w.save())
            self.assertEqual(w.pending(), upload)
            # Only its own first grant can start the channel.
            with self.assertRaises(Refused) as caught:
                w.accept(delivery=self.carol.grant(self.roster).to(self.alice.ref))
            self.assertIn(str(caught.exception), ("anchor_mismatch", "no_anchor"))
            w.accept(delivery=w.for_member(upload=upload, ref=self.alice.ref))
            self.assertEqual(w.code(), channel_code(CHANNEL, 1, b64(sha256(unb64(upload["h"])))))
            w.load(saved=w.save())
            self.assertEqual((w.info()["latest"], w.pending()), (1, None))

    def test_roster_to_issue_is_checked(self):
        """The module does not sign what it would refuse itself."""
        pair = self.manager()
        bots = [Actor("m%d" % i, "bot", id=uid("m%d" % i), secret=self.eve.secret) for i in range(252)]
        for a in bots:
            pair.ok("pin", ref=a.ref, fp=a.fp)
        bad = {"nobody manages": [{**m, "manage": False} for m in self.roster], "twice": self.roster + [self.bob.entry()],
               "bot manages": [{**m, "manage": True} for m in self.roster], "empty": [],
               "extra field": [{**m, "x": 1} for m in self.roster], "field missing": [{k: v for k, v in m.items() if k != "device"} for m in self.roster]}
        for name, roster in bad.items():
            with self.subTest(roster=name):
                pair.no("malformed", "prepare", roster=roster)
        pair.no("bad_key", "prepare", roster=[self.bob.entry(enc=NOT_A_POINT) if m["id"] == self.bob.id else m for m in self.roster])
        pair.no("too_large", "prepare", roster=self.roster + [a.entry() for a in bots])
        pair.equal(None, "pending")

    # ==== 3.5 history ====

    def late(self, me, epochs=3, **options):
        """`me` joined at the newest epoch only."""
        self.g = {1: self.alice.grant(self.roster)}
        for epoch in range(2, epochs + 1):
            self.g[epoch] = self.alice.grant(self.roster, self.g[epoch - 1])
        pair = Pair(self, me)
        pair.join(self.g[epochs], **options)
        return pair

    def test_history_goes_back_one_epoch_at_a_time(self):
        pair = self.late(self.bob)
        old = self.alice.message(self.g[1])
        pair.no("unknown_epoch", "open", **old)
        pair.no("epoch_gap", "accept_history", delivery=self.g[1].to(pair.ref), history=self.alice.history(self.g[1], self.bob.contact))
        pair.ok("accept_history", delivery=self.g[2].to(pair.ref, w=None), history=self.alice.history(self.g[2], self.bob.contact))
        pair.ok("accept_history", delivery=self.g[1].to(pair.ref))  # with the wrap that was made for bob at the time
        pair.state(latest=3, oldest=1)
        for message in (old, self.alice.message(self.g[2]), self.alice.message(self.g[3])):
            pair.reads(message)
        for epoch in (1, 2, 3):
            pair.no("epoch_gap", "accept_history", delivery=self.g[epoch].to(pair.ref))
        pair.restart()
        pair.reads(old)

    def test_history_with_a_false_past(self):
        """A manager who lies: a real newest grant whose prev names a grant that cannot be the epoch before."""
        for name, code, fake in (
            ("another channel", "wrong_channel", {"channel": OTHER, "epoch": 2, "prev": ZERO}),
            ("another channel and epoch", "wrong_channel", {"channel": OTHER, "epoch": 9, "prev": ZERO}),
            ("epoch 9", "epoch_gap", {"epoch": 9, "prev": ZERO}), ("epoch 1", "epoch_gap", {"epoch": 1, "prev": None}),
            ("the same epoch", "epoch_gap", {"epoch": 3, "prev": ZERO}), ("the epoch after", "epoch_gap", {"epoch": 4, "prev": ZERO})):
            with self.subTest(prev=name):
                past = self.carol.grant(self.roster, **fake)
                now = self.carol.grant(self.roster, epoch=3, prev=past.hash)
                pair = Pair(self, self.bob)
                pair.join(now)
                pair.no(code, "accept_history", delivery=past.to(pair.ref))
                pair.no(code, "accept_history", delivery=past.to(pair.ref), history=self.carol.history(past, self.bob.contact))
                pair.state(latest=3, oldest=3, hash=now.hash, forked=False)
                pair.reads(self.alice.message(now))
                pair.no("unknown_epoch", "open", **self.alice.message(now, epoch=fake["epoch"])) if fake["epoch"] != 3 else None
                pair.restart()
                pair.reads(self.alice.message(now))
                for w in pair.workers:  # and it still writes with the right key
                    envelope = w.seal(fields={"type": "text"}, content={"text": "x"})
                    AESGCM(now.key).decrypt(unb64(envelope["n"]), unb64(envelope["ct"]), framed("message-aad", unb64(envelope["h"])))

    def test_history_refusals(self):
        pair, bob = self.late(self.bob), self.bob
        two = self.g[2]
        good = self.alice.history(two, bob.contact)

        def no(code, history, delivery=None):
            pair.no(code, "accept_history", delivery=delivery or two.to(pair.ref, w=None), history=history)

        no("no_wrap", None)
        no("wrong_history", {**good, "grant": self.g[3].hash})
        no("wrong_history", self.alice.history(two, self.carol.contact))
        no("wrong_history", self.alice.history(self.g[1], bob.contact))
        no("issuer_not_in_roster", self.eve.history(two, bob.contact))
        no("bot_cannot_issue", self.bot.history(two, bob.contact))
        no("not_allowed", bob.history(two, bob.contact))
        no("bad_signature", self.eve.history(two, bob.contact, issuer=self.alice.id))
        no("bad_signature", {**good, "issuer": self.carol.id})
        no("bad_signature", {**good, "s": flip(good["s"])})
        no("bad_signature", {**good, "w": flip(good["w"])})
        no("bad_signature", {**good, "s": self.alice.sign("grant-sig", unb64(two.hash), good["to"], good["issuer"], unb64(good["w"]))})
        no("unwrap_failed", self.alice.history(two, bob.contact, w=flip(good["w"])))
        no("unwrap_failed", self.alice.history(two, bob.contact, w=two.wraps[bob.ref]))
        no("key_id_mismatch", self.alice.history(two, bob.contact, key=bytes(32)))
        pair.no("unwrap_failed", "accept_history", delivery=two.to(pair.ref, w=self.g[1].wraps[bob.ref]))
        pair.no("key_id_mismatch", "accept_history", delivery=two.to(pair.ref, w=wrap(bob.contact, sha256(two.raw), bytes(32))))
        # A right history blob and a different grant of that epoch.
        other = self.alice.grant(self.roster, self.g[1])
        no("prev_mismatch", self.alice.history(other, bob.contact), other.to(pair.ref, w=None))
        no("prev_mismatch", good, other.to(pair.ref))
        # Order: format, channel, epoch, hash, then the history object.
        bad = {**good, "to": self.carol.ref}
        no("prev_mismatch", bad, other.to(pair.ref))
        no("epoch_gap", bad, self.g[1].to(pair.ref))
        no("wrong_channel", bad, self.alice.grant(self.roster, channel=OTHER).to(pair.ref))
        no("malformed", bad, self.alice.grant(self.roster, channel=OTHER, epoch=0).to(pair.ref))
        for field, short in (("w", 112), ("s", 63)):
            no("malformed", {**good, field: b64(bytes(short))}, self.alice.grant(self.roster, channel=OTHER).to(pair.ref))
        no("malformed", good, two.to(pair.ref, w="AA"))  # not needed here, and still part of the format
        no("wrong_history", self.eve.history(two, self.carol.contact))
        no("issuer_not_in_roster", self.eve.history(two, bob.contact, key=bytes(32)))
        malformed = {"list": [], "text": "x", "number": 1, "extra": {**good, "extra": 1}, "short w": {**good, "w": b64(bytes(112))},
                     "short s": {**good, "s": b64(bytes(63))}, "short grant": {**good, "grant": b64(bytes(31))}}
        for field in good:
            malformed["without " + field] = {k: v for k, v in good.items() if k != field}
        for field in ("grant", "w", "s"):
            malformed.update({field + " " + n: {**good, field: x} for n, x in bad_base64(good[field]).items()})
        malformed.update({"issuer %r" % (x,): {**good, "issuer": x} for x in NOT_IDS})
        malformed.update({"to %r" % (x,): {**good, "to": x} for x in (None, 1, "", "x", bob.ref.upper(), bob.ref + "/", bob.ref + "\n", [], [bob.ref])})
        for name, history in malformed.items():
            with self.subTest(history=name):
                no("malformed", history)
        no("malformed", good, {"h": two.h, "s": two.s})
        pair.state(latest=3, oldest=3)
        pair.ok("accept_history", delivery=two.to(pair.ref, w=None), history=dict(reversed(list(good.items()))))

    def test_history_issuer_counts_by_the_current_roster(self):
        self.g = {1: self.alice.grant(self.roster)}
        demoted = [self.carol.entry() if m["id"] == self.carol.id else m for m in self.roster]
        self.g[2] = self.alice.grant(demoted, self.g[1])
        pair = Pair(self, self.bob)
        pair.join(self.g[2])
        pair.no("not_allowed", "accept_history", delivery=self.g[1].to(pair.ref), history=self.carol.history(self.g[1], self.bob.contact))
        pair.ok("accept_history", delivery=self.g[1].to(pair.ref), history=self.alice.history(self.g[1], self.bob.contact))
        # carol still managed in the oldest epoch this device has.
        self.g[2] = self.alice.grant(self.roster, self.g[1])
        pair.join(self.g[2])
        pair.accept(self.alice.grant(demoted, self.g[2]))
        pair.no("not_allowed", "accept_history", delivery=self.g[1].to(pair.ref), history=self.carol.history(self.g[1], self.bob.contact))

    def test_history_before_any_epoch(self):
        pair = Pair(self, self.bob)
        grant = self.alice.grant(self.roster)
        pair.join(grant, accept=False)
        pair.same("accept_history", codes={"no_epoch", "epoch_gap", "no_anchor"}, delivery=grant.to(pair.ref))
        pair.state(latest=0)

    def test_who_gets_history(self):
        pair = self.manager()
        for w in pair.workers:
            made = w.make_history(epoch=1, to=self.bob.ref)
            self.assertEqual({k: made[k] for k in ("v", "grant", "to", "issuer")},
                             {"v": 1, "grant": self.g[1].hash, "to": self.bob.ref, "issuer": self.alice.id})
            self.assertEqual(self.bob.unseal(unb64(made["w"]), framed("history-wrap", unb64(self.g[1].hash), self.bob.ref)), self.g[1].key)
        pair.no("not_in_roster", "make_history", epoch=1, to=self.eve.ref)
        pair.no("not_in_roster", "make_history", epoch=1, to=self.bot.id)  # without the device it is nobody
        pair.no("not_allowed", "make_history", epoch=1, to=self.bot.ref)
        pair.no("unknown_epoch", "make_history", epoch=2, to=self.bob.ref)
        without = [m for m in self.roster if m["id"] != self.bob.id]
        pair.accept(self.alice.grant(without, self.g[1]))
        pair.no("not_in_roster", "make_history", epoch=1, to=self.bob.ref)
        self.room(self.bob).no("not_allowed", "make_history", epoch=1, to=self.alice.ref)
        demoted = self.room(self.carol)
        demoted.accept(self.alice.grant([self.carol.entry() if m["id"] == self.carol.id else m for m in self.roster], self.g[1]))
        demoted.no("not_allowed", "make_history", epoch=1, to=self.alice.ref)

    def test_no_history_when_forked_or_removed(self):
        for code in ("forked", "removed"):
            pair = self.late(self.carol)
            if code == "forked":
                pair.refuse("prev_mismatch", self.alice.grant(self.roster, self.g[3], prev=ZERO))
            else:
                pair.refuse("removed", self.alice.grant([m for m in self.roster if m["id"] != self.carol.id], self.g[3]))
            pair.no(code, "make_history", epoch=3, to=self.bob.ref)
            pair.no(code, "accept_history", delivery=self.g[2].to(pair.ref))
            pair.state(oldest=3)


class Messages(Receiver):
    # ==== 4.1–4.3 message format ====

    def test_message_header_bytes(self):
        pair = self.room(self.bob)
        cases = dict(other_spellings())
        cases.update({"epoch 1.0": swap('"epoch":1', '"epoch":1.0'), "epoch 1e0": swap('"epoch":1', '"epoch":1e0'),
                      "epoch twice": swap('"epoch":1', '"epoch":2,"epoch":1'), "epoch NaN": swap('"epoch":1', '"epoch":NaN'),
                      "epoch 5000 digits": swap('"epoch":1', '"epoch":' + "9" * 5000),
                      "type escaped": swap('"text"', '"\\u0074ext"'), "id surrogate": swap('"id":"', '"id":"\\ud800')})
        for name, change in cases.items():
            with self.subTest(header=name):
                pair.no("malformed", "open", **self.alice.message(self.g[1], header_raw=change))
        pair.reads(self.alice.message(self.g[1]))

    def test_message_fields(self):
        pair = self.room(self.bob)
        bad = {}
        for field in ("channel", "id", "sender"):
            bad.update({"%s %r" % (field, x): {field: x} for x in NOT_IDS})
        for field in ("device", "reply_to"):
            bad.update({"%s %r" % (field, x): {field: x} for x in NOT_IDS if x is not None})
        bad.update({"sent_at %r" % (x,): {"sent_at": x} for x in NOT_TIMES})
        bad.update({"epoch %r" % (x,): {"epoch": x} for x in NOT_EPOCHS})
        bad.update({"grant " + n: {"grant": x} for n, x in bad_base64(self.g[1].hash).items()})
        bad.update({"grant short": {"grant": b64(bytes(31))}, "grant long": {"grant": b64(bytes(33))}})
        bad.update({"type %r" % (x,): {"type": x} for x in (
            "", "Text", "text ", "text\n", "task-request", "a.b", "é", "ａ", None, 1, True, [], {}, ["text"])})
        bad.update({"mentions %r" % (x,): {"mentions": x} for x in (None, "x", {}, 1, [None], [1], [[]], ["x"], [uid("a").upper()])})
        bad["mentions twice"] = {"mentions": [self.bot.id, self.helper.id, self.bot.id]}
        for kind in ("text", "task_result"):
            bad[kind + " with due_at"] = {"type": kind, "due_at": SENT}
            bad[kind + " with reassigns"] = {"type": kind, "reassigns": uid("task")}
        for name, change in bad.items():
            with self.subTest(header=name):
                pair.no("malformed", "open", **self.alice.message(self.g[1], **change))
        for field in ("due_at", "reassigns"):
            for x in NOT_TIMES if field == "due_at" else NOT_IDS:
                if x is not None:
                    with self.subTest(field=field, value=x):
                        pair.no("malformed", "open", **self.task(self.g[1], **{field: x}))
        for field in json.loads(unb64(self.alice.message(self.g[1])["envelope"]["h"])):
            with self.subTest(without=field):
                pair.no("malformed", "open", **self.alice.message(self.g[1], header_raw=lambda d: canon(
                    {k: v for k, v in json.loads(d).items() if k != field})))
        for time in ("2000-01-01T00:00:00.000Z", "2028-02-29T23:59:59.999Z", "2099-12-31T23:59:59.999Z"):
            pair.reads(self.alice.message(self.g[1], sent_at=time))
        for ok in ({"type": "task_result", "reply_to": uid("task")}, {"mentions": [self.helper.id, self.bot.id]}):
            content = {"text": "hello", "task": None, "files": []}
            pair.reads(self.alice.message(self.g[1], content, **ok))
        for ok in ({"due_at": SENT}, {"reassigns": uid("task")}, {"due_at": SENT, "reassigns": uid("task")}):
            pair.reads(self.task(self.g[1], **ok), "")

    def test_id_from_another_program(self):
        """Any lower-case UUID is an id when it comes in; only our own are always version 4."""
        pair = self.room(self.bob)
        for id in ("00000000-0000-0000-0000-000000000000", "ffffffff-ffff-ffff-ffff-ffffffffffff", "01890000-0000-7000-8000-000000000000"):
            pair.reads(self.alice.message(self.g[1], id=id, reply_to=id))

    def test_unknown_type(self):
        pair = self.room(self.bob)
        for kind in ("reaction", "poll_2", "x", "_", "9", "text_", "constructor", "__proto__", "tostring"):
            with self.subTest(type=kind):
                pair.no("unsupported_type", "open", **self.alice.message(self.g[1], type=kind))
        # Step 1 is over before anything is compared, and has an order of its own:
        # version, form of the fields, type, sizes of mentions and ct.
        pair.no("unsupported_type", "open", **self.eve.message(self.g[1], type="poll", channel=OTHER, epoch=7))
        many = [uid("many %d" % i) for i in range(101)]
        big = {"envelope": {"ct": b64(bytes(262161))}}
        pair.no("unsupported_version", "open", **self.alice.message(self.g[1], type="poll", id="x", v=2))
        pair.no("malformed", "open", **self.alice.message(self.g[1], type="poll", id="x", mentions=many))
        pair.no("malformed", "open", **self.alice.message(self.g[1], id="x", mentions=many, **big))
        pair.no("unsupported_type", "open", **self.alice.message(self.g[1], type="poll", mentions=many))
        pair.no("unsupported_type", "open", **self.alice.message(self.g[1], type="poll", **big))
        pair.no("too_large", "open", **self.alice.message(self.g[1], mentions=many, channel=OTHER))
        pair.no("too_large", "open", **self.alice.message(self.g[1], channel=OTHER, **big))

    def test_order_of_header_fields_comes_before_values(self):
        pair = self.room(self.bob)
        spaced = lambda data: data.replace(b":", b": ", 1)
        for code, change in (("unsupported_type", {"type": "poll"}), ("too_large", {"epoch": 2147483648}),
                             ("too_large", {"mentions": [uid("many %d" % i) for i in range(101)]})):
            for raw, expected in ((None, code), (backwards, "malformed"), (spaced, code), (lambda d: d[:-1] + b',"x":1}', "malformed")):
                with self.subTest(change=list(change), code=expected):
                    pair.no(expected, "open", **self.alice.message(self.g[1], header_raw=raw, **change))
        pair.reads(self.alice.message(self.g[1]))

    def test_envelope_format(self):
        pair = self.room(self.bob)
        message = self.alice.message(self.g[1])
        good = message["envelope"]
        bad = {"null": None, "list": [], "text": "x", "number": 1, "extra": {**good, "extra": 1}}
        for field in good:
            bad["without " + field] = {k: v for k, v in good.items() if k != field}
            bad.update({"%s %s" % (field, n): {**good, field: x} for n, x in bad_base64(good[field]).items()})
        for field, size in (("n", 11), ("n", 13), ("n", 0), ("s", 63), ("s", 65), ("s", 0)):
            bad["%s %d bytes" % (field, size)] = {**good, field: b64(bytes(size))}
        for name, envelope in bad.items():
            with self.subTest(envelope=name):
                pair.no("malformed", "open", row=message["row"], envelope=envelope)
        for size in (0, 15):
            pair.same("open", codes={"malformed", "decrypt_failed", "bad_signature"}, row=message["row"], envelope={**good, "ct": b64(bytes(size))})
        pair.ok("open", row=message["row"], envelope=dict(reversed(list(good.items()))))

    def test_message_sizes(self):
        pair = self.room(self.bob)
        message = self.alice.message(self.g[1])
        for size, code in ((8192, "malformed"), (8193, "too_large"), (8194, "too_large"), (8195, "too_large")):
            with self.subTest(h=size):
                pair.no(code, "open", row=message["row"], envelope={**message["envelope"], "h": b64(b" " * size)})
        for field, size in (("h", 12000), ("ct", 400000)):
            for text, code in too_long(size):
                with self.subTest(field=field, text=text[:1] + text[-1:]):
                    pair.no(code, "open", row=message["row"], envelope={**message["envelope"], field: text})
        for size, code in ((262160, "bad_signature"), (262161, "too_large"), (262162, "too_large"), (262163, "too_large")):
            with self.subTest(ct=size):
                pair.no(code, "open", row=message["row"], envelope={**message["envelope"], "ct": b64(bytes(size))})
        pair.no("too_large", "open", **self.alice.message(self.g[1], epoch=2147483648))
        pair.no("unknown_epoch", "open", **self.alice.message(self.g[1], epoch=2147483647))
        bots = [uid("many %d" % i) for i in range(101)]
        pair.reads(self.alice.message(self.g[1], mentions=bots[:100]))
        pair.no("too_large", "open", **self.alice.message(self.g[1], mentions=bots))
        biggest = {"text": "", "task": None, "files": []}
        room = 262143 - len(canon(biggest))
        pair.no("too_large", "open", **self.alice.message(self.g[1], {**biggest, "text": "x" * room}))  # the text, not the envelope
        pair.reads(self.alice.message(self.g[1], b" " * room + canon(biggest)), "")

    def test_text_is_counted_in_code_points(self):
        pair = self.room(self.bob)
        task = lambda goal, done: self.task(self.g[1], content={"text": "", "task": {"goal": goal, "done_when": done}, "files": []})
        for char in ("x", "字", "🎉"):
            with self.subTest(char=char):
                make = lambda n: self.alice.message(self.g[1], {"text": char * n, "task": None, "files": []})
                pair.reads(make(32000), char * 32000)
                pair.no("too_large", "open", **make(32001))
                pair.ok("open", **task(char * 500, char * 1000))
                pair.no("too_large", "open", **task(char * 501, ""))
                pair.no("too_large", "open", **task("", char * 1001))
                for w in pair.workers:
                    envelope = w.seal(fields={"type": "text", "id": uid("message"), "sent_at": SENT}, content={"text": char * 32000})
                    row = self.bob.message(self.g[1])["row"]
                    pair.reads({"row": row, "envelope": envelope}, char * 32000)
                pair.no("too_large", "seal", fields={"type": "text"}, content={"text": char * 32001})
        for goal, done in (("🎉" * 501, ""), ("", "🎉" * 1001)):
            pair.no("too_large", "seal", fields={"type": "task_request"}, content={"text": "", "task": {"goal": goal, "done_when": done}})

    def test_content_format(self):
        """The signature and the encryption are right; only what is inside is wrong."""
        pair = self.room(self.bob)
        good = {"text": "x", "task": None, "files": []}
        task = {"goal": "", "done_when": ""}
        bad = {"extra": {**good, "extra": 1}, "task on text": {**good, "task": task}}
        bad.update({"without " + k: {f: v for f, v in good.items() if f != k} for k in good})
        bad.update({"%s has another name" % k: {("x" if f == k else f): v for f, v in good.items()} for k in good})
        bad.update({"text %r" % (x,): {**good, "text": x} for x in (None, 1, True, [], {})})
        raw = {"empty": b"", "null": b"null", "list": b"[]", "text": b'"x"', "number": b"1", "cut": canon(good)[:-1],
               "byte order mark": b"\xef\xbb\xbf" + canon(good), "not UTF-8": canon(good).replace(b"x", b"\xff"),
               "encoded surrogate": canon(good).replace(b'"x"', b'"\xed\xa0\x80"'),
               "lone surrogate": b'{"text":"\\ud800","task":null,"files":[]}', "low first": b'{"text":"\\udc00\\ud800","task":null,"files":[]}',
               "surrogate name": b'{"text":"x","task":null,"files":[],"\\ud800":1}',
               "NaN": b'{"text":NaN,"task":null,"files":[]}', "Infinity": b'{"text":"x","task":-Infinity,"files":[]}',
               "line break": b'{"text":"\n","task":null,"files":[]}', "trailing comma": b'{"text":"x","task":null,"files":[],}',
               "text after": canon(good) + b"x", "single quotes": b"{'text':'x','task':null,'files':[]}",
               "non-breaking space around": "\u00a0".encode() + canon(good), "form feed around": b"\f" + canon(good),
               "duplicate, last one wrong": b'{"text":"x","text":1,"task":null,"files":[]}'}
        for name, content in {**bad, **raw}.items():
            with self.subTest(content=name):
                pair.no("malformed", "open", **self.alice.message(self.g[1], content))
        bad_tasks = {"null": None, "list": [], "text": "x", "extra": {**task, "extra": 1}, "no goal": {"done_when": ""},
                     "no done_when": {"goal": ""}, "goal null": {**task, "goal": None}, "done_when 1": {**task, "done_when": 1}}
        for name, x in bad_tasks.items():
            with self.subTest(task=name):
                pair.no("malformed", "open", **self.task(self.g[1], content={**good, "task": x}))
        pair.no("malformed", "open", **self.task(self.g[1], content=b'{"text":"","task":{"goal":"\\ud800","done_when":""},"files":[]}'))
        pair.no("malformed", "open", **self.alice.message(self.g[1], {**good, "task": task}, type="task_result"))
        for name, content, text in (
            ("duplicate, last one counts", b'{"text":"a","text":"b","task":null,"files":[]}', "b"),
            ("white space", b' {\n"files" : [ ] ,\t"task":null,"text":"b"}\r\n', "b"),
            ("escapes", b'{"text":"\\u0062\\ud83c\\udf89\\/\\u0000","task":null,"files":[]}', "b🎉/\0")):
            with self.subTest(content=name):
                pair.reads(self.alice.message(self.g[1], content), text)

    def test_share_record(self):
        """What a person sent to an ordinary channel: only a person's, and it wakes no bot."""
        pair = self.room(self.bob)
        share = {"channel": uid("general"), "name": "general", "messages": [uid("m1"), uid("m2")], "key": uid("key")}
        record = {"text": "@google 請看", "task": None, "files": [], "share": share}
        for ok in (share, {**share, "name": ""}, {**share, "name": "😀" * 100}, {**share, "messages": [uid("m%d" % i) for i in range(20)]}):
            for content in pair.ok("open", **self.alice.message(self.g[1], {**record, "share": ok})):
                self.assertEqual(content["content"], {**record, "share": ok})
            for sealed in pair.ok("seal", fields={"type": "text"}, content={"text": record["text"], "share": ok}):
                self.assertEqual(json.loads(self.content(sealed)), {**record, "share": ok})
        self.assertNotIn("share", pair.ok("open", **self.alice.message(self.g[1]))[0]["content"])
        bad = {"null": None, "list": [], "extra": {**share, "extra": 1}, "none shared": {**share, "messages": []},
               "one twice": {**share, "messages": [uid("m1"), uid("m1")]}, "messages null": {**share, "messages": None},
               "name null": {**share, "name": None}, **{"without " + k: {f: v for f, v in share.items() if f != k} for k in share},
               **{"%s %r" % (k, x): {**share, k: x} for k in ("channel", "key") for x in NOT_IDS},
               **{"message %r" % (x,): {**share, "messages": [uid("m1"), x]} for x in NOT_IDS}}
        for name, x in bad.items():
            with self.subTest(share=name):
                pair.no("malformed", "open", **self.alice.message(self.g[1], {**record, "share": x}))
                pair.no("malformed", "seal", fields={"type": "text"}, content={"text": "", "share": x})
        for name, x in {"21": {**share, "messages": [uid("m%d" % i) for i in range(21)]}, "name 101": {**share, "name": "x" * 101}}.items():
            with self.subTest(too_large=name):
                pair.no("too_large", "open", **self.alice.message(self.g[1], {**record, "share": x}))
                pair.no("too_large", "seal", fields={"type": "text"}, content={"text": "", "share": x})
        pair.no("malformed", "open", **self.bot.message(self.g[1], record))
        pair.no("malformed", "open", **self.alice.message(self.g[1], record, mentions=[self.bot.id]))
        pair.no("malformed", "open", **self.alice.message(self.g[1], record, type="task_result"))
        pair.no("malformed", "open", **self.task(self.g[1], content={**record, "task": {"goal": "", "done_when": ""}}))
        pair.no("malformed", "seal", fields={"type": "text", "mentions": [self.bot.id]}, content={"text": "", "share": share})
        robot = self.room(self.bot)
        robot.no("malformed", "seal", fields={"type": "text"}, content={"text": "", "share": share})

    def test_files_are_reserved(self):
        pair = self.room(self.bob)
        for files in ([{}], [1], [None], [{"id": uid("f"), "key": "x"}], [[]]):
            with self.subTest(files=files):
                pair.no("unsupported_files", "open", **self.alice.message(self.g[1], {"text": "x", "task": None, "files": files}))
                pair.no("unsupported_files", "seal", fields={"type": "text"}, content={"text": "x", "files": files})
        for files in (None, {}, "", "x", 0, 1, False):  # not an empty list either
            with self.subTest(files=files):
                pair.no("unsupported_files", "open", **self.alice.message(self.g[1], {"text": "x", "task": None, "files": files}))
        # First the fields, then files, then the rest.
        wrong = {"text": 1, "task": 1, "files": [1]}
        pair.no("unsupported_files", "open", **self.alice.message(self.g[1], wrong))
        pair.no("unsupported_files", "open", **self.alice.message(self.g[1], {"text": "x" * 32001, "task": None, "files": [1]}))
        pair.no("malformed", "open", **self.alice.message(self.g[1], {**wrong, "extra": 1}))
        pair.no("malformed", "open", **self.alice.message(self.g[1], {"text": "x", "files": [1]}))

    def test_nesting(self):
        """1.3: 16 levels with the outermost object, counted before anything is parsed, brackets in texts left out."""
        pair = self.room(self.bob)
        head, tail = b'{"text":%s,"task":null,"files":', b"}"
        content = lambda depth, text=b'"x"', opening=b"[", closing=b"]": (
            head % text + opening * (depth - 1) + (b"1" if opening != b"[" else b"") + closing * (depth - 1) + tail)
        for name, code, data in (
            ("16", "unsupported_files", content(16)), ("17", "malformed", content(17)), ("60001", "malformed", content(60001)),
            ("16 objects", "unsupported_files", content(16, b'"x"', b'{"a":', b"}")), ("17 objects", "malformed", content(17, b'"x"', b'{"a":', b"}")),
            ("wide", "unsupported_files", head % b'"x"' + b"[" + b",".join([b"[]"] * 100) + b"]" + tail)):
            with self.subTest(depth=name):
                pair.no(code, "open", **self.alice.message(self.g[1], data))
        for text in ("[" * 50 + "{" * 50, '"' + "[" * 50, "\\" + "[" * 50, '\\"' + "[" * 50, '\\\\"[' * 50):
            with self.subTest(text=text[:4]):
                pair.reads(self.alice.message(self.g[1], {"text": text, "task": None, "files": []}), text)
                # A bracket after the text counts again.
                pair.no("unsupported_files", "open", **self.alice.message(self.g[1], content(16, json.dumps(text).encode())))
                pair.no("malformed", "open", **self.alice.message(self.g[1], content(17, json.dumps(text).encode())))
        # Also for a version that is not known yet, everywhere.
        code, _ = self.bob.recovery()
        for depth, expected in ((16, "unsupported_version"), (17, "malformed")):
            raw = lambda data: b'{"v":2,"x":' + b"[" * (depth - 1) + b"]" * (depth - 1) + b"}"
            with self.subTest(newer=depth):
                pair.refuse(expected, self.alice.grant(self.roster, self.g[1], raw=raw))
                pair.no(expected, "open", **self.alice.message(self.g[1], header_raw=raw))
                pair.no(expected, "open_state", blob=self.bob.state_blob(self.STATE, raw=raw))
                pair.no(expected, "restore", id=self.bob.id, code=code, backup=self.bob.recovery(raw=raw)[1])

    def test_hostile_text_takes_no_time(self):
        """A string without an end, full of quotes. A member can send it, so counting brackets must not get slow."""
        pair = self.room(self.bob)
        text = b'"' + b'\\"' * 131071
        for name, content in {"no end": text, "ends in a backslash": text[:-1], "many strings": b'""' * 131071}.items():
            message = self.alice.message(self.g[1], content[:262143])
            for w in pair.workers:
                with self.subTest(lang=w.lang, text=name):
                    began = time.monotonic()
                    self.refused("malformed", w.open, **message)
                    self.assertLess(time.monotonic() - began, 3)

    def test_padding(self):
        pair = self.room(self.bob)
        good = canon({"text": "hello", "task": None, "files": []})
        size = lambda n: good + b" " * (n - len(good))
        for length, bucket in ((len(good), 256), (255, 256), (256, 512), (511, 512), (512, 1024), (1023, 1024), (131071, 131072),
                               (131072, 262144), (262143, 262144)):
            with self.subTest(length=length):
                block = pad(size(length))
                self.assertEqual(len(block), bucket)
                message = self.alice.message(self.g[1], padded=block)
                self.assertEqual(len(unb64(message["envelope"]["ct"])), bucket + 16)
                pair.reads(message)
        bad = {"no padding": good, "256 without padding": size(256), "one short": pad(good)[:-1], "one more": pad(good) + b"\0",
               "a bucket too large": pad(good, 512), "largest bucket": pad(good, 262144), "255 in 512": pad(size(255), 512),
               "too small a bucket": pad(good, 128), "not a bucket": pad(size(300), 768), "no 0x80": good + bytes(256 - len(good)),
               "0x81": good + b"\x81" + bytes(255 - len(good)), "0x01": good + b"\x01" + bytes(255 - len(good)),
               "filler not zero": pad(good)[:-1] + b"\x01", "filler not zero in the middle": pad(good)[:200] + b"\x07" + pad(good)[201:],
               "spaces": size(255) + b" ", "0x80 twice": good + b"\x80\x80" + bytes(254 - len(good)),
               "only zeros": bytes(256), "nothing": b"", "only 0x80": pad(b""), "only 0x80, 512": pad(b"", 512)}
        for name, block in bad.items():
            with self.subTest(padding=name):
                pair.no("malformed", "open", **self.alice.message(self.g[1], padded=block))

    def test_sent_length_only_tells_the_bucket(self):
        pair = self.room(self.bob)
        for w in pair.workers:
            overhead = len(self.content(w.seal(fields={"type": "text"}, content={"text": ""})))
            for length, bucket in ((0, 256), (1, 256), (255 - overhead, 256), (256 - overhead, 512), (511 - overhead, 512),
                                   (512 - overhead, 1024), (30000, 32768)):
                with self.subTest(lang=w.lang, length=length):
                    envelope = w.seal(fields={"type": "text"}, content={"text": "x" * length})
                    self.assertEqual(len(unb64(envelope["ct"])), bucket + 16)
                    self.assertEqual(json.loads(self.content(envelope)), {"text": "x" * length, "task": None, "files": []})

    def content(self, envelope, grant=None):
        block = AESGCM((grant or self.g[1]).key).decrypt(
            unb64(envelope["n"]), unb64(envelope["ct"]), framed("message-aad", unb64(envelope["h"])))
        content = block.rstrip(b"\0")
        self.assertEqual(content[-1:], b"\x80")
        self.assertEqual(pad(content[:-1]), block)
        return content[:-1]

    # ==== 4.5 opening and handling ====

    def test_open_refusals(self):
        pair, m = self.room(self.bob), self.alice.message
        one = self.g[1]
        other_key = Actor("alice", secret=self.eve.secret)
        cases = {
            "wrong_channel": [m(one, channel=OTHER)], "unknown_epoch": [m(one, epoch=2)],
            "grant_mismatch": [m(one, grant=ZERO), self.carol.message(one, grant=ZERO)],
            "sender_not_in_roster": [self.eve.message(one), m(one, device=uid("d")), self.bot.message(one, device=uid("d")),
                                     self.bot.message(one, device=None)],
            "bad_signature": [other_key.message(one), self.carol.message(one, sender=self.bob.id)],
            "decrypt_failed": [m(one, key=bytes(32)), m(one, aad=b"other header")]}
        for code, messages in cases.items():
            for i, message in enumerate(messages):
                with self.subTest(code=code, case=i):
                    pair.no(code, "open", **message)
        good = m(one)
        for field in ("n", "ct", "s"):
            pair.no("bad_signature", "open", row=good["row"], envelope={**good["envelope"], field: flip(good["envelope"][field])})
        for name, s in {"zeros": bytes(64), "ones": b"\xff" * 64, "r zero": bytes(32) + unb64(good["envelope"]["s"])[32:],
                        "s zero": unb64(good["envelope"]["s"])[:32] + bytes(32)}.items():
            with self.subTest(signature=name):
                pair.no("bad_signature", "open", row=good["row"], envelope={**good["envelope"], "s": b64(s)})
        relabelled = {**good["envelope"], "s": self.alice.sign("grant-sig", *[unb64(good["envelope"][k]) for k in ("h", "n", "ct")])}
        pair.no("bad_signature", "open", row=good["row"], envelope=relabelled)
        pair.state(forked=False)
        pair.reads(good)

    def test_row_has_to_match(self):
        pair = self.room(self.bob)
        message = self.task(self.g[1], reply_to=uid("question"), due_at=SENT, reassigns=uid("task"))
        pair.reads(message, "")
        changes = {"channel": OTHER, "id": uid("x"), "sender": self.carol.id, "sender_kind": "bot", "type": "text", "reply_to": None,
                   "mentions": [self.bot.id], "due_at": None, "reassigns": None}
        for field, value in changes.items():
            with self.subTest(field=field):
                pair.no("row_mismatch", "open", row={**message["row"], field: value}, envelope=message["envelope"])
                pair.no("row_mismatch", "handle", now=SENT_MS, row={**message["row"], field: value}, envelope=message["envelope"])
        for name, row in {"mentions order": {"mentions": message["row"]["mentions"][::-1]}, "mentions null": {"mentions": None},
                          "one more mention": {"mentions": message["row"]["mentions"] + [uid("x")]},
                          "time in another form": {"due_at": SENT.replace("Z", "+00:00")}, "reply": {"reply_to": uid("y")}}.items():
            with self.subTest(row=name):
                pair.no("row_mismatch", "open", row={**message["row"], **row}, envelope=message["envelope"])
        bot = self.bot.message(self.g[1])
        pair.reads(bot)
        pair.no("row_mismatch", "open", row={**bot["row"], "sender_kind": "person"}, envelope=bot["envelope"])
        text = self.alice.message(self.g[1])
        for field in text["row"]:  # null in the header is not the same as no column at all
            with self.subTest(without=field):
                pair.no("row_mismatch", "open", row={k: v for k, v in text["row"].items() if k != field}, envelope=text["envelope"])
        for row in (None, [], "x", {}, {k: v for k, v in message["row"].items() if k != "type"}):
            with self.subTest(row=row):
                pair.same("open", codes={"malformed", "row_mismatch"}, row=row, envelope=message["envelope"])

    def test_what_open_returns(self):
        pair = self.room(self.bob)
        message = self.task(self.g[1], sender=self.helper, due_at=SENT)
        want = {"header": json.loads(unb64(message["envelope"]["h"])), "sender_kind": "bot", "stale": False, "verified": None,
                "content": {"text": "", "task": {"goal": "g", "done_when": ""}, "files": []}}
        pair.equal(want, "open", **message)
        pair.accept(self.alice.grant(self.roster, self.g[1]))
        pair.equal({**want, "stale": True}, "open", **message)
        person = self.alice.message(self.g[1])
        for got in pair.ok("open", **person):
            self.assertEqual((got["sender_kind"], got["content"]), ("person", {"text": "hello", "task": None, "files": []}))

    def test_verified(self):
        """Whether the keys of the sender, in the epoch of the message, are the ones that were compared."""
        pair = self.room(self.bot, pins={self.alice.ref: self.alice.fp})
        new_carol = Actor("carol", secret=self.eve.secret)
        old = {a: self.task(self.g[1], a) for a in (self.alice, self.carol)}

        def verified(message, value):
            for got in pair.ok("open", **message):
                self.assertIs(got["verified"], value)

        verified(old[self.alice], True)
        verified(old[self.carol], None)
        for got in pair.ok("handle", now=SENT_MS, **old[self.alice]) + pair.ok("handle", now=SENT_MS, **old[self.carol]):
            self.assertIs(got["verified"], True if got["header"]["sender"] == self.alice.id else None)
        pair.ok("pin", ref=self.carol.ref, fp=new_carol.fp)
        self.g[2] = self.alice.grant([new_carol.entry(True) if m["id"] == self.carol.id else m for m in self.roster], self.g[1])
        pair.accept(self.g[2])
        pair.restart()
        verified(old[self.carol], False)  # shown all the same: the keys were changed, or somebody made this past up
        verified(new_carol.message(self.g[2]), True)
        # The pin of a bot is for one computer.
        pair.ok("pin", ref=self.helper.id, fp=self.helper.fp)
        verified(self.helper.message(self.g[2]), None)
        pair.ok("pin", ref=self.helper.ref, fp=self.helper.fp)
        verified(self.helper.message(self.g[2]), True)

    def test_message_with_another_grant_halts_nobody(self):
        """One message must not be able to stop a channel for everybody. The page warns instead, and says who wrote it."""
        pair = self.room(self.bob, 2)
        three = self.alice.grant([m for m in self.roster if m["id"] != self.carol.id], self.g[2])
        pair.accept(three)
        for name, code, message in (
                ("member", "grant_mismatch", self.alice.message(three, grant=ZERO)), ("bot", "grant_mismatch", self.bot.message(three, grant=ZERO)),
                ("member then", "grant_mismatch", self.carol.message(self.g[1], grant=ZERO)),
                ("hash of another epoch", "grant_mismatch", self.alice.message(three, grant=self.g[2].hash)),
                ("not any more", "sender_not_in_roster", self.carol.message(three, grant=ZERO)),
                ("nobody", "sender_not_in_roster", self.eve.message(three, grant=ZERO)),
                ("wrong device", "sender_not_in_roster", self.bot.message(three, device=uid("d"), grant=ZERO)),
                ("somebody else's name", "bad_signature", self.eve.message(three, sender=self.alice.id, grant=ZERO))):
            with self.subTest(sender=name):
                pair.no(code, "open", **message)
                pair.no(code, "handle", now=SENT_MS, **message)
                pair.state(forked=False, fork=None)
        pair.ok("seal", fields={"type": "text"}, content={"text": "x"})
        pair.ok("code")

    def test_sender_counts_by_the_epoch_of_the_message(self):
        pair = self.room(self.bob)
        second = self.alice.grant([m for m in self.roster if m["id"] != self.carol.id] + [self.eve.entry()], self.g[1])
        pair.accept(second)
        pair.reads(self.carol.message(self.g[1]))
        pair.no("sender_not_in_roster", "open", **self.carol.message(second))
        pair.no("sender_not_in_roster", "open", **self.eve.message(self.g[1]))
        pair.reads(self.eve.message(second))

    def test_order_of_message_checks(self):
        pair, m, one = self.room(self.bob), self.alice.message, self.g[1]
        wrong_row = {"row": {"id": uid("x")}}
        no = lambda code, message: pair.no(code, "open", **message)
        no("unsupported_version", m(one, v=2, type="poll", channel=OTHER))
        no("malformed", m(one, id="x", channel=OTHER))
        no("malformed", m(one, channel=OTHER, envelope={"s": b64(bytes(63))}))
        no("wrong_channel", m(one, channel=OTHER, epoch=9))
        no("unknown_epoch", self.eve.message(one, epoch=9, grant=ZERO))
        no("sender_not_in_roster", self.eve.message(one, signer=self.alice, grant=ZERO, **wrong_row))
        no("bad_signature", m(one, signer=self.eve, grant=ZERO, **wrong_row))
        no("grant_mismatch", m(one, grant=ZERO, key=bytes(32), **wrong_row))
        no("row_mismatch", m(one, key=bytes(32), **wrong_row))
        no("decrypt_failed", m(one, b"[]", key=bytes(32)))
        no("malformed", m(one, b"[]"))

    def test_handle_checks_and_their_order(self):
        pair = self.room(self.bot)
        self.g[2] = self.alice.grant(self.roster, self.g[1])
        pair.accept(self.g[2])
        one, two = self.g[1], self.g[2]
        no = lambda code, message, now=SENT_MS, **more: pair.no(code, "handle", now=now, **message, **more)
        late, early = SENT_MS + 7 * DAY + 1, SENT_MS - DAY - 1
        no("stale_epoch", self.task(one))
        no("stale_epoch", self.task(one, self.helper, [self.helper.id]), late, human_only=True)
        no("not_addressed", self.task(two, mentions=[]))
        no("not_addressed", self.task(two, self.helper, [self.helper.id]), late, human_only=True)
        no("not_addressed", self.task(two, mentions=[self.bot.device]))
        no("human_only", self.task(two, self.helper), human_only=True)
        no("human_only", self.task(two, self.helper), late, human_only=True)
        no("too_old", self.task(two), late)
        no("from_future", self.task(two), early)
        no("decrypt_failed", self.task(one, key=bytes(32)))
        no("row_mismatch", self.task(one, row={"id": uid("x")}))
        # Nothing above counts as handled.
        pair.state(seen=[])
        for got in pair.ok("handle", now=SENT_MS, human_only=True, **self.task(two)):
            self.assertEqual((got["sender_kind"], got["stale"], got["content"]["task"]["goal"]), ("person", False, "g"))
        pair.state(seen=[[self.alice.id, uid("message"), SENT]])
        no("replay", self.task(two))
        no("too_old", self.task(two), late)
        no("from_future", self.task(two), early)
        no("not_addressed", self.task(two, mentions=[]))
        pair.ok("handle", now=SENT_MS, **self.task(two, self.helper))  # another bot may, without human_only
        no("replay", self.task(two), human_only=True)

    def test_time_window(self):
        pair = self.room(self.bot)
        for i, (offset, code) in enumerate(((7 * DAY - 1, None), (7 * DAY + 1, "too_old"), (-DAY + 1, None), (-DAY - 1, "from_future"), (0, None))):
            message = self.task(self.g[1], id=uid("t%d" % i))
            with self.subTest(offset=offset):
                if code:
                    pair.no(code, "handle", now=SENT_MS + offset, **message)
                else:
                    pair.ok("handle", now=SENT_MS + offset, **message)
        for name, offset, code in (("7 days", 7 * DAY, "too_old"), ("1 day", -DAY, "from_future")):
            with self.subTest(exactly=name):
                pair.no(code, "handle", now=SENT_MS + offset, **self.task(self.g[1], id=uid(name)))

    def test_clock_of_the_device_is_the_default(self):
        pair = self.room(self.bot)
        pair.no("from_future", "handle", **self.task(self.g[1], sent_at="2098-01-01T00:00:00.000Z"))
        pair.no("too_old", "handle", **self.task(self.g[1], sent_at="2001-01-01T00:00:00.000Z"))
        for w in self.room(self.alice).workers:
            envelope = w.seal(fields={"type": "text", "mentions": [self.bot.id]}, content={"text": "x"})
            header = json.loads(unb64(envelope["h"]))
            pair.join(self.g[1])
            row = {k: header[k] for k in ("channel", "id", "sender", "type", "reply_to", "mentions", "due_at", "reassigns")}
            pair.ok("handle", row={**row, "sender_kind": "person"}, envelope=envelope)

    def test_replay_is_per_sender(self):
        """A member who uses the id of a task first must not keep the task from being done."""
        pair = self.room(self.bot)
        first, real = self.task(self.g[1], self.carol), self.task(self.g[1], self.alice)
        pair.ok("handle", now=SENT_MS, **first)
        pair.ok("handle", now=SENT_MS, **real)
        for _ in range(2):
            for message in (first, real, self.task(self.g[1], self.alice, content={"text": "other", "task": {"goal": "", "done_when": ""}, "files": []})):
                pair.no("replay", "handle", now=SENT_MS, **message)
            for info in pair.ok("info"):
                self.assertEqual(sorted(info["seen"]), sorted([a.id, uid("message"), SENT] for a in (self.alice, self.carol)))
            pair.restart()
        # Carried over into a channel that starts again from a channel code.
        for w in pair.workers:
            w.join(code=self.g[1].code, pins={}, seen=w.info()["seen"])
            w.accept(delivery=self.g[1].to(pair.ref))
            for message in (first, real):
                self.refused("replay", w.handle, now=SENT_MS, **message)

    def test_replay_is_per_computer(self):
        """Two computers of one bot are two senders."""
        second = Actor("helper", "bot", device=uid("second computer"), secret=self.eve.secret)
        self.roster = self.roster + [second.entry()]
        pair = self.room(self.bot)
        for sender in (self.helper, second):
            pair.ok("handle", now=SENT_MS, **self.task(self.g[1], sender))
        pair.state(seen=[[a.ref, uid("message"), SENT] for a in (self.helper, second)])
        pair.restart()
        for sender in (self.helper, second):
            pair.no("replay", "handle", now=SENT_MS, **self.task(self.g[1], sender))

    def test_seen_is_kept_as_long_as_it_matters(self):
        pair = self.room(self.bot)
        ahead = self.task(self.g[1])  # sent_at is half a day ahead of the bot's clock
        pair.ok("handle", now=SENT_MS - DAY // 2, **ahead)
        later = SENT_MS + 7 * DAY - 1
        pair.ok("handle", now=later, **self.task(self.g[1], id=uid("next"), sent_at="2030-01-09T03:04:05.000Z"))
        pair.no("replay", "handle", now=later, **ahead)
        pair.restart()
        pair.no("replay", "handle", now=later, **ahead)

    def test_same_task_twice_at_once(self):
        call = ["handle", {**self.task_in_room(), "now": SENT_MS}]
        for w in self.pair.workers:
            self.assertEqual(sorted(w.together(calls=[call] * 4)), ["ok"] + ["replay"] * 3)

    def task_in_room(self):
        self.pair = self.room(self.bot)
        return self.task(self.g[1])

    def test_handle_when_forked_or_removed_comes_first(self):
        broken = {"row": None, "envelope": None}
        pair = self.room(self.bot)
        pair.refuse("prev_mismatch", self.alice.grant(self.roster, self.g[1], prev=ZERO))
        pair.no("forked", "handle", now=SENT_MS, **broken)
        gone = self.room(self.bot)
        gone.refuse("removed", self.alice.grant(self.roster[:3], self.g[1]))
        gone.no("removed", "handle", now=SENT_MS, **broken)
        # Both at once cannot happen any more, but a save may say so.
        for w in gone.workers:
            w.load(saved={**w.save(), "fork": {"epoch": 2, "issuer": self.alice.id}})
        gone.state(removed=True, forked=True)
        gone.no("forked", "handle", now=SENT_MS, **broken)
        gone.no("forked", "seal", fields={"type": "text"}, content={"text": "x"})

    # ==== 4.6 sending ====

    def test_sealed_envelope(self):
        for me in (self.bob, self.bot):
            pair = self.room(me)
            for w in pair.workers:
                with self.subTest(lang=w.lang, me=me.kind):
                    envelope = w.seal(fields={"type": "text"}, content={"text": TEXT})
                    self.assertEqual(set(envelope), {"h", "n", "ct", "s"})
                    raw = unb64(envelope["h"])
                    header = json.loads(raw)
                    self.assertEqual(canon(header), raw)
                    self.assertRegex(header["id"], r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
                    self.assertRegex(header["sent_at"], r"^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d\d\dZ$")
                    want = {"v": 1, "channel": CHANNEL, "epoch": 1, "grant": self.g[1].hash, "id": header["id"], "sender": me.id,
                            "device": me.device, "type": "text", "reply_to": None, "mentions": [], "due_at": None, "reassigns": None,
                            "sent_at": header["sent_at"]}
                    self.assertEqual((header, list(header)), (want, list(want)))
                    self.assertEqual(json.loads(self.content(envelope)), {"text": TEXT, "task": None, "files": []})
                    again = w.seal(fields={"type": "text"}, content={"text": TEXT})
                    self.assertNotEqual(json.loads(unb64(again["h"]))["id"], header["id"])
                    self.assertNotEqual((again["n"], again["ct"]), (envelope["n"], envelope["ct"]))
                    full = {"id": uid("m"), "type": "task_request", "reply_to": uid("q"), "mentions": [self.helper.id, self.bot.id],
                            "due_at": SENT, "reassigns": uid("t"), "sent_at": SENT}
                    header = json.loads(unb64(w.seal(fields=full, content={"text": "", "task": {"goal": "", "done_when": ""}})["h"]))
                    self.assertEqual({k: header[k] for k in full}, full)

    def test_sending_is_checked(self):
        pair = self.room(self.bob)
        task = {"text": "", "task": {"goal": "", "done_when": ""}}
        no = lambda code, fields, content={"text": "x"}: pair.no(code, "seal", fields={"type": "text", **fields}, content=content)
        for mention in (self.bob.id, self.eve.id, uid("x"), self.bot.device):
            with self.subTest(mention=mention):
                no("mention_not_in_roster", {"mentions": [mention]})
                no("mention_not_in_roster", {"mentions": [self.bot.id, mention]})
        no("malformed", {"mentions": [self.bot.id, self.bot.id]})
        no("unsupported_type", {"type": "reaction"})
        for fields in ({"type": "Text"}, {"id": "x"}, {"id": uid("x").upper()}, {"reply_to": "x"}, {"sent_at": "2030-01-02"},
                       {"sent_at": "2030-02-30T00:00:00.000Z"}, {"due_at": SENT}, {"reassigns": uid("t")}, {"mentions": ["x"]}):
            with self.subTest(fields=fields):
                no("malformed", fields)
        for content in ({"text": 1}, {"text": None}, {"text": "\ud800"}, {"text": "x", "task": task["task"]}):
            with self.subTest(content=content):
                no("malformed", {}, content)
        no("malformed", {"type": "task_request"})
        no("malformed", {"type": "task_request"}, {"text": "", "task": {"goal": ""}})
        no("malformed", {"type": "task_request"}, {"text": "", "task": {"goal": "\udc00", "done_when": ""}})
        no("malformed", {"type": "task_request", "due_at": "tomorrow"}, task)
        smaller = self.alice.grant([m for m in self.roster if m["id"] != self.bot.id], self.g[1])
        pair.accept(smaller)
        no("mention_not_in_roster", {"mentions": [self.bot.id]})
        for w in pair.workers:  # sent again after a new epoch: new encryption, same id
            header = json.loads(unb64(w.seal(fields={"type": "text", "id": uid("m")}, content={"text": "x"})["h"]))
            self.assertEqual((header["epoch"], header["grant"], header["id"]), (2, smaller.hash, uid("m")))

    def test_arguments_with_unknown_names(self):
        """A slip like replyTo must not get lost without a word."""
        pair = self.room(self.bob)
        for wrong in (None, [], "x", 1):
            with self.subTest(argument=wrong):
                pair.no("malformed", "seal", fields=wrong, content={"text": "x"})
                pair.no("malformed", "seal", fields={"type": "text"}, content=wrong)
        for name in ("replyTo", "dueAt", "sentAt", "sender", "v", "toString", "__proto__", ""):
            with self.subTest(name=name):
                pair.no("malformed", "seal", fields={"type": "text", name: None}, content={"text": "x"})
                pair.no("malformed", "seal", fields={"type": "text"}, content={"text": "x", name: None})
        state = {"version": 1, "pins": {}, "channels": []}
        pair.ok("seal_state", state=state)
        for wrong in (None, [], "x", {}, {**state, "x": 1}, {**state, "user": self.bob.id}, *({k: v for k, v in state.items() if k != name} for name in state),
                      {**state, "pins": None}, {**state, "pins": []}, {**state, "channels": None}, {**state, "channels": {}},
                      {**state, "channels": [1]}, {**state, "channels": [None]},
                      {**state, "channels": [{"channel": CHANNEL, "epoch": 1, "grant": ZERO, "x": 1}]}):
            with self.subTest(state=wrong):
                pair.no("malformed", "seal_state", state=wrong)

    def test_js_refuses_what_is_no_number(self):
        """NaN is neither too old nor too new, and not smaller than anything: every such check would let it pass."""
        js = self.room(self.bot).workers[0]
        task = self.task(self.g[1])
        for now in ("NaN", "Infinity", "-Infinity", str(SENT_MS), "", [], {}, True):
            with self.subTest(now=now):
                self.refused("malformed", js.handle, now=now, **task)
        js.handle(now=SENT_MS + 0.5, **task)  # and the ones before have not used it up
        blob, code = self.bot.state_blob({"v": 1, "user": self.bot.id, "version": 3, "pins": [], "channels": []}), self.g[1].code
        for wrong in ("NaN", "Infinity", "-Infinity", "1", "", 0.5, None, [], True):
            with self.subTest(number=wrong):
                self.refused("malformed", js.open_state, blob=blob, known_version=wrong)
                if wrong is not None:  # ops.mjs leaves it out
                    self.refused("malformed", js.join, code=code, pins={}, at_least=wrong)

    def test_python_refuses_what_is_no_number(self):
        py = self.room(self.bot).workers[1]
        task = self.task(self.g[1])
        for now in (float("nan"), float("inf"), SENT_MS + 0.5, str(SENT_MS), [], True):
            with self.subTest(now=now):
                self.refused("malformed", py.handle, now=now, **task)
        py.handle(now=SENT_MS, **task)  # and the ones before have not used it up
        blob, code = self.bot.state_blob({"v": 1, "user": self.bot.id, "version": 3, "pins": [], "channels": []}), self.g[1].code
        for wrong in (float("nan"), "1", 0.5, None, [], True):
            with self.subTest(number=wrong):
                self.refused("malformed", py.open_state, blob=blob, known_version=wrong)
                self.refused("malformed", py.join, code=code, pins={}, at_least=wrong)

    def test_state_with_two_faults(self):
        """The version and the pins are looked at before the channels."""
        late = [{"channel": CHANNEL, "epoch": 2 ** 31, "grant": ZERO}]
        pair = Pair(self, self.bob)
        pair.no("too_large", "seal_state", state={"version": 1, "pins": {}, "channels": late})
        pair.no("malformed", "seal_state", state={"version": 0, "pins": {}, "channels": late})
        pair.no("malformed", "seal_state", state={"version": 1, "pins": {self.alice.id: "x"}, "channels": late})

    def test_mentions_limit_when_sending(self):
        bots = [Actor("m%d" % i, "bot", id=uid("m%d" % i), secret=self.eve.secret) for i in range(101)]
        self.roster = self.roster + [b.entry() for b in bots]
        pair = self.room(self.bob)
        pair.ok("seal", fields={"type": "text", "mentions": [b.id for b in bots[:100]]}, content={"text": "x"})
        pair.no("too_large", "seal", fields={"type": "text", "mentions": [b.id for b in bots]}, content={"text": "x"})

    def test_nothing_before_the_first_epoch(self):
        pair = Pair(self, self.bot)
        grant = self.alice.grant(self.roster)
        pair.join(grant, accept=False)
        for _ in range(2):
            pair.no("no_epoch", "seal", fields={"type": "text"}, content={"text": "x"})
            pair.no("no_epoch", "prepare", roster=self.roster)
            pair.no("no_epoch", "make_history", epoch=1, to=self.bob.ref)
            pair.no("unknown_epoch", "open", **self.alice.message(grant))
            pair.no("unknown_epoch", "handle", now=SENT_MS, **self.task(grant))
            pair.state(latest=0, forked=False, removed=False)
            pair.restart()
        pair.accept(grant)

    # ==== 6 save and load ====

    def test_saved_state_is_checked(self):
        """Any changed, missing or swapped epoch in a saved channel is an error, never a silent new start."""
        pair = self.room(self.bot, 3)
        pair.ok("handle", now=SENT_MS, **self.task(self.g[3]))
        swaps = {self.g[2].h: self.alice.grant(self.roster, self.g[1]).h, self.g[1].h: self.alice.grant(self.roster).h,
                 self.g[3].h: self.alice.grant(self.roster, self.g[2]).h}
        for w in pair.workers:
            saved = w.save()
            text = json.dumps(saved)
            w.load(saved=json.loads(text))
            self.assertEqual(json.dumps(w.save(), sort_keys=True), json.dumps(saved, sort_keys=True))
            for epoch in (1, 2, 3):
                h, lock = self.g[epoch].h, self.g[epoch].wraps[pair.ref]
                other = self.g[epoch % 3 + 1]
                for name, old, new in (("grant changed", h, flip(h, 30)), ("another grant", h, swaps[h]), ("lock changed", lock, flip(lock, -1)),
                                       ("lock of another epoch", lock, other.wraps[pair.ref]),
                                       ("lock with another key", lock, wrap(self.bot.contact, sha256(self.g[epoch].raw), bytes(32))),
                                       ("grant of another epoch", h, other.h), ("lock is not base64", lock, "*"), ("grant is empty", h, "")):
                    with self.subTest(lang=w.lang, epoch=epoch, damage=name):
                        self.assertIn(old, text)
                        with self.assertRaises(Refused):
                            w.load(saved=json.loads(text.replace(old, new)))
            for broken in (None, [], "x", 1, {}):
                with self.subTest(lang=w.lang, saved=broken):
                    with self.assertRaises(Refused):
                        w.load(saved=broken)
            self.walk_damage(w, saved)

    def test_saved_epochs_have_to_be_one_chain(self):
        """Epochs that are each fine but not one chain: another channel, a gap, or an epoch 2 that names another epoch 1."""
        pair = self.room(self.bob, 3)
        strange = {"another channel": {"channel": OTHER}, "a gap": {"epoch": 5}, "other parent": {"prev": ZERO}}
        for w in pair.workers:
            text = json.dumps(w.save())
            for epoch in (1, 2, 3):
                for name, change in strange.items():
                    if epoch == 1 and name == "other parent":
                        continue
                    if epoch == 1 and name == "a gap":
                        change = {**change, "prev": ZERO}
                    grant = self.alice.grant(self.roster, self.g.get(epoch - 1), key=self.g[epoch].key, **change)
                    with self.subTest(lang=w.lang, epoch=epoch, damage=name):
                        changed = text.replace(self.g[epoch].h, grant.h).replace(self.g[epoch].wraps[pair.ref], grant.wraps[pair.ref])
                        changed = changed.replace(self.g[epoch].s, grant.s).replace(self.g[epoch].hash, grant.hash)
                        changed = json.loads(changed)
                        if w.lang == "py" and (epoch, name) == (3, "a gap"):
                            changed["latest"] = 5
                        with self.assertRaises(Refused):
                            w.load(saved=changed)

    def walk_damage(self, worker, saved):
        """Every field once missing and once of every wrong type: loads or refuses, but never breaks."""
        def places(value, path=()):
            items = value.items() if isinstance(value, dict) else enumerate(value) if isinstance(value, list) else ()
            for key, inner in items:
                yield path + (key,)
                yield from places(inner, path + (key,))

        for path in list(places(saved)):
            for new in ("missing", None, -1, "x", [], {}, True, 1.5):
                copy = json.loads(json.dumps(saved))
                target = copy
                for key in path[:-1]:
                    target = target[key]
                if new == "missing":
                    del target[path[-1]]
                else:
                    target[path[-1]] = new
                reply = worker.reply("load", {"saved": copy})
                with self.subTest(lang=worker.lang, path=path, value=new):
                    self.assertNotIn("crash", reply)
                    if new == "missing" and isinstance(path[-1], str):
                        self.assertIn("error", reply)
        worker.load(saved=saved)

    def test_saved_state_belongs_to_one_identity(self):
        pair = Pair(self, self.bob)
        pair.join(self.alice.grant(self.roster), accept=False)  # no lock yet that would tell
        for w in pair.workers:
            saved = w.save()
            w.import_identity(id=self.carol.id, kind="person", device=None, secret=self.carol.secret)
            self.refused("own_key_mismatch", w.load, saved=saved)
        pair = self.room(self.bob)
        for w in pair.workers:
            saved = w.save()
            for other in (self.carol, Actor("bob", secret=self.eve.secret)):
                w.import_identity(id=other.id, kind="person", device=None, secret=other.secret)
                with self.assertRaises(Refused):
                    w.load(saved=saved)

    def test_saved_state_has_no_keys(self):
        pair = self.room(self.alice, 2, pins=self.pins)
        for w in pair.workers:
            w.prepare(roster=self.roster)
            needles = {"epoch %d" % e: g.key for e, g in self.g.items()}
            pending = w.pending()
            needles["pending"] = self.alice.channel_key({**pending, "w": pending["wraps"][self.alice.ref]})
            needles.update({use: unb64(self.alice.secret[use]["d"]) for use in ("enc", "sig")})
            self.assertEqual(find_leaks(w.save(), needles), set())

    def test_saved_flags_survive(self):
        for code, spoil in (("prev_mismatch", {"prev": ZERO}), ("removed", None)):
            pair = self.room(self.bot)
            pair.ok("handle", now=SENT_MS, **self.task(self.g[1]))
            grant = self.alice.grant(self.roster, self.g[1], **spoil) if spoil else self.alice.grant(self.roster[:3], self.g[1])
            pair.refuse(code, grant)
            pair.restart()
            pair.state(forked=bool(spoil), removed=not spoil, seen=[[self.alice.id, uid("message"), SENT]])
            self.halted(pair)

    def test_saved_fields(self):
        """One wrong thing at a time in a save that would otherwise load."""
        pair = self.room(self.bob)
        other = Pair(self, self.bob)
        other.join(self.alice.grant(self.roster))
        for w, w2 in zip(pair.workers, other.workers):
            saved = w.save()
            epoch = saved["epochs"][0]
            with self.subTest(lang=w.lang):
                self.refused("unsupported_version", w.load, saved={**saved, "v": 2})
                bad = {"extra": {**saved, "x": 1}, "epoch extra": {**saved, "epochs": [{**epoch, "x": 1}]},
                       "short lock": {**saved, "epochs": [{**epoch, "w": b64(bytes(112))}]}, "no version": {**saved, "v": None}}
                bad.update({"removed %r" % (x,): {**saved, "removed": x} for x in (None, 0, 1, "", "x", [])})
                bad.update({"history %r" % (x,): {**saved, "epochs": [{**epoch, "history": x}]} for x in (None, 0, "", [])})
                if w.lang == "js":
                    bad["anchor extra"] = {**saved, "anchor": {**saved["anchor"], "x": 1}}
                for name, broken in bad.items():
                    with self.subTest(saved=name):
                        self.refused("malformed", w.load, saved=broken)
                # A whole chain, but not the one the channel code named.
                self.refused("anchor_mismatch", w.load, saved={**saved, "epochs": w2.save()["epochs"]})
                w.load(saved=saved)

    def test_saved_fork_is_checked(self):
        for w in self.room(self.bob).workers:
            saved, good = w.save(), {"epoch": 2, "issuer": self.alice.id}
            for fork in ("x", True, 0, [], {}, {"epoch": 2}, {**good, "x": 1}, {**good, "epoch": 0}, {**good, "epoch": "2"},
                         {**good, "epoch": 2 ** 60}, {**good, "issuer": "x"}, {**good, "issuer": None}):
                with self.subTest(lang=w.lang, fork=fork):
                    with self.assertRaises(Refused):
                        w.load(saved={**saved, "fork": fork})
            w.load(saved={**saved, "fork": good})
            self.assertEqual(w.info()["fork"], good)

    def test_no_channel_code_from_a_stopped_channel(self):
        """2.5, 3.3: only a restart code, for everybody to join with again, and not from somebody who was removed."""
        pair = self.room(self.bob)
        pair.refuse("prev_mismatch", self.alice.grant(self.roster, self.g[1], prev=ZERO))
        pair.no("forked", "code")
        pair.equal(self.g[1].code, "restart_code")
        pair.restart()
        pair.equal(self.g[1].code, "restart_code")
        pair = self.room(self.bob)
        pair.equal(self.g[1].code, "restart_code")
        pair.refuse("removed", self.alice.grant([m for m in self.roster if m["id"] != self.bob.id], self.g[1]))
        pair.no("removed", "code")
        pair.no("removed", "restart_code")
        pair.join(self.g[1], accept=False)
        pair.no("no_epoch", "code")
        pair.no("no_epoch", "restart_code")

    def test_join_with_an_older_code(self):
        """3.3: after a fork the code must not lead back behind what this device has seen."""
        pair, code = Pair(self, self.bob), channel_code(CHANNEL, 3, ZERO)
        for at_least in (0, 1, 3):
            pair.ok("join", code=code, pins={}, at_least=at_least)
        for at_least in (4, 2147483647):
            pair.no("rollback", "join", code=code, pins={}, at_least=at_least)

    def test_seen_and_pins_from_outside(self):
        pair, grant = Pair(self, self.bot), self.alice.grant(self.roster)
        good = [self.alice.id, uid("message"), SENT]
        for seen in ("x", {}, 1, [None], [[]], [good[:2]], [good + [1]], [["x"] + good[1:]], [[good[0], "x", SENT]], [good[:2] + ["x"]],
                     [[self.bot.ref + "/"] + good[1:]], [[None] + good[1:]]):
            with self.subTest(seen=seen):
                pair.no("malformed", "join", code=grant.code, pins={}, seen=seen)
        for pins in ("x", [], 1, {"x": ZERO}, {self.alice.ref: "x"}, {self.alice.ref: None}):
            with self.subTest(pins=pins):
                pair.no("malformed", "join", code=grant.code, pins=pins)
        pair.join(grant, seen=[good, [self.bot.ref] + good[1:]])
        for ref, fp in (("x", ZERO), (self.alice.ref, "x"), (None, ZERO), (self.alice.ref, b64(bytes(31)))):
            with self.subTest(ref=ref, fp=fp):
                pair.no("malformed", "pin", ref=ref, fp=fp)

    def test_saved_pending_is_checked(self):
        """A pending grant that could not be sent, or is not this manager's own next one, must not come back."""
        for started in (True, False):
            if started:
                pair = self.manager()
                pair.ok("prepare", roster=self.roster)
                before, epoch = self.g[1], 2
            else:
                pair = Pair(self, self.alice)
                pair.ok("create", channel=CHANNEL, roster=self.roster, pins=self.pins)
                before, epoch = None, 1
            other_roster = [m for m in self.roster if m["id"] != self.helper.id]
            for w in pair.workers:
                saved = w.save()
                form = saved["pending"]
                as_form = lambda g: {"h": g.h, "s": g.s, "wraps": g.wraps}
                bad = {"extra": {**form, "x": 1}, "no s": {k: v for k, v in form.items() if k != "s"}, "s changed": {**form, "s": flip(form["s"])},
                       "s short": {**form, "s": b64(bytes(63))}, "h changed": {**form, "h": flip(form["h"], 200)}, "text": "x", "list": [],
                       "wrap missing": {**form, "wraps": {k: v for k, v in form["wraps"].items() if k != self.bot.ref}},
                       "wrap of nobody": {**form, "wraps": {**form["wraps"], self.eve.ref: form["wraps"][self.bot.ref]}},
                       "wrap short": {**form, "wraps": {**form["wraps"], self.bot.ref: b64(bytes(112))}},
                       "signed by another manager": as_form(self.carol.grant(self.roster, before)),
                       "signed by another, in my name": as_form(self.carol.grant(self.roster, before, issuer=self.alice.id)),
                       "signed by me, in another's name": as_form(self.alice.grant(self.roster, before, issuer=self.carol.id)),
                       "another channel": as_form(self.alice.grant(self.roster, before, channel=OTHER)),
                       "a later epoch": as_form(self.alice.grant(self.roster, before, epoch=epoch + 1, prev=before.hash if before else ZERO))}
                if started:
                    bad["other parent"] = as_form(self.alice.grant(self.roster, before, prev=ZERO))
                else:
                    bad["not the first grant of this channel"] = as_form(self.alice.grant(other_roster))
                for name, pending in bad.items():
                    with self.subTest(lang=w.lang, epoch=epoch, pending=name):
                        with self.assertRaises(Refused):
                            w.load(saved={**saved, "pending": pending})
                w.load(saved=saved)
                self.assertEqual(w.pending(), form)

    def test_saved_latest_in_python(self):
        """What is saved differs between the languages; only Python writes the number of the newest epoch."""
        py = self.room(self.bob).workers[1]
        saved = py.save()
        for wrong in (0, 2, True, 1.5, "1", None):
            with self.subTest(latest=wrong):
                self.refused("malformed", py.load, saved={**saved, "latest": wrong})

    def test_saved_pending_in_python(self):
        """Python saves nothing pending for a stopped channel."""
        py = self.manager().workers[1]
        py.prepare(roster=self.roster)
        saved = py.save()
        for stopped in ({"fork": {"epoch": 2, "issuer": self.alice.id}}, {"removed": True}):
            self.refused("malformed", py.load, saved={**saved, **stopped})
            py.load(saved={**saved, **stopped, "pending": None})

    def test_old_records_are_dropped(self):
        """What the time check refuses anyway need not be kept, or the list would grow for ever."""
        pair = self.room(self.bot)
        pair.ok("handle", now=SENT_MS, **self.task(self.g[1]))
        pair.ok("handle", now=SENT_MS + 8 * DAY, **self.task(self.g[1], id=uid("next"), sent_at="2030-01-10T03:04:05.000Z"))
        pair.state(seen=[[self.alice.id, uid("next"), "2030-01-10T03:04:05.000Z"]])

    def test_code_names_the_newest_epoch(self):
        pair = self.room(self.bob, 2)
        pair.equal(self.g[2].code, "code")
        pair.equal(self.g[1].hash, "hash", epoch=1)
        pair.no("unknown_epoch", "hash", epoch=3)
        pair.state(roster=self.g[2].header["roster"])


def find_leaks(dump, needles):
    """Looks for secrets in everything the server has: in any usual encoding, and inside every base64 text."""
    forms = {}
    for name, needle in needles.items():
        forms[name] = {needle, binascii.hexlify(needle), binascii.hexlify(needle).upper(), b64(needle).encode(),
                       base64.b64encode(needle).rstrip(b"="), base64.b32encode(needle).rstrip(b"="), needle[::-1]}
        try:
            text = needle.decode()
            forms[name] |= {json.dumps(text)[1:-1].encode(), text.encode("utf-16-le"), text.encode("utf-16-be")}
        except UnicodeDecodeError:
            forms[name].add(json.dumps(list(needle), separators=(",", ":"))[1:-1].encode())
            forms[name].add(str(int.from_bytes(needle, "big")).encode())
    found = set()

    def walk(value):
        if isinstance(value, dict):
            for k, v in value.items():
                walk(k), walk(v)
        elif isinstance(value, (list, tuple)):
            for v in value:
                walk(v)
            walk(json.dumps(value)) if value and all(isinstance(v, int) for v in value) else None
        elif isinstance(value, str):
            scan(value.encode())
            try:
                data = unb64(value)
            except (ValueError, binascii.Error):
                return
            scan(data)
            try:
                walk(json.loads(data))
            except (ValueError, RecursionError):
                pass

    def scan(data):
        found.update(name for name, all_forms in forms.items() if any(form in data for form in all_forms))

    walk(dump)
    scan(json.dumps(dump).encode())
    return found


class Person:
    """A separate process that made its own keys. Commands go straight to the worker."""

    def __init__(self, test, lang, name, kind="person", device=None, id=None):
        self.worker, self.lang = Worker.lend(test, lang), lang
        self.id = id or uid(name)
        device = device or (uid(name + "/device") if kind == "bot" else None)
        made = self.worker.init(id=self.id, kind=kind, device=device)
        self.contact, self.secret = made["contact"], made["secret"]
        self.actor = Actor(name, kind, device, self.id, self.secret)  # what this member could do with a program of its own
        self.ref = self.actor.ref

    def __getattr__(self, op):
        return getattr(self.worker, op)

    def entry(self, manage=False):
        return {**self.contact, "manage": manage}


class Story:
    """alice manages, in one language. bob and the bot are in the other one."""

    issuer_lang = other_lang = None

    def setUp(self):
        self.server = {"grants": [], "history": [], "messages": [], "backups": [], "directory": []}
        self.alice = self.person(self.issuer_lang, "alice")
        self.bob = self.person(self.other_lang, "bob")
        self.bot = self.person(self.other_lang, "bot", "bot")
        self.members = [self.alice, self.bob, self.bot]
        self.roster = [self.alice.entry(True), self.bob.entry(), self.bot.entry()]
        self.pins = {self.alice.ref: self.alice.fingerprint(contact=self.alice.contact)}
        pins = {p.ref: self.alice.fingerprint(contact=p.contact) for p in (self.bob, self.bot)}
        first = self.alice.create(channel=CHANNEL, roster=self.roster, pins=pins)
        self.publish(first, [self.alice])
        for p in (self.bob, self.bot):
            self.join(p, first)

    # ---- what people do ----

    def person(self, lang, name, kind="person", **more):
        p = Person(self, lang, name, kind, **more)
        self.server["directory"].append(p.contact)
        return p

    def deliver(self, p, upload):
        p.accept(delivery=p.for_member(upload=upload, ref=p.ref))

    def publish(self, upload, receivers):
        self.server["grants"].append(upload)
        for p in receivers:
            self.deliver(p, upload)
        return upload

    def join(self, p, upload, seen=None, pins=None):
        header = unb64(upload["h"])
        code = self.alice.encode_code(data={"channel": CHANNEL, "epoch": json.loads(header)["epoch"], "grant": b64(sha256(header))})
        p.join(code=" " + code + "\n", pins=self.pins if pins is None else pins, seen=seen)
        self.deliver(p, upload)

    def rotate(self, issuer, roster, receivers):
        for m in roster:
            issuer.pin(ref=ref_of(m), fp=issuer.fingerprint(contact={k: v for k, v in m.items() if k != "manage"}))
        return self.publish(issuer.prepare(roster=roster), receivers)

    def without(self, p):
        return [m for m in self.roster if ref_of(m) != p.ref]

    def send(self, sender, text=TEXT, content=None, **fields):
        envelope = sender.seal(fields={"type": "text", **fields}, content=content or {"text": text})
        header = json.loads(unb64(envelope["h"]))
        row = {k: header[k] for k in ("channel", "id", "sender", "type", "reply_to", "mentions", "due_at", "reassigns")}
        message = {"row": {**row, "sender_kind": sender.contact["kind"]}, "envelope": envelope}
        self.server["messages"].append(message)
        return message

    def reads(self, p, message, text=TEXT):
        opened = p.open(**message)
        self.assertEqual(opened["content"]["text"], text)
        return opened

    def cannot_read(self, p, message):
        """The program refuses, and so does the mathematics with every key this member ever had."""
        self.refused("unknown_epoch", p.open, **message)
        with self.assertRaises(Exception):
            for upload in self.server["grants"]:
                lock = upload["wraps"].get(p.ref)
                if lock:
                    header = unb64(upload["h"])
                    try:
                        key = p.actor.unseal(unb64(lock), framed("grant-wrap", sha256(header), p.ref))
                    except Exception:
                        continue
                    e = message["envelope"]
                    try:
                        AESGCM(key).decrypt(unb64(e["n"]), unb64(e["ct"]), framed("message-aad", unb64(e["h"])))
                    except Exception:
                        continue
                    return self.fail("a key of %s opens it" % p.ref)
            raise AssertionError("no key fits")

    # ---- stories ----

    def test_everybody_reads_everybody(self):
        for sender in self.members:
            message = self.send(sender)
            for reader in self.members:
                opened = self.reads(reader, message)
                self.assertEqual((opened["sender_kind"], opened["stale"]), (sender.contact["kind"], False))

    def test_a_task_from_request_to_result(self):
        task = {"text": TEXT, "task": {"goal": "整理會議紀錄 🎉", "done_when": "三點以前"}}
        request = self.send(self.alice, content=task, type="task_request", mentions=[self.bot.id], due_at=SENT)
        now = self.now(request)
        opened = self.bot.handle(now=now, **request)
        self.assertEqual(opened["content"], {**task, "files": []})
        self.bot.load(saved=self.bot.save())
        self.refused("replay", self.bot.handle, now=now, **request)
        result = self.send(self.bot, "做好了", type="task_result", reply_to=request["row"]["id"])
        for p in (self.alice, self.bob):
            self.assertEqual(self.reads(p, result, "做好了")["header"]["reply_to"], request["row"]["id"])
        again = self.send(self.bob, content=task, type="task_request", mentions=[self.bot.id], reassigns=request["row"]["id"])
        self.assertEqual(self.bot.handle(now=self.now(again), human_only=True, **again)["header"]["reassigns"], request["row"]["id"])

    def now(self, message):
        import datetime
        sent = json.loads(unb64(message["envelope"]["h"]))["sent_at"]
        return int(datetime.datetime.strptime(sent[:-1] + "+0000", "%Y-%m-%dT%H:%M:%S.%f%z").timestamp() * 1000) + 5

    def test_bot_on_two_computers(self):
        second = self.person(self.issuer_lang, "second computer", "bot", id=self.bot.id)
        self.assertNotEqual(second.ref, self.bot.ref)
        before = self.send(self.alice)
        self.roster = self.roster + [second.entry()]
        grant = self.rotate(self.alice, self.roster, self.members)
        self.join(second, grant)
        message = self.send(self.alice, mentions=[self.bot.id])
        for p in (self.bot, second):  # one id wakes both, and each keeps its own record
            self.assertEqual(p.handle(now=self.now(message), **message)["content"]["text"], TEXT)
        for sender in (self.bot, second):
            opened = self.reads(self.bob, self.send(sender))
            self.assertEqual((opened["header"]["sender"], opened["header"]["device"]), (self.bot.id, sender.contact["device"]))
        self.cannot_read(second, before)
        # Only one computer is taken out.
        self.rotate(self.alice, self.without(self.bot), [self.alice, self.bob, second])
        self.refused("removed", self.bot.accept, delivery=self.bot.for_member(upload=self.server["grants"][-1], ref=self.bot.ref))
        after = self.send(self.alice, mentions=[self.bot.id])
        self.reads(second, after)
        self.cannot_read(self.bot, after)

    def test_outsider_with_everything_the_server_has(self):
        self.send(self.alice), self.send(self.bob)
        self.server["history"].append(self.alice.make_history(epoch=1, to=self.bob.ref))
        for lang in ("js", "py"):
            with self.subTest(outsider=lang):
                eve = self.person(lang, "eve")
                first = self.server["grants"][0]
                eve.join(code=self.alice.code(), pins=self.pins)
                self.refused("removed", self.deliver, p=eve, upload=first)
                for message in self.server["messages"]:
                    self.cannot_read(eve, message)
                header = sha256(unb64(first["h"]))
                for ref, lock in first["wraps"].items():
                    for info in (framed("grant-wrap", header, ref), framed("grant-wrap", header, eve.ref)):
                        with self.assertRaises(Exception):
                            eve.actor.unseal(unb64(lock), info)
                # Under a member's name it still has the wrong keys.
                fake = self.person(lang, "bob")
                fake.join(code=self.alice.code(), pins=self.pins)
                self.refused("own_key_mismatch", self.deliver, p=fake, upload=first)

    def test_server_has_no_secrets(self):
        goal = "絕不可外流的目標"
        for p in self.members:
            self.send(p)
        self.send(self.alice, content={"text": TEXT, "task": {"goal": goal, "done_when": TEXT}}, type="task_request", mentions=[self.bot.id])
        self.rotate(self.alice, self.roster, self.members)
        self.send(self.bob)
        needles = {"text": TEXT.encode(), "goal": goal.encode(), "PRF result": PRF}
        for p in (self.alice, self.bob):
            made = p.create_backup(id=p.id, secret=p.secret)
            self.server["backups"] += [made["backup"], p.seal_state(state={
                "version": 1, "pins": self.pins, "channels": [p.decode_code(text=p.code())]})]
            self.server["backups"].append(p.create_passkey_backup(id=p.id, passkey=PASSKEY, prf=b64(PRF), secret=p.secret))
            needles["recovery code " + p.lang] = made["code"].encode()
            needles["recovery code without dashes " + p.lang] = made["code"].replace("-", "").encode()
            needles["recovery bytes " + p.lang] = base64.b32decode(made["code"].replace("-", ""))
        self.server["history"].append(self.alice.make_history(epoch=1, to=self.bob.ref))
        for p in self.members:
            for use in ("enc", "sig"):
                needles["%s %s" % (p.ref, use)] = unb64(p.secret[use]["d"])
        for upload in self.server["grants"]:
            key = self.alice.actor.channel_key({**upload, "w": upload["wraps"][self.alice.ref]})
            self.assertEqual(len(key), 32)
            needles["key %d" % json.loads(unb64(upload["h"]))["epoch"]] = key
        self.assertEqual(len(needles), 3 + 6 + 6 + 2)
        self.assertEqual(find_leaks(self.server, needles), set())
        for name, needle in needles.items():  # the search itself works, however it is hidden
            for hidden in (b64(needle), needle.hex(), {"x": b64(json.dumps({"k": b64(needle)}).encode())}, b64(b"abc" + needle)):
                self.assertIn(name, find_leaks([self.server, hidden], needles))

    def check_removed(self, gone, remaining):
        old = self.send(self.alice, "before")
        grant = self.rotate(self.alice, self.without(gone), remaining)
        self.roster = self.without(gone)
        new = self.send(self.alice, "after")
        for p in remaining:
            self.reads(p, new, "after")
            self.assertTrue(self.reads(p, old, "before")["stale"])
        self.reads(remaining[0], self.send(remaining[1], "reply"), "reply")
        self.refused("removed", self.deliver, p=gone, upload=grant)
        self.cannot_read(gone, new)
        for ref, lock in grant["wraps"].items():
            with self.assertRaises(Exception):
                gone.actor.unseal(unb64(lock), framed("grant-wrap", sha256(unb64(grant["h"])), ref))
        self.refused("removed", gone.seal, fields={"type": "text"}, content={"text": "x"})
        self.reads(gone, old, "before")  # an honest limit: a key somebody has had cannot be taken back

    def test_removed_bot(self):
        self.check_removed(self.bot, [self.alice, self.bob])

    def test_removed_person(self):
        self.check_removed(self.bob, [self.alice, self.bot])

    def second_manager(self):
        mallory = self.person(self.other_lang, "mallory")
        self.roster = self.roster + [mallory.entry(True)]
        self.join(mallory, self.rotate(self.alice, self.roster, self.members))
        return mallory

    def test_removed_manager(self):
        mallory = self.second_manager()
        self.check_removed(mallory, self.members)
        last = json.loads(unb64(self.server["grants"][-1]["h"]))
        fake = mallory.actor.grant(self.roster + [mallory.entry(True)], epoch=last["epoch"] + 1, prev=b64(sha256(unb64(self.server["grants"][-1]["h"]))))
        for p in self.members:
            self.refused("issuer_not_in_roster", p.accept, delivery=fake.to(p.ref))
        self.reads(self.bob, self.send(self.alice))

    def test_new_member_reads_the_past_only_with_history(self):
        old, first = self.send(self.alice, "before"), self.server["grants"][0]
        carols = [self.person(lang, "carol " + lang) for lang in ("js", "py")]
        helper = self.person(self.other_lang, "helper", "bot")
        self.roster = self.roster + [c.entry() for c in carols] + [helper.entry()]
        grant = self.rotate(self.alice, self.roster, self.members)
        new = self.send(self.alice, "after")
        for p in carols + [helper]:
            self.join(p, grant)
            self.reads(p, new, "after")
            self.cannot_read(p, old)
            self.refused("no_wrap", p.accept_history, delivery=p.for_member(upload=first, ref=p.ref))
        self.refused("not_allowed", self.alice.make_history, epoch=1, to=helper.ref)
        self.refused("not_allowed", self.bob.make_history, epoch=1, to=carols[0].ref)
        made = [self.alice.make_history(epoch=1, to=c.ref) for c in carols]
        for i, carol in enumerate(carols):
            with self.subTest(newcomer=carol.lang):
                past = carol.for_member(upload=first, ref=carol.ref)
                self.refused("wrong_history", carol.accept_history, delivery=past, history=made[1 - i])
                carol.accept_history(delivery=past, history=made[i])
                self.assertTrue(self.reads(carol, old, "before")["stale"])

    def test_second_manager_hands_on_the_past(self):
        """mallory only knows epoch 1 from alice's history, and gives it to carol after a restart."""
        old, first = self.send(self.alice, "before"), self.server["grants"][0]
        mallory = self.second_manager()
        mallory.accept_history(delivery=mallory.for_member(upload=first, ref=mallory.ref), history=self.alice.make_history(epoch=1, to=mallory.ref))
        mallory.load(saved=mallory.save())
        self.reads(mallory, old, "before")
        for lang in ("js", "py"):
            carol = self.person(lang, "carol " + lang)
            self.roster = self.roster + [carol.entry()]
            grant = self.rotate(mallory, self.roster, self.members + [mallory])
            self.join(carol, grant)
            epochs = [json.loads(unb64(u["h"]))["epoch"] for u in self.server["grants"]]
            for epoch in range(epochs[-1] - 1, 0, -1):
                past = carol.for_member(upload=self.server["grants"][epoch - 1], ref=carol.ref)
                carol.accept_history(delivery=past, history=mallory.make_history(epoch=epoch, to=carol.ref))
            self.reads(carol, old, "before")
            self.members.append(carol)

    def test_new_keys_for_a_member(self):
        for lang in ("js", "py"):
            with self.subTest(new_bob=lang):
                self.setUp()
                old, first = self.send(self.alice, "before"), self.server["grants"][0]
                self.bot.pin(ref=self.bob.ref, fp=self.bot.fingerprint(contact=self.bob.contact))
                new_bob = self.person(lang, "bob")
                roster = [self.roster[0], new_bob.entry(), self.roster[2]]
                self.refused("not_verified", self.alice.prepare, roster=roster)
                grant = self.rotate(self.alice, roster, [self.alice])
                self.refused("fingerprint_mismatch", self.deliver, p=self.bot, upload=grant)
                self.refused("own_key_mismatch", self.deliver, p=self.bob, upload=grant)
                self.bot.pin(ref=self.bob.ref, fp=self.bot.fingerprint(contact=new_bob.contact))
                self.deliver(self.bot, grant)
                self.join(new_bob, grant)
                new = self.send(self.alice, "after")
                self.reads(new_bob, new, "after")
                self.reads(self.alice, self.send(new_bob, "it is me"), "it is me")
                self.cannot_read(self.bob, new)
                self.cannot_read(new_bob, old)
                past = new_bob.for_member(upload=first, ref=new_bob.ref)
                self.refused("unwrap_failed", new_bob.accept_history, delivery=past)  # that lock is for the old key
                new_bob.accept_history(delivery=past, history=self.alice.make_history(epoch=1, to=new_bob.ref))
                self.reads(new_bob, old, "before")

    def test_race_of_two_managers(self):
        """Both sign epoch 3. The server takes one; the other manager accepts it and signs the next."""
        mallory = self.second_manager()
        ours = self.alice.prepare(roster=self.without(self.bot))
        theirs = mallory.prepare(roster=self.roster)
        self.assertEqual(self.alice.prepare(roster=self.without(self.bot)), ours)  # the reply got lost: the same again
        self.publish(theirs, self.members + [mallory])
        self.assertIsNone(self.alice.pending())
        next_ = self.alice.prepare(roster=self.without(self.bot))
        self.assertEqual(json.loads(unb64(next_["h"]))["epoch"], 4)
        self.publish(next_, [self.alice, self.bob, mallory])
        self.reads(mallory, self.send(self.alice))
        # The one that lost is a real signature for good: whoever gets it now sees a fork.
        self.refused("fork", self.deliver, p=self.bob, upload=ours)

    def test_forged_grants(self):
        first = self.server["grants"][0]
        previous = self.alice.actor.grant(self.roster)
        previous.hash = b64(sha256(unb64(first["h"])))
        server, eve = Actor("server"), Actor("eve")
        fake_alice = Actor("alice", secret=server.secret)
        with_eve = self.roster + [eve.entry(True)]
        cases = [("bad_signature", fake_alice.grant([fake_alice.entry(True)] + self.roster[1:], previous)),
                 ("issuer_not_in_roster", eve.grant(with_eve, previous)), ("bot_cannot_issue", self.bot.actor.grant(self.roster, previous))]
        for roster in (self.roster, with_eve, [self.roster[0], self.bob.entry(True), self.roster[2]], self.roster[:2]):
            cases.append(("not_allowed", self.bob.actor.grant(roster, previous)))
        for i, (code, grant) in enumerate(cases):
            for p in self.members[:2]:
                with self.subTest(case=i, receiver=p.lang):
                    self.refused(code, p.accept, delivery=grant.to(p.ref))
        real = self.alice.prepare(roster=self.roster)
        header = json.loads(unb64(real["h"]))
        for p in self.members[:2]:
            good = p.for_member(upload=real, ref=p.ref)
            for name, changes in {"added": {"roster": sorted(with_eve, key=ref_of)}, "promoted": {"roster": sorted(
                    [self.roster[0], self.bob.entry(True), self.roster[2]], key=ref_of)}, "key_id": {"key_id": ZERO}}.items():
                with self.subTest(changed=name, receiver=p.lang):
                    self.refused("bad_signature", p.accept, delivery={**good, "h": b64(canon({**header, **changes}))})
            self.refused("bad_signature", p.accept, delivery={**good, "s": flip(good["s"])})
            self.refused("key_id_mismatch", p.accept, delivery={**good, "w": wrap(p.contact, sha256(unb64(real["h"])), bytes(32))})
            self.refused("unwrap_failed", p.accept, delivery={**good, "w": first["wraps"][p.ref]})
        self.publish(real, self.members)

    def test_member_cannot_write_as_another(self):
        """bob and the bot have the channel key, and that is not enough."""
        upload = self.server["grants"][0]
        grant = self.alice.actor.grant(self.roster)
        grant.raw, grant.h, grant.hash = unb64(upload["h"]), upload["h"], b64(sha256(unb64(upload["h"])))
        grant.header, grant.key = json.loads(grant.raw), self.bob.actor.channel_key({**upload, "w": upload["wraps"][self.bob.ref]})
        self.reads(self.alice, self.bob.actor.message(grant), "hello")
        for forger, victim in ((self.bob, self.alice), (self.alice, self.bob), (self.bot, self.alice)):
            message = forger.actor.message(grant, sender=victim.id, device=None, row={"sender_kind": "person"})
            for p in self.members:
                self.refused("bad_signature", p.open, **message)
        # alice's ciphertext under bob's own header: the signature is right, the encryption is bound to her header.
        original = self.send(self.alice)["envelope"]
        header = {**json.loads(unb64(original["h"])), "sender": self.bob.id}
        h, n, ct = canon(header), unb64(original["n"]), unb64(original["ct"])
        stolen = {**original, "h": b64(h), "s": self.bob.actor.sign("message-sig", h, n, ct)}
        row = {**self.server["messages"][-1]["row"], "sender": self.bob.id}
        for p in self.members:
            self.refused("decrypt_failed", p.open, row=row, envelope=stolen)

    def test_changed_message(self):
        message = self.send(self.alice, mentions=[self.bot.id])
        header = json.loads(unb64(message["envelope"]["h"]))
        for name, change in {"ct": {"ct": flip(message["envelope"]["ct"])}, "n": {"n": flip(message["envelope"]["n"])},
                             "s": {"s": flip(message["envelope"]["s"])}, "mentions": {"h": b64(canon({**header, "mentions": []}))},
                             "time": {"h": b64(canon({**header, "sent_at": SENT}))}}.items():
            row = {**message["row"], "mentions": [] if name == "mentions" else message["row"]["mentions"]}
            for p in self.members:  # the server changes its own columns too
                with self.subTest(changed=name, receiver=p.lang):
                    self.refused("bad_signature", p.open, row=row, envelope={**message["envelope"], **change})
        self.reads(self.bob, message)

    def test_removed_member_can_backdate_into_an_old_epoch(self):
        """Known limit: with the help of the server, somebody who was removed can still write into the epoch they knew.

        A web page shows it as late (stale), and a bot does not act on it.
        """
        self.rotate(self.alice, self.without(self.bob), [self.alice, self.bot])
        message = self.send(self.bob, "written after the removal", mentions=[self.bot.id])
        self.assertTrue(self.reads(self.alice, message, "written after the removal")["stale"])
        self.refused("stale_epoch", self.bot.handle, now=self.now(message), **message)

    def test_removed_manager_can_fool_somebody_until_the_real_grant_is_seen(self):
        """Known limit: a removed manager and the server together can lead one device onto another branch.

        A real message is refused with a code that makes the page warn. The real grant halts the channel.
        """
        for lang in ("js", "py"):
            with self.subTest(victim=lang):
                self.setUp()
                mallory = self.second_manager()
                witness = self.person(lang, "witness")
                self.roster = self.roster + [witness.entry()]
                self.join(witness, self.rotate(self.alice, self.roster, self.members + [mallory]))
                fork = mallory.prepare(roster=self.roster)
                for p in (witness, mallory):
                    self.deliver(p, fork)
                self.reads(witness, self.send(mallory))  # fooled
                real = self.rotate(self.alice, self.without(mallory), [self.alice])
                self.refused("grant_mismatch", witness.open, **self.send(self.alice))
                self.assertFalse(witness.info()["forked"])
                self.refused("fork", self.deliver, p=witness, upload=real)
                self.refused("forked", witness.seal, fields={"type": "text"}, content={"text": "x"})

    def test_start_again_after_a_fork(self):
        """Two honest managers sign the same epoch, and the server shows the one that lost later. All of 3.3's recovery."""
        mallory = self.second_manager()
        everybody = self.members + [mallory]
        lost, won = self.alice.prepare(roster=self.roster), mallory.prepare(roster=self.roster)
        self.publish(won, everybody)
        number = json.loads(unb64(won["h"]))["epoch"]
        message = self.send(self.alice, mentions=[self.bot.id])
        self.bot.handle(now=self.now(message), **message)
        for p in everybody:
            self.refused("fork", self.deliver, p=p, upload=lost)
            self.assertEqual(p.info()["fork"], {"epoch": number, "issuer": self.alice.id})
            p.load(saved=p.save())
            self.refused("forked", p.seal, fields={"type": "text"}, content={"text": "x"})
            self.refused("forked", p.code)
        # mallory gives everybody the code outside of Botdle, and uses it as well.
        code = mallory.restart_code()
        for p in everybody:
            info, pins = p.info(), p.save()["pins"]
            self.refused("rollback", p.join, code=p.encode_code(data={"channel": CHANNEL, "epoch": number - 1, "grant": ZERO}),
                         pins=pins, seen=info["seen"], at_least=info["latest"])
            p.join(code=code, pins=pins, seen=info["seen"], at_least=info["latest"])
            self.refused("anchor_mismatch", self.deliver, p=p, upload=lost)
            self.deliver(p, won)
            self.refused("rollback", self.deliver, p=p, upload=lost)
        late_history = mallory.actor.history(mallory.actor.grant([], raw=lambda _: unb64(lost["h"])), self.bob.contact)
        self.refused("epoch_gap", self.bob.accept_history, delivery=self.bob.for_member(upload=lost, ref=self.bob.ref), history=late_history)
        for p in everybody:
            for old in self.server["grants"][number - 2::-1]:
                if ref_of(p.contact) in old["wraps"]:
                    p.accept_history(delivery=p.for_member(upload=old, ref=p.ref))
            self.refused("rollback", self.deliver, p=p, upload=lost)
            p.load(saved=p.save())
            self.reads(p, message)
        self.refused("replay", self.bot.handle, now=self.now(message), **message)
        fresh = self.send(self.alice, mentions=[self.bot.id])
        self.bot.handle(now=self.now(fresh), **fresh)
        for manager in (self.alice, mallory):  # and the next epochs follow, still without a halt
            self.rotate(manager, self.roster, everybody)
            for p in everybody:
                self.refused("rollback", self.deliver, p=p, upload=lost)
                self.reads(p, self.send(manager))

    def test_recovery_on_a_new_device(self):
        """Recovery code or passkey → identity → state → the newest grant from the state → back through the past."""
        old, first = self.send(self.alice, "long ago"), self.server["grants"][0]
        second = self.rotate(self.alice, self.roster, self.members)
        for owner in (self.alice, self.bob):
            made = owner.create_backup(id=owner.id, secret=owner.secret)
            blob = owner.seal_state(state={"version": 5, "pins": self.pins, "channels": [owner.decode_code(text=owner.code())]})
            asked = {"id": owner.id, "passkey": PASSKEY, "prf": b64(PRF)}
            copy = owner.create_passkey_backup(**asked, secret=owner.secret)
            for lang, way in (("js", "code"), ("py", "code"), ("js", "passkey"), ("py", "passkey")):
                with self.subTest(backup=owner.lang, restore=lang, way=way):
                    fresh = Worker.lend(self, lang)
                    self.assertEqual(fresh.restore(id=owner.id, code=made["code"], backup=made["backup"]) if way == "code"
                                     else fresh.restore_passkey(**asked, backup=copy),
                                     {"contact": owner.contact, "secret": owner.secret})
                    self.refused("rollback", fresh.open_state, blob=blob, known_version=6)
                    state = fresh.open_state(blob=blob)
                    self.assertEqual((state["version"], state["pins"]), (5, self.pins))
                    fresh.join(code=fresh.encode_code(data=state["channels"][0]), pins=state["pins"])
                    self.refused("anchor_mismatch", fresh.accept, delivery=fresh.for_member(upload=first, ref=owner.ref))
                    fresh.accept(delivery=fresh.for_member(upload=second, ref=owner.ref))
                    fresh.accept_history(delivery=fresh.for_member(upload=first, ref=owner.ref))
                    self.assertEqual(fresh.open(**old)["content"]["text"], "long ago")
                    envelope = fresh.seal(fields={"type": "text"}, content={"text": "new device"})
                    header = json.loads(unb64(envelope["h"]))
                    row = {k: header[k] for k in ("channel", "id", "sender", "type", "reply_to", "mentions", "due_at", "reassigns")}
                    self.reads(self.bot, {"row": {**row, "sender_kind": "person"}, "envelope": envelope}, "new device")
        # Known limit: a new device cannot know that a newer state exists. A device with a memory does.
        older = self.bob.seal_state(state={"version": 4, "pins": {}, "channels": []})
        self.assertEqual(self.bob.open_state(blob=older)["version"], 4)
        self.refused("rollback", self.bob.open_state, blob=older, known_version=5)

    def test_identity_from_storage_still_works(self):
        """The identity object of the web module survives the copy a browser makes when it stores it."""
        js = self.alice if self.alice.lang == "js" else self.bob
        js.use_clone()
        js.load(saved=js.save())
        for p in self.members:
            self.reads(p, self.send(js))
            self.reads(js, self.send(p))


class IssuerJs(Story, Case):
    issuer_lang, other_lang = "js", "py"


class IssuerPython(Story, Case):
    issuer_lang, other_lang = "py", "js"


class Vectors(Case):
    """vectors.json: fixed data, so that the format cannot drift even when both modules change together."""

    FILE = json.loads((HERE / "vectors.json").read_text(encoding="utf-8"))

    def test_known_answers(self):
        import make_vectors
        self.assertEqual(json.loads(json.dumps(make_vectors.known_answers())), self.FILE["known"])

    def test_passkey_is_asked_with_the_documented_input(self):
        """2.6: with another input every passkey would give another result, and no copy would open again."""
        source = (HERE.parents[1] / "web/e2e/prf.js").read_text(encoding="utf-8")
        asked = re.findall(r'"(botdle-e2e/[^"]*)"', source)
        self.assertEqual(asked, [self.FILE["known"]["passkey"]["prf_input"]])

    def test_cases_in_both_languages(self):
        import make_vectors
        for case in self.FILE["cases"]:
            for lang in ("js", "py"):
                worker = Worker.lend(self, lang)
                for i, step in enumerate(case["steps"]):
                    with self.subTest(case=case["name"], step=step.get("name", i), lang=lang):
                        reply = worker.reply(step["op"], make_vectors.arguments(self.FILE, step))
                        self.assertNotIn("crash", reply)
                        if "error" in step:
                            self.assertEqual(reply.get("error", "(accepted)"), step["error"])
                            REFUSED[lang].add(step["error"])
                        else:
                            self.assertNotIn("error", reply)
                            if "ok" in step:
                                self.assertEqual(reply["ok"], step["ok"])

    def test_vectors_were_made_by_both(self):
        made = [case["made_by"] for case in self.FILE["cases"]]
        self.assertEqual(made.count("js"), made.count("py"))
        self.assertGreater(made.count("js"), 3)

    def test_no_private_key_is_stored(self):
        import make_vectors
        needles = {name + " " + use: unb64(make_vectors.actor(name).secret[use]["d"]) for name in self.FILE["known"]["people"] for use in ("enc", "sig")}
        self.assertEqual(find_leaks(self.FILE, needles), set())

    def test_official_hpke_vectors(self):
        """RFC 9180: the exact suite of the document, and the one the RFC prints for P-256 (AES-128-GCM)."""
        vectors = json.loads((HERE / "rfc9180-vectors.json").read_text())
        self.assertEqual([v["aead_id"] for v in vectors], [1, 2])
        for lang in ("js", "py"):
            for v in vectors:
                with self.subTest(lang=lang, aead=v["aead_id"]):
                    self.assertEqual(Worker.lend(self, lang).hpke_vector(**{k: x for k, x in v.items() if k != "pt"}), v["pt"])


def write_codes():
    folder = os.environ.get("E2E_CODES")
    if folder:
        pathlib.Path(folder, str(os.getpid()) + ".json").write_text(json.dumps({k: sorted(v) for k, v in REFUSED.items()}))


def check_codes(folder):
    """Every code of section 7 has to have come from each module at least once in the whole run."""
    runs = [json.loads(p.read_text()) for p in pathlib.Path(folder).glob("*.json")]
    missing = {lang: sorted(CODES - {code for run in runs for code in run[lang]}) for lang in ("js", "py")}
    if any(missing.values()):
        sys.exit("codes of section 7 that no test got: %s" % missing)
    print("all %d codes of section 7 were given by both modules" % len(CODES))


atexit.register(write_codes)

if __name__ == "__main__":
    if sys.argv[1:2] == ["--codes"]:
        os.environ.pop("E2E_CODES", None)
        check_codes(sys.argv[2])
    else:
        unittest.main()
