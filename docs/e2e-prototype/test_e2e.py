"""跨語言測試：每個人都是獨立的 Node 或 Python 程序，只靠 JSON 往來。

每個測試跑兩個方向：發行者 alice 用 JS、其他人用 Python，以及反過來。
拒絕類測試一律比對確切的錯誤代碼，避免「因為別的原因失敗」也算通過。
"""
import base64
import binascii
import hashlib
import json
import pathlib
import subprocess
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent
COMMAND = {"js": ["node", str(HERE / "worker.mjs")], "py": [sys.executable, str(HERE / "worker.py")]}
CHANNEL = "channel-1"
TEXT = "明天下午三點開會，請先看附件 🐻‍❄️🎉"


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def flip(text):
    """改掉第一個位元組，仍是合法的 base64url。"""
    data = bytearray(unb64(text))
    data[0] ^= 1
    return b64(bytes(data))


def edit_header(h, **changes):
    return b64(json.dumps({**json.loads(unb64(h)), **changes}, ensure_ascii=False).encode())


def anchor_of(grant):
    """真實情境裡由可信任的人用伺服器以外的管道交給你。"""
    data = unb64(grant["h"])
    return {"epoch": json.loads(data)["epoch"], "hash": b64(hashlib.sha256(data).digest())}


BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"


def damage(value, vector):
    """依 malformed-vectors.json 的描述改壞一個物件。"""
    if "replace" in vector:
        return vector["replace"]
    if "delete" in vector:
        return {k: v for k, v in value.items() if k != vector["delete"]}
    if "base64" in vector:
        field, how = vector["base64"]
        text = value[field]
        if how == "trailing_bits":  # 位元組相同、最後一個字不同
            assert len(text) % 4 in (2, 3)
            text = text[:-1] + BASE64_CHARS[BASE64_CHARS.index(text[-1]) + 1]
        else:
            text = {"padding": text + "==", "newline": text + "\n", "plus": "+" + text[1:]}[how]
        return {**value, field: text}
    return {**value, **vector["set"]}


def damage_header(h, vector):
    data = unb64(h)
    if "channel_hex" in vector:  # 其他都合法，只有頻道名稱開頭多了這些位元組
        return b64(data.replace(b'"channel":"', b'"channel":"' + bytes.fromhex(vector["channel_hex"]), 1))
    if "text" in vector:
        assert vector["text"][0].encode() in data, vector["name"]
        return b64(data.replace(vector["text"][0].encode(), vector["text"][1].encode(), 1))
    return b64(json.dumps(damage(json.loads(data), vector), separators=(",", ":")).encode())


class Rejected(Exception):
    pass


class Person:
    """一個程序。person.op(...) 會送出指令；被協定拒絕時丟 Rejected(代碼)，其他錯誤直接讓測試壞掉。"""

    def __init__(self, test, lang, id=None, kind="person"):
        self.proc = subprocess.Popen(COMMAND[lang], stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8")
        test.addCleanup(self.close)
        self.id, self.lang = id, lang
        if id:
            self.pub = self.init(id=id, kind=kind)

    def close(self):
        self.proc.stdin.close()
        self.proc.wait(timeout=10)
        self.proc.stdout.close()

    def __getattr__(self, op):
        def call(**args):
            self.proc.stdin.write(json.dumps({"op": op, "args": args}) + "\n")
            self.proc.stdin.flush()
            reply = json.loads(self.proc.stdout.readline())
            if "crash" in reply:
                raise RuntimeError(reply["crash"])
            if "error" in reply:
                raise Rejected(reply["error"])
            return reply["ok"]
        return call

    def entry(self, manage=False):
        return {**self.pub, "manage": manage}


def find_leaks(dump, needles):
    """在整份伺服器資料裡找機密：原文、hex、base64，並把每個字串解開 base64 後再往內找。"""
    found = set()

    def scan(data):
        for name, needle in needles.items():
            forms = (needle, binascii.hexlify(needle), b64(needle).encode(), base64.b64encode(needle))
            if any(form in data for form in forms):
                found.add(name)

    def walk(value):
        if isinstance(value, dict):
            for k, v in value.items():
                walk(k), walk(v)
        elif isinstance(value, list):
            for v in value:
                walk(v)
        elif isinstance(value, str):
            scan(value.encode())
            try:
                data = unb64(value)
            except (ValueError, binascii.Error):
                return
            scan(data)
            try:
                walk(json.loads(data))
            except ValueError:
                pass

    walk(dump)
    return found


class Scenario:
    """alice（可管理）用一種語言；bob（不可管理）與機器人用另一種。"""

    issuer_lang = other_lang = None

    def setUp(self):
        self.alice = Person(self, self.issuer_lang, "alice")
        self.bob = Person(self, self.other_lang, "bob")
        self.bot = Person(self, self.other_lang, "bot", "bot")
        self.members = [self.alice, self.bob, self.bot]
        self.pins = {"alice": self.alice.fingerprint(pub=self.alice.pub)}
        self.server = {"directory": {p.id: p.pub for p in self.members}, "grants": [], "history": [],
                       "messages": [], "blobs": {}, "backups": {}}
        self.roster = [self.alice.entry(manage=True), self.bob.entry(), self.bot.entry()]
        first = self.grant(self.alice, self.roster)
        for p in self.members:
            self.join(p, first)
        self.server["grants"].append(first)

    # ---- 共用動作 ----

    def grant(self, issuer, roster, **override):
        last = self.alice.latest() if self.server["grants"] else {"epoch": 0, "hash": None}
        return issuer.create_grant(**{"channel": CHANNEL, "epoch": last["epoch"] + 1, "prev": last["hash"],
                                      "roster": roster, **override})

    def join(self, person, grant, pins=None):
        """第一次加入（或重新核對後重來）：錨定在指定的那一份通知。"""
        person.join(channel=CHANNEL, pins=self.pins if pins is None else pins, anchor=anchor_of(grant))
        person.accept(grant=grant)

    def rotate(self, issuer, roster, receivers):
        grant = self.grant(issuer, roster)
        for p in receivers:
            p.accept(grant=grant)
        self.server["grants"].append(grant)
        return grant

    def send(self, sender, text=TEXT, id=None, **extra):
        fields = {"id": id or "m%d" % (len(self.server["messages"]) + 1), "type": "message", "reply_to": None,
                  "mentions": [], "sent_at": "2030-01-02T03:04:05Z"}
        row = sender.seal(fields={**fields, **extra}, plaintext={"text": text})
        self.server["messages"].append(row)
        return row

    def reads(self, person, row, text=TEXT):
        self.assertEqual(person.open(row=row), {"text": text})

    def rejects(self, code, call, /, **args):
        with self.assertRaises(Rejected) as caught:
            call(**args)
        self.assertEqual(str(caught.exception), code)

    def everyone_rejects(self, code, op, people=None, /, **args):
        people = people or [self.alice, self.bob]
        self.assertEqual({p.lang for p in people}, {"js", "py"})  # 兩種實作都要擋
        for p in people:
            with self.subTest(receiver=p.lang):
                self.rejects(code, getattr(p, op), **args)

    # ---- 正常流程 ----

    def test_message_crosses_languages_both_ways(self):
        self.reads(self.bob, self.send(self.alice))
        self.reads(self.alice, self.send(self.bob, reply_to="m1", mentions=["bot"]))

    def test_two_people_and_bot_all_read(self):
        for sender in self.members:
            row = self.send(sender)
            for reader in self.members:
                self.reads(reader, row)

    def test_both_languages_compute_same_fingerprint(self):
        for p in self.members:
            self.assertEqual(self.alice.fingerprint(pub=p.pub), self.bob.fingerprint(pub=p.pub))

    def test_js_private_keys_are_not_extractable(self):
        js = self.alice if self.alice.lang == "js" else self.bob
        self.assertIs(js.private_extractable(), False)

    # ---- 外人與伺服器 ----

    def test_outsider_with_server_dump_cannot_read(self):
        row, grant = self.send(self.alice), self.server["grants"][0]
        for lang in ("js", "py"):
            with self.subTest(outsider=lang):
                eve = Person(self, lang, "eve")
                eve.join(channel=CHANNEL, pins=self.pins, anchor=anchor_of(grant))
                self.rejects("not_in_roster", eve.accept, grant=grant)
                for id in grant["wraps"]:
                    self.rejects("unwrap_failed", eve.try_unwrap, grant=grant, recipient_id=id)
                self.rejects("unknown_epoch", eve.open, row=row)

    def test_server_dump_contains_no_secrets(self):
        file_bytes = "檔案內容-絕不可外流".encode()
        needles = {"text": TEXT.encode(), "file": file_bytes, "file name": "報價單.pdf".encode()}
        codes = []
        for p in (self.alice, self.bob):
            att = p.seal_attachment(data=b64(file_bytes), name="報價單.pdf", mime="application/pdf")
            self.server["blobs"][p.id] = att["blob"]
            self.server["messages"].append(p.seal(
                fields={"id": "file-" + p.id, "type": "message", "sent_at": "2030-01-02T03:04:05Z"},
                plaintext={"text": TEXT, "files": [att["meta"]]}))
            needles[p.id + " file key"] = unb64(att["meta"]["key"])
            backup = p.backup()
            self.server["backups"][p.id] = backup["backup"]
            codes.append(backup["code"])
            self.server["backups"][p.id + " state"] = p.seal_state(version=1, channels=[p.snapshot()])
        self.server["history"].append(self.alice.make_history(grant=self.server["grants"][0], recipient=self.bob.entry()))
        for i, code in enumerate(codes):
            needles["recovery code %d" % i] = code.encode()
            needles["recovery secret %d" % i] = base64.b32decode(code.replace("-", ""))
        for p in self.members:
            for i, secret in enumerate(map(unb64, p.secrets())):
                if len(secret) > 32:  # PKCS8：只取其中 32 位元組的私鑰數字
                    at = secret.index(b"\x02\x01\x01\x04\x20") + 5
                    secret = secret[at:at + 32]
                self.assertEqual(len(secret), 32)
                needles["%s secret %d" % (p.id, i)] = secret
        self.assertEqual(len(needles), 3 + 2 + 4 + 7)  # 6 把私鑰 + 1 把頻道金鑰
        self.assertEqual(find_leaks(self.server, needles), set())
        for name, needle in needles.items():  # 對照組：故意放進去時一定找得到
            planted = {"x": b64(json.dumps({"k": b64(needle)}).encode())}
            self.assertEqual(find_leaks([self.server, planted], needles), {name})

    # ---- 移除、換金鑰、新成員 ----

    def check_removed(self, gone, remaining):
        old = self.send(self.alice, "移除前")
        roster = [m for m in self.roster if m["id"] != gone.id]
        grant = self.rotate(self.alice, roster, remaining)
        new = self.send(self.alice, "移除後")
        self.assertEqual(self.alice.latest()["epoch"], 2)
        for p in remaining:
            self.reads(p, new, "移除後")
            self.reads(p, old, "移除前")
        self.reads(remaining[0], self.send(remaining[1], "回覆"), "回覆")
        self.rejects("not_in_roster", gone.accept, grant=grant)
        for id in grant["wraps"]:
            self.rejects("unwrap_failed", gone.try_unwrap, grant=grant, recipient_id=id)
        self.rejects("unknown_epoch", gone.open, row=new)
        self.rejects("decrypt_failed", gone.try_epoch_key, epoch=1, envelope=new["envelope"])
        self.reads(gone, old, "移除前")  # 誠實的限制：已拿到的舊金鑰收不回來

    def test_removed_bot_cannot_read_new_messages(self):
        self.check_removed(self.bot, [self.alice, self.bob])

    def test_removed_person_cannot_read_new_messages(self):
        self.check_removed(self.bob, [self.alice, self.bot])

    def with_second_manager(self):
        """第二代：mallory 也能管理。回傳 mallory。"""
        mallory = Person(self, self.other_lang, "mallory")
        self.roster = self.roster + [mallory.entry(manage=True)]
        grant = self.rotate(self.alice, self.roster, self.members)
        self.join(mallory, grant)
        return mallory

    def test_removed_person_cannot_issue_grant(self):
        mallory = self.with_second_manager()
        self.rotate(self.alice, self.roster[:-1], self.members)
        self.everyone_rejects("issuer_not_in_roster", "accept", grant=self.grant(mallory, self.roster))
        self.reads(self.bob, self.send(self.alice))  # 被移除者的通知不會讓頻道停用

    def test_removed_member_can_backdate_into_old_epoch(self):
        """已知限制：被移除的人若能繞過伺服器寫入限制，仍可用舊的一代造出「像是移除前」的訊息。"""
        self.rotate(self.alice, [m for m in self.roster if m["id"] != "bob"], [self.alice, self.bot])
        self.reads(self.alice, self.send(self.bob, "其實是移除後寫的"), "其實是移除後寫的")

    def newcomers(self, id="carol"):
        return [Person(self, lang, "%s-%s" % (id, lang)) for lang in ("js", "py")]

    def test_newcomer_reads_history_only_with_blob(self):
        old, first = self.send(self.alice, "加入前"), self.server["grants"][0]
        carols = self.newcomers()
        entries = [c.entry() for c in carols]
        grant = self.rotate(self.alice, self.roster + entries, self.members)
        new = self.send(self.alice, "加入後")
        blobs = [self.alice.make_history(grant=first, recipient=e) for e in entries]
        for i, carol in enumerate(carols):
            with self.subTest(newcomer=carol.lang):
                self.join(carol, grant)
                self.reads(carol, new, "加入後")
                self.rejects("unknown_epoch", carol.open, row=old)
                self.rejects("rollback", carol.accept, grant=first)  # 比錨點舊、手上沒有的一代
                self.rejects("no_wrap", carol.accept_history, grant=first)
                self.rejects("bad_signature", carol.accept_history, grant=first, blob=blobs[1 - i])  # 給別人的
                self.rejects("prev_mismatch", carol.accept_history,
                             grant={**first, "h": edit_header(first["h"], roster=[])}, blob=blobs[i])
                for issuer, code in (("bot", "bot_cannot_issue"), ("bob", "not_allowed"), ("x", "issuer_not_in_roster")):
                    self.rejects(code, carol.accept_history, grant=first, blob={**blobs[i], "issuer": issuer})
                self.rejects("unknown_epoch", carol.open, row=old)
                carol.accept_history(grant=first, blob=blobs[i])
                self.reads(carol, old, "加入前")

    def test_fake_previous_grant_is_rejected(self):
        """惡意管理者可以讓 prev 指向任何一份自己做的通知，所以頻道與代數也要接得上。"""
        for code, channel, epoch in (("wrong_channel", "channel-2", 1), ("epoch_gap", CHANNEL, 9), ("epoch_gap", CHANNEL, 2)):
            prev = None if epoch == 1 else self.alice.latest()["hash"]
            fake = self.alice.create_grant(channel=channel, epoch=epoch, prev=prev, roster=self.roster)
            real = self.alice.create_grant(channel=CHANNEL, epoch=2, prev=anchor_of(fake)["hash"], roster=self.roster)
            for lang in ("js", "py"):
                with self.subTest(channel=channel, epoch=epoch, receiver=lang):
                    p = self.bot if self.bot.lang == lang else self.alice
                    p.join(channel=CHANNEL, pins={}, anchor=anchor_of(real))
                    p.accept(grant=real)
                    self.rejects(code, p.accept_history, grant=fake)
                    self.assertEqual(p.latest(), anchor_of(real))
            self.join(self.alice, self.server["grants"][0])  # 回到第 1 代，準備下一種假通知

    def test_history_only_from_manager_to_current_roster_entry(self):
        carol, first = Person(self, self.other_lang, "carol"), self.server["grants"][0]
        mallory = self.with_second_manager()
        for maker in (self.alice, mallory):  # 兩種實作
            self.rejects("not_in_roster", maker.make_history, grant=first, recipient=carol.entry())
            # 名單裡有 bob，但公鑰或權限被換掉
            swapped = {**self.bob.entry(), "enc": carol.pub["enc"]}
            self.rejects("not_in_roster", maker.make_history, grant=first, recipient=swapped)
            self.rejects("not_in_roster", maker.make_history, grant=first, recipient=self.bob.entry(manage=True))
        self.alice.make_history(grant=first, recipient=self.bob.entry())
        self.rejects("not_allowed", self.bob.make_history, grant=first, recipient=self.alice.entry(manage=True))
        self.rotate(self.alice, [self.bob.entry(manage=True), self.alice.entry(), self.bot.entry()], self.members)
        self.rejects("not_allowed", self.alice.make_history, grant=first, recipient=self.bob.entry(manage=True))

    def test_manager_replaces_member_keys(self):
        """bob 換了新金鑰：管理者當面核對後發新的一代，再補發舊金鑰。"""
        for lang in ("js", "py"):
            with self.subTest(new_bob=lang):
                self.setUp()
                first, old = self.server["grants"][0], self.send(self.alice, "換金鑰前")
                for p in (self.alice, self.bot):  # 兩人都核對過舊的 bob
                    p.pin(id="bob", value=p.fingerprint(pub=self.bob.pub))
                new_bob = Person(self, lang, "bob")
                roster = [self.roster[0], new_bob.entry(), self.roster[2]]
                grant = self.grant(self.alice, roster)
                self.everyone_rejects("fingerprint_mismatch", "accept", [self.alice, self.bot], grant=grant)
                for p in (self.alice, self.bot):  # 重新核對、更新指紋後就能接受
                    p.pin(id="bob", value=p.fingerprint(pub=new_bob.pub))
                    p.accept(grant=grant)
                self.join(new_bob, grant)
                new = self.send(self.alice, "換金鑰後")
                self.reads(new_bob, new, "換金鑰後")
                self.reads(self.alice, self.send(new_bob, "我是新的 bob"), "我是新的 bob")
                self.rejects("unknown_epoch", new_bob.open, row=old)
                blob = self.alice.make_history(grant=first, recipient=new_bob.entry())
                new_bob.accept_history(grant=first, blob=blob)
                self.reads(new_bob, old, "換金鑰前")
                self.rejects("unwrap_failed", self.bob.accept, grant=grant)
                self.rejects("unwrap_failed", self.bob.try_unwrap, grant=grant, recipient_id="bob")
                self.rejects("unknown_epoch", self.bob.open, row=new)
                self.rejects("decrypt_failed", self.bob.try_epoch_key, epoch=1, envelope=new["envelope"])

    # ---- 分岔 ----

    def halted(self, person):
        self.rejects("forked", person.seal, fields={"id": "x", "type": "message", "sent_at": "x"}, plaintext={})
        self.rejects("forked", person.accept, grant=self.server["grants"][-1])
        self.rejects("forked", person.snapshot)

    def test_fork_halts_channel(self):
        other = self.grant(self.alice, self.roster, epoch=1, prev=None)
        row = self.send(self.alice, mentions=["alice", "bob"])
        for p in (self.alice, self.bob):
            with self.subTest(receiver=p.lang):
                self.rejects("fork", p.accept, grant=other)
                self.halted(p)
                self.reads(p, row)  # 已收到的仍可讀，但機器人不再處理
                self.rejects("forked", p.open, row=row, once=True)
                self.rejects("forked", p.make_history, grant=other, recipient=self.bob.entry())
                self.rejects("forked", p.accept_history, grant=other)
                self.join(p, self.server["grants"][0])  # 重新核對後恢復
                self.reads(p, self.send(p))

    def test_fork_of_older_epoch_halts_channel(self):
        second = self.grant(self.alice, self.roster)
        other = self.grant(self.alice, self.roster)
        for p in self.members:
            p.accept(grant=second)
        self.rotate(self.alice, self.roster, self.members)
        self.assertEqual(self.bob.latest()["epoch"], 3)
        for p in (self.alice, self.bob):
            self.rejects("fork", p.accept, grant=other)
            self.halted(p)

    def test_grant_with_other_parent_halts_channel(self):
        """管理者簽的下一代，接的卻不是我們手上這一代，也是分岔。"""
        grant = self.grant(self.alice, self.roster, prev=b64(bytes(32)))
        self.everyone_rejects("prev_mismatch", "accept", grant=grant)
        for p in (self.alice, self.bob):
            self.halted(p)

    def test_only_a_manager_signature_can_halt_channel(self):
        """伺服器或一般成員做的假通知會被拒絕，但不能讓頻道停用。"""
        fake = Person(self, "py", "alice")
        for issuer, code in ((fake, "bad_signature"), (self.bob, "not_allowed"), (self.bot, "bot_cannot_issue")):
            self.everyone_rejects(code, "accept", grant=self.grant(issuer, self.roster, epoch=1, prev=None))
            self.everyone_rejects(code, "accept", grant=self.grant(issuer, self.roster, prev=b64(bytes(32))))
        for p in (self.alice, self.bob):
            self.reads(p, self.send(p))

    def forged_row(self, forger, **changes):
        header = {"v": 1, "channel": CHANNEL, "epoch": 1, "grant": anchor_of(self.server["grants"][0])["hash"],
                  "id": "f1", "sender": forger.id, "type": "message", "reply_to": None, "mentions": [],
                  "sent_at": "2030-01-02T03:04:05Z", **changes}
        row = {k: header[k] for k in ("channel", "id", "sender", "type", "reply_to", "mentions")}
        return {**row, "envelope": forger.forge(header=header, plaintext={"text": TEXT})}

    def test_message_from_other_grant_is_rejected_and_halts(self):
        other = b64(bytes(32))
        # 冒名的人簽不出 alice 的簽章：拒絕，但不停用
        self.everyone_rejects("grant_mismatch", "open", row=self.forged_row(self.bob, sender="alice", grant=other))
        self.everyone_rejects("grant_mismatch", "open", row=self.forged_row(self.bob, sender="nobody", grant=other))
        for p in (self.alice, self.bob):
            self.reads(p, self.send(p))
        real = self.forged_row(self.alice, grant=other)
        self.everyone_rejects("grant_mismatch", "open", row=real)
        for p in (self.alice, self.bob):
            self.halted(p)

    def test_removed_member_message_cannot_halt_channel(self):
        self.rotate(self.alice, [m for m in self.roster if m["id"] != "bob"], [self.alice, self.bot])
        row = self.forged_row(self.bob, grant=b64(bytes(32)))
        self.everyone_rejects("grant_mismatch", "open", [self.alice, self.bot], row=row)
        for p in (self.alice, self.bot):
            self.reads(p, self.send(p))

    def test_removed_manager_fork_is_accepted_until_real_grant_or_message_seen(self):
        """已知限制：被移除的管理者與伺服器聯手，能騙到還沒看過真通知的人；看到真的之後才會停用。"""
        for seen in ("grant", "message"):
            for victim_lang in ("js", "py"):
                with self.subTest(seen=seen, victim=victim_lang):
                    self.setUp()
                    mallory = self.with_second_manager()
                    witness = Person(self, victim_lang, "witness")
                    self.roster = self.roster + [witness.entry()]
                    third = self.rotate(self.alice, self.roster, self.members + [mallory])
                    self.join(witness, third)
                    fork = self.grant(mallory, self.roster)  # 真假兩份都接在第三代後面
                    real = self.grant(self.alice, [m for m in self.roster if m["id"] != "mallory"])
                    witness.accept(grant=fork)  # 被騙：假的那份簽章有效
                    mallory.accept(grant=fork)
                    self.reads(witness, self.send(mallory))
                    self.alice.accept(grant=real)
                    if seen == "grant":
                        self.rejects("fork", witness.accept, grant=real)
                    else:
                        self.rejects("grant_mismatch", witness.open, row=self.send(self.alice))
                    self.halted(witness)

    # ---- 竄改訊息 ----

    def tamper(self, code, **changes):
        row = self.send(self.alice, mentions=["bot"])
        env = {**row["envelope"], **{k: f(row["envelope"][k]) for k, f in changes.items()}}
        self.assertNotEqual(env, row["envelope"])
        # 伺服器連同自己的欄位一起改，才不會只是被「欄位不符」擋下
        fields = {k: v for k, v in json.loads(unb64(env["h"])).items() if k in row}
        self.everyone_rejects(code, "open", row={**row, **fields, "envelope": env})
        self.reads(self.bob, row)  # 沒改的那份仍可讀

    def test_tampered_ciphertext(self):
        self.tamper("bad_signature", ct=flip)

    def test_tampered_nonce(self):
        self.tamper("bad_signature", n=flip)

    def test_tampered_header_mentions(self):
        self.tamper("bad_signature", h=lambda h: edit_header(h, mentions=[]))

    def test_tampered_header_sender(self):
        self.tamper("bad_signature", h=lambda h: edit_header(h, sender="bob"))

    def test_tampered_message_signature(self):
        self.tamper("bad_signature", s=flip)

    def test_member_cannot_forge_message_as_another_member(self):
        """bob 有頻道金鑰，能做出解得開的密文，但簽不出 alice 的簽章（反方向亦同）。"""
        for forger, victim in ((self.bob, "alice"), (self.alice, "bob")):
            self.everyone_rejects("bad_signature", "open", row=self.forged_row(forger, sender=victim))

    def test_message_for_other_channel(self):
        """同一批人在別的頻道簽過的訊息，連同伺服器的欄位一起搬過來也不行。"""
        self.everyone_rejects("wrong_channel", "open", row=self.forged_row(self.alice, channel="channel-2"))

    def test_sender_must_be_in_roster_of_that_epoch(self):
        self.everyone_rejects("sender_not_in_roster", "open", row=self.forged_row(self.alice, sender="eve"))

    def test_ciphertext_is_bound_to_header(self):
        """bob 把 alice 的密文原封不動套上自己的標頭並重新簽章：簽章有效，但密文綁著原標頭。"""
        row = self.send(self.alice)
        env = row["envelope"]
        stolen = self.bob.resign(h=edit_header(env["h"], sender="bob"), n=env["n"], ct=env["ct"])
        self.everyone_rejects("decrypt_failed", "open", row={**row, "sender": "bob", "envelope": stolen})

    def test_server_row_must_match_header(self):
        row = self.send(self.alice, mentions=["bot"])
        for field, value in {"id": "x", "sender": "bob", "type": "x", "reply_to": "x", "mentions": [], "channel": "x"}.items():
            with self.subTest(field=field):
                self.everyone_rejects("row_mismatch", "open", row={**row, field: value})

    def test_bot_handles_each_message_once(self):
        row = self.send(self.alice, mentions=["bot", "alice"])
        for p in (self.alice, self.bot):  # 兩種實作都測
            with self.subTest(receiver=p.lang):
                self.assertEqual(p.open(row=row, once=True), {"text": TEXT})
                self.rejects("replay", p.open, row=row, once=True)

    def test_reanchored_channel_still_rejects_replay(self):
        grant = self.grant(self.alice, self.roster)
        for p in self.members:
            p.accept(grant=grant)
        row = self.send(self.alice, mentions=["bot", "alice"])
        for p in (self.alice, self.bot):
            with self.subTest(receiver=p.lang):
                p.open(row=row, once=True)
                p.join(channel=CHANNEL, pins={}, anchor=anchor_of(grant), seen=p.seen())
                p.accept(grant=grant)
                self.rejects("replay", p.open, row=row, once=True)

    def test_same_id_from_another_member_does_not_block_the_task(self):
        """別的成員先用同一個 id 發一則，真正的任務仍要能執行；同一人重送才算重放。"""
        decoy = self.send(self.bob, id="same", mentions=["bot", "alice"])
        task = self.send(self.alice, id="same", mentions=["bot", "alice"])
        for p in (self.alice, self.bot):
            with self.subTest(receiver=p.lang):
                p.open(row=decoy, once=True)
                self.assertEqual(p.open(row=task, once=True), {"text": TEXT})
                self.rejects("replay", p.open, row=task, once=True)

    def test_bot_ignores_messages_not_addressed_to_it(self):
        row = self.send(self.alice, mentions=["bob"])
        self.everyone_rejects("not_addressed", "open", [self.alice, self.bot], row=row, once=True)
        # 伺服器自己加上提及，對不上簽過的標頭
        added = {**row, "mentions": ["bob", "bot", "alice"]}
        self.everyone_rejects("row_mismatch", "open", [self.alice, self.bot], row=added, once=True)

    # ---- 竄改或偽造金鑰通知 ----

    def test_tampered_grant_roster(self):
        grant = self.grant(self.alice, self.roster)
        eve = Person(self, self.other_lang, "eve")
        added = {**grant, "h": edit_header(grant["h"], roster=self.roster + [eve.entry()])}
        self.everyone_rejects("bad_signature", "accept", grant=added)
        promoted = [self.roster[0], self.bob.entry(manage=True), self.roster[2]]
        self.everyone_rejects("bad_signature", "accept", grant={**grant, "h": edit_header(grant["h"], roster=promoted)})
        self.everyone_rejects("bad_signature", "accept", grant={**grant, "s": flip(grant["s"])})
        for p in self.members:
            p.accept(grant=grant)

    def test_tampered_wrap(self):
        grant = self.grant(self.alice, self.roster)

        def damage(w):
            data = bytearray(unb64(w))
            data[-1] ^= 1
            return b64(bytes(data))

        broken = {**grant, "wraps": {id: damage(w) for id, w in grant["wraps"].items()}}
        self.everyone_rejects("unwrap_failed", "accept", grant=broken)
        self.everyone_rejects("no_wrap", "accept", grant={**grant, "wraps": {}})
        # 上一代的包裹綁著上一代的標頭，搬到這一代解不開
        moved = {**grant, "wraps": self.server["grants"][0]["wraps"]}
        self.everyone_rejects("unwrap_failed", "accept", grant=moved)

    def test_server_cannot_substitute_channel_key(self):
        """HPKE 不認證寄件者：伺服器只靠公開資料就能包一把自己的金鑰給成員，要靠 key_id 擋下。"""
        grant = self.grant(self.alice, self.roster)
        server = Person(self, "py", "server")
        wraps = {p.id: server.random_wrap(h=grant["h"], recipient=p.pub) for p in self.members}
        self.everyone_rejects("key_id_mismatch", "accept", grant={**grant, "wraps": wraps})

    def test_swapped_first_contact_key_is_caught_by_fingerprint(self):
        carol, server = Person(self, self.other_lang, "carol"), Person(self, "py", "carol")
        expected = carol.fingerprint(pub=carol.pub)
        for field in ("enc", "sig"):
            swapped = {**carol.pub, field: server.pub[field]}
            self.everyone_rejects("fingerprint_mismatch", "verify_contact", pub=swapped, expected=expected)
        for p in (self.alice, self.bob):
            p.verify_contact(pub=carol.pub, expected=expected)

    def test_swapped_id_or_kind_is_caught_by_fingerprint(self):
        """伺服器把機器人說成人，或把 bob 的公鑰掛在別的 id 下。"""
        expected = self.alice.fingerprint(pub=self.bot.pub)
        self.everyone_rejects("fingerprint_mismatch", "verify_contact", pub={**self.bot.pub, "kind": "person"}, expected=expected)
        self.everyone_rejects("fingerprint_mismatch", "verify_contact", pub={**self.bot.pub, "id": "bob"}, expected=expected)

    def test_first_grant_must_be_the_anchored_one(self):
        """bob 不能管理，卻對新成員簽了一份「第 7 代」把 eve 加進來；新成員還核對過 bob 的指紋。"""
        carols, eve = self.newcomers(), Person(self, self.other_lang, "eve")
        entries = [c.entry() for c in carols]
        real = self.grant(self.alice, self.roster + entries)
        pins = {**self.pins, "bob": self.alice.fingerprint(pub=self.bob.pub)}
        for claims_manage in (False, True):
            roster = [self.roster[0], self.bob.entry(manage=claims_manage), eve.entry()] + entries
            fake = self.grant(self.bob, roster, epoch=7, prev=b64(bytes(32)))
            for anchor, code in (
                (anchor_of(real), "anchor_mismatch"),
                ({**anchor_of(fake), "epoch": 2}, "anchor_mismatch"),
                ({**anchor_of(real), "epoch": 7}, "anchor_mismatch"),
                (None, "no_anchor"),
            ):
                for c in carols:
                    c.join(channel=CHANNEL, pins=pins, anchor=anchor)
                self.everyone_rejects(code, "accept", carols, grant=fake)
        for c in carols:
            self.join(c, real, pins)

    def test_anchored_issuer_must_manage(self):
        carols = self.newcomers()
        grant = self.grant(self.bob, self.roster + [c.entry() for c in carols])
        for c in carols:
            c.join(channel=CHANNEL, pins={}, anchor=anchor_of(grant))
        self.everyone_rejects("not_allowed", "accept", carols, grant=grant)

    def test_nothing_works_before_first_grant(self):
        for c in self.newcomers():
            c.join(channel=CHANNEL, pins={})
            self.rejects("unknown_epoch", c.seal, fields={"id": "x", "type": "message", "sent_at": "x"}, plaintext={})

    def test_swapped_member_key_in_signed_grant_is_caught_by_fingerprint(self):
        """alice 被伺服器騙，簽了一份 bob 公鑰被換掉的通知；核對過 bob 指紋的人會發現。"""
        server = Person(self, "py", "bob")
        for p in (self.alice, self.bot):
            p.pin(id="bob", value=self.alice.fingerprint(pub=self.bob.pub))
        grant = self.grant(self.alice, [self.roster[0], server.entry(), self.roster[2]])
        self.everyone_rejects("fingerprint_mismatch", "accept", [self.alice, self.bot], grant=grant)

    def test_anchored_grant_is_still_checked_against_pins(self):
        fake = Person(self, "py", "alice")
        carols = self.newcomers()
        grant = fake.create_grant(channel=CHANNEL, epoch=1, prev=None,
                                  roster=[fake.entry(manage=True)] + [c.entry() for c in carols])
        for c in carols:
            c.join(channel=CHANNEL, pins=self.pins, anchor=anchor_of(grant))
        self.everyone_rejects("fingerprint_mismatch", "accept", carols, grant=grant)

    def test_issuer_key_comes_from_previous_roster(self):
        """伺服器冒名 alice 發第二代，名單裡放的是自己的公鑰。"""
        fake = Person(self, "py", "alice")
        grant = self.grant(fake, [fake.entry(manage=True), self.bob.entry(), self.bot.entry()])
        self.everyone_rejects("bad_signature", "accept", [self.bob, self.alice], grant=grant)

    def test_outsider_cannot_issue_grant(self):
        eve = Person(self, self.other_lang, "eve")
        self.everyone_rejects("issuer_not_in_roster", "accept",
                              grant=self.grant(eve, self.roster + [eve.entry(manage=True)]))

    def test_bot_cannot_issue_grant(self):
        self.everyone_rejects("bot_cannot_issue", "accept", grant=self.grant(self.bot, self.roster))

    def test_non_manager_cannot_issue_any_grant(self):
        carol = Person(self, self.other_lang, "carol")
        alice, bob, bot = self.roster
        for name, roster in {
            "same": self.roster, "add": self.roster + [carol.entry()], "promote": [alice, {**bob, "manage": True}, bot],
            "remove bot": [alice, bob], "remove only manager": [bob, bot],
        }.items():
            with self.subTest(attempt=name):
                people = [self.bob, self.alice] if name != "remove only manager" else None
                self.everyone_rejects("not_allowed", "accept", people, grant=self.grant(self.bob, roster))
        self.reads(self.bob, self.send(self.alice))

    def test_rollback_to_old_epoch(self):
        first = self.server["grants"][0]
        second = self.rotate(self.alice, self.roster, self.members)
        self.everyone_rejects("rollback", "accept", grant=first)
        self.everyone_rejects("rollback", "accept", grant=second)
        for p in self.members:  # 之後送出的訊息仍用最新一代
            self.assertEqual(json.loads(unb64(self.send(p)["envelope"]["h"]))["epoch"], 2)

    def test_grant_must_follow_directly(self):
        self.everyone_rejects("epoch_gap", "accept", grant=self.grant(self.alice, self.roster, epoch=3))
        self.everyone_rejects("wrong_channel", "accept", grant=self.grant(self.alice, self.roster, channel="channel-2"))

    def test_signed_but_inconsistent_grant(self):
        """內容自相矛盾的通知，即使是管理者簽的、也正好是指定的那一份，仍要擋。"""
        carols = self.newcomers()
        roster = self.roster + [c.entry() for c in carols]
        for name, grant in {
            "epoch 1 with prev": self.grant(self.alice, roster, epoch=1),
            "epoch 2 without prev": self.grant(self.alice, roster, prev=None),
            "duplicate id": self.grant(self.alice, roster + [self.bob.entry(manage=True)]),
        }.items():
            with self.subTest(grant=name):
                for c in carols:
                    c.join(channel=CHANNEL, pins=self.pins, anchor=anchor_of(grant))
                self.everyone_rejects("malformed", "accept", carols, grant=grant)

    def test_concurrent_accept_in_js(self):
        """JS 的 accept 中途會等待；同時呼叫兩次只能成功一次。Python 版是同步的，沒有這個情況。"""
        js = self.alice if self.alice.lang == "js" else self.bob
        second = self.grant(self.alice, self.roster)
        self.assertEqual(js.accept_concurrently(grants=[second, second]), ["ok", "rollback"])
        third, other = [self.grant(self.alice, self.roster, epoch=3, prev=anchor_of(second)["hash"]) for _ in range(2)]
        self.assertEqual(js.accept_concurrently(grants=[third, other]), ["ok", "fork"])
        self.assertEqual(js.latest()["epoch"], 3)

    # ---- 格式錯誤的輸入 ----

    def test_malformed_input(self):
        """同一份清單餵給兩種實作，結果必須相同，而且不能變成未處理的例外。"""
        carols = self.newcomers()
        first = self.server["grants"][0]
        entries = [c.entry() for c in carols]
        joined = self.grant(self.alice, self.roster + entries)
        for p in self.members:
            p.accept(grant=joined)
        for c in carols:
            self.join(c, joined)
        blobs = {c.id: self.alice.make_history(grant=first, recipient=c.entry()) for c in carols}
        # epoch 1 的訊息與 epoch 2 的通知，由仍在第一代的人來收
        receivers = self.newcomers("dave")
        roster = self.roster + [r.entry() for r in receivers]
        self.server["grants"] = []
        base = self.alice.create_grant(channel=CHANNEL, epoch=1, prev=None, roster=roster)
        for p in [self.alice] + receivers:
            self.join(p, base)
        grant = self.alice.create_grant(channel=CHANNEL, epoch=2, prev=anchor_of(base)["hash"], roster=roster)
        row = self.send(self.alice, mentions=["bot"])
        att = self.alice.seal_attachment(data=b64(b"x"), name="a", mime="b")

        for vector in json.loads((HERE / "malformed-vectors.json").read_text(encoding="utf-8")):
            target, code = vector["target"], vector.get("code", "malformed")
            with self.subTest(target=target, vector=vector["name"]):
                if target == "history":
                    for c in carols:
                        self.rejects(code, c.accept_history, grant=first, blob=damage(blobs[c.id], vector))
                elif target == "state":
                    for r in receivers:
                        body = {"version": 1, "channels": [r.snapshot()], **vector["set"]}
                        self.rejects(code, r.open_state, blob=r.seal_state(**body))
                else:
                    if target == "grant_header":
                        call = ("accept", {"grant": {**grant, "h": damage_header(grant["h"], vector)}})
                    elif target == "roster_entry":
                        bad = [damage(roster[0], vector)] + roster[1:]
                        call = ("accept", {"grant": {**grant, "h": edit_header(grant["h"], roster=bad)}})
                    elif target == "grant":
                        call = ("accept", {"grant": damage(grant, vector)})
                    elif target == "message_header":
                        envelope = {**row["envelope"], "h": damage_header(row["envelope"]["h"], vector)}
                        call = ("open", {"row": {**row, "envelope": envelope}})
                    elif target == "envelope":
                        call = ("open", {"row": {**row, "envelope": damage(row["envelope"], vector)}})
                    elif target == "row":
                        call = ("open", {"row": damage(row, vector)})
                    elif target == "attachment":
                        call = ("open_attachment", {"blob": att["blob"], "meta": damage(att["meta"], vector)})
                    elif target == "contact":
                        call = ("fingerprint", {"pub": damage(self.bob.pub, vector)})
                    self.everyone_rejects(code, call[0], receivers, **call[1])
        for r in receivers:  # 對照組：沒改壞的那份兩邊都收
            self.reads(r, row)
            r.accept(grant=grant)
            self.assertEqual(unb64(r.open_attachment(blob=att["blob"], meta=att["meta"])), b"x")
        for c in carols:
            c.accept_history(grant=first, blob=blobs[c.id])

    def test_malformed_plaintext(self):
        """成員簽過、解得開，但內容不是合法物件；送出時也用同一套檢查。"""
        for sender in (self.alice, self.bob):
            deep = {}
            for _ in range(40):
                deep = {"x": deep}
            for bad in ({"text": "\ud800"}, {"\ud800": 1}, deep, [], "x", None):
                fields = {"id": "p1", "type": "message", "sent_at": "x"}
                if isinstance(bad, dict):
                    self.rejects("malformed", sender.seal, fields=fields, plaintext=bad)
                else:
                    self.everyone_rejects("malformed", "open", row=sender.seal(fields=fields, plaintext=bad))

    # ---- 附件與復原碼 ----

    def test_attachment_round_trip_and_tamper(self):
        data = bytes(range(256)) * 4
        for sender, reader in ((self.alice, self.bob), (self.bob, self.alice)):
            with self.subTest(sender=sender.lang):
                att = sender.seal_attachment(data=b64(data), name="照片.png", mime="image/png")
                row = sender.seal(fields={"id": "a-" + sender.id, "type": "message", "sent_at": "2030-01-02T03:04:05Z"},
                                  plaintext={"text": "", "files": [att["meta"]]})
                meta = reader.open(row=row)["files"][0]
                self.assertEqual((meta["name"], meta["mime"]), ("照片.png", "image/png"))
                self.assertEqual(unb64(reader.open_attachment(blob=att["blob"], meta=meta)), data)
                self.rejects("attachment_failed", reader.open_attachment, blob=flip(att["blob"]), meta=meta)

    def test_recovery_code(self):
        row = self.send(self.alice)
        for owner in (self.alice, self.bob):
            made = owner.backup()
            wrong = ("B" if made["code"][0] == "A" else "A") + made["code"][1:]
            for lang in ("js", "py"):
                with self.subTest(backup=owner.lang, restore=lang):
                    fresh = Person(self, lang)
                    self.rejects("recovery_failed", fresh.restore, id=owner.id, code=wrong, backup=made["backup"])
                    self.rejects("recovery_failed", fresh.restore, id="someone", code=made["code"], backup=made["backup"])
                    self.assertEqual(fresh.restore(id=owner.id, code=made["code"], backup=made["backup"]), owner.pub)
                    self.join(fresh, self.server["grants"][0])
                    self.reads(fresh, row)
                    self.reads(self.bot, self.send(fresh, "換了新裝置"), "換了新裝置")

    # ---- 個人狀態備份 ----

    def test_state_backup_restores_channels_on_new_device(self):
        """復原碼取回身分 → 打開狀態 → 用裡面的錨點接受最新通知 → 用原本給自己的包裹往回讀。"""
        first, old = self.server["grants"][0], self.send(self.alice, "很久以前")
        second = self.rotate(self.alice, self.roster, self.members)
        for owner in (self.alice, self.bob):
            made = owner.backup()
            blob = owner.seal_state(version=5, channels=[owner.snapshot()])
            for lang in ("js", "py"):
                with self.subTest(backup=owner.lang, restore=lang):
                    fresh = Person(self, lang)
                    fresh.restore(id=owner.id, code=made["code"], backup=made["backup"])
                    state = fresh.open_state(blob=blob)
                    self.assertEqual((state["version"], len(state["channels"])), (5, 1))
                    saved = state["channels"][0]
                    self.assertEqual((saved["pins"], saved["anchor"]), (self.pins, anchor_of(second)))
                    fresh.join(channel=saved["id"], pins=saved["pins"], anchor=saved["anchor"])
                    self.rejects("anchor_mismatch", fresh.accept, grant=first)  # 伺服器給舊的一代
                    fresh.accept(grant=second)
                    fresh.accept_history(grant=first)
                    self.reads(fresh, old, "很久以前")

    def test_forged_or_old_state_is_rejected(self):
        for owner in (self.alice, self.bob):
            with self.subTest(owner=owner.lang):
                old = owner.seal_state(version=1, channels=[])
                new = owner.seal_state(version=2, channels=[])
                self.assertEqual(owner.open_state(blob=new, known_version=2)["version"], 2)
                self.rejects("rollback", owner.open_state, blob=old, known_version=2)
                server = Person(self, "py", "server")
                self.rejects("bad_signature", owner.open_state, blob=server.forge_state(victim=owner.pub, version=9))
                self.rejects("bad_signature", owner.open_state, blob={**new, "sealed": flip(new["sealed"])})
                self.assertEqual(owner.open_state(blob=old)["version"], 1)  # 已知限制：新裝置不知道有更新的版本


class IssuerJsOthersPython(Scenario, unittest.TestCase):
    issuer_lang, other_lang = "js", "py"


class IssuerPythonOthersJs(Scenario, unittest.TestCase):
    issuer_lang, other_lang = "py", "js"


class OfficialVectors(unittest.TestCase):
    def test_hpke_p256_official_vectors(self):
        vectors = json.loads((HERE / "rfc9180-vectors.json").read_text())
        self.assertEqual([v["aead_id"] for v in vectors], [1, 2])  # AES-128-GCM、AES-256-GCM
        for lang in ("js", "py"):
            for v in vectors:
                with self.subTest(lang=lang, aead=v["aead_id"]):
                    args = {k: x for k, x in v.items() if k != "pt"}
                    self.assertEqual(Person(self, lang).vector(**args), v["pt"])


if __name__ == "__main__":
    unittest.main()
