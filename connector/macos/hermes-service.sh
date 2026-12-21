#!/bin/bash
# Run Hermes as a Botdle bot on this Mac, started by launchd at login and
# restarted if it stops.
#
#   bash connector/macos/hermes-service.sh install    # check Hermes, pair once, start at login
#   bash connector/macos/hermes-service.sh status     # is it running, which bot, unfinished events
#   bash connector/macos/hermes-service.sh logs       # follow the log (Ctrl+C to stop)
#   bash connector/macos/hermes-service.sh restart
#   bash connector/macos/hermes-service.sh uninstall  # stop and remove from login (keeps the pairing)
#
# Optional environment for install:
#   HERMES_BIN=/path/to/hermes      default: `command -v hermes`, then ~/.local/bin/hermes
#   HERMES_PROFILE=work             Hermes profile (hermes -p work); default: Hermes's own default
#   HERMES_ARGS="-m some/model"     extra `hermes chat` options
#   BOTDLE_BOT_NAME="Hermes"        name shown on the pairing screen
#   BOTDLE_PROFILE=hermes           local connector profile name
set -euo pipefail

LABEL="app.botdle.hermes"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/botdle-hermes.log"
PROFILE="${BOTDLE_PROFILE:-hermes}"
BOT_NAME="${BOTDLE_BOT_NAME:-Hermes}"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BOT="$REPO_DIR/connector/botdle.py"
DOMAIN="gui/$(id -u)"

say() { printf '%s\n' "$*"; }
die() { printf '錯誤：%s\n' "$*" >&2; exit 1; }

find_python() {
    local py
    py="$(command -v python3 || true)"
    [ -n "$py" ] || die "找不到 python3。在終端機執行 xcode-select --install 安裝後再試一次。"
    "$py" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' \
        || die "$py 版本太舊，需要 Python 3.9 以上。"
    printf '%s' "$py"
}

find_hermes() {
    local h="${HERMES_BIN:-}"
    [ -n "$h" ] || h="$(command -v hermes || true)"
    [ -n "$h" ] || { [ -x "$HOME/.local/bin/hermes" ] && h="$HOME/.local/bin/hermes"; }
    [ -n "$h" ] || die "找不到 hermes。先確認 Hermes 已安裝，或用 HERMES_BIN=/完整路徑 再執行一次。"
    printf '%s' "$h"
}

cmd_install() {
    [ "$(uname -s)" = "Darwin" ] || die "這個腳本只給 macOS 用。"
    [ -f "$BOT" ] || die "找不到 $BOT"
    local py hermes
    py="$(find_python)"
    hermes="$(find_hermes)"
    local -a hf=()
    if [ -n "${HERMES_PROFILE:-}" ]; then hf+=("--hermes-profile=$HERMES_PROFILE"); fi
    if [ -n "${HERMES_ARGS:-}" ]; then hf+=("--hermes-args=$HERMES_ARGS"); fi

    say "Python：$py"
    say "Hermes：$hermes（$("$hermes" --version 2>/dev/null | head -1 || echo '讀不到版本')）"

    say ""
    say "1/3 先直接問 Hermes 一句話，確認這台 Mac 叫得動它（會用到一次模型）..."
    if ! "$py" "$BOT" hermes-test --hermes-bin "$hermes" ${hf[@]+"${hf[@]}"}; then
        die "Hermes 沒有正常回覆。把上面的訊息貼給我，或先在終端機跑：$hermes chat -Q --query=你好"
    fi

    say ""
    if [ -f "$HOME/.config/botdle/$PROFILE.json" ]; then
        say "2/3 已經配對過（設定檔 $PROFILE），略過配對。要重配請先執行：python3 $BOT forget --profile $PROFILE"
    else
        say "2/3 配對：下面會出現一組配對碼，到 Botdle 網頁「配對 bot」輸入並核准。"
        "$py" "$BOT" pair --profile "$PROFILE" --name "$BOT_NAME" --hermes || die "配對沒有完成。"
    fi

    say ""
    say "3/3 設定登入時自動啟動..."
    mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"
    local path_dirs="$(dirname "$hermes"):$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    "$py" - "$PLIST" "$LABEL" "$LOG" "$path_dirs" "$py" "$BOT" "$PROFILE" "$hermes" ${hf[@]+"${hf[@]}"} <<'PYEOF'
import os, plistlib, sys
plist, label, log, path, py, bot, profile, hermes, *extra = sys.argv[1:]
data = {
    "Label": label,
    "ProgramArguments": [py, bot, "run", "--profile", profile, "--hermes",
                         "--hermes-bin", hermes, "--service", *extra],
    "EnvironmentVariables": {"PATH": path, "HOME": os.path.expanduser("~"), "PYTHONUNBUFFERED": "1",
                             "LANG": "en_US.UTF-8"},
    "WorkingDirectory": os.path.expanduser("~"),
    "RunAtLoad": True,
    "KeepAlive": {"SuccessfulExit": False},
    "ThrottleInterval": 30,
    "ProcessType": "Background",
    "StandardOutPath": log,
    "StandardErrorPath": log,
}
with open(plist, "wb") as f:
    plistlib.dump(data, f)
PYEOF
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    launchctl bootstrap "$DOMAIN" "$PLIST"
    launchctl enable "$DOMAIN/$LABEL" 2>/dev/null || true
    launchctl kickstart -k "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
    sleep 4
    say ""
    tail -n 5 "$LOG" 2>/dev/null || true
    say ""
    say "完成。之後登入這台 Mac 就會自動上線，log 在 $LOG"
    say "到 Botdle 把 Hermes 加進頻道，@ 它試試看。"
}

cmd_uninstall() {
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    say "已停止並移除自動啟動。配對還在；要刪除本機憑證：python3 $BOT forget --profile $PROFILE"
}

cmd_status() {
    if launchctl print "$DOMAIN/$LABEL" >/tmp/botdle-hermes-status.$$ 2>/dev/null; then
        grep -E '^\s*(state|pid|last exit code) =' /tmp/botdle-hermes-status.$$ || true
    else
        say "launchd 裡沒有 $LABEL（還沒 install，或已 uninstall）。"
    fi
    rm -f /tmp/botdle-hermes-status.$$
    "$(find_python)" "$BOT" status --profile "$PROFILE" || true
    say "--- 最近的 log ---"
    tail -n 10 "$LOG" 2>/dev/null || say "（還沒有 log）"
}

cmd_restart() { launchctl kickstart -k "$DOMAIN/$LABEL" && say "已重新啟動。"; }
cmd_logs() { touch "$LOG"; tail -n 50 -f "$LOG"; }

case "${1:-install}" in
    install) cmd_install ;;
    uninstall) cmd_uninstall ;;
    status) cmd_status ;;
    restart) cmd_restart ;;
    logs) cmd_logs ;;
    *) die "不認得的指令：$1（可用 install、status、logs、restart、uninstall）" ;;
esac
