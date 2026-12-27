#!/bin/bash
# Run Hermes as a Botdle bot on this Mac, started by launchd at login,
# restarted if it stops, and kept up to date with the main branch.
#
#   bash connector/macos/hermes-service.sh install    # check Hermes, pair once, start at login, auto-update
#   bash connector/macos/hermes-service.sh status     # is it running, which version, unfinished events
#   bash connector/macos/hermes-service.sh logs       # follow the log (Ctrl+C to stop)
#   bash connector/macos/hermes-service.sh update     # pull main now; restart only if the code changed
#   bash connector/macos/hermes-service.sh restart
#   bash connector/macos/hermes-service.sh uninstall  # stop and remove from login (keeps the pairing)
#
# Auto-update: every start of the service and once a day (04:30, or at wake
# if the Mac slept through it) the clone fast-forwards to origin/main. It never
# discards anything: with local edits to tracked files, local commits, another
# branch checked out or no network, it logs why, skips the update and the bot
# keeps running the code it has. The daily check restarts the bot only when
# the code changed.
#
# Optional environment for install:
#   HERMES_BIN=/path/to/hermes      default: `command -v hermes`, then ~/.local/bin/hermes
#   HERMES_PROFILE=work             Hermes profile (hermes -p work); default: Hermes's own default
#   HERMES_ARGS="-m some/model"     extra `hermes chat` options
#   BOTDLE_BOT_NAME="Hermes"        name shown on the pairing screen
#   BOTDLE_PROFILE=hermes           local connector profile name
#   BOTDLE_CHECK=1                  ask Hermes the test question even when already paired
#   BOTDLE_BRANCH=main              branch to follow
set -euo pipefail

LABEL="app.botdle.hermes"
UPDATE_LABEL="app.botdle.hermes.update"
AGENTS_DIR="$HOME/Library/LaunchAgents"
PLIST="$AGENTS_DIR/$LABEL.plist"
UPDATE_PLIST="$AGENTS_DIR/$UPDATE_LABEL.plist"
LOG="$HOME/Library/Logs/botdle-hermes.log"
PROFILE="${BOTDLE_PROFILE:-hermes}"
BOT_NAME="${BOTDLE_BOT_NAME:-Hermes}"
BRANCH="${BOTDLE_BRANCH:-main}"
SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
REPO_DIR="$(cd "$(dirname "$SELF")/../.." && pwd)"
BOT="$REPO_DIR/connector/botdle.py"
DOMAIN="gui/$(id -u)"

# Chinese or English: what the locale says, and without one the first of the Mac's
# languages that is one of the two (perl ends `defaults` should it hang). LANG in our
# plists is only there for UTF-8: the owner's language is in LC_MESSAGES, except in
# plists from before that: there the Mac's languages decide.
# LC_ALL=C.UTF-8 is there for the encoding: the language is what the others say.
ALL="${LC_ALL:-}"; case "$ALL" in C.*) ALL="" ;; esac
LOC="${ALL:-${LC_MESSAGES:-${LANG:-C}}}"
case "${XPC_SERVICE_NAME:-}" in "$LABEL"|"$UPDATE_LABEL") LOC="${ALL:-${LC_MESSAGES:-C}}" ;; esac
case "${LOC%%.*}" in C|POSIX)
    [ "$(uname -s)" != Darwin ] || LOC="$({ perl -e 'alarm 2; exec @ARGV' defaults read -g AppleLanguages |
        tr -d ' "' | grep -E '^(zh|yue|cmn|en)([^a-z]|$)' | head -n 1; } 2>/dev/null || true)" ;;
esac
case "$LOC" in zh*|yue*|cmn*) ZH=1; SERVICE_LOC=zh_TW.UTF-8 ;; *) ZH=0; SERVICE_LOC=en_US.UTF-8 ;; esac

# Every text is given twice: English, then Chinese on a line of its own.
pick() { if [ "$ZH" = 1 ] && [ $# -gt 1 ]; then shift; fi; printf '%s' "$1"; }
say() { pick "$@"; echo; }
log() { printf '[%s] ' "$(date '+%Y-%m-%d %H:%M:%S')"; say "$@"; }
die() { { pick "Error: " \
               "錯誤："; say "$@"; } >&2; exit 1; }
g() { GIT_TERMINAL_PROMPT=0 git -C "$REPO_DIR" "$@"; }

find_python() {
    local py
    py="$(command -v python3 || true)"
    [ -n "$py" ] ||
        die "python3 not found. Run xcode-select --install in a terminal, then try again." \
            "找不到 python3。在終端機執行 xcode-select --install 安裝後再試一次。"
    "$py" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' \
        || die "$py is too old, Python 3.9 or newer is needed." \
               "$py 版本太舊，需要 Python 3.9 以上。"
    printf '%s' "$py"
}

find_hermes() {
    local h="${HERMES_BIN:-}"
    [ -n "$h" ] || h="$(command -v hermes || true)"
    [ -n "$h" ] || { [ -x "$HOME/.local/bin/hermes" ] && h="$HOME/.local/bin/hermes"; }
    [ -n "$h" ] ||
        die "hermes not found. Check that Hermes is installed, or run this again with HERMES_BIN=/full/path." \
            "找不到 hermes。先確認 Hermes 已安裝，或用 HERMES_BIN=/完整路徑 再執行一次。"
    printf '%s' "$h"
}

# ---------------------------------------------------------------------------
# Auto-update. Prints one log line; returns 0 only when HEAD moved.
# ---------------------------------------------------------------------------
tracked_clean() { g diff --quiet && g diff --cached --quiet; }

fetch_branch() {
    # Prints git's first error line on failure.
    local out
    out="$(g -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=30 fetch -q origin "$BRANCH" 2>&1)" \
        || { printf '%s' "$out" | head -n 1; return 1; }
}

self_update() {
    local cur before after err
    if ! g rev-parse --git-dir >/dev/null 2>&1; then
        log "Automatic update skipped: $REPO_DIR is not a git clone" \
            "自動更新略過：$REPO_DIR 不是 git clone"; return 1
    fi
    cur="$(g symbolic-ref --short -q HEAD || true)"
    if [ "$cur" != "$BRANCH" ]; then
        log "Automatic update skipped: on ${cur:-detached HEAD}, not ${BRANCH} (running install again switches to it)" \
            "自動更新略過：目前在 ${cur:-detached HEAD}，不是 ${BRANCH}（重跑 install 會切過去）"; return 1
    fi
    if ! tracked_clean; then
        log "Automatic update skipped: $REPO_DIR has changes that are not committed, leaving them as they are" \
            "自動更新略過：$REPO_DIR 有還沒 commit 的改動，保留不動"; return 1
    fi
    before="$(g rev-parse HEAD)"
    if ! err="$(fetch_branch)"; then
        log "Automatic update skipped: could not fetch origin/${BRANCH} (${err:-network problem}), going on as before" \
            "自動更新略過：抓不到 origin/${BRANCH}（${err:-網路問題}），照舊執行"; return 1
    fi
    if ! err="$(g merge --ff-only -q FETCH_HEAD 2>&1)"; then
        log "Automatic update skipped: the local $BRANCH has commits that origin does not have, so it can't be fast-forwarded; leaving it as it is" \
            "自動更新略過：本機的 $BRANCH 有 origin 沒有的 commit，沒辦法直接快轉，保留不動"; return 1
    fi
    after="$(g rev-parse HEAD)"
    if [ "$before" = "$after" ]; then
        log "Automatic update: already the newest ($(g rev-parse --short HEAD))" \
            "自動更新：已是最新（$(g rev-parse --short HEAD)）"; return 1
    fi
    log "Automatic update: $(g rev-parse --short "$before") → $(g rev-parse --short "$after")" \
        "自動更新：$(g rev-parse --short "$before") → $(g rev-parse --short "$after")"
    return 0
}

# Used once by install: move an older clone (e.g. feat/hermes-handler) onto $BRANCH.
switch_branch() {
    local cur err
    g rev-parse --git-dir >/dev/null 2>&1 || return 1
    cur="$(g symbolic-ref --short -q HEAD || true)"
    [ "$cur" = "$BRANCH" ] && return 1
    if ! tracked_clean; then
        say "Note: $REPO_DIR has changes that are not committed, so it stays on ${cur:-the current version}. Automatic updates will be skipped." \
            "注意：$REPO_DIR 有還沒 commit 的改動，先留在 ${cur:-目前的版本}，自動更新會跳過。"
        return 1
    fi
    if ! err="$(fetch_branch)"; then
        say "Note: could not fetch origin/${BRANCH} (${err}), staying on ${cur:-the current version}." \
            "注意：抓不到 origin/${BRANCH}（${err}），先留在 ${cur:-目前的版本}。"
        return 1
    fi
    if g show-ref --verify -q "refs/heads/$BRANCH"; then
        if ! { g checkout -q "$BRANCH" && g merge --ff-only -q FETCH_HEAD; } 2>/dev/null; then
            say "Note: the local $BRANCH and origin have gone separate ways, staying on ${cur:-the current version}." \
                "注意：本機的 $BRANCH 和 origin 分岔了，先留在 ${cur:-目前的版本}。"
            [ -n "$cur" ] && g checkout -q "$cur" 2>/dev/null || true
            return 1
        fi
    else
        g checkout -q -b "$BRANCH" FETCH_HEAD
        g branch -q --set-upstream-to="origin/$BRANCH" "$BRANCH" 2>/dev/null || true
    fi
    say "Switched from ${cur:-detached HEAD} to ${BRANCH} ($(g rev-parse --short HEAD))." \
        "已從 ${cur:-detached HEAD} 切到 ${BRANCH}（$(g rev-parse --short HEAD)）。"
    return 0
}

# ---------------------------------------------------------------------------
# launchd entry points
# ---------------------------------------------------------------------------
cmd__run() {
    # Service start: update first, then run the (possibly new) script's start.
    self_update || true
    exec /bin/bash "$SELF" _start
}

cmd__start() {
    local py="${BOTDLE_PY:-}" hermes="${BOTDLE_HERMES_BIN:-}"
    [ -n "$py" ] || py="$(find_python)"
    [ -n "$hermes" ] || hermes="$(find_hermes)"
    local -a args=(run --profile "$PROFILE" --hermes --hermes-bin "$hermes" --service)
    if [ -n "${HERMES_PROFILE:-}" ]; then args+=("--hermes-profile=$HERMES_PROFILE"); fi
    if [ -n "${HERMES_ARGS:-}" ]; then args+=("--hermes-args=$HERMES_ARGS"); fi
    export LC_MESSAGES="$SERVICE_LOC"
    log "Starting the connector ($(g rev-parse --short HEAD 2>/dev/null || echo '?'))" \
        "啟動 connector（$(g rev-parse --short HEAD 2>/dev/null || echo '?')）"
    exec "$py" "$BOT" "${args[@]}"
}

cmd_update() {
    if self_update; then
        launchctl kickstart -k "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
        log "The program was updated, restarted the Hermes connector" \
            "程式有更新，已重新啟動 Hermes connector"
    fi
}

# ---------------------------------------------------------------------------
# install / uninstall / status
# ---------------------------------------------------------------------------
write_plists() {
    local py="$1" hermes="$2" path_dirs="$3"
    "$py" - "$PLIST" "$UPDATE_PLIST" "$LABEL" "$UPDATE_LABEL" "$LOG" "$path_dirs" "$SELF" \
        "$py" "$hermes" "$PROFILE" "${HERMES_PROFILE:-}" "${HERMES_ARGS:-}" "$BRANCH" "$SERVICE_LOC" <<'PYEOF'
import os, plistlib, sys
(plist, uplist, label, ulabel, log, path, script, py, hermes, profile,
 hprofile, hargs, branch, loc) = sys.argv[1:]
env = {"PATH": path, "HOME": os.path.expanduser("~"), "PYTHONUNBUFFERED": "1", "LANG": "en_US.UTF-8", "LC_MESSAGES": loc,
       "BOTDLE_PY": py, "BOTDLE_HERMES_BIN": hermes, "BOTDLE_PROFILE": profile, "BOTDLE_BRANCH": branch}
if hprofile:
    env["HERMES_PROFILE"] = hprofile
if hargs:
    env["HERMES_ARGS"] = hargs
common = {"EnvironmentVariables": env, "WorkingDirectory": os.path.expanduser("~"),
          "StandardOutPath": log, "StandardErrorPath": log, "ProcessType": "Background"}
main = dict(common, Label=label, ProgramArguments=["/bin/bash", script, "_run"],
            RunAtLoad=True, KeepAlive={"SuccessfulExit": False}, ThrottleInterval=30)
upd = dict(common, Label=ulabel, ProgramArguments=["/bin/bash", script, "update"],
           StartCalendarInterval={"Hour": 4, "Minute": 30}, RunAtLoad=False)
for path_, data in ((plist, main), (uplist, upd)):
    with open(path_, "wb") as f:
        plistlib.dump(data, f)
PYEOF
}

load_agent() {
    launchctl bootout "$DOMAIN/$1" 2>/dev/null || true
    launchctl bootstrap "$DOMAIN" "$2"
    launchctl enable "$DOMAIN/$1" 2>/dev/null || true
}

cmd_install() {
    [ "$(uname -s)" = "Darwin" ] || die "this script is for macOS only." \
                                        "這個腳本只給 macOS 用。"
    [ -f "$BOT" ] || die "$BOT not found" \
                       "找不到 $BOT"

    # Get onto the branch we follow (and its newest code) before anything else,
    # then continue with that version of this script.
    if [ -z "${BOTDLE_INSTALL_REEXEC:-}" ]; then
        local moved=0
        if switch_branch; then moved=1; elif self_update; then moved=1; fi
        if [ "$moved" = 1 ]; then
            BOTDLE_INSTALL_REEXEC=1 exec /bin/bash "$SELF" install
        fi
    fi

    local py hermes paired=0
    py="$(find_python)"
    hermes="$(find_hermes)"
    local -a hf=()
    if [ -n "${HERMES_PROFILE:-}" ]; then hf+=("--hermes-profile=$HERMES_PROFILE"); fi
    if [ -n "${HERMES_ARGS:-}" ]; then hf+=("--hermes-args=$HERMES_ARGS"); fi
    if [ -f "$HOME/.config/botdle/$PROFILE.json" ]; then paired=1; fi

    say "Python: $py" \
        "Python：$py"
    say "Hermes: ${hermes} ($("$hermes" --version 2>/dev/null | head -1 || echo 'version unknown'))" \
        "Hermes：${hermes}（$("$hermes" --version 2>/dev/null | head -1 || echo '讀不到版本')）"
    say "Program: ${REPO_DIR} ($(g symbolic-ref --short -q HEAD 2>/dev/null || echo '?') $(g rev-parse --short HEAD 2>/dev/null || echo ''))" \
        "程式：${REPO_DIR}（$(g symbolic-ref --short -q HEAD 2>/dev/null || echo '?') $(g rev-parse --short HEAD 2>/dev/null || echo '')）"

    say ""
    if [ "$paired" = 1 ] && [ -z "${BOTDLE_CHECK:-}" ]; then
        say "1/3 Already paired, skipping the test question to Hermes (add BOTDLE_CHECK=1 to ask it)." \
            "1/3 已經配對過，略過 Hermes 測試問題（要測請加 BOTDLE_CHECK=1）。"
    else
        say "1/3 First one question straight to Hermes, to see that this Mac can reach it (uses the model once)..." \
            "1/3 先直接問 Hermes 一句話，確認這台 Mac 叫得動它（會用到一次模型）..."
        if ! "$py" "$BOT" hermes-test --hermes-bin "$hermes" ${hf[@]+"${hf[@]}"}; then
            die "Hermes gave no proper answer. See the messages above, or try in a terminal first: $hermes chat -Q --query=Hello" \
                "Hermes 沒有正常回覆。把上面的訊息貼給我，或先在終端機跑：$hermes chat -Q --query=你好"
        fi
    fi

    say ""
    if [ "$paired" = 1 ]; then
        say "2/3 Already paired (profile ${PROFILE}), skipping that. To pair again, first run: python3 $BOT forget --profile $PROFILE" \
            "2/3 已經配對過（設定檔 ${PROFILE}），略過配對。要重配請先執行：python3 $BOT forget --profile $PROFILE"
    else
        say "2/3 Pairing: a code appears below. Enter it under “Use a pairing code” on the Botdle web page and approve it." \
            "2/3 配對：下面會出現一組配對碼，到 Botdle 網頁「配對 bot」輸入並核准。"
        "$py" "$BOT" pair --profile "$PROFILE" --name "$BOT_NAME" --hermes ||
            die "not paired." \
                "配對沒有完成。"
    fi

    say ""
    say "3/3 Setting it to start at login and update every day..." \
        "3/3 設定登入時自動啟動、每天自動更新..."
    mkdir -p "$AGENTS_DIR" "$(dirname "$LOG")"
    write_plists "$py" "$hermes" \
        "$(dirname "$hermes"):$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    load_agent "$UPDATE_LABEL" "$UPDATE_PLIST"
    load_agent "$LABEL" "$PLIST"
    launchctl kickstart -k "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
    sleep "${BOTDLE_INSTALL_WAIT:-4}"
    say ""
    tail -n 5 "$LOG" 2>/dev/null || true
    say ""
    say "Done. It comes online by itself when you log in to this Mac, and gets new versions from $BRANCH at every start and at 04:30 every day. Log: $LOG" \
        "完成。登入這台 Mac 就會自動上線，每次啟動和每天 04:30 會從 $BRANCH 拉新版。log 在 $LOG"
}

cmd_uninstall() {
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    launchctl bootout "$DOMAIN/$UPDATE_LABEL" 2>/dev/null || true
    rm -f "$PLIST" "$UPDATE_PLIST"
    say "Stopped, and removed from login and automatic updates. The pairing is still there; to delete the credential on this computer: python3 $BOT forget --profile $PROFILE" \
        "已停止並移除自動啟動與自動更新。配對還在；要刪除本機憑證：python3 $BOT forget --profile $PROFILE"
}

cmd_status() {
    local out l
    for l in "$LABEL" "$UPDATE_LABEL"; do
        if out="$(launchctl print "$DOMAIN/$l" 2>/dev/null)"; then
            out="$(printf '%s\n' "$out" | grep -E '^[[:space:]]*(state|last exit code) =' | tr -s ' ' | tr '\n' ' ')" || true
            say "${l}: $out" \
                "${l}：$out"
        else
            say "${l}: not loaded (not installed yet, or uninstalled)" \
                "${l}：沒有載入（還沒 install，或已 uninstall）"
        fi
    done
    say "Program: $(g symbolic-ref --short -q HEAD 2>/dev/null || echo '?') $(g log -1 --format='%h %ci %s' 2>/dev/null || true)" \
        "程式：$(g symbolic-ref --short -q HEAD 2>/dev/null || echo '?') $(g log -1 --format='%h %ci %s' 2>/dev/null || true)"
    "$(find_python)" "$BOT" status --profile "$PROFILE" || true
    say "--- Newest log lines ---" \
        "--- 最近的 log ---"
    tail -n 10 "$LOG" 2>/dev/null ||
        say "(no log yet)" \
            "（還沒有 log）"
}

cmd_restart() {
    launchctl kickstart -k "$DOMAIN/$LABEL" &&
        say "Restarted." \
            "已重新啟動。"
}
cmd_logs() { touch "$LOG"; tail -n 50 -f "$LOG"; }

case "${1:-install}" in
    install) cmd_install ;;
    uninstall) cmd_uninstall ;;
    status) cmd_status ;;
    restart) cmd_restart ;;
    logs) cmd_logs ;;
    update) cmd_update ;;
    _run) cmd__run ;;
    _start) cmd__start ;;
    *) die "unknown command: $1 (there are install, status, logs, update, restart, uninstall)" \
           "不認得的指令：$1（可用 install、status、logs、update、restart、uninstall）" ;;
esac
