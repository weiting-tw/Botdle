#!/usr/bin/env python3
"""Botdle reference connector and SDK (Python 3.9+, standard library only).

Pair once, then run. The connector polls the hub, ACKs what it receives,
reports progress, calls your agent, and posts the reply. A built-in echo bot
lets you test the whole loop without any model key.

    python3 botdle.py pair --name "Echo Bot"          # shows a code to approve on the web page
    python3 botdle.py run --echo                      # built-in echo bot
    python3 botdle.py run --hermes                    # Hermes on this machine, one session per channel
    python3 botdle.py run --command "mybot --stdin"   # any CLI: message on stdin, reply on stdout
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
import http.client
import importlib
import json
import os
import re
import shlex
import shutil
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

    # Network drops that are worth another try: some proxies cut a response
    # short (RemoteDisconnected, IncompleteRead) or reset the connection.
    TRANSIENT = (http.client.HTTPException, ConnectionError, TimeoutError, urllib.error.URLError)

    def call(self, method: str, path: str, body: Optional[dict] = None,
             query: Optional[dict] = None, retries: int = 3) -> Any:
        """Every hub call is safe to repeat (replies carry an idempotency key,
        ACK and status are idempotent, a repeated pair/token rotates the
        token), so transient network errors are retried with a short backoff."""
        for attempt in range(retries):
            try:
                return self._call(method, path, body, query)
            except HubError:
                raise
            except self.TRANSIENT as e:
                if attempt == retries - 1:
                    raise
                time.sleep(1 + attempt)

    def _call(self, method: str, path: str, body: Optional[dict] = None,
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
    for p in (CONFIG_DIR / f"{profile}.json", CONFIG_DIR / f"{profile}.pending.json",
              STATE_DIR / f"{profile}.state.json"):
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
        # Channel context (hub 2026-12-21+; empty on older hubs):
        # you = this bot, bots = the channel's bots, recent = channel messages
        # this bot was not woken for since its own last message, oldest first.
        self.you: dict = raw.get("you") or {}
        self.bots: list = self.channel.get("bots") or []
        self.hop_limit: int = int(self.channel.get("hop_limit") or 5)
        self.recent: list = raw.get("recent") or []

    @property
    def other_bots(self) -> list:
        return [b for b in self.bots if not b.get("you") and b.get("handle") != self.you.get("handle")]

    @property
    def can_wake_bots(self) -> bool:
        """Whether an @mention in this bot's reply will still wake another bot.
        The reply gets hop = this message's hop + 1; the hub stops at hop_limit."""
        return self.hop + 1 < self.hop_limit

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


def sender_label(sender: dict) -> str:
    if sender.get("kind") == "agent" and sender.get("agent_handle"):
        return f"@{sender['agent_handle']}（bot）"
    return sender.get("display_name") or sender.get("kind") or "someone"


def no_mentions(text: str) -> str:
    """Write ＠ for @ so repeated text does not wake anyone."""
    return (text or "").replace("@", "＠")


def channel_context(event: Event, first_turn: bool) -> str:
    """Short note for a model: who is in the channel, what it missed, and
    whether it can still bring in another bot. Empty when there is nothing."""
    lines = []
    others = event.other_bots
    if others:
        names = "、".join(f"@{b['handle']}" + ("" if b.get("online") else "（離線）") for b in others)
        lines.append(f"[頻道裡的其他 bot：{names}]")
    if event.recent:
        lines.append("[你上次回覆後頻道裡的其他訊息，供參考：]")
        for r in event.recent:
            body = (r.get("body") or "").replace("\n", " ")
            if r.get("truncated"):
                body += "…"
            lines.append(f"- {sender_label(r.get('sender') or {})}：{no_mentions(body)}")
    if others:
        if event.can_wake_bots:
            if first_turn or event.sender.get("kind") == "agent":
                lines.append("[要請其他 bot 幫忙或一起討論，就在回覆裡 @它的名字；不需要就別 @，"
                             f"bot 之間最多來回 {event.hop_limit} 輪。]")
        else:
            lines.append("[已到 bot 來回的輪數上限，這次回覆裡的 @ 不會再叫醒其他 bot，請直接收尾。]")
    return "\n".join(lines)


def echo_handler(event: Event, ctx: Context) -> Optional[str]:
    """Built-in test bot: no model, replies with what it got."""
    if not event.session_id:
        ctx.set_session(f"echo-{event.channel['id'][:8]}")
    text = event.text
    who = event.sender.get("display_name") or event.sender.get("kind")
    return (f"echo（收到 {who} 在 #{event.channel['name']} 的訊息，第 {event.attempt} 次投遞，hop {event.hop}）："
            + no_mentions(text))


def command_handler(command: str, timeout: int = 600) -> Handler:
    """Run any CLI per message: body on stdin, reply from stdout."""
    argv = shlex.split(command)

    def handle(event: Event, ctx: Context) -> Optional[str]:
        env = dict(os.environ,
                   BOTDLE_CHANNEL_ID=event.channel["id"], BOTDLE_CHANNEL=event.channel["name"],
                   BOTDLE_SESSION_ID=event.session_id or "", BOTDLE_EVENT_ID=str(event.id),
                   BOTDLE_SENDER=event.sender.get("display_name") or "",
                   BOTDLE_HOP=str(event.hop), BOTDLE_HOP_LIMIT=str(event.hop_limit),
                   BOTDLE_BOTS=",".join(b["handle"] for b in event.other_bots),
                   BOTDLE_CONTEXT=channel_context(event, event.session_id is None))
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


# ---------------------------------------------------------------------------
# Hermes (NousResearch hermes-agent) on this machine
# ---------------------------------------------------------------------------
_SESSION_LINE = re.compile(r"^\s*session_id:\s*(\S+)\s*$", re.MULTILINE)
_SESSION_GONE = re.compile(r"session not found|no session found", re.IGNORECASE)
_AUTH_FAIL = re.compile(r"api[ _-]?key|unauthori[sz]ed|\b401\b|authentication|invalid.*credential|not logged in",
                        re.IGNORECASE)
_BUSY = re.compile(r"open in another hermes|already owned|session is busy", re.IGNORECASE)


def find_hermes(explicit: Optional[str] = None) -> Optional[str]:
    """Locate the hermes CLI: --hermes-bin, $HERMES_BIN, PATH, then the
    installer's default ~/.local/bin (launchd starts with a short PATH)."""
    for cand in (explicit, os.environ.get("HERMES_BIN")):
        if cand:
            return cand
    found = shutil.which("hermes")
    if found:
        return found
    for p in (Path.home() / ".local" / "bin" / "hermes", Path("/opt/homebrew/bin/hermes"),
              Path("/usr/local/bin/hermes")):
        if p.exists():
            return str(p)
    return None


class HermesResult:
    def __init__(self, code: int, reply: str, session_id: Optional[str], stderr: str):
        self.code, self.reply, self.session_id, self.stderr = code, reply, session_id, stderr


class HermesRunner:
    """Runs one Hermes turn: `hermes [-p profile] chat -Q --query=<prompt>
    --source botdle [--resume <session>]`. In quiet mode Hermes prints the
    reply on stdout and `session_id: <id>` on stderr, and the exit code says
    whether the turn completed (0), failed (1) or was interrupted (130)."""

    def __init__(self, binary: str, profile: Optional[str] = None, extra: str = "",
                 source: str = "botdle", timeout: int = 600, cwd: Optional[str] = None):
        self.binary, self.profile, self.source = binary, profile, source
        self.extra = shlex.split(extra) if extra else []
        self.timeout = timeout
        self.cwd = cwd or str(Path.home())

    def argv(self, prompt: str, resume: Optional[str]) -> list:
        a = [self.binary]
        if self.profile:
            a += ["-p", self.profile]
        a += ["chat", "-Q"]
        if self.source:
            a += ["--source", self.source]
        if resume:
            a += ["--resume", resume]
        # --query=... keeps a message that starts with "-" from reading as a flag.
        return a + self.extra + ["--query=" + prompt]

    def run(self, prompt: str, resume: Optional[str] = None, env: Optional[dict] = None) -> HermesResult:
        try:
            p = subprocess.run(self.argv(prompt, resume), stdin=subprocess.DEVNULL, capture_output=True,
                               text=True, timeout=self.timeout, env=env, cwd=self.cwd)
        except subprocess.TimeoutExpired:
            raise HandlerFailure("session_busy_timeout", f"Hermes 超過 {self.timeout} 秒沒有回覆")
        except (FileNotFoundError, PermissionError):
            raise HandlerFailure("agent_not_running", f"找不到 Hermes：{self.binary}")
        if p.returncode == 2 and "unrecognized arguments" in p.stderr and "--source" in p.stderr and self.source:
            # Older Hermes without --source: drop it for good and try again.
            self.source = ""
            return self.run(prompt, resume, env)
        ids = _SESSION_LINE.findall(p.stderr or "")
        return HermesResult(p.returncode, (p.stdout or "").strip(), ids[-1] if ids else None, p.stderr or "")


def hermes_prompt(event: "Event", first_turn: bool, raw: bool = False) -> str:
    if raw:
        return event.text
    line = f"{sender_label(event.sender)}：{event.text}"
    ctx = channel_context(event, first_turn)
    if ctx:
        line = ctx + "\n\n" + line
    if not first_turn:
        return line
    me = f"@{event.you['handle']}" if event.you.get("handle") else "其中一位成員"
    return (f"[Botdle] 你是 Botdle 聊天室 #{event.channel.get('name')} 的 {me}，有人 @ 你時會收到訊息，"
            "你的回覆會直接貼回這個頻道。同一個頻道的對話會延續在這個 session。\n\n" + line)


def hermes_handler(runner: HermesRunner, raw: bool = False, log=print) -> Handler:
    """Each Botdle channel gets its own Hermes session: the first message
    starts one, the hub stores channel -> session, later messages resume it.
    A session Hermes no longer has is replaced and marked session_reset."""

    def handle(event: Event, ctx: Context) -> Optional[str]:
        env = dict(os.environ,
                   BOTDLE_CHANNEL_ID=event.channel["id"], BOTDLE_CHANNEL=event.channel.get("name") or "",
                   BOTDLE_EVENT_ID=str(event.id), BOTDLE_SENDER=event.sender.get("display_name") or "")
        prev = event.session_id
        res = runner.run(hermes_prompt(event, prev is None, raw), prev, env)
        reset = False
        if prev and res.code != 0 and _SESSION_GONE.search(res.stderr):
            log(f"Hermes 找不到 session {prev}，為 #{event.channel.get('name')} 開新的")
            res = runner.run(hermes_prompt(event, True, raw), None, env)
            reset = True
        if res.code != 0:
            tail = res.stderr.strip()[-500:] or f"hermes exit {res.code}"
            if _AUTH_FAIL.search(res.stderr):
                raise HandlerFailure("model_auth_failed", tail)
            if _BUSY.search(res.stderr):
                raise HandlerFailure("session_busy_timeout", tail)
            raise HandlerFailure("other", tail)
        if res.session_id and (res.session_id != prev or reset):
            # New channel, replaced session, or Hermes compressed into a new id.
            ctx.set_session(res.session_id, reset=reset)
        elif not res.session_id:
            log("Hermes 沒有印出 session_id，這個頻道下次會開新的 session")
        if not res.reply:
            raise HandlerFailure("other", "Hermes 完成了這一輪但沒有回覆文字")
        return res.reply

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
                 wait: int = 25, log=print, once: bool = False):
        self.hub = Hub(hub_url, token)
        self.profile = profile
        self.handler = handler
        self.capabilities = capabilities or []
        self.can_wake_session = can_wake_session
        self.wait = wait
        self.once = once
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
            if self.once and not events:
                break


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def _pending_path(profile: str) -> Path:
    return CONFIG_DIR / f"{profile}.pending.json"


def _pair_caps(a) -> list:
    caps = [c for c in (a.capabilities or "").split(",") if c]
    if a.echo and "echo" not in caps:
        caps.append("echo")
    if a.hermes:
        caps += [c for c in ("hermes", "session_wake") if c not in caps]
    if a.session_wake and "session_wake" not in caps:
        caps.append("session_wake")
    return caps


def _pair_exchange(hub: "Hub", pend: dict, profile: str) -> str:
    """Try the device code once. Returns ok / authorization_pending / a final status."""
    try:
        r = hub.call("POST", "/v1/pair/token", {"device_code": pend["device_code"]})
    except HubError as e:
        if e.status == 404:
            return "unknown"
        raise
    st = r.get("status")
    if st == "ok":
        where = save_profile(profile, {
            "hub": pend["hub"], "token": r["token"], "connector_id": r["connector_id"],
            "workspace_id": r["workspace_id"], "agent": r["agent"],
            "name": pend["name"], "capabilities": pend["capabilities"],
        })
        _pending_path(profile).unlink(missing_ok=True)
        print(f"配對完成：@{r['agent']['handle']}。憑證存在 "
              f"{'系統鑰匙圈' if where == 'keyring' else CONFIG_DIR / (profile + '.json')}。")
        run_hint = " --echo" if "echo" in pend["capabilities"] else " --hermes" if "hermes" in pend["capabilities"] else ""
        print(f"接著執行：python3 botdle.py run --profile {profile}{run_hint}")
    elif st != "authorization_pending":
        _pending_path(profile).unlink(missing_ok=True)
    return st


PAIR_STATUS = {
    "expired": "配對碼已過期（5 分鐘內沒有核准，或核准後 30 分鐘沒來換憑證）。請重新執行 pair 取得新的碼。",
    "cancelled": "這組配對碼已被取消。請重新執行 pair。",
    "already_used": "這組配對碼已經用過了。若這台還沒有憑證，請重新執行 pair。",
    "unknown": "Hub 不認得這組配對碼。請重新執行 pair。",
}


def cmd_pair(a):
    """Device-flow pairing. The code waiting for approval is kept on disk, so a
    restarted `pair` (or `pair --finish` after `pair --no-wait`) picks up the
    same code instead of asking for a new one."""
    pp = _pending_path(a.profile)
    pend = json.loads(pp.read_text()) if pp.exists() else None
    if pend and pend.get("hub") != a.hub:
        pend = None
    if a.finish and not pend:
        print("沒有等待中的配對碼。請先執行 pair（或 pair --no-wait）。")
        return 2
    hub = Hub(a.hub)
    if pend:
        st = _pair_exchange(hub, pend, a.profile)
        if st == "ok":
            return 0
        if st != "authorization_pending":
            if a.finish:
                print(PAIR_STATUS.get(st, f"配對沒有完成：{st}。請重新執行 pair。"))
                return 2
            pend = None
    if not pend:
        if not a.name:
            print("請用 --name 指定 bot 名稱。")
            return 2
        caps = _pair_caps(a)
        start = hub.call("POST", "/v1/pair/start", {
            "name": a.name, "mode": "polling", "capabilities": caps, "version": VERSION,
        })
        pend = {"hub": a.hub, "device_code": start["device_code"], "user_code": start["user_code"],
                "name": a.name, "capabilities": caps, "interval": start.get("interval", 3),
                "expires_at": time.time() + start["expires_in"]}
        _write_private(pp, pend)
    left = max(int(pend["expires_at"] - time.time()), 0)
    print()
    print(f"  配對碼：{pend['user_code']}")
    print(f"  到 Botdle 網頁登入，在「配對 bot」輸入這組碼並核對名稱「{pend['name']}」後按核准。")
    if a.web:
        print(f"  網頁：{a.web.rstrip('/')}/?pair={pend['user_code']}")
    print(f"  約 {max((left + 59) // 60, 1)} 分鐘內要核准；核准後 30 分鐘內完成交換都有效。")
    if a.no_wait:
        print(f"  核准後執行：python3 botdle.py pair --finish --profile {a.profile}")
        print()
        return 0
    if a.finish:
        print("  還沒核准。核准後再執行一次 pair --finish。")
        print()
        return 1
    print("  Ctrl+C 取消。")
    print()
    deadline = pend["expires_at"] + 30
    try:
        while time.time() < deadline:
            time.sleep(pend.get("interval", 3))
            try:
                st = _pair_exchange(hub, pend, a.profile)
            except Hub.TRANSIENT as e:
                print(f"  連線中斷（{e}），繼續等核准…", flush=True)
                continue
            if st == "authorization_pending":
                continue
            if st == "ok":
                return 0
            print(PAIR_STATUS.get(st, f"配對沒有完成：{st}"))
            return 2
        pp.unlink(missing_ok=True)
        print("配對碼已過期，請重新執行 pair。")
        return 2
    except KeyboardInterrupt:
        try:
            hub.call("POST", "/v1/pair/cancel", {"device_code": pend["device_code"]}, retries=1)
        except Exception:
            pass
        pp.unlink(missing_ok=True)
        print("\n已取消配對。")
        return 130


def _connect_code(raw: str) -> str:
    """Accept the bare code or anything that ends with it (a pasted link)."""
    raw = raw.strip()
    for sep in ("code=", "/"):
        if sep in raw:
            raw = raw.rsplit(sep, 1)[-1]
    return raw.split("&")[0].split("#")[0].strip()


def cmd_connect(a):
    """One-step connect with a code from the web page's 「新增 bot」. The owner
    approved the bot when creating it, so this only exchanges the code."""
    code = _connect_code(a.code)
    if not code.startswith("bdd_"):
        print("這不是 Botdle 的連線碼（應該以 bdd_ 開頭）。請從網頁的「新增 bot」複製整行指令。")
        return 2
    caps = _pair_caps(a)
    hub = Hub(a.hub)
    try:
        r = hub.call("POST", "/v1/pair/token", {"device_code": code})
    except HubError as e:
        if e.status == 404:
            print("Hub 不認得這組連線碼。請在網頁的 bot 旁按「重新產生」，複製新的那一行。")
            return 2
        raise
    st = r.get("status")
    if st != "ok":
        msg = {
            "expired": "連線碼已過期（建立後 30 分鐘內要用）。請在網頁的 bot 旁按「重新產生」。",
            "cancelled": "這組連線碼已被新的取代。請用網頁上最新的那一行。",
            "already_used": "這組連線碼已經用過了。若這台還沒有憑證，請在網頁按「重新產生」。",
            "authorization_pending": "這組碼還沒核准。它是配對碼，請改用 pair，或在網頁用「新增 bot」。",
        }.get(st, f"沒有連上：{st}")
        print(msg)
        return 2
    profile = a.profile or r["agent"]["handle"]
    if a.profile_file:
        Path(a.profile_file).write_text(profile)
    where = save_profile(profile, {
        "hub": a.hub, "token": r["token"], "connector_id": r["connector_id"],
        "workspace_id": r["workspace_id"], "agent": r["agent"],
        "name": r["agent"].get("display_name"), "capabilities": caps,
    })
    print(f"已連上：@{r['agent']['handle']}。憑證存在 "
          f"{'系統鑰匙圈' if where == 'keyring' else CONFIG_DIR / (profile + '.json')}（設定檔 {profile}）。")
    if a.profile_file:
        return 0
    if not (a.echo or a.hermes or a.command or a.handler):
        print(f"接著執行：python3 botdle.py run --profile {profile} --command \"你的 bot 指令\""
              "（或 --hermes、--echo；不能常駐的環境加 --once 定時跑）")
        return 0
    a.profile = profile
    return cmd_run(a)


def make_hermes_runner(a) -> HermesRunner:
    binary = find_hermes(a.hermes_bin)
    if not binary:
        raise SystemExit("找不到 hermes 指令。請用 --hermes-bin 指定完整路徑（在終端機跑 `command -v hermes` 可查）。")
    return HermesRunner(binary, profile=a.hermes_profile, extra=a.hermes_args or "",
                        timeout=a.timeout, cwd=a.hermes_cwd)


def cmd_run(a):
    prof = load_profile(a.profile)
    if a.echo:
        handler = echo_handler
    elif a.hermes or (not a.command and not a.handler and "hermes" in (prof.get("capabilities") or [])):
        runner = make_hermes_runner(a)
        print(f"使用 Hermes：{' '.join(shlex.quote(x) for x in runner.argv('<訊息>', None))}")
        handler = hermes_handler(runner, raw=a.hermes_raw)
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
                  capabilities=caps, can_wake_session="session_wake" in caps,
                  wait=0 if a.once else a.wait, once=a.once)

    def _stop(*_):
        c.stop.set()
    signal.signal(signal.SIGTERM, _stop)
    try:
        c.run()
    except Revoked as e:
        print(f"Hub 拒絕這個憑證（已撤銷或無效）：{e.message}。要重新使用請再配對一次。")
        # Under launchd/systemd exit 0 so the supervisor does not restart a dead credential.
        return 0 if a.service else 3
    except KeyboardInterrupt:
        pass
    finally:
        c.stop.set()
    if a.once:
        # Leave the connector "connected": the next scheduled --once run picks up
        # new events, and the web page shows when it last checked.
        print("已處理完目前的訊息。")
        return 0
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


def cmd_hermes_test(a):
    """Call Hermes once, without the hub, to check this machine can reach it."""
    runner = make_hermes_runner(a)
    print("執行：" + " ".join(shlex.quote(x) for x in runner.argv(a.text, a.resume)))
    res = runner.run(a.text, a.resume)
    print(f"exit {res.code}，session_id {res.session_id or '（沒有）'}")
    print(res.reply or "（沒有回覆文字）")
    if res.code != 0:
        print(res.stderr.strip()[-1500:], file=sys.stderr)
    return 0 if res.code == 0 and res.reply else 1


def cmd_forget(a):
    forget_profile(a.profile)
    print("已刪除本機憑證與狀態。Hub 端的撤銷請在網頁上按「撤銷」。")
    return 0


def add_hermes_flags(p):
    p.add_argument("--hermes-bin", default=None, help="path to the hermes CLI (default: PATH, ~/.local/bin)")
    p.add_argument("--hermes-profile", default=None, help="Hermes profile (hermes -p NAME)")
    p.add_argument("--hermes-args", default=None, help='extra `hermes chat` options, e.g. "-m MODEL"')
    p.add_argument("--hermes-cwd", default=None, help="working directory for Hermes (default: home)")


def main(argv=None):
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--profile", default="default", help="local profile name (one per bot)")
    p = argparse.ArgumentParser(prog="botdle.py", description="Botdle connector")
    sub = p.add_subparsers(dest="cmd", required=True)

    pp = sub.add_parser("pair", parents=[common], help="pair this connector with your Botdle (device flow)")
    pp.add_argument("--name", default=None, help="bot name shown on the approval screen (required for a new code)")
    pp.add_argument("--hub", default=DEFAULT_HUB)
    pp.add_argument("--web", default=os.environ.get("BOTDLE_WEB", "https://weiting-tw.github.io/Botdle"))
    pp.add_argument("--capabilities", default="", help="comma separated, e.g. chat,cron")
    pp.add_argument("--echo", action="store_true", help="declare the built-in echo capability")
    pp.add_argument("--hermes", action="store_true",
                    help="this connector runs Hermes (declares hermes + session_wake)")
    pp.add_argument("--no-wait", action="store_true",
                    help="print the code and exit; finish later with pair --finish (for short-lived shells)")
    pp.add_argument("--finish", action="store_true",
                    help="exchange the code from an earlier pair --no-wait once it is approved")
    pp.add_argument("--session-wake", action="store_true",
                    help="declare that this connector wakes a real model session")
    pp.set_defaults(fn=cmd_pair)

    pc = sub.add_parser("connect", help="connect with a one-time code from the web page (「新增 bot」)")
    pc.add_argument("code", help="the bdd_ code (or the whole line's link) from the web page")
    pc.add_argument("--profile", default=None, help="local profile name (default: the bot's handle)")
    pc.add_argument("--hub", default=DEFAULT_HUB)
    pc.add_argument("--echo", action="store_true", help="then run the built-in echo bot")
    pc.add_argument("--hermes", action="store_true", help="then run Hermes on this machine")
    pc.add_argument("--command", help="then run this CLI per message (stdin -> stdout)")
    pc.add_argument("--handler", help="then run this python handler, module:function")
    pc.add_argument("--capabilities", default="", help="comma separated, e.g. chat,cron")
    pc.add_argument("--session-wake", action="store_true", help="the bot wakes a real model session")
    pc.add_argument("--once", action="store_true", help="answer what is waiting now, then exit")
    pc.add_argument("--wait", type=int, default=25, help="long-poll seconds (0-25)")
    pc.add_argument("--timeout", type=int, default=600, help="seconds per --command or Hermes run")
    pc.add_argument("--service", action="store_true", help=argparse.SUPPRESS)
    pc.add_argument("--hermes-raw", action="store_true", help=argparse.SUPPRESS)
    pc.add_argument("--profile-file", default=None, help=argparse.SUPPRESS)  # install.sh reads the profile name here
    add_hermes_flags(pc)
    pc.set_defaults(fn=cmd_connect)

    pr = sub.add_parser("run", parents=[common], help="run the connector")
    g = pr.add_mutually_exclusive_group()
    g.add_argument("--echo", action="store_true", help="built-in echo bot (no model)")
    g.add_argument("--command", help="CLI to run per message (stdin -> stdout)")
    g.add_argument("--handler", help="python handler, module:function")
    g.add_argument("--hermes", action="store_true", help="Hermes on this machine, one session per channel")
    add_hermes_flags(pr)
    pr.add_argument("--hermes-raw", action="store_true",
                    help="send only the message text, without the sender name and the first-turn note")
    pr.add_argument("--service", action="store_true",
                    help="running under launchd/systemd: exit 0 when the credential is revoked")
    pr.add_argument("--timeout", type=int, default=600, help="seconds per --command or Hermes run")
    pr.add_argument("--wait", type=int, default=25, help="long-poll seconds (0-25)")
    pr.add_argument("--once", action="store_true",
                    help="handle the messages waiting now, then exit (for cron or an agent that can't keep a process running)")
    pr.add_argument("--hub", default=None)
    pr.set_defaults(fn=cmd_run)

    ps = sub.add_parser("status", parents=[common], help="show the local profile and journal")
    ps.set_defaults(fn=cmd_status)
    ph = sub.add_parser("hermes-test", help="call Hermes once without the hub")
    ph.add_argument("text", nargs="?", default="你好，請用一句話回覆，確認你收得到。")
    ph.add_argument("--resume", default=None, help="Hermes session id to continue")
    ph.add_argument("--timeout", type=int, default=600)
    add_hermes_flags(ph)
    ph.set_defaults(fn=cmd_hermes_test)
    pf = sub.add_parser("forget", parents=[common], help="delete the local credential and state")
    pf.set_defaults(fn=cmd_forget)

    a = p.parse_args(argv)
    return a.fn(a)


if __name__ == "__main__":
    sys.exit(main())
