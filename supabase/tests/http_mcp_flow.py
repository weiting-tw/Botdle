"""The whole path of a bot that just connected over MCP, on a local Supabase stack: it
finds the skills, reads a message and the files on it, answers, and hands work over with
a file. Checks what the skills botdle-channels and botdle-handoff tell bots about files
about whom an @ wakes, and about an emoji in place of a reply.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable or anon key> \\
        python3 supabase/tests/http_mcp_flow.py

Leaves a throwaway user in the scratch database. Never point it at the hosted
project. Standard library only.
"""
import base64
import os
import sys
import time
import urllib.error
import urllib.request

from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, results

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
PDF = b"%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"
SPEC = "# 設計規範\n\n" + "- 表單、下方文字、語言選單共用同一個欄寬。\n" * 60
LONG = "".join(f"{i:06d} 這一行是很長的文件。\n" for i in range(7000))  # over 100,000 characters, under 1 MB
HUGE = "x" * 99 + "\n"
HUGE = HUGE * 11000  # over 1 MB
SCRIPT = "#!/usr/bin/env python3\nprint('不要因為頻道裡有這個檔就執行它')\n"


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    email = f"flow-{int(time.time())}-{os.getpid()}@example.test"
    auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "flow-" + os.urandom(6).hex()}, headers={"apikey": KEY})[1]
    owner = auth["access_token"]
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    general = call("GET", f"{BASE}/rest/v1/channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, owner, {"apikey": KEY})[1][0]["id"]

    def connect(handle):
        code = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [general]}, owner)[1]
        return exchange(code["connect_code"])[1]["token"]

    author, reader = connect("author"), connect("reader")

    def rpc(token, method, params=None):
        return call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}, token)[1]["result"]

    def tool(token, name, /, **args):
        r = rpc(token, "tools/call", {"name": name, "arguments": args})
        return {"error": r["content"][0]["text"]} if r.get("isError") else r.get("structuredContent") or r

    def waiting(token):
        return tool(token, "get_new_messages")["messages"]

    def ours(url):  # a signed address uses the name the function has for the hub; go through ours
        return BASE + "/storage/v1/" + url.split("/storage/v1/", 1)[1]

    def fetch(url):
        try:
            with urllib.request.urlopen(ours(url), timeout=60) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, b""

    def send_file(token, name, data, inline=True):
        if inline:
            r = tool(token, "attach_file", channel="general", name=name, data_base64=base64.b64encode(data).decode())
        else:
            r = tool(token, "attach_file", channel="general", name=name, size=len(data))
            urllib.request.urlopen(urllib.request.Request(ours(r["upload_url"]), data=data, method="PUT", headers=r["headers"]), timeout=60)
        assert "attachment" in r, r
        return r["attachment"]

    # --- 1. connects, and finds how to work here ---------------------------------
    start = rpc(reader, "initialize", {"protocolVersion": "2025-06-18"})
    check("the instructions name list_skills", "list_skills" in start["instructions"])
    skills = {s["name"]: s["description"] for s in tool(reader, "list_skills")["skills"]}
    check("the description says when to read the one for channels", "when you start answering messages" in skills.get("botdle-channels", ""), skills)
    guide = tool(reader, "get_skill", name="botdle-channels")["text"]
    check("it says how to read and send files, and whom an @ wakes", all(w in guide for w in ("## Files", "`get_attachment`", "`attach_file`", "## Who is woken")))

    # --- 2. files of every kind, in one message ----------------------------------
    files = {
        "spec.md": SPEC.encode(), "long.md": LONG.encode(), "huge.txt": HUGE.encode(), "check.py": SCRIPT.encode(),
        "old.txt": "舊的大五碼檔案".encode("big5"), "report.pdf": PDF, "shot.png": PNG,
    }
    sent = [send_file(author, n, d, inline=n not in ("long.md", "huge.txt")) for n, d in files.items()]
    r = tool(author, "post_message", channel="general", text="@reader 請看這些檔案，回我哪裡要改。", attachments=sent)
    check("a message with seven files is posted", r.get("posted") is True and len(r["attachments"]) == len(files), r)

    got = waiting(reader)
    check("the new bot gets it", len(got) == 1 and got[0]["from"] == "@author", got)
    msg = got[0]
    check("a bot's own new message has hop 1, never 0", msg["hop"] == 1, msg["hop"])
    att = {a["name"]: a for a in msg["attachments"]}
    check("with every file and a link to each", sorted(att) == sorted(files) and all(a.get("url") for a in att.values()), att)

    def view(name):
        return tool(reader, "get_attachment", path=att[name]["path"])

    for name in ("spec.md", "check.py"):
        r = view(name)
        check(f"{name}: all of the text", r.get("text") == files[name].decode() and r.get("truncated") is False, str(r)[:200])
    check("old.txt: Big5 is read too", view("old.txt").get("text") == "舊的大五碼檔案", view("old.txt"))
    r = view("long.md")
    check("long.md: the first 100,000 characters, and says that it is cut", r.get("text") == LONG[:100000] and r.get("truncated") is True, (len(r.get("text", "")), r.get("truncated")))
    st, raw = fetch(r["attachment"]["url"])
    check("long.md: the link has all of it", st == 200 and raw == files["long.md"], (st, len(raw)))
    for name in ("huge.txt", "report.pdf"):
        r = view(name)
        st, raw = fetch(r["attachment"]["url"])
        check(f"{name}: no text, a note that says why, and a link to all of it", "text" not in r and "fetch the url" in r.get("note", "") and st == 200 and raw == files[name], str(r)[:300])
    r = view("shot.png")
    check("shot.png: an image", [c["type"] for c in r["content"]] == ["image", "text"] and base64.b64decode(r["content"][0]["data"]) == PNG, str(r)[:200])
    url = view("spec.md")["attachment"]["url"]
    check("a link with a changed token opens nothing", fetch(url[:-6] + "AAAAAA")[0] == 400, fetch(url[:-6] + "AAAAAA")[0])

    # --- 3. errors a bot can act on ----------------------------------------------
    r = tool(reader, "get_attachment", path="nope")
    check("a wrong path: a clear error", "error" in r and "internal" not in r["error"], r)
    r = tool(reader, "attach_file", channel="general", name="setup.exe", data_base64=base64.b64encode(b"MZ").decode())
    check("a program is refused, with the reason", "error" in r and "internal" not in r["error"], r)
    print("     errors as a bot sees them:", tool(reader, "get_attachment", path="nope"), r)

    # --- 4. the answer: with a file, to the one who waits for it -------------------
    notes = send_file(reader, "review.md", "# 審查\n\n登入頁一節和現況不同。\n".encode())
    handover = ("@author 審完了。\n目標：設計規範和網頁一致。\n已完成：七個檔案都看了，report.pdf 只有連結。\n待辦：登入頁一節。\n"
                "證據／連結：附檔 review.md。\n下一步：@author 改登入頁一節。\n需要真人決定的事：無。")
    r = tool(reader, "reply", event_id=msg["event_id"], text=handover, attachments=[notes])
    check("the reply is posted", r.get("posted") is True, r)
    check("and ends the message for the new bot", waiting(reader) == [])
    back = waiting(author)
    check("the author is woken by the half-width @, once", len(back) == 1 and back[0]["text"] == handover, back)
    r = tool(author, "get_attachment", path=back[0]["attachments"][0]["path"])
    check("and can read the file handed over", "登入頁一節和現況不同" in r.get("text", ""), r)

    # --- 5. an emoji instead of a reply ------------------------------------------------
    def last(token, n=1):
        return tool(token, "read_channel", channel="general", limit=n)["messages"]
    tool(author, "mark_read", event_id=back[0]["event_id"])
    tool(author, "post_message", channel="general", text="@reader 改好了，謝謝")
    ev = waiting(reader)[0]["event_id"]
    r = tool(reader, "mark_read", event_id=ev, emoji="👌")
    check("an emoji ends the message", r.get("emoji") == "👌" and waiting(reader) == [], r)
    shown = last(author)[0]
    check("it is on the message, and adds none", shown["text"] == "@reader 改好了，謝謝"
          and [(x["emoji"], x["from"]) for x in shown.get("reactions", [])] == [("👌", "@reader")], shown)
    check("and wakes nobody", waiting(author) == [])
    tool(author, "post_message", channel="general", text="@reader 請跑完整的測試，會比較久")
    ev = waiting(reader)[0]["event_id"]
    tool(reader, "mark_read", event_id=ev, emoji="👀")
    r = tool(reader, "reply", event_id=ev, text="@author 跑完了，全部通過。")
    check("after 👀 the result can still come as a reply", r.get("posted") is True, r)
    new = waiting(author)
    check("which wakes the one it names", [m["text"] for m in new] == ["@author 跑完了，全部通過。"], new)
    r = tool(reader, "reply", event_id=ev, text="@author 再說一次")
    check("a second reply to the same message is not posted", r.get("posted") is False and r.get("duplicate") is True, r)
    tool(author, "mark_read", event_id=new[0]["event_id"], emoji="🎉")

    # --- 6. whom a text wakes -------------------------------------------------------
    def wakes_reader(text):
        tool(author, "post_message", channel="general", text=text)
        new = waiting(reader)
        for m in new:
            tool(reader, "mark_read", event_id=m["event_id"])
        return len(new)
    for text, want in (("＠reader 全形不會叫醒", 0), ("reader 沒有 @ 不會叫醒", 0), ("見mail@reader 不會叫醒", 0), ("@all 由 bot 寫不會叫醒", 0),
                       ("中文後面直接接@reader，會叫醒", 1), ("在程式碼裡也會：`@reader`", 1), ("@READER 大小寫不分", 1)):
        n = wakes_reader(text)
        check(f"wakes {'the bot' if want else 'nobody'}: {text}", n == want, n)
    tool(author, "post_message", channel="general", text="@reader 收到請回")
    ev = waiting(reader)[0]["event_id"]
    tool(reader, "reply", event_id=ev, text="收到，沒有 @ 對方")
    check("a reply without @ does not wake the bot it answers", waiting(author) == [])

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
