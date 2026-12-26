"""Writes vectors.json. Needed only when the format itself changes: run it with the Python of tests/e2e/.venv.

known  exact answers that follow from the document alone
cases  one person or bot each, with commands for worker.mjs / worker.py and the expected reply. Cases with
       made_by js or py hold signatures and ciphertexts that this module made, and both have to open them.

{"$": "name"} in an argument stands for an entry of `shared`. No private key is in the file. The scalar of a test key
is SHA-256 of a labelled text: "botdle-e2e test only/<name>/enc" and "…/sig".
"""
import json
import sys

from kit import (DAY, HERE, PASSKEY, PRF, SENT, SENT_MS, Actor, Worker, b64, canon, channel_code, framed, hkdf, key_id, pad,
                 ref_of, safety_number, sha256, uid, unb64)

CHANNEL, OTHER = uid("channel"), uid("other channel")
KINDS = {"alice": "person", "bob": "person", "carol": "person", "bot": "bot"}
CODE = Actor("bob").recovery()[0]  # always the same: base32 of "botdle-test-only-20b"
ROW = ("channel", "id", "sender", "type", "reply_to", "mentions", "due_at", "reassigns")


def actor(name):
    return Actor(name, KINDS[name])


def channel_key(n):
    return sha256(b"botdle-e2e test only/channel key %d" % n)


def known_answers():
    people = {}
    for name in KINDS:
        a = actor(name)
        people[name] = {"contact": a.contact, "ref": a.ref, "fingerprint": a.fp, "safety_number": safety_number(a.fp)}
    grant = first_grant()
    header = grant.header
    text = {"text": "你好 🎉", "task": None, "files": []}
    return {
        "people": people,
        "framed": [{"label": label, "parts": [p.hex() for p in parts], "bytes": framed(label, *parts).hex()} for label, parts in (
            ("message-aad", []), ("message-aad", [b""]), ("grant-wrap", [bytes(32), b"ref"]), ("message-sig", [b"a", b"", b"bc" * 200]))],
        "key_id": [{"key": "SHA-256 of 'botdle-e2e test only/channel key %d'" % n, "key_id": key_id(channel_key(n))} for n in (1, 2)],
        "grant": {"header": canon(header).decode(), "hash": b64(sha256(canon(header))),
                  "channel_code": channel_code(CHANNEL, 1, b64(sha256(canon(header))))},
        "message_header": canon(message_header(grant)).decode(),
        "recovery": {"code": CODE, "salt": b64(bytes(range(16))), "user": uid("bob"), "key": b64(
            hkdf(b"botdle-test-only-20b", framed("recovery", uid("bob")), bytes(range(16))))},
        "passkey": {"prf_input": "botdle-e2e/v1/passkey-prf", "user": uid("bob"), "passkey": PASSKEY, "prf": b64(PRF), "salt": b64(bytes(range(16))),
                    "key": b64(hkdf(PRF, framed("passkey", uid("bob"), sha256(unb64(PASSKEY))), bytes(range(16))))},
        "padding": [{"content": canon(text).hex(), "padded": pad(canon(text)).hex()}] + [
            {"content_length": n, "padded_length": len(pad(b"x" * n)), "padded_sha256": sha256(pad(b"x" * n)).hex()}
            for n in (0, 1, 255, 256, 511, 512, 1023, 1024, 131071, 131072, 262143)]}


def message_header(grant, sender="alice", **changes):
    a = actor(sender)
    return {"v": 1, "channel": CHANNEL, "epoch": grant.header["epoch"], "grant": grant.hash, "id": uid("message"), "sender": a.id,
            "device": a.device, "type": "text", "reply_to": None, "mentions": [], "due_at": None, "reassigns": None, "sent_at": SENT, **changes}


def roster(*names):
    return [actor(n).entry(manage=n in ("alice", "carol")) for n in names]


def first_grant():
    return actor("alice").grant(roster("alice", "bob"), key=channel_key(1))


# ---- reading the file ----

def arguments(file, step):
    """The arguments of a step with shared parts and test keys filled in."""
    def fill(x):
        if isinstance(x, dict):
            return fill(file["shared"][x["$"]]) if set(x) == {"$"} else {k: fill(v) for k, v in x.items()}
        return [fill(v) for v in x] if isinstance(x, list) else x

    args = fill(step.get("args", {}))
    if "person" in step:
        a = actor(step["person"])
        args.update(id=a.id, kind=a.kind, device=a.device, secret=a.secret)
    if "keys" in step:  # the keys of a person, with another public half
        secret = actor(step["keys"]["person"]).secret
        args["secret"] = {use: {**half, "pub": step["keys"].get(use, half["pub"])} for use, half in secret.items()}
    return args


# ---- making it ----

class Case:
    def __init__(self, name, made_by, person=None):
        self.data = {"name": name, "made_by": made_by, "steps": []}
        if person:
            self.data["steps"].append({"op": "import_identity", "person": person, "ok": actor(person).contact})

    def ok(self, op, expected=..., name=None, /, **args):
        self.data["steps"].append({**({"name": name} if name else {}), "op": op, "args": args, **({} if expected is ... else {"ok": expected})})
        return self

    def no(self, code, op, name=None, /, **args):
        self.data["steps"].append({**({"name": name} if name else {}), "op": op, "args": args, "error": code})
        return self

    def inside(self, grant, ref, epochs=()):
        self.ok("join", None, code=grant.code, pins={}).ok("accept", None, delivery=grant.to(ref))
        for g in epochs:
            self.ok("accept", None, delivery=g.to(ref))
        return self


def as_worker(lang, name):
    w = Worker(lang)
    a = actor(name)
    w.import_identity(id=a.id, kind=a.kind, device=a.device, secret=a.secret)
    return w


def row(envelope, kind):
    header = json.loads(unb64(envelope["h"]))
    return {**{k: header[k] for k in ROW}, "sender_kind": kind}


def made_by(lang):
    """A small channel where everything comes from one module."""
    alice, bob, carol, bot = [actor(n) for n in KINDS]
    a = as_worker(lang, "alice")
    first = a.create(channel=CHANNEL, roster=roster("alice", "bob", "bot"), pins={bob.ref: bob.fp, bot.ref: bot.fp})
    a.accept(delivery=a.for_member(upload=first, ref=alice.ref))
    code1 = a.code()
    task = {"text": "請看 🐻‍❄️", "task": {"goal": "整理 \"會議\" 紀錄\n", "done_when": ""}, "files": []}
    request = a.seal(fields={"id": uid("request"), "type": "task_request", "mentions": [bot.id], "due_at": SENT, "sent_at": SENT}, content=task)
    b = as_worker(lang, "bot")
    b.join(code=code1, pins={})
    b.accept(delivery=b.for_member(upload=first, ref=bot.ref))
    result = b.seal(fields={"id": uid("result"), "type": "task_result", "reply_to": uid("request"), "sent_at": SENT}, content={"text": "done"})
    a.pin(ref=carol.ref, fp=carol.fp)
    second = a.prepare(roster=roster("alice", "bob", "bot", "carol"))
    a.accept(delivery=a.for_member(upload=second, ref=alice.ref))
    code2 = a.code()
    text = a.seal(fields={"id": uid("text"), "type": "text", "sent_at": SENT}, content={"text": "x" * 300})
    history = a.make_history(epoch=1, to=carol.ref)
    opened = lambda envelope, kind, content, stale, verified=None: {
        "header": json.loads(unb64(envelope["h"])), "content": content, "sender_kind": kind, "stale": stale, "verified": verified}
    plain = lambda t: {"text": t, "task": None, "files": []}
    part = lambda upload, ref: {"h": upload["h"], "s": upload["s"], "w": upload["wraps"].get(ref)}
    asked = {"row": row(request, "person"), "envelope": request}

    cases = [Case("a person reads, " + lang, lang, "bob").ok("decode_code", json.loads(json.dumps(b.decode_code(text=code1))), text=code1)
             .ok("join", None, code=code1, pins={alice.ref: alice.fp}).ok("accept", None, delivery=part(first, bob.ref))
             .ok("open", opened(request, "person", task, False, True), **asked)
             .ok("open", opened(result, "bot", plain("done"), False), row=row(result, "bot"), envelope=result)
             .no("unknown_epoch", "open", row=row(text, "person"), envelope=text)
             .ok("accept", None, delivery=part(second, bob.ref)).ok("code", code2)
             .ok("open", opened(text, "person", plain("x" * 300), False, True), row=row(text, "person"), envelope=text)
             .ok("open", opened(request, "person", task, True, True), **asked)
             .no("rollback", "accept", delivery=part(first, bob.ref)),
             Case("a bot acts, " + lang, lang, "bot").ok("join", None, code=code1, pins={}).ok("accept", None, delivery=part(first, bot.ref))
             .no("too_old", "handle", now=SENT_MS + 7 * DAY, **asked).no("from_future", "handle", now=SENT_MS - DAY, **asked)
             .ok("handle", opened(request, "person", task, False), now=SENT_MS, human_only=True, **asked)
             .no("replay", "handle", now=SENT_MS, **asked)
             .no("not_addressed", "handle", now=SENT_MS, row=row(result, "bot"), envelope=result),
             Case("a newcomer gets the past, " + lang, lang, "carol").ok("join", None, code=code2, pins={}).ok("accept", None, delivery=part(second, carol.ref))
             .no("unknown_epoch", "open", **asked).no("no_wrap", "accept_history", delivery=part(first, carol.ref))
             .ok("accept_history", None, delivery=part(first, carol.ref), history=history)
             .ok("open", opened(request, "person", task, True), **asked)]

    made = a.create_backup(id=bob.id, secret=bob.secret)
    w = as_worker(lang, "bob")
    state = {"version": 7, "pins": {bot.ref: bot.fp, alice.ref: alice.fp}, "channels": [b.decode_code(text=code2)]}
    blob = w.seal_state(state=state)
    # The restored private keys would be in the reply, so only a following use of them is compared.
    cases.append(Case("recovery and state, " + lang, lang).ok("restore", id=bob.id, code=made["code"], backup=made["backup"])
                 .ok("contact", bob.contact).ok("open_state", state, blob=blob).ok("open_state", state, blob=blob, known_version=7)
                 .no("rollback", "open_state", blob=blob, known_version=8)
                 .no("recovery_failed", "restore", id=alice.id, code=made["code"], backup=made["backup"])
                 .no("recovery_failed", "restore", id=bob.id, code=CODE, backup=made["backup"]))
    who = {"id": bob.id, "passkey": PASSKEY, "prf": b64(PRF)}
    copy = a.create_passkey_backup(**who, secret=bob.secret)
    cases.append(Case("passkey copy, " + lang, lang).ok("restore_passkey", **who, backup=copy).ok("contact", bob.contact).ok("open_state", state, blob=blob)
                 .no("recovery_failed", "restore_passkey", "another user", **{**who, "id": alice.id}, backup=copy)
                 .no("recovery_failed", "restore_passkey", "another passkey", **{**who, "passkey": b64(b"another passkey")}, backup=copy)
                 .no("recovery_failed", "restore_passkey", "another PRF result", **{**who, "prf": b64(sha256(PRF))}, backup=copy)
                 .no("malformed", "restore_passkey", "a recovery backup", **who, backup=made["backup"])
                 .no("malformed", "restore", "as a recovery backup", id=bob.id, code=made["code"], backup=copy))
    for worker in (a, b, w):
        worker.proc.stdin.close()
        worker.proc.wait()
    return cases


def replace(old, new):
    def change(data):
        assert old in data, old
        return data.replace(old, new, 1)
    return change


def refused():
    alice, bob, carol, bot = [actor(n) for n in KINDS]
    people = roster("alice", "bob")
    one = first_grant()
    good = canon({"text": "hello", "task": None, "files": []})
    headers = {"space": replace(b'"v":1', b'"v": 1'), "newline at the end": lambda d: d + b"\n", "1.0": replace(b'"v":1', b'"v":1.0'),
               "1e0": replace(b'"v":1', b'"v":1e0'), "duplicate field": replace(b'"v":1', b'"v":1,"v":1'), "escape": replace(b'"v"', b'"\\u0076"'),
               "byte order mark": lambda d: b"\xef\xbb\xbf" + d, "extra field": lambda d: d[:-1] + b',"extra":1}',
               "NaN": replace(b'"v":1', b'"v":NaN'), "v is true": replace(b'"v":1', b'"v":true'), "v is 0": replace(b'"v":1', b'"v":0'),
               "not UTF-8": replace(b'"v":1', b'"v":1,"\xff":1')}
    newer = {"v is 2": replace(b'"v":1', b'"v":2'), "v is 2 and everything else is new": lambda d: b'{"news":[1.5],"v":2,"epoch":"x"}',
             "v is 2.0": replace(b'"v":1', b'"v":2.0'), "v is 1e30": replace(b'"v":1', b'"v":1e30')}

    grants = Case("refused grants", "tools", "bob").inside(one, bob.ref)
    messages = Case("refused messages", "tools", "bob").inside(one, bob.ref)
    state = {"v": 1, "user": bob.id, "version": 3, "pins": [{"ref": alice.ref, "fingerprint": alice.fp}], "channels": []}
    backups = Case("refused backups and states", "tools", "bob").ok(
        "open_state", {"version": 3, "pins": {alice.ref: alice.fp}, "channels": []}, blob=bob.state_blob(state))
    backups.ok("fingerprint", bob.fp, contact=bob.contact)
    who = {"id": bob.id, "passkey": PASSKEY, "prf": b64(PRF)}
    backups.ok("restore_passkey", **who, backup=bob.passkey_copy())
    for code, changes in (("malformed", headers), ("unsupported_version", newer)):
        for name, change in changes.items():
            grants.no(code, "accept", name, delivery=alice.grant(people, one, raw=change).to(bob.ref))
            messages.no(code, "open", name, **alice.message(one, header_raw=change))
            backups.no(code, "open_state", "state: " + name, blob=bob.state_blob(state, raw=change))
            backups.no(code, "restore", "recovery: " + name, id=bob.id, code=CODE, backup=bob.recovery(raw=change)[1])
            backups.no(code, "restore_passkey", "passkey copy: " + name, **who, backup=bob.passkey_copy(raw=change))

    deep = lambda depth: b"[" * (depth - 1) + b"]" * (depth - 1)
    for depth, code, files_code in ((16, "unsupported_version", "unsupported_files"), (17, "malformed", "malformed")):
        name = "nesting of %d in version 2" % depth
        grants.no(code, "accept", name, delivery=alice.grant(people, one, raw=lambda d: b'{"v":2,"x":' + deep(depth) + b"}").to(bob.ref))
        messages.no(code, "open", name, **alice.message(one, header_raw=lambda d: b'{"v":2,"x":' + deep(depth) + b"}"))
        messages.no(files_code, "open", "nesting of %d in files" % depth, **alice.message(
            one, b'{"text":"[[","task":null,"files":' + deep(depth) + b"}"))
    grants.no("unsupported_version", "accept", "version 2 with infinity", delivery=alice.grant(
        people, one, raw=lambda d: b'{"v":2,"x":1e400}').to(bob.ref))
    grants.no("unsupported_version", "accept", "version 2 with another signature", delivery=alice.grant(people, one, v=2).to(bob.ref, s="AA"))
    one_key = {**bob.contact, "sig": bob.contact["enc"]}
    backups.no("bad_key", "fingerprint", "one key for both", contact=one_key)
    backups.no("malformed", "fingerprint", "one field more", contact=people[0])
    backups.no("recovery_failed", "restore", "one key for both", id=bob.id, code=CODE, backup=bob.recovery(sig=bob.secret["enc"])[1])

    longest = b64(b"\xff" * 1023)
    backups.ok("restore_passkey", ..., "passkey of 1023 byte", **{**who, "passkey": longest}, backup=bob.passkey_copy(passkey=longest))
    backups.no("recovery_failed", "restore_passkey", "key without the passkey", **who, backup=bob.passkey_copy(info=framed("passkey", bob.id)))
    backups.no("unsupported_version", "restore_passkey", "version 2", **who, backup={**bob.passkey_copy(), "v": 2})
    for code, name, passkey in (("malformed", "empty", ""), ("too_large", "1024 byte", b64(bytes(1024)))):
        backups.no(code, "restore_passkey", "passkey of " + name, **{**who, "passkey": passkey}, backup=bob.passkey_copy(outer={"passkey": passkey}))

    for use in ("enc", "sig"):  # some browsers import such a pair without a word
        half = bob.secret[use]
        point = unb64(half["pub"])
        mirrored = point[:33] + (2 ** 256 - 2 ** 224 + 2 ** 192 + 2 ** 96 - 1 - int.from_bytes(point[33:], "big")).to_bytes(32, "big")
        for name, pub in (("of carol", carol.secret[use]["pub"]), ("mirrored", b64(mirrored))):
            backups.no("recovery_failed", "restore", "%s: public key %s" % (use, name), id=bob.id, code=CODE,
                       backup=bob.recovery(**{use: {**half, "pub": pub}})[1])
            backups.no("recovery_failed", "restore_passkey", "passkey copy, %s: public key %s" % (use, name), **who,
                       backup=bob.passkey_copy(**{use: {**half, "pub": pub}}))
            backups.no("bad_key", "create_backup", "%s: public key %s, to make" % (use, name), id=bob.id)
            backups.data["steps"][-1]["keys"] = {"person": "bob", use: pub}

    backwards = lambda data: canon(dict(reversed(list(json.loads(data).items()))))
    for code, name, change in (("unsupported_type", "new type", {"type": "poll"}), ("too_large", "epoch 2147483648", {"epoch": 2147483648}),
                               ("too_large", "101 mentions", {"mentions": [uid("many %d" % i) for i in range(101)]})):
        messages.no(code, "open", name + ", right order", **alice.message(one, **change))
        messages.no("malformed", "open", name + ", other order", **alice.message(one, header_raw=backwards, **change))
    grants.no("malformed", "accept", "epoch 2147483648, other order", delivery=alice.grant(people, one, epoch=2147483648, raw=backwards).to(bob.ref))
    backups.no("malformed", "open_state", "epoch 2147483648, other order", blob=bob.state_blob(
        {**state, "channels": [{"channel": CHANNEL, "epoch": 2147483648, "grant": one.hash}]}, raw=backwards))
    long = alice.message(one)
    for code, name, text in (("too_large", "too long", "A" * 11000), ("malformed", "too long, not base64url", "A" * 10999 + "=")):
        messages.no(code, "open", "header " + name, row=long["row"], envelope={**long["envelope"], "h": text})

    eve_like = Actor("eve")
    off_curve = b64(b"\x04" + bytes(63) + b"\x01")
    for code, name, grant in (
        ("bad_key", "one key for both", alice.grant([people[0], {**one_key, "manage": False}], one)),
        ("bad_key", "off the curve", alice.grant([people[0], {**people[1], "enc": off_curve}], one)),
        ("malformed", "roster not sorted", alice.grant(sorted(people, key=ref_of)[::-1], one, sort=False)),
        ("malformed", "nobody manages", alice.grant([{**m, "manage": False} for m in people], one)),
        ("malformed", "key_id of 31 bytes", alice.grant(people, one, key_id=b64(bytes(31)))),
        ("malformed", "epoch 0", alice.grant(people, one, epoch=0)), ("too_large", "epoch 2147483648", alice.grant(people, one, epoch=2147483648)),
        ("wrong_channel", "another channel", alice.grant(people, one, channel=OTHER)), ("epoch_gap", "epoch 3", alice.grant(people, one, epoch=3)),
        ("rollback", "the same again", one), ("issuer_not_in_roster", "outsider", eve_like.grant(people, one)),
        ("not_allowed", "bob does not manage", bob.grant(people, one)),
        ("bad_signature", "another key", eve_like.grant(people, one, issuer=alice.id)),
        ("own_key_mismatch", "another key for bob", alice.grant([people[0], {**people[1], "enc": carol.contact["enc"]}], one))):
        grants.no(code, "accept", name, delivery=grant.to(bob.ref))
    two = alice.grant(people, one)
    grants.no("no_wrap", "accept", delivery=two.to(bob.ref, w=None))
    grants.no("unwrap_failed", "accept", delivery=two.to(bob.ref, w=one.wraps[bob.ref]))
    grants.no("key_id_mismatch", "accept", delivery=two.to(bob.ref, w=alice.grant(people, raw=lambda d: two.raw).wraps[bob.ref]))
    grants.no("unwrap_failed", "accept", "lock starts with 06", delivery=two.to(bob.ref, w=b64(b"\x06" + unb64(two.wraps[bob.ref])[1:])))
    grants.ok("accept", None, delivery=two.to(bob.ref))
    grants.no("rollback", "accept", "another epoch 1", delivery=alice.grant(people).to(bob.ref))
    grants.no("not_allowed", "accept", "another epoch 2 from somebody who does not manage", delivery=bob.grant(people, one).to(bob.ref))
    grants.no("fork", "accept", delivery=alice.grant(people, one).to(bob.ref))
    grants.no("forked", "accept", delivery=alice.grant(people, two).to(bob.ref))
    grants.no("forked", "code").ok("restart_code", two.code)
    grants.no("rollback", "join", code=one.code, pins={}, at_least=2)
    left = carol.grant(people, epoch=2, prev=one.hash)
    grants.inside(left, bob.ref).ok("restart_code", left.code)

    split = Case("another parent halts, removal is final", "tools", "bob").inside(one, bob.ref)
    split.no("prev_mismatch", "accept", delivery=alice.grant(people, one, prev=b64(bytes(32))).to(bob.ref))
    split.no("forked", "seal", fields={"type": "text"}, content={"text": "x"})
    split.inside(one, bob.ref).no("removed", "accept", delivery=alice.grant(roster("alice"), one).to(bob.ref))
    split.no("removed", "accept", delivery=two.to(bob.ref))

    past = Case("a manager who lies about the past", "tools", "bob")
    both = roster("alice", "bob", "carol")
    for code, name, fake in (("wrong_channel", "another channel", {"channel": OTHER, "epoch": 2, "prev": one.hash}),
                             ("epoch_gap", "epoch 9", {"epoch": 9, "prev": one.hash}), ("epoch_gap", "the same epoch", {"epoch": 3, "prev": one.hash})):
        old = carol.grant(both, **fake)
        now = carol.grant(both, epoch=3, prev=old.hash)
        past.inside(now, bob.ref).no(code, "accept_history", name, delivery=old.to(bob.ref))
        message = alice.message(now)
        past.ok("open", {"header": json.loads(unb64(message["envelope"]["h"])), "content": json.loads(good), "sender_kind": "person", "stale": False, "verified": None}, **message)

    padded = {"as it should be": None, "no 0x80": good + bytes(256 - len(good)), "other filler": pad(good)[:-1] + b"\x01", "bucket too large": pad(good, 512),
              "bucket too small": pad(good, 128), "no padding": good, "not a bucket": pad(good + b" " * 300, 768), "only zeros": bytes(256)}
    for name, block in padded.items():
        message = alice.message(one, padded=block) if block else alice.message(one, good)
        if block:
            messages.no("malformed", "open", "padding: " + name, **message)
        else:
            messages.ok("open", {"header": json.loads(unb64(message["envelope"]["h"])), "content": json.loads(good), "sender_kind": "person", "stale": False, "verified": None}, **message)
    files = {"text": "x", "task": None, "files": [{"id": uid("file")}]}
    for code, name, message in (
        ("unsupported_type", "new type", alice.message(one, type="poll")), ("unsupported_files", "files", alice.message(one, files)),
        ("malformed", "id in upper case", alice.message(one, id=uid("x").upper())), ("malformed", "due_at on text", alice.message(one, due_at=SENT)),
        ("malformed", "30 February", alice.message(one, sent_at="2030-02-30T00:00:00.000Z")),
        ("too_large", "32,001 characters", alice.message(one, {"text": "x" * 32001, "task": None, "files": []})),
        ("wrong_channel", "another channel", alice.message(one, channel=OTHER)), ("unknown_epoch", "epoch 2", alice.message(one, epoch=2)),
        ("sender_not_in_roster", "carol", carol.message(one)), ("bad_signature", "signed by carol", alice.message(one, signer=carol)),
        ("grant_mismatch", "another grant", alice.message(one, grant=b64(bytes(32)))),
        ("sender_not_in_roster", "another grant, from carol", carol.message(one, grant=b64(bytes(32)))),
        ("row_mismatch", "row", alice.message(one, row={"id": uid("x")})), ("decrypt_failed", "another key", alice.message(one, key=bytes(32)))):
        messages.no(code, "open", name, **message)

    codes = Case("channel codes", "tools").ok("decode_code", {"channel": CHANNEL, "epoch": 1, "grant": one.hash}, text=" " + one.code + "\r\n")
    codes.ok("encode_code", one.code, data={"channel": CHANNEL, "epoch": 1, "grant": one.hash})
    codes.no("unsupported_version", "decode_code", text="bdc2_" + one.code[5:]).no("bad_channel_code", "decode_code", text=one.code[:-1])
    codes.no("bad_channel_code", "decode_code", text=channel_code(CHANNEL, 0, one.hash)).no("bad_channel_code", "decode_code", text=one.code.upper())
    return [grants, messages, backups, split, past, codes]


def contacts():
    case = Case("fingerprints", "tools")
    for name in KINDS:
        a = actor(name)
        case.ok("fingerprint", a.fp, contact=a.contact).ok("safety_number", safety_number(a.fp), fp=a.fp).ok("ref_of", a.ref, contact=a.contact)
        case.ok("import_identity", contact=None).data["steps"][-1] = {"op": "import_identity", "person": name, "ok": a.contact}
    return case


def shorten(cases):
    """Moves long texts that come up more than once into `shared`."""
    count, shared = {}, {}

    def walk(x, visit):
        if isinstance(x, dict):
            return {k: walk(v, visit) for k, v in x.items()}
        return [walk(v, visit) for v in x] if isinstance(x, list) else visit(x)

    def look(x):
        if isinstance(x, str) and len(x) > 100:
            count[x] = count.get(x, 0) + 1
        return x

    def use(x):
        if isinstance(x, str) and count.get(x, 0) > 1:
            name = next((k for k, v in shared.items() if v == x), None) or "text %d" % (len(shared) + 1)
            shared[name] = x
            return {"$": name}
        return x

    for case in cases:
        for step in case["steps"]:
            walk(step.get("args", {}), look)
    for case in cases:
        for step in case["steps"]:
            if "args" in step:
                step["args"] = walk(step["args"], use)
    return shared


def main():
    cases = [c.data for c in [contacts()] + made_by("js") + made_by("py") + refused()]
    shared = shorten(cases)
    out = {"note": __doc__.split("\n\n", 1)[1].strip().split("\n"), "known": known_answers(), "shared": shared, "cases": cases}
    lines = json.dumps(out, ensure_ascii=False, indent=1)
    (HERE / "vectors.json").write_text(lines + "\n", encoding="utf-8")
    print("%d cases, %d steps, %d bytes" % (len(cases), sum(len(c["steps"]) for c in cases), len(lines)))


if __name__ == "__main__":
    sys.exit(main())
