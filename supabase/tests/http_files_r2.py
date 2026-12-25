"""Files in Cloudflare R2, end to end on a local Supabase stack: uploads by a person, by the real
connector and over MCP, who gets a link, what a link allows, bots' pictures, the hourly clean-up,
moving the files from before and back, and running without the settings again. MinIO stands in for
R2 (support/r2_stack.py); the stack's own functions have no R2 settings and are asked too.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_files_r2.py

PSQL must go through the stack's own database container: its name says which stack it is. Limits are
on while it runs (pictures need them), so run it alone. Never point it at the hosted project.
"""
import base64
import hashlib
import json
import os
import re
import shlex
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zlib
from pathlib import Path

from http_connect_and_revoke import BASE, KEY, call, check, join, results
from support.r2_stack import R2Stack

PSQL = shlex.split(os.environ.get("PSQL", "docker exec -i supabase_db_botdle psql -U postgres -d postgres"))
ROOT = Path(__file__).resolve().parents[2]
OLD = BASE + "/functions/v1/api"  # the functions as they are without the settings
STORAGE = "/storage/v1/"


def sql(q):
    r = subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], capture_output=True, text=True, check=True)
    return r.stdout.strip()


def raw(method, url, body=None, headers=None):
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()


def png(side, seed=0):
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    rows = b"".join(b"\0" + bytes([seed, y % 256, 90]) * side for y in range(side))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", side, side, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def until(ready, seconds=40):
    end = time.time() + seconds
    while time.time() < end:
        v = ready()
        if v:
            return v
        time.sleep(0.3)
    return None


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    project = re.search(r"supabase_db_(\S+)", " ".join(PSQL)).group(1)
    api_url = sql("select decrypted_secret from vault.decrypted_secrets where name = 'botdle_api_url'")
    limits = sql("select enforce from private.plan_settings")
    with R2Stack(project) as r2:
        try:
            run(r2)
        finally:
            sql("select private.files_move(null)")
            sql(f"update private.plan_settings set enforce = {'true' if limits == 't' else 'false'}")
            sql(f"select vault.update_secret(id, '{api_url}') from vault.secrets where name = 'botdle_api_url'" if api_url
                else "delete from vault.secrets where name = 'botdle_api_url'")
            sql("delete from private.files; delete from private.files_problems")  # the bucket is gone
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


def run(r2):
    API, MCP = r2.url + "/functions/v1/api", r2.url + "/functions/v1/mcp"
    stamp = f"{int(time.time())}-{os.getpid()}"

    def person(name):
        _, a = call("POST", BASE + "/auth/v1/signup", {"email": f"r2-{name}-{stamp}@example.test", "password": "r2-" + os.urandom(6).hex()}, headers={"apikey": KEY})
        return a["access_token"], a["user"]["id"]

    def rest(method, path, body=None, token=None):
        return call(method, f"{BASE}/rest/v1/{path}", body, token, headers={"apikey": KEY, "Prefer": "return=representation"})

    owner, owner_id = person("owner")
    member, member_id = person("member")
    outsider, _ = person("outsider")
    ws = call("POST", OLD + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    call("POST", OLD + "/owner/bootstrap", {}, outsider)
    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id", token=owner)[1][0]["id"]
    lab = rest("POST", "channels", {"workspace_id": ws, "name": "lab", "created_by": owner_id}, owner)[1][0]["id"]
    join(owner, ws, member, member_id, channel_ids=[gen, lab])

    def slot(token, channel, name, mime, size, api=API):
        return call("POST", api + "/owner/attachments", {"channel_id": channel, "name": name, "mime": mime, "size": size}, token)

    def say(token, who, channel, text, files=()):
        return rest("POST", "messages", {"workspace_id": ws, "channel_id": channel, "sender_kind": "human", "sender_user_id": who,
                                         "body": text, "attachments": list(files)}, token)

    def put(s, body, headers=None):
        return raw("PUT", s["upload_url"], body, headers or s["headers"])

    def send(token, who, channel, name, mime, body, api=API):
        """As the web page does it."""
        s = slot(token, channel, name, mime, len(body), api)[1]
        if s.get("token"):
            url = BASE + STORAGE + s["upload_url"].split(STORAGE, 1)[1]
            assert raw("PUT", url, body, s["headers"])[0] == 200
        else:
            assert put(s, body)[0] == 200, s
            assert call("POST", api + "/owner/attachments/uploaded", {"paths": [s["path"]]}, token)[0] == 200
        st, m = say(token, who, channel, name, [s["attachment"]])
        assert st == 201, (st, m)
        return {**m[0]["attachments"][0], "message": m[0]["id"], "body": body}

    def links(token, *files, api=API):
        return call("POST", api + "/owner/attachments/urls", {"message_ids": [f["message"] for f in files]}, token)[1]["urls"]

    def reads(token, f, api=API):
        url = links(token, f, api=api).get(f["path"])
        if url and api == OLD:
            url = BASE + STORAGE + url.split(STORAGE, 1)[1]
        return bool(url) and raw("GET", url)[2] == f["body"]

    in_storage = lambda f: sql(f"select count(*) from storage.objects where name = '{f['path']}'") == "1"
    key = sql("select decrypted_secret from vault.decrypted_secrets where name = 'botdle_attachment_sweep_key'")

    # ---- a file from before, and a person's upload ----
    before = send(owner, owner_id, lab, "before.png", "image/png", png(40, 1), OLD)
    check("without the settings a file goes to Supabase Storage", in_storage(before) and not r2.has("attachments", before["path"]))
    check("a file from before is read from there, also with the settings", reads(member, before) and STORAGE in links(member, before)[before["path"]])

    PIC = png(50, 2)
    st, s = slot(owner, lab, "報告 \"1\".png", "image/png", len(PIC))
    check("with the settings the page gets a link to R2 itself", st == 200 and s["upload_url"].startswith(r2.s3 + "/") and "token" not in s, s)
    check("whoever is not in the channel gets no upload link", slot(outsider, lab, "x.png", "image/png", 9)[0] == 403)
    st, r = say(owner, owner_id, lab, "too soon", [s["attachment"]])
    check("a message can't name a file that is not there yet", st == 404 or "was not uploaded" in str(r), (st, r))
    call("POST", API + "/owner/attachments/uploaded", {"paths": [s["path"]]}, owner)
    check("also when the page says it is", "was not uploaded" in str(say(owner, owner_id, lab, "too soon", [s["attachment"]])[1]))

    # What the link allows: this file, once.
    check("a larger file is refused", put(s, PIC + b"0" * 1000)[0] == 403)
    check("a smaller one too", put(s, PIC[:-5])[0] == 403)
    check("another type is refused", put(s, PIC, {**s["headers"], "Content-Type": "text/html"})[0] == 403)
    check("so is leaving out what forbids overwriting", put(s, PIC, {k: v for k, v in s["headers"].items() if k != "If-None-Match"})[0] in (400, 403))
    path_of = lambda url: url.split("?")[0]
    check("the link does not fit the place of someone else's file",
          raw("PUT", s["upload_url"].replace(path_of(s["upload_url"]), path_of(slot(member, lab, "m.png", "image/png", len(PIC))[1]["upload_url"])), PIC, s["headers"])[0] == 403)
    check("a longer life can't be written into the link", raw("PUT", s["upload_url"].replace("X-Amz-Expires=7200", "X-Amz-Expires=72000"), PIC, s["headers"])[0] == 403)
    check("nothing of that was stored", not r2.has("attachments", s["path"]))
    check("the right file goes in", put(s, PIC)[0] == 200)
    check("and can't be overwritten with the same link", put(s, PIC[:-4] + b"evil")[0] == 412 and r2.object("GET", "attachments/" + s["path"])[2] == PIC)
    call("POST", API + "/owner/attachments/uploaded", {"paths": [s["path"]]}, outsider)
    check("someone outside the channel can't say that it is there", "was not uploaded" in str(say(owner, owner_id, lab, "x", [s["attachment"]])[1]))
    st, r = call("POST", API + "/owner/attachments/uploaded", {"paths": [s["path"]]}, owner)
    check("the page says it is there", (st, r) == (200, {"ok": True}), (st, r))
    st, r = say(owner, owner_id, gen, "wrong channel", [s["attachment"]])
    check("a message in another channel can't name it", "another channel" in str(r), (st, r))
    st, m = say(owner, owner_id, lab, "a picture", [s["attachment"]])
    check("a message can now name it, and nothing of it is in Supabase Storage", st == 201 and not in_storage(s), (st, m))
    sent = {**m[0]["attachments"][0], "message": m[0]["id"], "body": PIC}
    over = slot(owner, lab, "big.png", "image/png", 10485761)
    check("no upload link above the size limit", over[0] == 400 and "10 MB" in str(over[1]), over)

    # Should R2 ever let another size through, the hub still does not.
    s2 = slot(owner, lab, "grown.png", "image/png", 100)[1]
    r2.object("PUT", "attachments/" + s2["path"], b"0" * 11_000_000, {"Content-Type": "image/png"})
    call("POST", API + "/owner/attachments/uploaded", {"paths": [s2["path"]]}, owner)
    check("a file that is not as allowed is refused and deleted at once", "was not uploaded" in str(say(owner, owner_id, lab, "x", [s2["attachment"]])[1])
          and not r2.has("attachments", s2["path"]))

    # ---- who gets a link, and how long it works ----
    url = links(member, sent)[sent["path"]]
    st, h, got = raw("GET", url)
    check("someone in the channel sees it", got == PIC and h["Content-Type"] == "image/png", (st, dict(h)))
    check("a browser saves it under its name", "filename*=UTF-8''%E5%A0%B1%E5%91%8A%20%221%22.png" in h["Content-Disposition"], h["Content-Disposition"])
    st, h, got = raw("GET", url, headers={"Range": "bytes=2-5"})
    check("a part of it can be asked for, as video players do", st == 206 and got == PIC[2:6], st)
    check("download links end after an hour, upload links after two", "X-Amz-Expires=3600&" in url and "X-Amz-Expires=7200&" in s["upload_url"], url)
    check("someone outside gets no link", links(outsider, sent) == {})
    check("no link, no file: not without a signature", raw("GET", path_of(url))[0] == 403)
    check("nor for another file with this one", raw("GET", url.replace(sent["path"], s["path"][:-5] + "x.png"))[0] == 403)
    check("nor to write with a link to read", raw("PUT", url, b"evil")[0] == 403 and r2.object("GET", "attachments/" + sent["path"])[2] == PIC)
    short = r2.link("GET", "attachments/" + sent["path"], 2)
    hub_short = short.replace(r2.s3 + "/botdle-files", API + "/files")
    works = [raw("GET", u)[0] for u in (short, hub_short)]
    time.sleep(3.1)
    ended = [raw("GET", u)[0] for u in (short, hub_short)]
    check("a link that has ended gives nothing, also at the hub's address", (works, ended) == ([200, 200], [403, 403]), (works, ended))

    # ---- bots: the connector as it is, and MCP ----
    def new_bot(handle, channels):
        st, c = call("POST", OLD + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": channels}, owner)
        assert st == 200, c
        return c["connect_code"]

    with tempfile.TemporaryDirectory() as d:
        (Path(d) / "reply.py").write_text(
            "import hashlib, json, os, pathlib, shutil, sys\n"
            "sys.stdin.read()\n"
            "for f in json.loads(os.environ['BOTDLE_ATTACHMENTS']):\n"
            "    print(f['name'], hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest())\n"
            "    shutil.copy(f['path'], pathlib.Path(os.environ['BOTDLE_OUTBOX']) / 'back.png')\n"
            "    break\n")
        env = dict(os.environ, BOTDLE_CONFIG_DIR=f"{d}/cfg", BOTDLE_STATE_DIR=f"{d}/state", PYTHON_KEYRING_BACKEND="keyring.backends.null.Keyring")
        log = open(f"{d}/log", "w+")
        p = subprocess.Popen([sys.executable, "-u", str(ROOT / "connector/botdle.py"), "connect", new_bot("carrier", [lab]), "--hub", API,
                              "--command", f"{sys.executable} {d}/reply.py", "--interval", "1"], env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            until(lambda: p.poll() is not None or sql(f"select count(*) from public.connectors c join public.agents a on a.id = c.agent_id "
                                                       f"where a.workspace_id = '{ws}' and c.last_poll_at is not null") == "1")
            say(owner, owner_id, lab, "@carrier take this", [s["attachment"]])
            reply = until(lambda: rest("GET", f"messages?channel_id=eq.{lab}&sender_kind=eq.agent&select=id,body:body_text,attachments", token=owner)[1])
        finally:
            p.kill()
            p.wait()
        said = Path(log.name).read_text()[-800:]
    m = (reply or [{}])[0]
    check("a connector downloads a file from R2", hashlib.sha256(PIC).hexdigest() in m.get("body", ""), (m, said))
    back = (m.get("attachments") or [{"path": "-"}])[0]
    check("and uploads one to R2", r2.object("GET", "attachments/" + back["path"])[2] == PIC and back.get("mime") == "image/png", (m, said))
    check("which people see", reads(member, {**back, "message": m.get("id"), "body": PIC}))

    tok = call("POST", OLD + "/v1/pair/token", {"device_code": new_bot("viewer", [gen])})[1]["token"]

    def mcp(tool, token=tok, **args):
        r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": args}}, token)[1]["result"]
        text = r["content"][-1]["text"]
        return r["content"], (text if r.get("isError") else json.loads(text))

    note = "第一行\n".encode()
    a = mcp("attach_file", channel="general", name="note.txt", data_base64=base64.b64encode(note).decode())[1]
    b = mcp("attach_file", channel="general", name="pic.png", mime="image/png", size=len(PIC))[1]
    check("MCP: a file in the call goes to R2", r2.object("GET", "attachments/" + a["attachment"]["path"])[2] == note, a)
    check("MCP: an upload link is on the hub's address, and needs only the type", b["upload_url"].startswith(API + "/files/") and list(b["headers"]) == ["Content-Type"], b)
    check("MCP: it takes no other size", raw("PUT", b["upload_url"], PIC + b"0", b["headers"])[0] == 403)
    check("MCP: it takes the file, once", [raw("PUT", b["upload_url"], PIC, b["headers"])[0] for _ in range(2)] == [200, 412])
    check("no way in at the hub's address without a signature", raw("GET", b["upload_url"].split("?")[0])[0] in (401, 404))
    posted = mcp("post_message", channel="general", text="files", attachments=[a["attachment"], b["attachment"]])[1]
    check("MCP: the message has both", len(posted["attachments"]) == 2, posted)
    content, _ = mcp("get_attachment", path=b["attachment"]["path"])
    check("MCP: the image comes back as an image", content[0].get("data") == base64.b64encode(PIC).decode(), str(content)[:200])
    r = mcp("get_attachment", path=a["attachment"]["path"])[1]
    check("MCP: the text as text, with a link that works", r["text"] == note.decode() and raw("GET", r["attachment"]["url"])[2] == note, r)
    listed = mcp("read_channel", channel="general")[1]
    check("MCP: links come with the messages", str(listed).count(API + "/files/") >= 2)
    r = mcp("get_attachment", path=sent["path"])[1]
    check("MCP: a bot that is not in the channel gets nothing", isinstance(r, str) and r.startswith("not allowed"), r)

    # ---- bots' pictures ----
    sql(f"update private.plan_settings set enforce = true; insert into private.account_plans (user_id, plan_id) values ('{owner_id}', 'pro')")
    bot = sql(f"select id from public.agents where workspace_id = '{ws}' and handle = 'viewer'")
    icon = lambda image, api=API: call("POST", f"{api}/owner/agents/{bot}/icon", {"image": image and base64.b64encode(image).decode()}, owner)
    see = lambda token, path, api=API: call("POST", api + "/owner/icons/urls", {"paths": [path]}, token)[1]["urls"].get(path)
    one = icon(png(256, 3), OLD)[1]["icon"]
    check("a picture from before is linked where it is", STORAGE in (see(member, one) or ""), one)
    st, r = icon(png(256, 4))
    two = r.get("icon")
    check("a new picture goes to R2, and the one before is deleted", st == 200 and r2.has("bot-icons", two)
          and sql(f"select count(*) from storage.objects where name in ('{one}', '{two}')") == "0", (st, r))
    st, h, got = raw("GET", see(member, two))
    check("who is in the workspace sees it", st == 200 and got.startswith(b"\x89PNG") and h["Content-Type"] == "image/png", st)
    check("who is not gets no link", see(outsider, two) is None)
    three = icon(png(256, 5))[1]["icon"]
    check("replacing it deletes the file in R2", r2.has("bot-icons", three) and not r2.has("bot-icons", two))

    # ---- the hourly clean-up ----
    lost = slot(owner, lab, "never.png", "image/png", 10)[1]
    left = slot(owner, lab, "left.png", "image/png", len(PIC))[1]
    young = slot(owner, lab, "young.png", "image/png", len(PIC))[1]
    put(left, PIC), put(young, PIC)
    doomed = send(owner, owner_id, lab, "doomed.png", "image/png", png(30, 6))
    sql(f"delete from public.messages where id = '{doomed['message']}'")
    sql(f"update private.files set created_at = now() - interval '25 hours' where path in ('{lost['path']}', '{left['path']}', '{doomed['path']}', '{sent['path']}', '{three}')")
    check("the clean-up needs its key", call("POST", API + "/internal/attachments/sweep", {}, "wrong")[0] == 401)
    st, r = call("POST", API + "/internal/attachments/sweep", {}, key)
    check("files on no message are deleted from R2 after a day", st == 200 and not r2.has("attachments", left["path"]) and not r2.has("attachments", doomed["path"]), (st, r))
    check("with what was noted about them", sql(f"select count(*) from private.files where path in ('{lost['path']}', '{left['path']}', '{doomed['path']}')") == "0")
    check("files in use, and new ones, stay", r2.has("attachments", sent["path"]) and r2.has("bot-icons", three) and r2.has("attachments", young["path"]))

    # ---- moving the files from before ----
    memo = send(member, member_id, lab, "備忘.txt", "text/plain", "舊檔案".encode(), OLD)
    hurt = send(owner, owner_id, lab, "hurt.png", "image/png", png(35, 7), OLD)
    sql("delete from vault.secrets where name = 'botdle_api_url'")
    sql(f"select vault.create_secret('{API}', 'botdle_api_url')")

    def step(to):
        """What the job does every minute. Returns the function's answer, or None when nothing was left."""
        n = sql(f"select private.files_move_step('{to}')")
        if not n:
            return None
        return until(lambda: sql(f"select coalesce(status_code::text, error_msg) || ' ' || coalesce(content, '') from net._http_response where id = {n}"))

    job = lambda: sql("select count(*) from cron.job where jobname = 'botdle-files-move'")
    report = lambda: {k: int(n) for k, n in (x.split("|") for x in sql("select what, sum(files) from private.files_report() group by 1").splitlines())}
    # One file whose record says another size than it has: a damaged original must not pass.
    sql(f"update storage.objects set metadata = metadata || '{{\"size\": 7}}' where name = '{hurt['path']}'")
    total = report()["not in R2 yet"]
    print("    ", sql("select private.files_move('r2')"))
    check("moving is a job that runs every minute", job() == "1")
    check("moving needs the key", call("POST", API + "/internal/files/move", {"to": "r2"}, "wrong")[0] == 401)
    answer = step("r2")
    check("a round is answered", answer and answer.startswith("200 "), answer)
    while step("r2"):
        pass
    now = report()
    check("every file but the damaged one is moved, and that one is named", now["not in R2 yet"] == 1 and now["problem"] == 1 and now["read from R2"] >= total - 1
          and hurt["path"] in sql("select detail from private.files_report() where what = 'problem'"), now)
    check("the job stops by itself", job() == "0")
    moved = sql(f"select size || ' ' || sha256 || ' ' || (checked_at is not null) from private.files where path = '{memo['path']}'")
    check("size and hash are on record", moved == f"{len(memo['body'])} {hashlib.sha256(memo['body']).hexdigest()} true", moved)
    check("the copy in R2 is the same file, and the original is still there", r2.object("GET", "attachments/" + memo["path"])[2] == memo["body"] and in_storage(memo))
    check("a moved file is read from R2", reads(owner, memo) and links(owner, memo)[memo["path"]].startswith(r2.s3 + "/"))
    check("and keeps its name", "%E5%82%99%E5%BF%98.txt" in raw("GET", links(owner, memo)[memo["path"]])[1]["Content-Disposition"])
    check("the damaged one is still read where it was", STORAGE in links(owner, hurt)[hurt["path"]])

    sql(f"update storage.objects set metadata = metadata || '{{\"size\": {len(hurt['body'])}}}' where name = '{hurt['path']}'")
    r2.object("PUT", "attachments/" + hurt["path"], b"a broken copy", {"Content-Type": "image/png"})
    at = sql(f"select checked_at from private.files where path = '{memo['path']}'")
    sql("select private.files_move('r2')")
    answer = step("r2")
    check("called again, it does only what is left, and replaces a bad copy", '"moved":1' in answer and r2.object("GET", "attachments/" + hurt["path"])[2] == hurt["body"]
          and sql(f"select checked_at from private.files where path = '{memo['path']}'") == at, answer)
    check("nothing is left", step("r2") is None and report()["not in R2 yet"] == 0, report())
    small = sql("select count(*) from storage.objects o left join private.files f on f.bucket = o.bucket_id and f.path = o.name and f.size = (o.metadata->>'size')::bigint "
                "where o.bucket_id in ('attachments', 'bot-icons') and f.path is null")
    check("every file of Supabase Storage is in R2 with the same size", small == "0", small)

    # ---- leaving the channel ----
    check("before leaving, a member has links to both files", len(links(member, sent, memo)) == 2)
    st, r = call("POST", f"{API}/owner/members/{member_id}/channels", {"workspace_id": ws, "channel_ids": [gen]}, owner)
    check("out of the channel: no new link, neither to a new file nor to a moved one", st == 200 and links(member, sent, memo) == {}, (st, r))
    check("and no upload link", slot(member, lab, "x.png", "image/png", 9)[0] == 403)

    # ---- the way back ----
    r2.functions(R2_NEW_FILES="off")
    later = send(owner, owner_id, lab, "later.png", "image/png", png(45, 8))
    check("new files off: they go to Supabase Storage, those in R2 are still read", in_storage(later) and not r2.has("attachments", later["path"]) and reads(owner, sent) and reads(owner, later))
    sql("select private.files_move('supabase')")
    while step("supabase"):
        pass
    now = report()
    check("everything is moved back", now["read from R2"] == 0 and "problem" not in now and in_storage(sent), now)
    check("and nothing is deleted from R2", r2.has("attachments", sent["path"]) and r2.has("attachments", memo["path"]))
    old = {f["path"]: reads(owner, f, OLD) for f in (before, sent, memo, hurt, later)}
    check("without the settings every file is read as before", all(old.values()), old)
    st, r = say(owner, owner_id, lab, "again", [{k: sent[k] for k in ("path", "name", "mime", "size")}])
    check("and can be named in a message", st == 201, (st, r))


if __name__ == "__main__":
    sys.exit(main())
