#!/usr/bin/env python3
"""Botdle Design System v1.2 WCAG 2.1 contrast checker.

Checks:
1. Neutrals, elevated surfaces, disabled state, update banner (Light & Dark).
2. All 5 themes x Light/Dark accents, accent-text, and darkened light accent-soft.
3. All 5 tinted dark sidebars: text, muted text, hover, focus ring (--on-sidebar),
   and sidebar fixed dark-set status colors (incl. --bad: #FCA5A5) against both
   --bg-sidebar and --sidebar-hover.
4. General semantic status colors and soft pill pairs (unified --warn-soft name).

Exits with code 1 if any MUST check fails.

The colours are written in this file: it checks the table of docs/design-system.md,
not web/style.css. CI checks the page itself with web/tests/theme.test.mjs.
"""

from __future__ import annotations

import sys


def hex_to_rgb(hex_color: str) -> tuple[float, float, float]:
    h = hex_color.lstrip("#")
    if len(h) != 6:
        raise ValueError(f"Expected 6-digit hex color, got {hex_color!r}")
    return (int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0)


def linearize(channel: float) -> float:
    return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4


def luminance(hex_color: str) -> float:
    r, g, b = hex_to_rgb(hex_color)
    return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b)


def contrast(fg: str, bg: str) -> float:
    l1, l2 = luminance(fg), luminance(bg)
    hi, lo = max(l1, l2), min(l1, l2)
    return (hi + 0.05) / (lo + 0.05)


NEUTRALS = {
    "light": {
        "paper": "#FFFFFF",
        "paper-elevated": "#FFFFFF",
        "mist": "#F6F8FA",
        "text": "#182026",
        "muted": "#52606D",
        "edge": "#7D8996",
        "line": "#D9E2EC",
        "chip": "#E8EEF5",
        "disabled-bg": "#E4E9F0",
        "disabled-text": "#566370",
        "banner-bg": "#102A43",
        "banner-text": "#FFFFFF",
        "banner-btn-bg": "#FFFFFF",
        "banner-btn-text": "#102A43",
    },
    "dark": {
        "paper": "#0F1419",
        "paper-elevated": "#1F2933",
        "mist": "#171E26",
        "text": "#F0F4F8",
        "muted": "#A6B5C5",
        "edge": "#6B7C8F",
        "line": "#2E3B47",
        "chip": "#27323E",
        "disabled-bg": "#222B35",
        "disabled-text": "#8B9AA9",
        "banner-bg": "#F0F4F8",
        "banner-text": "#0F1419",
        "banner-btn-bg": "#0F1419",
        "banner-btn-text": "#FFFFFF",
    },
}

THEMES = {
    ("blue", "light"): {
        "accent": "#3A4FE0",
        "on-accent": "#FFFFFF",
        "accent-press": "#2C3EC0",
        "accent-text": "#3144C8",
        "accent-soft": "#E8ECFD",
        "bg-sidebar": "#191A2E",
        "on-sidebar": "#F4F6FC",
        "on-sidebar-muted": "#B6BDD4",
        "sidebar-hover": "#262847",
    },
    ("blue", "dark"): {
        "accent": "#7C93FA",
        "on-accent": "#0F1419",
        "accent-press": "#99AAFC",
        "accent-text": "#93A6FC",
        "accent-soft": "#1B223C",
        "bg-sidebar": "#101120",
        "on-sidebar": "#F0F3FA",
        "on-sidebar-muted": "#A7AFC9",
        "sidebar-hover": "#1B1D36",
    },
    ("green", "light"): {
        "accent": "#047857",
        "on-accent": "#FFFFFF",
        "accent-press": "#065F46",
        "accent-text": "#047857",
        "accent-soft": "#D8F3E6",
        "bg-sidebar": "#0F2A22",
        "on-sidebar": "#F0FAF6",
        "on-sidebar-muted": "#A7D3C5",
        "sidebar-hover": "#193E33",
    },
    ("green", "dark"): {
        "accent": "#34D399",
        "on-accent": "#0F1419",
        "accent-press": "#6EE7B7",
        "accent-text": "#6EE7B7",
        "accent-soft": "#122923",
        "bg-sidebar": "#091A15",
        "on-sidebar": "#ECF7F3",
        "on-sidebar-muted": "#98C4B6",
        "sidebar-hover": "#122A22",
    },
    ("pink", "light"): {
        "accent": "#BE185D",
        "on-accent": "#FFFFFF",
        "accent-press": "#9D174D",
        "accent-text": "#BE185D",
        "accent-soft": "#FCE6F0",
        "bg-sidebar": "#2E1424",
        "on-sidebar": "#FCF2F8",
        "on-sidebar-muted": "#DAB4C9",
        "sidebar-hover": "#421F35",
    },
    ("pink", "dark"): {
        "accent": "#F472B6",
        "on-accent": "#0F1419",
        "accent-press": "#F9A8D4",
        "accent-text": "#F9A8D4",
        "accent-soft": "#2D1725",
        "bg-sidebar": "#1C0C16",
        "on-sidebar": "#FAF0F6",
        "on-sidebar-muted": "#CAA3B9",
        "sidebar-hover": "#2E1525",
    },
    ("purple", "light"): {
        "accent": "#6D28D9",
        "on-accent": "#FFFFFF",
        "accent-press": "#5B21B6",
        "accent-text": "#6D28D9",
        "accent-soft": "#EFEAFE",
        "bg-sidebar": "#211536",
        "on-sidebar": "#F6F3FC",
        "on-sidebar-muted": "#C3B6DF",
        "sidebar-hover": "#32214F",
    },
    ("purple", "dark"): {
        "accent": "#A78BFA",
        "on-accent": "#0F1419",
        "accent-press": "#C4B5FD",
        "accent-text": "#C4B5FD",
        "accent-soft": "#221A37",
        "bg-sidebar": "#140C22",
        "on-sidebar": "#F3F0FA",
        "on-sidebar-muted": "#B4A7D1",
        "sidebar-hover": "#23163B",
    },
    ("amber", "light"): {
        "accent": "#B45309",
        "on-accent": "#FFFFFF",
        "accent-press": "#92400E",
        "accent-text": "#B45309",
        "accent-soft": "#FEF2D6",
        "bg-sidebar": "#2E1D0E",
        "on-sidebar": "#FCF6EF",
        "on-sidebar-muted": "#D7BEA4",
        "sidebar-hover": "#432B16",
    },
    ("amber", "dark"): {
        "accent": "#FBBF24",
        "on-accent": "#0F1419",
        "accent-press": "#FCD34D",
        "accent-text": "#FCD34D",
        "accent-soft": "#2D2112",
        "bg-sidebar": "#1C1108",
        "on-sidebar": "#FAF3EC",
        "on-sidebar-muted": "#C8AE94",
        "sidebar-hover": "#2E1D0F",
    },
}

STATUS = {
    "light": {
        "ok": ("#047857", "#FFFFFF"),
        "busy": ("#B45309", "#FFFFFF"),
        "idle": ("#4B5563", "#FFFFFF"),
        "bad": ("#B91C1C", "#FFFFFF"),
        "e2e": ("#0F766E", "#FFFFFF"),
    },
    "dark": {
        "ok": ("#34D399", "#0F1419"),
        "busy": ("#FBBF24", "#0F1419"),
        "idle": ("#9CA3AF", "#0F1419"),
        "bad": ("#F87171", "#0F1419"),
        "e2e": ("#2DD4BF", "#0F1419"),
    },
}

STATUS_SOFT = {
    "light": {
        "ok-soft": ("#ECFDF5", "#065F46"),
        "warn-soft": ("#FFFBEB", "#92400E"),
        "idle-soft": ("#F3F4F6", "#374151"),
        "bad-soft": ("#FEF2F2", "#991B1B"),
        "e2e-soft": ("#F0FDFA", "#115E59"),
    },
    "dark": {
        "ok-soft": ("#122923", "#6EE7B7"),
        "warn-soft": ("#2D2112", "#FCD34D"),
        "idle-soft": ("#222831", "#D1D5DB"),
        "bad-soft": ("#321818", "#FCA5A5"),
        "e2e-soft": ("#102826", "#5EEAD4"),
    },
}

# Fixed dark-set status tokens inside #sidebar (all modes, incl. #174 fix: --bad = #FCA5A5)
SIDEBAR_STATUS = {
    "ok": "#34D399",
    "busy": "#FBBF24",
    "idle": "#9CA3AF",
    "bad": "#FCA5A5",
    "e2e": "#2DD4BF",
}


def main() -> int:
    failures: list[str] = []
    checks = 0

    def check(label: str, fg: str, bg: str, threshold: float) -> float:
        nonlocal checks
        checks += 1
        ratio = contrast(fg, bg)
        if ratio < threshold:
            failures.append(f"FAIL {label}: {fg} on {bg} = {ratio:.2f}:1 (< {threshold:.1f}:1)")
        return ratio

    print("=== 1. Neutrals ===")
    for mode, n in NEUTRALS.items():
        r_text = check(f"{mode} text/paper", n["text"], n["paper"], 4.5)
        r_elev = check(f"{mode} text/paper-elevated", n["text"], n["paper-elevated"], 4.5)
        r_mist = check(f"{mode} text/mist", n["text"], n["mist"], 4.5)
        r_muted_p = check(f"{mode} muted/paper", n["muted"], n["paper"], 4.5)
        r_muted_m = check(f"{mode} muted/mist", n["muted"], n["mist"], 4.5)
        r_edge_p = check(f"{mode} edge/paper", n["edge"], n["paper"], 3.0)
        r_edge_m = check(f"{mode} edge/mist", n["edge"], n["mist"], 3.0)
        r_chip = check(f"{mode} text/chip", n["text"], n["chip"], 4.5)
        r_dis = check(f"{mode} disabled-text/disabled-bg", n["disabled-text"], n["disabled-bg"], 4.5)
        r_ban = check(f"{mode} banner-text/banner-bg", n["banner-text"], n["banner-bg"], 4.5)
        r_bbtn = check(f"{mode} banner-btn-text/banner-btn-bg", n["banner-btn-text"], n["banner-btn-bg"], 4.5)
        print(
            f"  {mode:5s}: text/paper={r_text:.2f} text/elev={r_elev:.2f} text/mist={r_mist:.2f} "
            f"muted/paper={r_muted_p:.2f} muted/mist={r_muted_m:.2f} edge/paper={r_edge_p:.2f} "
            f"edge/mist={r_edge_m:.2f} chip={r_chip:.2f} dis={r_dis:.2f} ban={r_ban:.2f} bbtn={r_bbtn:.2f}"
        )

    print("\n=== 2. Themes x Mode (incl. darkened light accent-soft) ===")
    for (theme, mode), t in THEMES.items():
        n = NEUTRALS[mode]
        r_on = check(f"{theme}/{mode} on-accent/accent", t["on-accent"], t["accent"], 4.5)
        r_pr = check(f"{theme}/{mode} on-accent/accent-press", t["on-accent"], t["accent-press"], 4.5)
        r_at_p = check(f"{theme}/{mode} accent-text/paper", t["accent-text"], n["paper"], 4.5)
        r_at_m = check(f"{theme}/{mode} accent-text/mist", t["accent-text"], n["mist"], 4.5)
        r_at_s = check(f"{theme}/{mode} accent-text/accent-soft", t["accent-text"], t["accent-soft"], 4.5)
        r_tx_s = check(f"{theme}/{mode} text/accent-soft", n["text"], t["accent-soft"], 4.5)
        r_ed_s = check(f"{theme}/{mode} edge/accent-soft", n["edge"], t["accent-soft"], 3.0)
        r_soft_paper = contrast(t["accent-soft"], n["paper"])
        r_sb = check(f"{theme}/{mode} on-sidebar/bg-sidebar", t["on-sidebar"], t["bg-sidebar"], 4.5)
        r_sbm = check(f"{theme}/{mode} on-sidebar-muted/bg-sidebar", t["on-sidebar-muted"], t["bg-sidebar"], 4.5)
        r_sbh = check(f"{theme}/{mode} on-sidebar/sidebar-hover", t["on-sidebar"], t["sidebar-hover"], 4.5)
        # Focus ring inside #sidebar uses --on-sidebar (must be >= 3.0:1 against both bg & hover)
        r_focus_bg = check(f"{theme}/{mode} sidebar-focus/bg-sidebar", t["on-sidebar"], t["bg-sidebar"], 3.0)
        r_focus_hv = check(f"{theme}/{mode} sidebar-focus/sidebar-hover", t["on-sidebar"], t["sidebar-hover"], 3.0)
        print(
            f"  {theme:6s} {mode:5s}: on-acc={r_on:.2f} press={r_pr:.2f} at/p={r_at_p:.2f} at/m={r_at_m:.2f} "
            f"at/s={r_at_s:.2f} tx/s={r_tx_s:.2f} ed/s={r_ed_s:.2f} soft/paper={r_soft_paper:.2f} "
            f"sb={r_sb:.2f} sbm={r_sbm:.2f} sbh={r_sbh:.2f} focus=({r_focus_bg:.2f},{r_focus_hv:.2f})"
        )

    print("\n=== 3. Sidebar Fixed Dark Status Colors (all 10 theme/mode combos) ===")
    for (theme, mode), t in THEMES.items():
        vals = []
        for s_name, s_hex in SIDEBAR_STATUS.items():
            r_bg = check(f"{theme}/{mode} sidebar-{s_name}/bg-sidebar", s_hex, t["bg-sidebar"], 4.5)
            r_hv = check(f"{theme}/{mode} sidebar-{s_name}/sidebar-hover", s_hex, t["sidebar-hover"], 4.5)
            vals.append(f"{s_name}=({r_bg:.2f},{r_hv:.2f})")
        print(f"  {theme:6s} {mode:5s}: " + " ".join(vals))

    print("\n=== 4. General Semantic Status & Soft Pills ===")
    for mode in ("light", "dark"):
        st_vals = [f"{k}={check(f'{mode} on-{k}/{k}', on_fg, fg, 4.5):.2f}" for k, (fg, on_fg) in STATUS[mode].items()]
        sf_vals = [f"{k}={check(f'{mode} {k}', sf_fg, sf_bg, 4.5):.2f}" for k, (sf_bg, sf_fg) in STATUS_SOFT[mode].items()]
        print(f"  {mode:5s} solid: " + " ".join(st_vals))
        print(f"  {mode:5s} soft : " + " ".join(sf_vals))

    print(f"\nTotal checks: {checks}, Failures: {len(failures)}")
    if failures:
        print("\n".join(failures))
        return 1
    print("ALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
