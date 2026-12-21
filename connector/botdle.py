#!/usr/bin/env python3
"""Botdle reference connector and SDK (Python 3.9+, standard library only).

Pair once, then run. The connector polls the hub, ACKs what it receives,
reports progress, calls your agent, and posts the reply. A built-in echo bot
lets you test the whole loop without any model key.

    python3 botdle.py pair --name "Echo Bot"          # shows a code to approve on the web page
    python3 botdle.py run --echo                      # built-in echo bot
    python3 botdle.py run --command "hermes chat -q"  # any CLI: message on stdin, reply on stdout
    python3 botdle.py run --handler mybot:handle      # a Python function (see Handler below)

Handler contract (the hook where Hermes or another agent plugs in):

    def handle(event: Event, ctx: Context) -> str | None:
        # event.text      message body (str)
        # event.channel   {"id", "name"}
        # event.sender    {"kind": "human"|"agent", "display_name", "agent_handle"}
        # event.session_id  the session mapped to this channel for this bot, or None
        # ctx.set_session(session_id, reset=False)  store the channel -> session mapping
        return "reply text"   # or None for no reply

Delivery guarantees: at-least-once from the hub, made exactly-once-per-event
here by a local journal of event ids plus an idempotency key on every reply
(reply:<event_id>), so restarting the connector never posts twice.

Credentials: stored with `keyring` when it is installed (OS credential
store), otherwise in ~/.config/botdle/<profile>.json with mode 600. The token
never goes on the command line.
"""
from __future__ import annotations

import argparse
import importlib
import json
import os
import shlex
import signal
import stat
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable, Optional

VERSION = "botdle-py/0.1.0"
DEFAULT_HUB = os.environ.get(
    "BOTDLE_HUB", "https://rccnjvmhmorgtmeymwti.supabase.co/functions/v1/api"
)
CONFIG_DIR = Path(os.environ.get("BOTDLE_CONFIG_DIR", Path.home() / ".config" / "botdle"))
STATE_DIR = Path(os.environ.get("BOTDLE_STATE_DIR", Path.home() / ".local" / "state" / "botdle"))
KEYRING_SERVICE = "botdle"


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------
class HubError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(f"{status} {code}: {message}")
        self.status, self.code, self.message = status, code, message


class Revoked(HubError):
    """The hub rejected the credential: revoked or unknown. Pair again."""


class Hub:
    def __init__(self, base: str, token: Optional[str] = None, timeout: float = 40):
        self.base = base.rstrip("/")
        self.token = token
        self.timeout = timeout

    def call(self, method: str, path: str, body: Optional[dict] = None,
             query: Optional[dict] = None) -> Any:
        url = self.base + path
        if query:
            url += "?" + urllib.parse.urlencode({k: v for k, v in query.items() if v is not None})
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header("Content-Type", "application/json")
        req.add_header("User-Agent", VERSION)
        if self.token:
            req.add_header("Authorization", "Bearer " + self.token)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as e:
            try:
                err = json.loads(e.read() or b"{}")
            except ValueError:
                err = {}
            cls = Revoked if e.code == 401 else HubError
            raise cls(e.code, err.get("error", "http_error"), err.get("message", str(e))) from None


# ---------------------------------------------------------------------------
# Credential and state storage
# ---------------------------------------------------------------------------
def _keyring():
    try:
        import keyring  # type: ignore
        return keyring
    except Exception:
        return None


def _write_private(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, path)
    os.chmod(path, stat.S_IRUSR | stat.S_IWUSR)


def save_profile(profile: str, data: dict) -> str:
    data = dict(data)
    kr = _keyring()
    where = "file"
    if kr is not None:
        try:
            kr.set_password(KEYRING_SERVICE, profile, data["token"])
            data["token"] = None
            data["token_in_keyring"] = True
            where = "keyring"
        except Exception:
            pass
    _write_private(CONFIG_DIR / f"{profile}.json", data)
    return where


def load_profile(profile: str) -> dict:
    path = CONFIG_DIR / f"{profile}.json"
    if not path.exists():
        raise SystemExit(f"找不到設定檔 {path}。請先執行：python3 botdle.py pair --profile {profile}")
    data = json.loads(path.read_text())
    if data.get("token_in_keyring"):
        kr = _keyring()
        data["token"] = kr.get_password(KEYRING_SERVICE, profile) if kr else None
    if not data.get("token"):
        raise SystemExit("設定檔裡沒有憑證，請重新配對。")
    return data


def forget_profile(profile: str) -> None:
    kr = _keyring()
    if kr is not None:
        try:
            kr.delete_password(KEYRING_SERVICE, profile)
        except Exception:
            pass
    for p in (CONFIG_DIR / f"{profile}.json", STATE_DIR / f"{profile}.state.json"):
        if p.exists():
            p.unlink()


class Journal:
    """Local record of events: cursor, events received but not finished, and
    recently finished event ids (dedup across restarts)."""

    def __init__(self, path: Path, keep: int = 1000):
        self.path, self.keep = path, keep
        self.lock = threading.Lock()
        if path.exists():
            d = json.loads(path.read_text())
        else:
            d = {}
        self.cursor: int = int(d.get("cursor", 0))
        self.pending: dict = d.get("pending", {})
        self.done: list = d.get("done", [])

    def _save(self):
        _write_private(self.path, {"cursor": self.cursor, "pending": self.pending, "done": self.done})

    def is_done(self, event_id: int) -> bool:
        return event_id in self.done

    def receive(self, event: dict):
        with self.lock:
            self.pending[str(event["event_id"])] = event
            self._save()

    def finish(self, event_id: int):
        with self.lock:
            self.pending.pop(str(event_id), None)
            if event_id not in self.done:
                self.done.append(event_id)
                self.done = self.done[-self.keep:]
            self._save()

    def set_cursor(self, cursor: int):
        with self.lock:
            if cursor > self.cursor:
                self.cursor = cursor
                self._save()


# ---------------------------------------------------------------------------
# SDK surface for handlers
# ---------------------------------------------------------------------------
class Event:
    def __init__(self, raw: dict):
        self.raw = raw
        self.id: int = raw["event_id"]
        self.attempt: int = raw.get("attempt", 1)
        self.channel: dict = raw["channel"]
        self.session_id: Optional[str] = raw.get("session_id")
        m = raw["message"]
        self.message_id: str = m["id"]
        self.text: str = m["body"]
        self.hop: int = m.get("hop", 0)
        self.sender: dict = m.get("sender", {})

    def __repr__(self):
        return f"Event({self.id}, #{self.channel.get('name')}, {self.text[:40]!r})"


class Context:
    def __init__(self, connector: "Connector", event: Event):
        self._c, self._e = connector, event

    def set_session(self, session_id: str, reset: bool = False):
        self._c.hub.call("POST", "/v1/sessions", {
            "channel_id": self._e.channel["id"], "session_id": session_id,
            "reset": reset, "event_id": self._e.id,
        })
        self._e.session_id = session_id

    def fail(self, reason: str = "other", message: str = ""):
        """Report a classified failure, e.g. model_auth_failed, session_busy_timeout."""
        raise HandlerFailure(reason, message)


class HandlerFailure(Exception):
    def __init__(self, reason: str, message: str = ""):
        super().__init__(message or reason)
        self.reason, self.message = reason, message


Handler = Callable[[Event, Context], Optional[str]]


def echo_handler(event: Event, ctx: Context) -> Optional[str]:
    """Built-in test bot: no model, replies with what it got."""
    if not event.session_id:
        ctx.set_session(f"echo-{event.channel['id'][:8]}")
    text = event.text
    who = event.sender.get("display_name") or event.sender.get("kind")
    return f"echo（收到 {who} 在 #{event.channel['name']} 的訊息，第 {event.attempt} 次投遞，hop {event.hop}）：{text}"


def command_handler(command: str, timeout: int = 600) -> Handler:
    """Run any CLI per message: body on stdin, reply from stdout."""
    argv = shlex.split(command)

    def handle(event: Event, ctx: Context) -> Optional[str]:
        env = dict(os.environ,
                   BOTDLE_CHANNEL_ID=event.channel["id"], BOTDLE_CHANNEL=event.channel["name"],
                   BOTDLE_SESSION_ID=event.session_id or "", BOTDLE_EVENT_ID=str(event.id),
                   BOTDLE_SENDER=event.sender.get("display_name") or "")
        try:
            p = subprocess.run(argv, input=event.text, capture_output=True, text=True,
                               timeout=timeout, env=env)
        except subprocess.TimeoutExpired:
            raise HandlerFailure("session_busy_timeout", f"command took over {timeout}s")
        except FileNotFoundError:
            raise HandlerFailure("agent_not_running", f"command not found: {argv[0]}")
        if p.returncode != 0:
            raise HandlerFailure("other", (p.stderr or "")[-500:] or f"exit {p.returncode}")
        out = p.stdout.strip()
        return out or None

    return handle


def load_handler(spec: str) -> Handler:
    mod, _, fn = spec.partition(":")
    sys.path.insert(0, os.getcwd())
    return getattr(importlib.import_module(mod), fn or "handle")


# ---------------------------------------------------------------------------
# Connector
# ---------------------------------------------------------------------------
class Connector:
    def __init__(self, hub_url: str, token: str, profile: str, handler: Handler,
                 capabilities: Optional[list] = None, can_wake_session: bool = False,
                 wait: int = 25, log=print):
        self.hub = Hub(hub_url, token)
        self.profile = profile
        self.handler = handler
        self.capabilities = capabilities or []
        self.can_wake_session = can_wake_session
        self.wait = wait
        self.log = log
        self.journal = Journal(STATE_DIR / f"{profile}.state.json")
        self.stop = threading.Event()
        self.busy = threading.Event()

    # -- contract ---------------------------------------------------------
    def register(self) -> dict:
        info = self.hub.call("POST", "/v1/register", {
            "version": VERSION, "capabilities": self.capabilities,
            "can_wake_session": self.can_wake_session, "supports_thread_sessions": False,
        })
        chans = ", ".join("#" + c["name"] for c in info.get("channels", [])) or "（尚未加入頻道）"
        self.log(f"已上線：@{info['agent']['handle']}，頻道 {chans}，待處理 {info.get('pending_events', 0)} 則")
        return info

    def heartbeat_loop(self):
        while not self.stop.wait(30):
            try:
                self.hub.call("POST", "/v1/heartbeat",
                              {"self_status": "busy" if self.busy.is_set() else "idle"})
            except Revoked:
                self.stop.set()
            except Exception as e:  # network hiccup: the next poll also counts as a heartbeat
                self.log(f"heartbeat 失敗：{e}")

    def ack(self, ids: list):
        if ids:
            self.hub.call("POST", "/v1/events/ack", {"event_ids": ids})

    def report(self, event_id: int, state: str, reason: Optional[str] = None, detail: Optional[dict] = None):
        self.hub.call("POST", f"/v1/events/{event_id}/status",
                      {"state": state, "reason": reason, "detail": detail or {}})

    def reply(self, event_id: int, text: str) -> dict:
        return self.hub.call("POST", "/v1/messages", {
            "reply_to_event_id": event_id, "body": text,
            "idempotency_key": f"reply:{event_id}",
        })

    def disconnect(self):
        try:
            self.hub.call("POST", "/v1/disconnect", {})
        except Exception:
            pass

    # -- processing ---------------------------------------------------------
    def process(self, raw: dict):
        ev = Event(raw)
        self.busy.set()
        try:
            self.report(ev.id, "accepted")
            self.report(ev.id, "processing")
            try:
                text = self.handler(ev, Context(self, ev))
            except HandlerFailure as f:
                self.report(ev.id, "failed", f.reason, {"message": f.message[:500]})
                self.log(f"事件 {ev.id} 失敗：{f.reason} {f.message[:200]}")
                self.journal.finish(ev.id)
                return
            except Exception as e:
                self.report(ev.id, "failed", "other", {"message": repr(e)[:500]})
                self.log(f"事件 {ev.id} 處理錯誤：{e!r}")
                self.journal.finish(ev.id)
                return
            if text:
                r = self.reply(ev.id, text)
                note = "（重送，已去重）" if r.get("duplicate") else ""
                self.log(f"已回覆事件 {ev.id} → 訊息 {r['message_id']}{note}")
            self.journal.finish(ev.id)
        finally:
            self.busy.clear()

    def resume_pending(self):
        """Events ACKed before a crash but not finished: run them again. The
        reply idempotency key makes a second run post nothing new."""
        for raw in list(self.journal.pending.values()):
            self.log(f"恢復未完成的事件 {raw['event_id']}")
            self.process(raw)

    def run(self):
        self.register()
        hb = threading.Thread(target=self.heartbeat_loop, daemon=True)
        hb.start()
        self.resume_pending()
        backoff = 1
        while not self.stop.is_set():
            try:
                res = self.hub.call("GET", "/v1/events",
                                    query={"cursor": self.journal.cursor, "limit": 20, "wait": self.wait})
                backoff = 1
            except Revoked:
                raise
            except Exception as e:
                self.log(f"連不上 hub（{e}），{backoff} 秒後重試")
                self.stop.wait(backoff)
                backoff = min(backoff * 2, 60)
                continue
            events = res.get("events", [])
            fresh, dup = [], []
            for raw in events:
                (dup if self.journal.is_done(raw["event_id"]) else fresh).append(raw)
            for raw in fresh:
                self.journal.receive(raw)          # persist before ACK
            self.ack([r["event_id"] for r in fresh + dup])
            self.journal.set_cursor(int(res.get("next_cursor", self.journal.cursor)))
            for raw in fresh:
                if self.stop.is_set():
                    break
                self.process(raw)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def cmd_pair(a):
    hub = Hub(a.hub)
    caps = [c for c in (a.capabilities or "").split(",") if c]
    if a.echo and "echo" not in caps:
        caps.append("echo")
    if a.session_wake and "session_wake" not in caps:
        caps.append("session_wake")
    start = hub.call("POST", "/v1/pair/start", {
        "name": a.name, "mode": "polling", "capabilities": caps, "version": VERSION,
    })
    print()
    print(f"  配對碼：{start['user_code']}")
    print(f"  到 Botdle 網頁登入，在「配對 bot」輸入這組碼並核對名稱「{a.name}」後按核准。")
    if a.web:
        print(f"  網頁：{a.web.rstrip('/')}/?pair={start['user_code']}")
    print(f"  {start['expires_in'] // 60} 分鐘內有效，只能用一次。Ctrl+C 取消。")
    print()
    deadline = time.time() + start["expires_in"] + 30
    try:
        while time.time() < deadline:
            time.sleep(start.get("interval", 3))
            r = hub.call("POST", "/v1/pair/token", {"device_code": start["device_code"]})
            st = r.get("status")
            if st == "authorization_pending":
                continue
            if st == "ok":
                where = save_profile(a.profile, {
                    "hub": a.hub, "token": r["token"], "connector_id": r["connector_id"],
                    "workspace_id": r["workspace_id"], "agent": r["agent"],
                    "name": a.name, "capabilities": caps,
                })
                print(f"配對完成：@{r['agent']['handle']}。憑證存在 {'系統鑰匙圈' if where == 'keyring' else CONFIG_DIR / (a.profile + '.json')}。")
                print(f"接著執行：python3 botdle.py run --profile {a.profile}" + (" --echo" if a.echo else ""))
                return 0
            print(f"配對沒有完成：{st}")
            return 2
        print("配對碼已過期，請重新執行 pair。")
        return 2
    except KeyboardInterrupt:
        hub.call("POST", "/v1/pair/cancel", {"device_code": start["device_code"]})
        print("\n已取消配對。")
        return 130


def cmd_run(a):
    prof = load_profile(a.profile)
    if a.echo:
        handler = echo_handler
    elif a.command:
        handler = command_handler(a.command, a.timeout)
    elif a.handler:
        handler = load_handler(a.handler)
    elif "echo" in (prof.get("capabilities") or []):
        handler = echo_handler
    else:
        raise SystemExit("請指定 --echo、--command 或 --handler。")
    caps = prof.get("capabilities") or []
    c = Connector(a.hub or prof["hub"], prof["token"], a.profile, handler,
                  capabilities=caps, can_wake_session="session_wake" in caps, wait=a.wait)

    def _stop(*_):
        c.stop.set()
    signal.signal(signal.SIGTERM, _stop)
    try:
        c.run()
    except Revoked as e:
        print(f"Hub 拒絕這個憑證（已撤銷或無效）：{e.message}。要重新使用請再配對一次。")
        return 3
    except KeyboardInterrupt:
        pass
    finally:
        c.stop.set()
    c.disconnect()
    print("已離線。")
    return 0


def cmd_status(a):
    prof = load_profile(a.profile)
    j = Journal(STATE_DIR / f"{a.profile}.state.json")
    print(json.dumps({
        "hub": prof["hub"], "agent": prof.get("agent"), "connector_id": prof.get("connector_id"),
        "cursor": j.cursor, "unfinished_events": list(j.pending.keys()),
    }, ensure_ascii=False, indent=2))
    return 0


def cmd_forget(a):
    forget_profile(a.profile)
    print("已刪除本機憑證與狀態。Hub 端的撤銷請在網頁上按「撤銷」。")
    return 0


def main(argv=None):
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--profile", default="default", help="local profile name (one per bot)")
    p = argparse.ArgumentParser(prog="botdle.py", description="Botdle connector")
    sub = p.add_subparsers(dest="cmd", required=True)

    pp = sub.add_parser("pair", parents=[common], help="pair this connector with your Botdle (device flow)")
    pp.add_argument("--name", required=True, help="bot name shown on the approval screen")
    pp.add_argument("--hub", default=DEFAULT_HUB)
    pp.add_argument("--web", default=os.environ.get("BOTDLE_WEB", "https://weiting-tw.github.io/Botdle"))
    pp.add_argument("--capabilities", default="", help="comma separated, e.g. chat,cron")
    pp.add_argument("--echo", action="store_true", help="declare the built-in echo capability")
    pp.add_argument("--session-wake", action="store_true",
                    help="declare that this connector wakes a real model session")
    pp.set_defaults(fn=cmd_pair)

    pr = sub.add_parser("run", parents=[common], help="run the connector")
    g = pr.add_mutually_exclusive_group()
    g.add_argument("--echo", action="store_true", help="built-in echo bot (no model)")
    g.add_argument("--command", help="CLI to run per message (stdin -> stdout)")
    g.add_argument("--handler", help="python handler, module:function")
    pr.add_argument("--timeout", type=int, default=600, help="seconds per --command run")
    pr.add_argument("--wait", type=int, default=25, help="long-poll seconds (0-25)")
    pr.add_argument("--hub", default=None)
    pr.set_defaults(fn=cmd_run)

    ps = sub.add_parser("status", parents=[common], help="show the local profile and journal")
    ps.set_defaults(fn=cmd_status)
    pf = sub.add_parser("forget", parents=[common], help="delete the local credential and state")
    pf.set_defaults(fn=cmd_forget)

    a = p.parse_args(argv)
    return a.fn(a)


if __name__ == "__main__":
    sys.exit(main())
