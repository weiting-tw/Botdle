"""Files in Cloudflare R2, end to end on a local Supabase stack: uploads by a person, by the real
connector and over MCP, who gets a link, what a link allows, what someone finds who can open the
storage only, a key that is missing or wrong, bots' pictures, the hourly clean-up, moving the files
from before, changing the key, and the way back. MinIO stands in for R2 (support/r2_stack.py); the
stack's own functions have no R2 settings and are asked too.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_files_r2.py

PSQL must go through the stack's own database container: its name says which stack it is. Limits and
a file key are on while it runs, so run it alone. Needs Node, for the code that decrypts. Never point it at the hosted project.
"""
import base64
import hashlib
import hmac
import http.client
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
import urllib.parse
import urllib.request
import zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from http_account_deletion import run as delete_account
from http_connect_and_revoke import BASE, KEY, call, check, join, results
from support.r2_stack import docker, R2Stack

PSQL = shlex.split(os.environ.get("PSQL", "docker exec -i supabase_db_botdle psql -U postgres -d postgres"))
ROOT = Path(__file__).resolve().parents[2]
OLD = BASE + "/functions/v1/api"  # the functions as they are without the settings
STORAGE = "/storage/v1/"


def sql(q):
    r = subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], capture_output=True, text=True, check=True)
    return r.stdout.strip()


def fails(q):
    return subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], capture_output=True, text=True).stderr


def raw(method, url, body=None, headers=None, timeout=60):
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()


def chunked(s, body):
    """The status of an upload that does not say its size beforehand."""
    u = urllib.parse.urlsplit(s["upload_url"])
    c = http.client.HTTPConnection(u.netloc, timeout=60)
    c.request("PUT", f"{u.path}?{u.query}", iter([body[:100], body[100:]]), s["headers"], encode_chunked=True)
    return c.getresponse().status


def opened(files):
    """[bytes from the storage, key, place, size] each -> the SHA-256 of what is inside, or the error, by the code of the functions."""
    code = """
      import { open, HEAD } from "./supabase/functions/_shared/seal.ts";
      import { createHash } from "node:crypto";
      import { text } from "node:stream/consumers";
      const out = [];
      for (const [b64, key, place, size] of JSON.parse(await text(process.stdin))) {
        const b = new Uint8Array(Buffer.from(b64, "base64")), h = createHash("sha256");
        try {
          for await (const p of open(b.subarray(0, HEAD), [b.subarray(HEAD)], { start: 0, end: size - 1 }, size, new Uint8Array(Buffer.from(key, "hex")), place)) h.update(p);
          out.push(h.digest("hex"));
        } catch (e) { out.push(e.constructor.name); }
      }
      console.log(JSON.stringify(out));"""
    r = subprocess.run(["node", "--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", code], cwd=ROOT, capture_output=True, text=True, check=True,
                       input=json.dumps([[base64.b64encode(b).decode(), *rest] for b, *rest in files]))
    return json.loads(r.stdout)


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
            r2.forget()
            sql(f"update private.plan_settings set enforce = {'true' if limits == 't' else 'false'}")
            sql(f"select vault.update_secret(id, '{api_url}') from vault.secrets where name = 'botdle_api_url'" if api_url
                else "delete from vault.secrets where name = 'botdle_api_url'")
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


def run(r2):
    API, MCP = r2.url + "/functions/v1/api", r2.url + "/functions/v1/mcp"
    FILES = API + "/files/"
    stamp = f"{int(time.time())}-{os.getpid()}"

    def person(name):
        _, a = call("POST", BASE + "/auth/v1/signup", {"email": f"r2-{name}-{stamp}@example.test", "password": "r2-" + os.urandom(6).hex()}, headers={"apikey": KEY})
        return a["access_token"], a["user"]["id"]

    def rest(method, path, body=None, token=None):
        return call(method, f"{BASE}/rest/v1/{path}", body, token, headers={"apikey": KEY, "Prefer": "return=representation"})

    owner, owner_id = person("owner")
    member, member_id = person("member")
    outsider, outsider_id = person("outsider")
    ws = call("POST", OLD + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    other_ws = call("POST", OLD + "/owner/bootstrap", {}, outsider)[1]["workspace"]["id"]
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
            s["upload_url"] = BASE + STORAGE + s["upload_url"].split(STORAGE, 1)[1]
        assert put(s, body)[0] == 200, s
        st, m = say(token, who, channel, name, [s["attachment"]])
        assert st == 201, (st, m)
        return {**m[0]["attachments"][0], "message": m[0]["id"], "body": body}

    def links(token, *files, api=API):
        return call("POST", api + "/owner/attachments/urls", {"message_ids": [f["message"] for f in files]}, token)[1]["urls"]

    def reads(token, f, api=API):
        url = links(token, f, api=api).get(f["path"])
        if url and STORAGE in url:
            url = BASE + STORAGE + url.split(STORAGE, 1)[1]
        return bool(url) and raw("GET", url)[2] == f["body"]

    in_storage = lambda f: sql(f"select count(*) from storage.objects where name = '{f['path']}'") == "1"
    noted = lambda f: sql(f"select count(*) from private.files where path = '{f['path']}'")
    key = sql("select decrypted_secret from vault.decrypted_secrets where name = 'botdle_attachment_sweep_key'")
    # In R2 the name its sender gave a file is left out.
    named = lambda k, f, bucket="attachments": f"{k}/{bucket}/" + re.sub(r"([0-9a-f-]{36})-[^/]*$", r"\1", f["path"] if isinstance(f, dict) else f)
    stored = lambda k, f, bucket="attachments": r2.object("GET", named(k, f, bucket))
    has = lambda k, f, bucket="attachments": stored(k, f, bucket)[0] == 200

    place = lambda f: "attachments/" + f["path"]

    # ---- before a key is in use, and a person's upload ----
    before = send(owner, owner_id, lab, "before.png", "image/png", png(40, 1))
    check("without a key in use a file goes to Supabase Storage, also with the R2 settings", in_storage(before) and noted(before) == "0")
    late = slot(owner, lab, "late.png", "image/png", 9)[1]
    late["upload_url"] = BASE + STORAGE + late["upload_url"].split(STORAGE, 1)[1]
    k1 = r2.use_key()
    check("a file from before is read from there, also with a key in use", reads(member, before) and STORAGE in links(member, before)[before["path"]])
    put(late, b"in clear!")
    st, r = say(owner, owner_id, lab, "late", [late["attachment"]])
    check("a file that got into Supabase Storage in the clear since then is not taken", in_storage(late) and "was not uploaded" in str(r), (st, r))

    PIC = png(50, 2)
    st, s = slot(owner, lab, "報告 \"1\".png", "image/png", len(PIC))
    check("with a key in use the page gets a link to the hub", st == 200 and s["upload_url"].startswith(FILES) and "token" not in s and list(s["headers"]) == ["Content-Type"], s)
    check("whoever is not in the channel gets no upload link", slot(outsider, lab, "x.png", "image/png", 9)[0] == 403)
    check("a message can't name a file that is not there yet", "was not uploaded" in str(say(owner, owner_id, lab, "too soon", [s["attachment"]])[1]))

    # What the link allows: this file, once.
    path_of = lambda url: url.split("?")[0]
    check("a larger file is refused", put(s, PIC + b"0" * 1000)[0] == 400)
    check("a smaller one too", put(s, PIC[:-5])[0] == 400)
    check("also when its size is not said beforehand", [chunked(s, x) for x in (PIC + b"0", PIC[:-1])] == [400, 400])
    check("another type is refused", put(s, PIC, {"Content-Type": "text/html"})[0] == 400)
    check("the link does not fit the place of someone else's file",
          raw("PUT", s["upload_url"].replace(path_of(s["upload_url"]), path_of(slot(member, lab, "m.png", "image/png", len(PIC))[1]["upload_url"])), PIC, s["headers"])[0] == 403)
    check("a longer life can't be written into the link", raw("PUT", re.sub(r"e=(\d+)", lambda m: f"e={int(m[1]) + 9999}", s["upload_url"]), PIC, s["headers"])[0] == 403)
    check("nothing of that was stored", not has(k1, s))
    check("the right file goes in", put(s, PIC)[0] == 200)
    first = stored(k1, s)[2]
    check("and can't be overwritten with the same link", put(s, PIC[:-4] + b"evil")[0] == 409 and stored(k1, s)[2] == first)
    st, r = say(owner, owner_id, gen, "wrong channel", [s["attachment"]])
    check("a message in another channel can't name it", "another channel" in str(r), (st, r))
    st, m = say(owner, owner_id, lab, "a picture", [s["attachment"]])
    check("a message can name it, and nothing of it is in Supabase Storage", st == 201 and not in_storage(s), (st, m))
    sent = {**m[0]["attachments"][0], "message": m[0]["id"], "body": PIC}
    over = slot(owner, lab, "big.png", "image/png", 10485761)
    check("no upload link above the size limit", over[0] == 400 and "10 MB" in str(over[1]), over)

    # ---- what someone finds who can open the storage but not the database ----
    words = "這句話不能被看到 not to be seen ".encode() * 5000
    memo_new = send(owner, owner_id, lab, "secret.txt", "text/plain", words)
    st, h, cipher = stored(k1, memo_new)
    check("in R2 is something else than the file, and it does not say what it is", st == 200 and cipher.startswith(b"BDL1") and len(cipher) == len(words) + 36 + 16 * -(-len(words) // 65536)
          and h["Content-Type"] == "application/octet-stream", (st, len(cipher)))
    check("nor does its name", memo_new["path"].endswith("-secret.txt") and r2.object("GET", f"{k1}/{place(memo_new)}")[0] == 404 and "secret" not in named(k1, memo_new))
    check("no part of the file is in it", not any(words[i:i + 12] in cipher for i in range(0, len(words), 12)) and b"PNG" not in first[:200])
    twin = send(owner, owner_id, lab, "secret.txt", "text/plain", words)
    check("the same file twice looks different", stored(k1, twin)[2][36:] != cipher[36:])
    mine, theirs = (sql(f"select private.file_key_of('{k1}', '{w}')") for w in (ws, other_ws))
    master = sql(f"select private.file_key_secret('{k1}')")
    out = opened([[cipher, k, p, n] for k, p, n in ((mine, place(memo_new), len(words)), (theirs, place(memo_new), len(words)), (master, place(memo_new), len(words)),
                                                     (mine, place(twin), len(words)), (mine, place(memo_new), len(words) - 1))])
    check("the workspace's key opens it", out[0] == hashlib.sha256(words).hexdigest(), out)
    check("another workspace's key does not", mine != theirs and out[1] == "BadSeal", out)
    check("nor the key they are made from, nor as another file or size", out[2:] == ["BadSeal"] * 3, out)

    # Someone who can write to R2 but has no key.
    url = links(member, memo_new)[memo_new["path"]]
    name = named(k1, memo_new)
    broken = [cipher[:70000] + bytes([cipher[70000] ^ 1]) + cipher[70001:], cipher[:-20], stored(k1, twin)[2], b"BDL1 no", words]
    got = []
    for x in broken:
        r2.object("PUT", name, x)
        try:
            got.append(raw("GET", url, timeout=3)[2])
        except (OSError, http.client.HTTPException):
            got.append(b"")  # the hub stopped in the middle
    check("a file changed, cut off or swapped in R2 is not given out as if it were right", all(len(g) <= 65536 for g in got[:2]) and all(b"internal_error" in g for g in got[2:]), [g[:60] for g in got])
    r2.object("PUT", name, cipher)
    check("put back, it opens again", raw("GET", url)[2] == words)

    # ---- who gets a link, and how long it works ----
    url = links(member, sent)[sent["path"]]
    st, h, got = raw("GET", url)
    check("someone in the channel sees it", got == PIC and h["Content-Type"] == "image/png" and int(h["Content-Length"]) == len(PIC), (st, dict(h)))
    h = raw("GET", url + "&download=" + urllib.parse.quote("報告 \"1\".png"))[1]
    check("a browser saves it under its name when asked", "filename*=UTF-8''%E5%A0%B1%E5%91%8A%20%221%22.png" in h["Content-Disposition"], h["Content-Disposition"])
    url2, n = links(member, memo_new)[memo_new["path"]], len(words)
    parts = {"bytes=2-5": (2, 6), "bytes=65530-65545": (65530, 65546), "bytes=65536-131071": (65536, 131072), "bytes=100000-": (100000, n), "bytes=-10": (n - 10, n), f"bytes=5-{n * 2}": (5, n)}
    for ask, (a, b) in parts.items():
        st, h, got = raw("GET", url2, headers={"Range": ask})
        check(f"a part of it can be asked for, as video players do: {ask}", st == 206 and got == words[a:b] and h["Content-Range"] == f"bytes {a}-{b - 1}/{n}", (st, len(got), h["Content-Range"]))
    st, h, _ = raw("GET", url2, headers={"Range": f"bytes={n}-"})
    check("a part after the end is refused", st == 416 and h["Content-Range"] == f"bytes */{n}", st)
    ends = lambda u: int(re.search(r"e=(\d+)", u)[1]) - time.time()
    check("download links end after an hour, upload links after two", 3500 < ends(url) <= 3600 and 7000 < ends(s["upload_url"]) <= 7200)
    check("someone outside gets no link", links(outsider, sent) == {})
    check("no link, no file: not without a signature", raw("GET", path_of(url))[0] == 403)
    check("nor for another file with this one", raw("GET", url.replace(sent["path"], memo_new["path"]))[0] == 403)
    check("nor to write with a link to read, or read with one to write", raw("PUT", url, b"evil")[0] == 403 and raw("GET", s["upload_url"])[0] == 403)
    check("nor with a signature that is something else", [raw("GET", re.sub(r"s=[\w-]+", "s=" + x, url))[0] for x in ("", "a", "A" * 43, "%00")] == [403] * 4)
    # A link made as the hub makes it, that ends so soon that a test can wait for it.
    service = docker("exec", r2.edge, "printenv", "SUPABASE_SERVICE_ROLE_KEY")
    def link(method, f, seconds):
        end = int(time.time()) + seconds
        mac = hmac.new(service.encode(), f"botdle file link\n{method}\n{place(f)}\n{end}".encode(), hashlib.sha256).digest()
        return f"{FILES}{place(f)}?e={end}&s={base64.urlsafe_b64encode(mac).decode().rstrip('=')}"
    unused = slot(owner, lab, "slow.png", "image/png", len(PIC))[1]
    short, short_up = link("GET", sent, 3), link("PUT", unused, 3)
    works = raw("GET", short)[0]
    time.sleep(4)
    ended = [raw("GET", short)[0], raw("PUT", short_up, PIC, unused["headers"])[0]]
    check("a link that has ended gives nothing and takes nothing", (works, ended) == (200, [403, 403]) and not has(k1, unused), (works, ended))

    # ---- the largest files, two at a time: a function has 256 MB ----
    # The start of an MP4, then what does not compress.
    film = b"\0\0\0\x18ftypisom" + os.urandom(1 << 20) * 50
    film = film[:50 * 1024 * 1024]
    sql(f"update private.plan_settings set enforce = false")
    with ThreadPoolExecutor(2) as pool:
        films = list(pool.map(lambda i: send(owner, owner_id, lab, f"film{i}.mp4", "video/mp4", film), range(2)))
        check("two videos of 50 MB at once go in and come out whole", all(pool.map(lambda f: reads(member, f), films)))
    a = len(film) - 70000
    st, _, got = raw("GET", links(member, films[0])[films[0]["path"]], headers={"Range": f"bytes={a}-"})
    check("and can be played from near the end", st == 206 and got == film[a:], st)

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
    check("and uploads one to R2, encrypted", stored(k1, back)[2].startswith(b"BDL1") and back.get("mime") == "image/png", (m, said))
    check("which people see", reads(member, {**back, "message": m.get("id"), "body": PIC}))

    tok = call("POST", OLD + "/v1/pair/token", {"device_code": new_bot("viewer", [gen])})[1]["token"]

    def mcp(tool, token=tok, at=MCP, **args):
        r = call("POST", at, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": args}}, token)[1]["result"]
        text = r["content"][-1]["text"]
        return r["content"], (text if r.get("isError") else json.loads(text))

    note = "第一行\n".encode()
    a = mcp("attach_file", channel="general", name="note.txt", data_base64=base64.b64encode(note).decode())[1]
    b = mcp("attach_file", channel="general", name="pic.png", mime="image/png", size=len(PIC))[1]
    check("MCP: a file in the call goes to R2, encrypted", stored(k1, a["attachment"])[2].startswith(b"BDL1"), a)
    check("MCP: an upload link leads to the hub, and needs only the type", b["upload_url"].startswith(FILES) and list(b["headers"]) == ["Content-Type"], b)
    check("MCP: it takes no other size", raw("PUT", b["upload_url"], PIC + b"0", b["headers"])[0] == 400)
    check("MCP: it takes the file, once", [raw("PUT", b["upload_url"], PIC, b["headers"])[0] for _ in range(2)] == [200, 409])
    posted = mcp("post_message", channel="general", text="files", attachments=[a["attachment"], b["attachment"]])[1]
    check("MCP: the message has both", len(posted["attachments"]) == 2, posted)
    content, _ = mcp("get_attachment", path=b["attachment"]["path"])
    check("MCP: the image comes back as an image", content[0].get("data") == base64.b64encode(PIC).decode(), str(content)[:200])
    r = mcp("get_attachment", path=a["attachment"]["path"])[1]
    check("MCP: the text as text, with a link that works", r["text"] == note.decode() and raw("GET", r["attachment"]["url"])[2] == note, r)
    listed = mcp("read_channel", channel="general")[1]
    check("MCP: links come with the messages", str(listed).count(FILES) >= 2)
    r = mcp("get_attachment", path=sent["path"])[1]
    check("MCP: a bot that is not in the channel gets nothing", isinstance(r, str) and r.startswith("not allowed"), r)

    # ---- bots' pictures ----
    sql(f"update private.plan_settings set enforce = true; insert into private.account_plans (user_id, plan_id) values ('{owner_id}', 'pro')")
    bot = sql(f"select id from public.agents where workspace_id = '{ws}' and handle = 'viewer'")
    icon = lambda image, api=API: call("POST", f"{api}/owner/agents/{bot}/icon", {"image": image and base64.b64encode(image).decode()}, owner)
    see = lambda token, path, api=API: call("POST", api + "/owner/icons/urls", {"paths": [path]}, token)[1]["urls"].get(path)
    shown = lambda token: (rest("GET", f"agents?id=eq.{bot}&select=icon", token=token)[1] or [{}])[0].get("icon")
    sql("select private.file_key_stop()")
    one = icon(png(256, 3), OLD)[1]["icon"]
    sql(f"select private.file_key_use('{k1}')")
    check("a picture from before is read as before", shown(member) == one and not one.startswith("r2/"), one)
    st, r = icon(png(256, 4))
    two = r["icon"].removeprefix("r2/")
    check("a new picture is encrypted in R2, and the one before is deleted", st == 200 and stored(k1, two, "bot-icons")[2].startswith(b"BDL1")
          and sql(f"select count(*) from storage.objects where name in ('{one}', '{two}')") == "0", (st, r))
    check("the page is told to ask the hub for it", r["icon"] == "r2/" + two and shown(member) == "r2/" + two, r)
    st, h, got = raw("GET", see(member, two))
    check("who is in the workspace sees it", st == 200 and got.startswith(b"\x89PNG") and h["Content-Type"] == "image/png", st)
    check("who is not gets no link", see(outsider, two) is None and shown(outsider) is None)
    three = icon(png(256, 5))[1]["icon"].removeprefix("r2/")
    check("replacing it deletes the file in R2", has(k1, three, "bot-icons") and not has(k1, two, "bot-icons"))
    check("a plain account's bot has none, and there is no link", sql(f"update private.account_plans set plan_id = 'free' where user_id = '{owner_id}' returning 1") == "1"
          and shown(member) is None and see(member, three) is None)
    sql(f"update private.account_plans set plan_id = 'pro' where user_id = '{owner_id}'")

    # ---- the hourly clean-up ----
    lost = slot(owner, lab, "never.png", "image/png", 10)[1]
    left = slot(owner, lab, "left.png", "image/png", len(PIC))[1]
    young = slot(owner, lab, "young.png", "image/png", len(PIC))[1]
    put(left, PIC), put(young, PIC)
    doomed = send(owner, owner_id, lab, "doomed.png", "image/png", png(30, 6))
    gone = links(owner, doomed)[doomed["path"]]
    sql(f"delete from public.messages where id = '{doomed['message']}'")
    sql(f"update private.files set created_at = now() - interval '25 hours' where path in ('{lost['path']}', '{left['path']}', '{doomed['path']}', '{sent['path']}', '{three}')")
    check("the clean-up needs its key", call("POST", API + "/internal/attachments/sweep", {}, "wrong")[0] == 401)
    st, r = call("POST", API + "/internal/attachments/sweep", {}, key)
    check("files on no message are deleted from R2 after a day", st == 200 and not has(k1, left) and not has(k1, doomed), (st, r))
    check("with what was noted about them, and links to them end", [noted(f) for f in (lost, left, doomed)] == ["0"] * 3 and raw("GET", gone)[0] == 404)
    check("files in use, and new ones, stay", has(k1, sent) and has(k1, three, "bot-icons") and has(k1, young))

    # ---- no key, no new files ----
    def refused(api=API):
        """All the ways in say no, and nothing was stored anywhere."""
        n = "select (select count(*) from storage.objects) || ' ' || (select count(*) from private.files where stored_at is not null)"
        was = sql(n)
        said = [slot(owner, lab, "no.png", "image/png", len(PIC), api), icon(png(256, 9), api)]
        a = mcp("attach_file", at=MCP if api == API else OLD.replace("/api", "/mcp"), channel="general", name="no.txt", data_base64="bm8=")[1]
        b = mcp("attach_file", at=MCP if api == API else OLD.replace("/api", "/mcp"), channel="general", name="no.png", mime="image/png", size=9)[1]
        return all(x[0] in (409, 503) and str(x[1].get("message")).startswith("files_") for x in said) and isinstance(a, str) and isinstance(b, str) and sql(n) == was, (said, a, b)

    waiting = slot(owner, lab, "waiting.png", "image/png", len(PIC))[1]
    secret = sql(f"select secret_id from private.file_keys where id = '{k1}'")
    sql(f"select vault.update_secret('{secret}', '{'0' * 64}')")  # someone put another key there
    check("a wrong key: new files are refused, by every way", *refused())
    st, _, body = put(waiting, PIC)
    check("also with an upload link from before", st == 409 and not has(k1, waiting) and not in_storage(waiting), (st, body))
    st, _, body = raw("GET", url)
    check("a file that is there is not given out as something else", st == 409 and PIC not in body, st)
    check("the owner sees that the key is wrong", sql("select readable from private.file_key_status()") == "f")
    sql(f"select vault.update_secret('{secret}', '{master}')")
    check("with the right key back, the same links work", raw("GET", url)[2] == PIC and put(waiting, PIC)[0] == 200)
    sql(f"delete from vault.secrets where id = '{secret}'")
    check("no key at all: refused too", *refused())
    sql(f"select vault.create_secret('{'1' * 64}', 'copy-{stamp}'); select vault.create_secret('{master}', 'right-{stamp}')")
    relinked = [sql(f"select private.file_key_relink('{k1}', '{n}-{stamp}')") for n in ("copy", "right")]
    check("a saved copy of the key can be put back, and only the right one", relinked == ["f", "t"] and raw("GET", url)[2] == PIC, relinked)
    sql(f"delete from vault.secrets where name = 'copy-{stamp}'")
    check("functions without the R2 settings refuse as well", *refused(OLD))
    r2.functions(R2_SECRET_ACCESS_KEY=None)
    check("and with one of the settings missing", *refused())

    # ---- the page gets files from R2 itself ----
    r2.functions(R2_DIRECT="on")
    st, _, body = raw("GET", url + "&direct")
    it = json.loads(body)
    st2, _, sealed = raw("GET", it["url"], headers={"Range": "bytes=0-99999999"})
    check("switched on: a link also gives where the ciphertext is, and the file's key", st == 200 and it["url"].startswith(f"{r2.s3}/botdle-files/") and it["size"] == len(PIC)
          and st2 == 206 and sealed == stored(k1, s)[2] and PIC not in sealed, (st, st2, it["url"].split("?")[0]))
    check("that address does nothing but read this one file", [raw("PUT", it["url"], b"evil")[0], raw("DELETE", it["url"])[0],
          raw("GET", re.sub(r"[0-9a-f-]{36}\?", "00000000-0000-4000-8000-000000000000?", it["url"]))[0]] == [403, 403, 403] and stored(k1, s)[2] == sealed)
    check("a link that the hub did not make gives nothing", raw("GET", re.sub(r"e=(\d+)", lambda m: f"e={int(m[1]) + 9999}", url) + "&direct")[0] == 403)
    check("and the same link still gives the file itself, for bots", raw("GET", url)[2] == PIC)
    r2.functions()
    check("switched off: only the file itself", raw("GET", url + "&direct")[0] == 409 and raw("GET", url)[2] == PIC)

    # ---- moving the files from before ----
    sql("select private.file_key_stop()")
    memo = send(member, member_id, lab, "備忘.txt", "text/plain", "舊檔案".encode() * 9999, OLD)
    hurt = send(owner, owner_id, lab, "hurt.png", "image/png", png(35, 7), OLD)
    sql(f"select private.file_key_use('{k1}')")
    sql("delete from vault.secrets where name = 'botdle_api_url'")
    sql(f"select vault.create_secret('{API}', 'botdle_api_url')")

    def step(to):
        """What the job does every minute. Returns the function's answer, or None when nothing was left."""
        n = sql(f"select private.files_move_step('{to}')")
        if not n:
            return None
        return until(lambda: sql(f"select coalesce(status_code::text, error_msg) || ' ' || coalesce(content, '') from net._http_response where id = {n}"))

    def start(to):
        """files_move, with its job made but not running by itself: a round at a moment the test didn't pick
        would take files from under it."""
        return sql(f"select private.files_move('{to}'); select cron.alter_job(jobid, active := false) from cron.job where jobname = 'botdle-files-move'")

    job = lambda: sql("select count(*) from cron.job where jobname = 'botdle-files-move'")
    report = lambda: {k: int(n) for k, n in (x.split("|") for x in sql("select what, sum(files) from private.files_report() group by 1").splitlines())}
    # One file whose record says another size than it has: a damaged original must not pass.
    sql(f"update storage.objects set metadata = metadata || '{{\"size\": 7}}' where name = '{hurt['path']}'")
    total = report()["left to move to R2"]
    print("    ", start("r2"))
    check("moving is a job that runs every minute", job() == "1")
    check("moving needs the key of the job", call("POST", API + "/internal/files/move", {"to": "r2"}, "wrong")[0] == 401)
    answer = step("r2")
    check("a round is answered", answer and answer.startswith("200 "), answer)
    while step("r2"):
        pass
    now = report()
    check("every file but the damaged one is moved, and that one is named", now["left to move to R2"] == 1 and now["problem"] == 1 and now["moved, same size and hash"] >= total - 1
          and hurt["path"] in sql("select detail from private.files_report() where what = 'problem'"), now)
    check("the job stops by itself", job() == "0")
    moved = sql(f"select size || ' ' || sha256 || ' ' || (checked_at is not null) from private.files where path = '{memo['path']}'")
    check("size and hash of the file as it was are on record", moved == f"{len(memo['body'])} {hashlib.sha256(memo['body']).hexdigest()} true", moved)
    copy = stored(k1, memo)[2]
    check("the copy in R2 is encrypted, opens to the same file, and the original is still there", copy.startswith(b"BDL1") and memo["body"][:30] not in copy
          and opened([[copy, mine, place(memo), len(memo["body"])]]) == [hashlib.sha256(memo["body"]).hexdigest()] and in_storage(memo))
    check("a moved file is read from R2", reads(owner, memo) and links(owner, memo)[memo["path"]].startswith(FILES))
    check("the damaged one is still read where it was", STORAGE in links(owner, hurt)[hurt["path"]])

    sql(f"update storage.objects set metadata = metadata || '{{\"size\": {len(hurt['body'])}}}' where name = '{hurt['path']}'")
    r2.object("PUT", named(k1, hurt), b"a broken copy")
    at = sql(f"select checked_at from private.files where path = '{memo['path']}'")
    start("r2")
    answer = step("r2")
    check("called again, it does only what is left, and replaces a bad copy", '"moved":1' in answer and reads(owner, hurt)
          and links(owner, hurt)[hurt["path"]].startswith(FILES) and sql(f"select checked_at from private.files where path = '{memo['path']}'") == at, answer)
    check("nothing is left", step("r2") is None and report()["left to move to R2"] == 0, report())

    # ---- another key ----
    old_link = links(owner, memo)[memo["path"]]
    k2 = r2.use_key()
    fresh = send(owner, owner_id, lab, "fresh.png", "image/png", png(33, 8))
    check("after a change of key new files have the new one, and the others still open", has(k2, fresh) and not has(k1, fresh) and reads(owner, fresh) and reads(owner, memo))
    check("a key that files need can't be dropped", "still needed" in fails(f"select private.file_key_drop('{k1}')") and "still needed" in fails(f"select private.file_key_drop('{k2}')"))
    start("r2")
    while step("r2"):
        pass
    check("moving again encrypts everything with the new key", sql(f"select count(*) from private.files where key_id = '{k1}' and stored_at is not null") == "0" and "problem" not in report()
          and has(k2, memo) and reads(owner, memo) and reads(owner, sent) and reads(member, films[0]), report())
    check("what the old key had encrypted is deleted, and links from before go on", not any(has(k1, f) for f in (memo, sent, hurt)) and raw("GET", old_link)[2] == memo["body"])
    sql(f"delete from private.files where key_id = '{k1}' and stored_at is null")
    sql(f"select private.file_key_drop('{k1}')")
    check("now the old key can go, from Vault too", sql("select count(*) from private.file_keys") == "1" and sql(f"select count(*) from vault.secrets where name = 'right-{stamp}'") == "0")

    # ---- leaving the channel ----
    check("before leaving, a member has links to both files", len(links(member, sent, memo)) == 2)
    st, r = call("POST", f"{API}/owner/members/{member_id}/channels", {"workspace_id": ws, "channel_ids": [gen]}, owner)
    check("out of the channel: no new link, neither to a new file nor to a moved one", st == 200 and links(member, sent, memo) == {}, (st, r))
    check("and no upload link", slot(member, lab, "x.png", "image/png", 9)[0] == 403)

    # ---- an account is deleted ----
    leaver, leaver_id = person("leaver")
    left_ws = call("POST", OLD + "/owner/bootstrap", {}, leaver)[1]["workspace"]["id"]
    left_gen = rest("GET", f"channels?workspace_id=eq.{left_ws}&name=eq.general&select=id", token=leaver)[1][0]["id"]
    st, theirs = slot(leaver, left_gen, "mine.png", "image/png", len(PIC))
    put(theirs, PIC)
    st, r = rest("POST", "messages", {"workspace_id": left_ws, "channel_id": left_gen, "sender_kind": "human", "sender_user_id": leaver_id,
                                      "body": "mine", "attachments": [theirs["attachment"]]}, leaver)
    code, out = delete_account(leaver_id)
    check("before an account is deleted its files in R2 are counted", st == 201 and code == 0 and "1 files" in out and has(k2, theirs), (st, r, out))
    _, late = slot(leaver, left_gen, "late.png", "image/png", len(PIC))
    code, out = delete_account(leaver_id, "--delete", "--workspace", left_ws)
    check("the operator is told how many are left for the clean-up, not that it is done", code == 0 and "Not finished: 2 files in R2" in out and "Done." not in out, out)
    code, out = delete_account(leaver_id)
    check("and it is not on record as done", code == 0 and "deletion: running" in out, out)
    st, r = call("POST", API + "/internal/attachments/sweep", {}, key)
    check("the next clean-up deletes them, and no others", st == 200 and not has(k2, theirs) and noted(theirs) == "0" and has(k2, sent), (st, r))
    # The link was made before, and is still good.
    st, _ = put(late, PIC)[:2]
    check("a file that comes after that clean-up is known", st == 200 and has(k2, late) and noted(late) == "1", st)
    code, out = delete_account(leaver_id, "--delete")
    check("and it is still not done", code == 0 and "Not finished: 1 files in R2" in out, out)
    st, r = call("POST", API + "/internal/attachments/sweep", {}, key)
    check("the clean-up after that deletes it", st == 200 and not has(k2, late) and noted(late) == "0", (st, r))
    code, out = delete_account(leaver_id, "--delete")
    check("then it is done", code == 0 and "Done." in out and "Not finished" not in out, out)
    code, out = delete_account(leaver_id)
    check("and on record", code == 0 and "deletion: done" in out, out)

    # ---- the way back ----
    check("files can't be moved back while new ones still go to R2", "file_key_stop" in fails("select private.files_move('supabase')"))
    sql("select private.file_key_stop()")
    later = send(owner, owner_id, lab, "later.png", "image/png", png(45, 8))
    check("no key in use: new files go to Supabase Storage, those in R2 are still read", in_storage(later) and noted(later) == "0" and reads(owner, sent) and reads(owner, later))
    # The key is lost: what still has its original in Supabase Storage goes back without it, and the rest is named.
    secret = sql(f"select secret_id from private.file_keys where id = '{k2}'")
    kept = sql(f"select decrypted_secret from vault.decrypted_secrets where id = '{secret}'")
    sql(f"select vault.update_secret('{secret}', '{'0' * 64}')")
    start("supabase")
    while step("supabase"):
        pass
    now, problems = report(), sql("select detail from private.files_report() where what = 'problem'")
    check("without the key, files whose original is still there go back", in_storage(memo) and reads(owner, memo) and STORAGE in links(owner, memo)[memo["path"]], now)
    check("the others stay in R2, each named with the reason", now["problem"] == now["read from R2, encrypted"] > 0 and sent["path"] in problems and memo["path"] not in problems and "is missing or is not the right one" in problems, now)
    sql(f"select vault.update_secret('{secret}', '{kept}')")
    start("supabase")
    many = report()["read from R2, encrypted"]
    # A round can take longer than the minute until the next one. Two files of 50 MB at once are more than a function has memory for.
    with ThreadPoolExecutor(3) as pool:
        answers = list(pool.map(step, ["supabase"] * 3))
    rounds = [json.loads(a[4:]) for a in answers if a and a.startswith("200 ")]
    check("rounds at the same time don't get in each other's way", len(rounds) == 3 and sum(r["moved"] for r in rounds) > 0 and not any(r["problems"] for r in rounds), answers)
    while step("supabase"):
        pass
    now = report()
    check("everything is moved back", now["read from R2, encrypted"] == 0 and "problem" not in now and in_storage(sent), now)
    check("and nothing is deleted from R2", has(k2, sent) and has(k2, memo))
    old = {f["name"]: reads(owner, f, OLD) for f in (before, sent, memo, memo_new, hurt, later, films[0])}
    check("without the settings every file is read as before", all(old.values()), old)
    check("and the bot's picture", shown(owner) == three, shown(owner))
    st, r = say(owner, owner_id, lab, "again", [{k: sent[k] for k in ("path", "name", "mime", "size")}])
    check("and can be named in a message", st == 201, (st, r))


if __name__ == "__main__":
    sys.exit(main())
