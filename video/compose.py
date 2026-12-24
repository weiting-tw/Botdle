"""Puts the stills together into the intro video.

    python3 compose.py STILLS_DIR out.mp4

STILLS_DIR holds what shoot.mjs saves: one picture per still, the caption
cards, metrics.json, and the page's own small animations as sheets of pictures
(strip*, strips.json). Everything on the phone is a real picture of the page;
the motion between two stills (a sheet coming up, the list moving, the finger)
is drawn here, with the page's own times where it has them. The sounds are
calculated the way web/sound.js does it. Needs Pillow, numpy and ffmpeg.
"""
import json
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

HERE = Path(__file__).parent
W, H, FPS = 1080, 1920, 30
INK = (25, 26, 46)
Z = 2                          # stills have two pixels per CSS pixel
PW, PH = 390 * Z, 760 * Z      # the phone's screen
PX, PY = (W - PW) // 2, 300    # where it stands
EDGE, ROUND = 12, 56
CAP_H, BIG_H, FACE = 290, 480, 216

# What happens, in order: (seconds, still, how it comes in, caption).
#   cut      at once                     fade   soft change
#   arrive   new messages, moving as the page moves them
#   settle   same messages, but the list moves a little: one fade, no double text
#   sheet    a sheet comes up (or grows) menu   the menu comes from the left
#   view     a full screen comes from the right, "back" goes the other way
#   wake     a new bot wakes up          roll   the dice is thrown
# "tap" at the end: the finger presses the still's tap target just before the
# next still.
STORY = [
    (1.4, "empty", "fade", "ask", "tap"),
    (0.35, "type1", "cut", "ask"),
    (0.45, "type2", "cut", "ask"),
    (1.8, "type3", "cut", "ask", "tap"),
    (1.6, "sent", "arrive", "status"),
    (2.6, "working", "fade", "status"),
    (5.0, "plan", "arrive", "relay"),
    (3.6, "table", "arrive", "file", "tap"),
    (3.2, "viewer", "view", "file", "tap"),
    (0.8, "table", "back", "task"),
    (2.4, "task", "arrive", "task"),
    (2.7, "taskwork", "settle", "task"),
    (4.2, "result", "arrive", "result", "tap"),
    (1.5, "menu", "menu", "add", "tap"),
    (3.2, "pick", "sheet", "add", "tap"),
    (1.3, "name0", "sheet", "name", "tap"),
    (2.2, "name1", "fade", "name", "tap"),
    (4.2, "give", "sheet", "give", "tap"),
    (3.6, "joined", "wake", "joined", "tap"),
    (2.2, "hello", "fade", "joined", "tap"),
    (1.4, "bots", "menu", "dress", "tap"),
    (1.4, "bot", "sheet", "dress", "tap"),
    (1.5, "dress", "sheet", "dress", "tap"),
    (3.0, "rolled", "roll", "dress", "tap"),
    (2.0, "saved", "fade", "dress"),
]
INTRO, DESKTOP, OUTRO = 6.6, 4.2, 3.6


def ease(t):
    t = min(max(t, 0.0), 1.0)
    return 1 - (1 - t) ** 3


def smooth(t):
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)


def out_curve(t):
    """The page's --out: cubic-bezier(.22, 1, .36, 1)."""
    if t <= 0 or t >= 1:
        return float(t >= 1)
    lo, hi = 0.0, 1.0
    for _ in range(24):
        u = (lo + hi) / 2
        x = 3 * (1 - u) ** 2 * u * 0.22 + 3 * (1 - u) * u * u * 0.36 + u ** 3
        lo, hi = (u, hi) if x < t else (lo, u)
    return 1 - (1 - u) ** 3


def last_common(a, b):
    """Where the last message that both stills have is, in each of them."""
    was = {i: y for i, y, *_ in a["items"]}
    both = [(was[i], y) for i, y, *_ in b["items"] if i in was and i[0] == "m"]
    return both[-1] if both else None


FACE_UP, FACE_H = 10, 44    # a bot's face beside its message, with what stands on its head, CSS pixels


def moved_faces(a, b):
    """Faces at another height of their message than before: they stay in view as it leaves."""
    was = {i: (y, *face) for i, y, _, *face in a["items"]}
    return [(was[i][1] - FACE_UP, face[0] - FACE_UP) for i, y, _, *face in b["items"]
            if face and len(was.get(i, ())) > 1 and abs((face[0] - y) - (was[i][1] - was[i][0])) > 1]


def mix(a, b, t):
    if t <= 0:
        return a
    if t >= 1:
        return b
    return (a.astype(np.float32) * (1 - t) + b.astype(np.float32) * t + 0.5).astype(np.uint8)


class Stills:
    def __init__(self, folder):
        self.dir = Path(folder)
        self.metrics = json.loads((self.dir / "metrics.json").read_text())
        self.strips = json.loads((self.dir / "strips.json").read_text())
        self.kept = {}

    def load(self, name):
        for ext in ("png", "jpg"):
            if (f := self.dir / f"{name}.{ext}").exists():
                return np.asarray(Image.open(f).convert("RGB"))
        raise SystemExit(f"missing still: {name}")

    def phone(self, name):
        """Upper half on the left, lower half on the right: one screen again."""
        if name not in self.kept:
            p = self.load(name)
            self.kept[name] = np.concatenate([p[:PH // 2, :PW], p[:PH // 2, PW:2 * PW]])
        return self.kept[name]

    def cell(self, strip, k):
        """Picture k of one of the page's animations."""
        w, h = (int(v * Z) for v in strip["box"][2:])
        for sheet, x, y, count in strip["runs"]:
            if k < count:
                key = f"strip{sheet}"
                if key not in self.kept:
                    self.kept[key] = self.load(key)
                return self.kept[key][y:y + h, x + k * w:x + (k + 1) * w]
            k -= count

    def alive(self, screen, name, how, t):
        """Puts on a still what moves by itself there, t seconds in."""
        out = None
        for strip in self.strips.values():
            if strip["on"] != name:
                continue
            ms, amount = t * 1000 - strip["from"], 1
            k = int(ms * strip["fps"] / 1000 + 0.01)
            if strip["loop"]:  # faces and dots of a bot at work; they fade in with their row
                amount = smooth((t - 0.3) / 0.15)
                k %= strip["count"]
            elif how not in ("arrive", "wake", "roll"):  # only as it happens, not on coming back
                continue
            elif strip["hold"]:
                if t * 1000 >= strip["hold"]:
                    continue
                k = min(k, strip["count"] - 1)
            if ms < 0 or k >= strip["count"] or amount <= 0:
                continue
            out = screen.copy() if out is None else out
            x, y, w, h = (int(v * Z) for v in strip["box"])
            out[y:y + h, x:x + w] = mix(out[y:y + h, x:x + w], self.cell(strip, k), amount)
        return screen if out is None else out


def rounded(w, h, r, scale=4):
    m = Image.new("L", (w * scale, h * scale), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, w * scale - 1, h * scale - 1), r * scale, fill=255)
    return np.asarray(m.resize((w, h), Image.LANCZOS), dtype=np.float32)[..., None] / 255


def paste(frame, picture, x, y, mask=None, alpha=1.0):
    """Puts a picture on the frame, cut at the frame's edges."""
    h, w = picture.shape[:2]
    x0, y0, x1, y1 = max(x, 0), max(y, 0), min(x + w, W), min(y + h, H)
    if x0 >= x1 or y0 >= y1 or alpha <= 0:
        return
    part = picture[y0 - y:y1 - y, x0 - x:x1 - x]
    if mask is None and alpha >= 1:
        frame[y0:y1, x0:x1] = part
        return
    a = alpha if mask is None else mask[y0 - y:y1 - y, x0 - x:x1 - x] * alpha
    under = frame[y0:y1, x0:x1].astype(np.float32)
    frame[y0:y1, x0:x1] = (under * (1 - a) + part * a + 0.5).astype(np.uint8)


class Film:
    def __init__(self, stills):
        self.s = stills
        words = json.loads((HERE / "captions.json").read_text(encoding="utf-8"))
        cards = {}
        sheets = -(-len(words["captions"]) // 3)
        for i, key in enumerate(words["captions"]):
            cards[key] = stills.load(f"card{i // 3}")[(i % 3) * CAP_H:(i % 3 + 1) * CAP_H]
        for i, key in enumerate(words["big"]):
            cards["big-" + key] = stills.load(f"card{sheets + i // 2}")[(i % 2) * BIG_H:(i % 2 + 1) * BIG_H]
        last = stills.load(f"card{sheets + -(-len(words['big']) // 2)}")
        self.cards = cards
        self.faces = [last[:FACE, i * FACE:(i + 1) * FACE] for i in range(5)]
        # The faces stand on the background colour: how far a pixel is from it
        # is how much of it belongs to the face.
        self.face_masks = [np.clip(np.abs(f.astype(int) - INK).max(2, keepdims=True) / 40, 0, 1).astype(np.float32) for f in self.faces]
        self.foot = last[300:360]
        self.screen_mask = rounded(PW, PH, ROUND)
        self.edge_mask = rounded(PW + 2 * EDGE, PH + 2 * EDGE, ROUND + EDGE)
        self.edge = np.full((PH + 2 * EDGE, PW + 2 * EDGE, 3), (62, 64, 104), np.uint8)
        self.ink = np.full((H, W, 3), INK, np.uint8)

    # ---- the phone ----
    def move(self, A, a, b, how, t):
        """The screen on its way from still a (as it last looked) to still b, t seconds in."""
        s, m = self.s, self.s.metrics
        B = s.phone(b)
        if how == "cut":
            return B
        if how == "fade":
            return mix(A, B, smooth(t / 0.25))
        if how in ("view", "back"):
            p = ease(t / 0.35)
            x = int(PW * (1 - p) if how == "view" else PW * p)
            under, over = (A, B) if how == "view" else (B, A)
            out = under.copy()
            out[:, x:] = over[:, :PW - x]
            return out
        if how == "menu":
            p, w = ease(t / 0.35), int(m[b]["side"][2] * Z)
            out = mix(A, B, p).copy()
            x = int(w * p)
            out[:, :x] = B[:, w - x:w]
            out[:, x:w] = (A[:, x:w] * (1 - p * 0.55) + np.array(INK) * p * 0.55).astype(np.uint8)
            return out
        if how == "sheet":
            p = ease(t / 0.4)
            top = int(m[b]["sheet"][1] * Z)
            before = int(m[a]["sheet"][1] * Z) if m[a]["sheet"] else PH
            y = int(before + (top - before) * p)
            if m[a]["sheet"]:  # the same sheet, taller or lower than before
                out = (A if top <= before else B).copy()
                old, new = (np.full((PH - y, PW, 3), 255, np.uint8) for _ in range(2))
                for body, src in ((old, A[before:]), (new, B[top:])):
                    k = min(len(body), len(src))
                    body[:k] = src[:k]
                self.sheet_on(out, mix(old, new, smooth(t / 0.2)), y)
                return out
            out = mix(A, B, p).copy()
            out[top:] = (A[top:] * (1 - 0.55 * p) + np.array(INK) * 0.55 * p).astype(np.uint8)
            self.sheet_on(out, B[top:], y)
            return out
        if how == "settle":
            p = ease(t / 0.35)
            x, y, w, h = (int(v * Z) for v in m[b]["list"])
            was, now = last_common(m[a], m[b])
            d = round((now - was) * Z)
            now = round(d * p)
            out = mix(A, B, p).copy()
            faces = moved_faces(m[a], m[b])
            bare_a, bare_b = A.copy(), B.copy()
            for was_at, now_at in faces:
                for screen, at in ((bare_a, was_at), (bare_b, now_at)):
                    screen[int(at * Z):int((at + FACE_H) * Z), :50 * Z] = 255
            # Both lists drawn at the same place on the way; what one lacks at
            # an edge comes from the other.
            rows = np.arange(h)
            ra, rb = rows - now, rows - now + d
            old = bare_a[y + np.clip(ra, 0, h - 1)]
            new = bare_b[y + np.clip(rb, 0, h - 1)]
            no_old, no_new = (ra < 0) | (ra >= h), (rb < 0) | (rb >= h)
            old[no_old], new[no_new] = new[no_old], old[no_new]
            out[y:y + h] = mix(old, new, p)
            # A face that stays in view hardly moves: shown once, not twice.
            for was_at, now_at in faces:
                top, end = max(y, int(min(was_at, now_at) * Z)), int((max(was_at, now_at) + FACE_H) * Z)
                out[top:end, :50 * Z] = (A if p < 0.5 else B)[top:end, :50 * Z]
            return out
        if how == "arrive":
            return self.arrive(A, B, m[a], m[b], t)
        if how == "wake":  # the words and the button come after the bot opened its eyes
            out = B.copy()
            for i, box in enumerate(m[b]["rest"]):
                x, y, w, h = (round(v * Z) for v in box)
                p = out_curve((t - 0.26 - i * 0.05) / 0.17)
                if p < 1:
                    under = np.broadcast_to(B[y + h // 2, x - 8], (h + 10 * Z, w, 3))
                    out[y:y + h + 10 * Z, x:x + w] = under
                    y += round(10 * Z * (1 - p))
                    out[y:y + h, x:x + w] = mix(under[:h], B[y - round(10 * Z * (1 - p)):][:h, x:x + w], p)
            return out
        if how == "roll":  # the new face counts when the dice lies still
            return A if t < 0.54 else B
        raise ValueError(how)

    @staticmethod
    def arrive(A, B, a, b, t):
        """As in web/app.js: what was there glides up, the new message pops up from its corner."""
        _, y, _, h = (int(v * Z) for v in b["list"])
        out = B.copy()
        common = last_common(a, b)
        d = max(0, round((common[0] - common[1]) * Z)) if common else 0
        slide = round(min(d, 160 * Z) * (1 - out_curve(t / 0.2)))
        rows = np.arange(h) - slide
        view = B[y + np.clip(rows, 0, h - 1)]
        gone = rows < 0                                # it was still to be seen before
        view[gone] = A[y + np.clip(rows[gone] + d, 0, h - 1)]
        # A bot's face stays in view while its long message leaves at the top.
        # The picture before has it at another height: only the new place counts.
        for was, _ in moved_faces(a, b):
            at = rows + d + y
            view[gone & (at >= was * Z) & (at < (was + FACE_H) * Z), :50 * Z] = 255
        old = {i for i, *_ in a["items"]}
        fresh = [i for i in b["items"] if i[0] not in old]
        if fresh:
            top = max(0, int(fresh[0][1] * Z) - y - 8)
            view[top + slide:] = 255
        for who, at, tall, *_ in fresh:
            at, tall = round(at * Z) - y, round(tall * Z)
            p = out_curve((t - 0.04) / 0.26)
            row = B[y + at:min(y + at + tall, y + h)]
            k = 1 if who[0] != "m" else 0.96 + 0.04 * p
            rh, rw = max(1, round(len(row) * k)), round(PW * k)
            body = row if k == 1 else np.asarray(Image.fromarray(row).resize((rw, rh), Image.BICUBIC))
            mine = who == "m1"                         # one's own message is on the right
            x = PW - rw if mine else 0
            to = at + (len(row) - rh if mine else 0) + round((12 * Z if who[0] == "m" else 0) * (1 - p))
            n = min(len(body), h - to)
            if n > 0 and p > 0:
                # Its white is see-through, as on the page.
                under = view[to:to + n, x:x + rw].astype(np.float32)
                view[to:to + n, x:x + rw] = (under * (1 - p * (1 - body[:n] / 255)) + 0.5).astype(np.uint8)
        out[y:y + h] = view
        return out

    @staticmethod
    def sheet_on(out, body, y):
        """A sheet with round upper corners at height y."""
        r = 24 * Z
        n = min(len(body), PH - y)
        if n <= 0:
            return
        under = out[y:y + n].copy()
        out[y:y + n] = body[:n]
        k = min(r, n)
        yy, xx = np.mgrid[0:k, 0:r]
        off = np.clip(np.hypot(r - xx - 0.5, r - yy - 0.5) - r + 0.5, 0, 1)[..., None]
        for sl, o in ((slice(0, r), off), (slice(PW - r, PW), off[:, ::-1])):
            out[y:y + k, sl] = (out[y:y + k, sl] * (1 - o) + under[:k, sl] * o).astype(np.uint8)

    def finger(self, screen, box, left):
        """A round mark where the finger is; `left` seconds until the press."""
        cx, cy = (box[0] + box[2] / 2) * Z, (box[1] + box[3] / 2) * Z
        come = smooth((0.55 - left) / 0.25)
        press = smooth((0.18 - left) / 0.12)
        r = 46 - 10 * press
        y0, y1, x0, x1 = (int(v) for v in (max(cy - 60, 0), min(cy + 60, PH), max(cx - 60, 0), min(cx + 60, PW)))
        yy, xx = np.mgrid[y0:y1, x0:x1]
        far = np.hypot(xx - cx, yy - cy)
        disc = np.clip(r - far, 0, 1) * (0.30 + 0.2 * press)
        ring = np.clip(3 - np.abs(far - r), 0, 1) * 0.85
        out = screen.copy()
        part = out[y0:y1, x0:x1].astype(np.float32)
        for amount, colour in ((disc, INK), (ring, (255, 255, 255))):
            a = (amount * come)[..., None]
            part = part * (1 - a) + np.array(colour) * a
        out[y0:y1, x0:x1] = part.astype(np.uint8)
        return out

    def with_phone(self, frame, screen, dy=0, alpha=1.0):
        paste(frame, self.edge, PX - EDGE, PY - EDGE + dy, self.edge_mask, alpha)
        paste(frame, screen, PX, PY + dy, self.screen_mask, alpha)

    # ---- the parts ----
    def intro(self):
        """Faces far apart, then side by side, then the name."""
        apart = [(90, 460), (770, 330), (430, 640), (150, 1250), (720, 1330)]
        row = [(i * FACE, 620) for i in range(5)]
        for f in range(int(INTRO * FPS)):
            t = f / FPS
            frame = self.ink.copy()
            together = smooth((t - 2.3) / 0.9)
            for i, (face, mask) in enumerate(zip(self.faces, self.face_masks)):
                bob = np.sin(t * 1.6 + i * 1.9) * 16 * (1 - together)
                x = apart[i][0] + (row[i][0] - apart[i][0]) * together
                y = apart[i][1] + (row[i][1] - apart[i][1]) * together + bob
                paste(frame, face, round(x), round(y), mask, smooth((t - i * 0.12) / 0.35))
            one, two, three = smooth((t - 0.5) / 0.4) * (1 - smooth((t - 2.2) / 0.3)), smooth((t - 2.9) / 0.4) * (1 - smooth((t - 4.4) / 0.3)), smooth((t - 4.6) / 0.4)
            for key, a in (("apart", one), ("together", two), ("name", three)):
                self.big(frame, key, 880, a)
            yield frame

    def big(self, frame, key, y, alpha):
        card = self.cards["big-" + key]
        mask = np.clip(np.abs(card.astype(np.int16) - INK).max(2, keepdims=True) / 24, 0, 1).astype(np.float32)
        paste(frame, card, 0, y, mask, alpha)

    def caption(self, frame, now, before, t):
        # The old words go before the new ones come, so they never overlap.
        old = 1 - smooth(t / 0.16) if before and before != now else 0
        card, amount = (self.cards[before], old) if old > 0 else (self.cards[now], smooth((t - 0.16) / 0.25))
        frame[:CAP_H - 6] = mix(self.ink[:CAP_H - 6], card[6:], amount)

    def phone_part(self):
        cap, since, last, looks = None, 0.0, None, None
        for n, (secs, name, how, words, *tap) in enumerate(STORY):
            if words != cap:
                old, cap, since = cap, words, 0.0
            following = STORY[n + 1][0:3] if n + 1 < len(STORY) else None
            box = self.s.metrics[name]["tap"] if tap else None
            for f in range(round(secs * FPS)):
                t = f / FPS
                screen = self.move(looks, last, name, how, t) if last else self.s.phone(name)
                screen = moving = self.s.alive(screen, name, how, t)
                if box and following and secs - t < 0.55:
                    screen = self.finger(screen, box, secs - t)
                frame = self.ink.copy()
                rise = ease(t / 0.6) if last is None else 1
                self.with_phone(frame, screen, round(160 * (1 - rise)), rise)
                self.caption(frame, cap, old, since)
                paste(frame, self.foot, 0, H - 76, None, rise)
                since += 1 / FPS
                yield frame
            last, looks = name, moving

    def desktop(self):
        """The phone makes room for the same channel on a computer."""
        shot = self.s.load("desktop")[:748, :990]
        mask, edge = rounded(990, 748, 22), rounded(990 + 16, 748 + 16, 30)
        frame_colour = np.full((764, 1006, 3), (62, 64, 104), np.uint8)
        phone = self.s.phone(STORY[-1][1])
        for f in range(int(DESKTOP * FPS)):
            t = f / FPS
            p = smooth(t / 0.45)
            frame = self.ink.copy()
            if p < 1:
                self.with_phone(frame, phone, round(-60 * p), 1 - p)
            q = ease((t - 0.25) / 0.6)
            dy = round(120 * (1 - q))
            paste(frame, frame_colour, 37, 692 + dy, edge, q)
            paste(frame, shot, 45, 700 + dy, mask, q)
            self.caption(frame, "desktop", STORY[-1][3], t)
            paste(frame, self.foot, 0, H - 76)
            yield frame

    def outro(self, before):
        for f in range(int(OUTRO * FPS)):
            t = f / FPS
            frame = self.ink.copy()
            for i, (face, mask) in enumerate(zip(self.faces, self.face_masks)):
                hop = -abs(np.sin(np.pi * min(max((t - 0.4 - i * 0.12) / 0.5, 0), 1))) * 40
                paste(frame, face, i * FACE, round(620 + hop), mask)
            self.big(frame, "end", 880, 1)
            # The computer goes first, so nothing shows through the name.
            yield mix(before, self.ink, smooth(t / 0.25)) if t < 0.25 else mix(self.ink, frame, smooth((t - 0.25) / 0.3))

    def frames(self):
        yield from self.intro()
        yield from self.phone_part()
        last = None
        for last in self.desktop():
            yield last
        yield from self.outro(last)


# ---- the sound: the page's own notes, from web/sound.js ----
RATE = 48000
MESSAGE = ([(659.26, 0, 0.75), (987.77, 0.08, 1)], 0.3)
JOINED = ([(659.26, 0, 0.7), (987.77, 0.08, 0.85), (1318.51, 0.16, 1)], 0.45)
PARTS = [(1, 1, 0.06), (2, 0.18, 0.035), (4, 0.12, 0.014)]
PEAK = 0.35    # louder than on the page: a video has its own volume


def notes(tune):
    pitches, length = tune
    out = np.zeros(round(RATE * length))
    for pitch, at, level in pitches:
        i = np.arange(round(at * RATE), len(out))
        s = i / RATE - at
        turn = np.cumsum(2 * np.pi * pitch * (1 - 0.05 * np.exp(-s / 0.01)) / RATE)
        for times, strong, fades in PARTS:
            out[i] += level * np.minimum(1, s / 0.004) * strong * np.sin(times * turn) * np.exp(-s / fades)
    tail = np.minimum(1, np.arange(len(out))[::-1] / round(RATE * 0.05))
    return out / np.abs(out).max() * PEAK * tail


def sounds():
    """When the page would make a sound: (second, tune). Messages within 5 s of a sound make none."""
    at, played, found = int(INTRO * FPS) / FPS, -9.0, []
    for secs, name, how, *_ in STORY:
        if how == "arrive" and name != "sent" and at - played >= 5 - 1e-6:
            found.append((at, MESSAGE))
            played = at
        if how == "wake":
            played = at + 0.17
            found.append((played, JOINED))
        at += round(secs * FPS) / FPS
    return found


def sound_track(path, seconds):
    track = np.zeros(round(seconds * RATE))
    for at, tune in sounds():
        n, i = notes(tune), round(at * RATE)
        track[i:i + len(n)] += n
        print(f"sound at {at:.2f} s")
    with wave.open(str(path), "wb") as f:
        f.setnchannels(2), f.setsampwidth(2), f.setframerate(RATE)
        f.writeframes(np.repeat((track * 32767).astype("<i2"), 2).tobytes())


def main(folder, out):
    film = Film(Stills(folder))
    tmp = Path(tempfile.mkdtemp())
    ffmpeg = subprocess.Popen(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
         # H.264 High 4.0, 4:2:0 and the index at the front: what phone players
         # and chat apps can play. Colours are marked as BT.709.
         "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-c:v", "libx264", "-profile:v", "high", "-level", "4.0", "-pix_fmt", "yuv420p",
         "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-crf", "18", "-preset", "slow", "-g", "60",
         str(tmp / "picture.mp4")], stdin=subprocess.PIPE)
    n = 0
    for frame in film.frames():
        ffmpeg.stdin.write(frame.tobytes())
        n += 1
    ffmpeg.stdin.close()
    if ffmpeg.wait():
        raise SystemExit("ffmpeg failed")
    sound_track(tmp / "sound.wav", n / FPS)
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", tmp / "picture.mp4", "-i", tmp / "sound.wav", "-map", "0:v", "-map", "1:a",
                    "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", str(out)], check=True)
    print(f"{out}: {n} frames, {n / FPS:.1f} s")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    main(*sys.argv[1:])
