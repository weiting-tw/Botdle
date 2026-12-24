"""真實瀏覽器實測（選用，macOS）。先跑過 run.sh，再執行：

    docs/e2e-prototype/.venv/bin/python docs/e2e-prototype/browser_proof.py chrome webkit

Python 扮演 alice 與伺服器；瀏覽器扮演 web。只監聽 127.0.0.1 的隨機連接埠，結束時全部關閉並刪除暫存資料。
"""
import base64
import contextlib
import http.server
import json
import os
import pathlib
import queue
import subprocess
import sys
import tempfile
import threading
import uuid

import e2e

HERE = pathlib.Path(__file__).resolve().parent
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
FILES = {"/": "browser.html", "/browser.mjs": "browser.mjs", "/e2e.mjs": "e2e.mjs",
         "/node_modules/hpke/index.js": "node_modules/hpke/index.js"}
TEXT = "Python 寫給瀏覽器 🐻‍❄️"


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), Handler)
        self.inbox, self.results = {}, queue.Queue()


class Handler(http.server.BaseHTTPRequestHandler):
    def reply(self, body, content_type):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/inbox":
            self.reply(json.dumps(self.server.inbox).encode(), "application/json")
        elif path in FILES:
            kind = "text/html" if path == "/" else "text/javascript"
            self.reply((HERE / FILES[path]).read_bytes(), kind + "; charset=utf-8")
        else:
            self.send_error(404)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.reply(b"", "text/plain")
        self.server.results.put((self.path[1:], body))

    def log_message(self, *args):
        pass


@contextlib.contextmanager
def running(command, log, env=None):
    proc = subprocess.Popen(command, stdout=log, stderr=log, env=env)
    try:
        yield
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def chrome(tmp):
    return lambda url: ([CHROME, "--headless=new", "--user-data-dir=" + tmp, "--no-first-run", "--use-mock-keychain",
                         "--no-default-browser-check", "--disable-background-networking", url], None)


def webkit(tmp):
    binary, store = os.path.join(tmp, "webkit-runner"), str(uuid.uuid4())
    subprocess.run(["swiftc", str(HERE / "webkit_runner.swift"), "-o", binary], check=True)
    # CFFIXED_USER_HOME：讓 WebKit 的資料寫進暫存目錄，而不是使用者的 ~/Library
    env = {**os.environ, "MASTER_KEY": base64.b64encode(os.urandom(16)).decode(), "CFFIXED_USER_HOME": tmp}
    return lambda url: ([binary, url, store], env)


def prove(name, launcher):
    # 瀏覽器結束後，附屬程序可能還在寫檔，刪不乾淨時不要蓋掉真正的結果
    with tempfile.TemporaryDirectory(prefix="e2e-browser-") as tmp, Server() as server, \
            open(os.path.join(tmp, "browser.log"), "w+") as log:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        command = launcher(tmp)

        def visit(step, expect):
            args, env = command("http://127.0.0.1:%d/?step=%s" % (server.server_port, step))
            with running(args, log, env):
                try:
                    got, body = server.results.get(timeout=60)
                except queue.Empty:
                    log.seek(0)
                    raise SystemExit("%s：等不到頁面回報\n%s" % (name, log.read()[-2000:]))
            if got != expect:
                raise SystemExit("%s：%s" % (name, body))
            return body

        try:
            pub = visit("create", "reload")["pub"]
            print(name + "：產生身分、存入 IndexedDB、重新載入後讀回，私鑰不可匯出")

            alice = e2e.Identity("alice", "person")
            roster = [{**alice.pub, "manage": True}, {**pub, "manage": False}]
            grant, _ = e2e.create_grant(alice, "channel-1", 1, None, roster)
            # 測試中直接交給頁面；實際上指紋與錨點必須走伺服器以外的管道
            pins = {"alice": e2e.fingerprint(alice.pub)}
            anchor = {"epoch": 1, "hash": e2e.grant_hash(grant)}
            room = e2e.Channel(alice, "channel-1", pins, anchor)
            room.accept(grant)
            row = room.seal({"id": "hello", "type": "message", "sent_at": "2030-01-02T03:04:05Z"}, {"text": TEXT})
            server.inbox = {"channel": "channel-1", "pins": pins, "anchor": anchor, "grant": grant, "row": row}

            body = visit("use", "use")
            assert body["pub"] == pub, "重開瀏覽器後不是同一個身分"
            assert room.open(body["row"]) == {"text": "收到：" + TEXT}
            print(name + "：關掉瀏覽器再開，讀回同一把私鑰，解開 Python 的訊息，回覆也由 Python 解開")
            print(name + "：" + body["agent"])
        finally:
            server.shutdown()
            log.seek(0)
            if "master key requested" in log.read():
                print(name + "：使用測試提供的臨時主金鑰（未動用鑰匙圈）")


if __name__ == "__main__":
    for browser in sys.argv[1:] or ["chrome", "webkit"]:
        prove(browser, {"chrome": chrome, "webkit": webkit}[browser])
