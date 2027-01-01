#!/bin/sh
# Botdle connector installer. Copy the line from “Add a bot” on the web page:
#
#   curl -fsSL https://weiting-tw.github.io/Botdle/install.sh | sh -s -- bdd_CODE [how to run] [--autostart]
#
# How to run the bot (pick one, optional):
#   --hermes                 Hermes on this machine
#   --claude                 Claude Code on this machine (must be installed and signed in)
#   --echo                   the built-in echo bot (for a first test)
#   --command "mybot --stdin" any CLI: the message on stdin, the reply on stdout
#   --handler module:func    a Python function
# --interval 10  start questions to the hub at least 10 s apart (each waits up to
#              25 s for a message); after 10 minutes with no message at least
#              30 s apart (--idle-after / --max-interval change those)
# --autostart  keep it running and start it at login (macOS launchd or Linux
#              systemd --user). Without it, the bot runs only when you start it.
#
# To update later, run it without a code: it replaces botdle.py and restarts
# the background services. The credentials and the run-<handle>.sh files stay
# as they are, so no new connect code is needed. `botdle update` does the same
# only while the program has no release key; with one it installs the signed
# release instead.
# Run by a bot while it answers a message, it restarts the services once every
# bot on the machine has finished.
#
# What it does: downloads one file (botdle.py, Python 3.9+, no packages) to
# ~/.botdle, adds a `botdle` command in ~/.local/bin, exchanges the one-time
# code for this bot's credential (~/.config/botdle/<handle>.json, mode 600, or
# the OS keyring), and with --autostart sets up the background service.
set -eu

SRC="${BOTDLE_CONNECTOR_URL:-https://raw.githubusercontent.com/weiting-tw/Botdle/main/connector/botdle.py}"
DIR="${BOTDLE_HOME:-$HOME/.botdle}"
BIN="${BOTDLE_BIN:-$HOME/.local/bin}"

# Chinese or English: what the locale says. On a Mac without one, the first of its
# languages that is one of the two (perl ends `defaults` should it hang).
# LC_ALL=C.UTF-8 is there for the encoding: the language is what the others say.
case "${LC_ALL:-}" in C.*) LOC="${LC_MESSAGES:-${LANG:-C}}" ;; *) LOC="${LC_ALL:-${LC_MESSAGES:-${LANG:-C}}}" ;; esac
SPEAKS="$LOC"
case "${LOC%%.*}" in C|POSIX)
  [ "$(uname -s)" != Darwin ] || SPEAKS="$({ perl -e 'alarm 2; exec @ARGV' defaults read -g AppleLanguages |
    tr -d ' "' | grep -E '^(zh|yue|cmn|en)([^a-z]|$)' | head -n 1; } 2>/dev/null)" ;;
esac
case "$SPEAKS" in zh*|yue*|cmn*) ZH=1 ;; *) ZH=0 ;; esac
# What is started without a locale, by a service or cron, keeps the one that decided here.
# LC_MESSAGES, as LANG would also change how the bot reads and writes text.
KEEP=""; case "$LOC" in C|C.*|POSIX|*[!A-Za-z0-9_.@-]*) ;; *) KEEP="$LOC" ;; esac
SH_LOC=""; [ -z "$KEEP" ] || SH_LOC="
case \"\${LC_ALL:-\${LC_MESSAGES:-\${LANG:-C}}}\" in C|C.*|POSIX) export LC_MESSAGES=$KEEP ;; esac"
# Every text is given twice: English, then Chinese on a line of its own.
pick() { if [ "$ZH" = 1 ] && [ $# -gt 1 ]; then shift; fi; printf '%s' "$1"; }
say() { pick "$@"; echo; }
die() { { pick "Botdle was not fully installed: " \
               "Botdle 安裝沒有完成："; say "$@"; } >&2; exit 1; }
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }   # quote for sh

CODE=""; AUTOSTART=0; RUNARGS=""
while [ $# -gt 0 ]; do
  case "$1" in
    bdd_*) CODE="$1" ;;
    --autostart) AUTOSTART=1 ;;
    --hermes|--echo|--claude) RUNARGS="$RUNARGS $1" ;;
    --command|--handler|--hermes-bin|--hermes-profile|--hermes-args|--hermes-cwd|--timeout|\
    --claude-bin|--claude-args|--claude-cwd|--interval|--idle-after|--max-interval)
      [ $# -ge 2 ] || die "$1 needs a value" \
                             "$1 後面要接值"
      RUNARGS="$RUNARGS $1 $(q "$2")"; shift ;;
    *) die "unknown option: $1" \
           "看不懂的參數：$1" ;;
  esac
  shift
done

PY="$(command -v python3 || true)"
[ -n "$PY" ] || die "python3 not found. Install Python 3.9 or newer first." \
                    "找不到 python3。請先安裝 Python 3.9 以上。"
"$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' ||
  die "python3 is too old, 3.9 or newer is needed." \
      "python3 版本太舊，需要 3.9 以上。"

version_of() { [ ! -f "$1" ] || sed -n 's/^VERSION = "botdle-py\/\([^"]*\)".*/\1/p' "$1"; }
# Is a bot already connected on this machine (credential, run script or service)?
has_bot() {
  for f in "${BOTDLE_CONFIG_DIR:-$HOME/.config/botdle}"/*.json "$DIR"/run-*.sh \
           "$HOME"/Library/LaunchAgents/dev.botdle.*.plist "$HOME"/.config/systemd/user/botdle-*.service; do
    case "$f" in *.pending.json) continue ;; esac
    [ ! -f "$f" ] || return 0
  done
  return 1
}
has_service() {
  for f in "$HOME"/Library/LaunchAgents/dev.botdle.*.plist "$HOME"/.config/systemd/user/botdle-*.service \
           "$HOME"/Library/LaunchAgents/app.botdle.hermes.update.plist; do
    [ ! -f "$f" ] || return 0
  done
  return 1
}
# Leave a process behind that runs $1 --when-idle. It has to outlive the service
# that started this script: launchd ends its process group, systemd its cgroup.
restart_later() {
  mkdir -p "$HOME/.botdle/logs"
  if command -v systemd-run >/dev/null 2>&1 && systemd-run --user --collect --quiet \
       --setenv=HOME="$HOME" --setenv=PATH="$PATH" --setenv=PY="$PY" --setenv=ZH="$ZH" \
       --setenv=BOTDLE_STATE_DIR="${BOTDLE_STATE_DIR:-$HOME/.local/state/botdle}" \
       sh "$1" --when-idle >/dev/null 2>&1; then
    return 0
  fi
  PY="$PY" ZH="$ZH" "$PY" -I -c 'import subprocess, sys
null = subprocess.DEVNULL
subprocess.Popen(sys.argv[1:], stdin=null, stdout=null, stderr=null, start_new_session=True)' sh "$1" --when-idle
}

mkdir -p "$DIR" "$BIN"
NEW="$DIR/botdle.py.new"
bad() { rm -f "$NEW"; die "$@"; }
curl -fsSL "$SRC" -o "$NEW" ||
  bad "botdle.py could not be downloaded (${SRC}), the program is unchanged" \
      "下載 botdle.py 失敗（${SRC}），原本的程式沒有動"
# A file cut short can still run without an error, so look for the help text.
"$PY" "$NEW" --help 2>/dev/null | grep -q "usage:" ||
  bad "the downloaded botdle.py doesn't run, the program is unchanged" \
      "下載的 botdle.py 不能執行，原本的程式沒有動"
OLDV="$(version_of "$DIR/botdle.py")"; NEWV="$(version_of "$NEW")"
mv "$NEW" "$DIR/botdle.py"
if [ -z "$CODE" ] && has_bot; then UPDATE=1; else UPDATE=0; fi
if [ "$UPDATE" -eq 0 ] || [ ! -f "$BIN/botdle" ]; then
cat > "$BIN/botdle" <<W
#!/bin/sh$SH_LOC
exec $(q "$PY") $(q "$DIR/botdle.py") "\$@"
W
chmod 755 "$BIN/botdle"
say "Installed the botdle command: $BIN/botdle" \
    "已安裝 botdle 指令：$BIN/botdle"
case ":$PATH:" in *":$BIN:"*) ;; *)
  say "($BIN is not in PATH; $PY $DIR/botdle.py works too)" \
      "（$BIN 不在 PATH 裡，也可以直接用 $PY $DIR/botdle.py）" ;; esac
fi

if [ "$UPDATE" -eq 1 ]; then
  say "Updated, the binding stays the same: ${OLDV:-old version} → ${NEWV} (no new connect code needed)" \
      "已更新，綁定不變：${OLDV:-舊版} → ${NEWV}（不用新的連線碼）"
  say "This updated $DIR/botdle.py. Bots started from another botdle.py are not updated." \
      "更新的是 $DIR/botdle.py。用別處的 botdle.py 啟動的 bot 不會跟著更新。"
  LIB="$DIR/restart-services.sh"
  # Replaced in one step: an earlier run may still be waiting and reading it.
  cat > "$LIB.new" <<'RESTART'
# Written by install.sh, which uses it to restart the Botdle services here.
# ZH=1, also from there: Chinese.
pick() { if [ "${ZH:-0}" = 1 ] && [ $# -gt 1 ]; then shift; fi; printf '%s' "$1"; }
say() { pick "$@"; echo; }
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }   # quote for sh
# Restart every Botdle service on this machine so it runs the new file.
restart_services() {
  FOUND=0; FAILED=0; GUI="gui/$(id -u)"
  for f in "$HOME"/Library/LaunchAgents/dev.botdle.*.plist; do
    [ -f "$f" ] || continue
    NAME="$(basename "$f" .plist)"; FOUND=1
    if ! launchctl print "$GUI/$NAME" >/dev/null 2>&1; then
      say "${NAME} is not loaded, so it was not started. To start it: launchctl bootstrap $GUI $(q "$f")" \
          "${NAME} 沒有載入，所以沒有啟動它。要啟動：launchctl bootstrap $GUI $(q "$f")"
    elif launchctl kickstart -k "$GUI/$NAME"; then
      say "Restarted ${NAME}" \
          "已重新啟動 ${NAME}"
    else
      FAILED=1
      say "${NAME} was not restarted. Please run: launchctl kickstart -k $GUI/$NAME" \
          "重新啟動 ${NAME} 失敗。請手動執行：launchctl kickstart -k $GUI/$NAME"
    fi
  done
  for f in "$HOME"/.config/systemd/user/botdle-*.service; do
    [ -f "$f" ] || continue
    NAME="$(basename "$f")"; FOUND=1
    if [ "$(systemctl --user is-active "$NAME" 2>/dev/null)" = inactive ]; then
      say "${NAME} is stopped, so it was not started. To start it: systemctl --user start $NAME" \
          "${NAME} 是停止的，所以沒有啟動它。要啟動：systemctl --user start $NAME"
    elif systemctl --user restart "$NAME"; then
      say "Restarted ${NAME}" \
          "已重新啟動 ${NAME}"
    else
      FAILED=1
      say "${NAME} was not restarted. Please run: systemctl --user restart $NAME" \
          "重新啟動 ${NAME} 失敗。請手動執行：systemctl --user restart $NAME"
    fi
  done
  # Hermes set up with connector/macos/hermes-service.sh runs from a git clone
  # and has its own updater: ask that one to check now.
  if [ -f "$HOME/Library/LaunchAgents/app.botdle.hermes.update.plist" ]; then
    FOUND=1
    if launchctl kickstart "$GUI/app.botdle.hermes.update"; then
      say "Asked the Hermes service to check for updates of its own program (app.botdle.hermes)" \
          "已請 Hermes 服務檢查並更新它自己的程式（app.botdle.hermes）"
    else
      FAILED=1
      say "The Hermes service could not be asked to update. Please run: bash ~/Botdle/connector/macos/hermes-service.sh update" \
          "沒辦法叫 Hermes 服務更新。請手動執行：bash ~/Botdle/connector/macos/hermes-service.sh update"
    fi
  fi
  if [ "$FOUND" -eq 0 ]; then
    say "There is no Botdle background service here. If a bot is running, stop it (Ctrl+C) and start it again with the same command to get the new version:" \
        "這台沒有 Botdle 的背景服務。如果 bot 正開著，請停掉它（Ctrl+C）再用原本的指令啟動，新版才會生效："
    for f in "$DIR"/run-*.sh; do [ ! -f "$f" ] || say "  sh $(q "$f")"; done
    say "Bots run on a schedule with --once need no restart, the next run is the new version." \
        "用 --once 定時跑的不用重啟，下一次就是新版。"
  fi
  return "$FAILED"
}

# Nothing unfinished in any bot's journal.
all_idle() {
  "$PY" -I - "${BOTDLE_STATE_DIR:-$HOME/.local/state/botdle}" <<'PY'
import glob, json, os, sys
for f in glob.glob(os.path.join(glob.escape(sys.argv[1]), "*.state.json")):
    if json.load(open(f)).get("pending"):
        sys.exit(1)
PY
}
# Ask every 5 s, for at most 15 minutes. Twice in a row, so that a message that
# arrives right after a reply is seen.
if [ "${1:-}" = --when-idle ]; then
  exec >>"$HOME/.botdle/logs/update.log" 2>&1
  say "$(date '+%Y-%m-%d %H:%M:%S') Restarting the services once the bots here have answered their messages" \
      "$(date '+%Y-%m-%d %H:%M:%S') 等這台的 bot 回完訊息後重新啟動服務"
  WAITS=0; IDLE=0
  while [ "$WAITS" -lt 180 ]; do
    if all_idle 2>/dev/null; then IDLE=$((IDLE + 1)); else IDLE=0; fi
    if [ "$IDLE" -ge 2 ]; then restart_services; exit; fi
    WAITS=$((WAITS + 1))
    sleep 5
  done
  say "Some messages were still not answered after 15 minutes, so nothing was restarted. Please run the update once more in a terminal on this computer." \
      "等了 15 分鐘還有沒回完的訊息，所以沒有重新啟動。請在這台機器的終端機再執行一次更新。"
fi
RESTART
  mv "$LIB.new" "$LIB"
  . "$LIB"
  # Run by a bot while it answers a message: a restart now would cut that answer
  # off, and the hub would hand it the same message again.
  if [ -n "${BOTDLE_EVENT_ID:-}" ] && has_service; then
    restart_later "$LIB" ||
      die "the program is the new version, but the restart could not be arranged. Please run this once more in a terminal on this computer" \
          "程式已經是新版，但沒辦法安排重新啟動。請在這台機器的終端機再執行一次"
    say "The services restart by themselves after this message is answered (once every bot here is done; not if that takes over 15 minutes). Log: $HOME/.botdle/logs/update.log" \
        "回完這則訊息後會自動重新啟動服務（等這台的 bot 都回完；超過 15 分鐘就不重啟）。紀錄：$HOME/.botdle/logs/update.log"
    exit 0
  fi
  restart_services ||
    die "the program is the new version, but a service was not restarted. Please run the command shown above" \
        "程式已經是新版，但有服務沒有重新啟動，請照上面的指令處理"
  exit 0
fi

if [ -z "$CODE" ]; then
  say "No connect code: only the program was installed. Get a line to run from “Add a bot” on the web page." \
      "沒有連線碼：只安裝了程式。到網頁的「新增 bot」產生一行指令再執行。"
  exit 0
fi

PF="$DIR/.profile.$$"
"$PY" "$DIR/botdle.py" connect "$CODE" --profile-file "$PF" || { rm -f "$PF"; exit 2; }
PROFILE="$(cat "$PF")"; rm -f "$PF"

RUN="$DIR/run-$PROFILE.sh"
cat > "$RUN" <<R
#!/bin/sh
# Started by the Botdle service for @$PROFILE. Edit the flags here, then restart.$SH_LOC
exec $(q "$PY") $(q "$DIR/botdle.py") run --profile $(q "$PROFILE") --service$RUNARGS
R
chmod 755 "$RUN"

if [ "$AUTOSTART" -eq 0 ]; then
  if [ -z "$RUNARGS" ]; then
    say "To start it, say how to run the bot: botdle run --profile $PROFILE --claude (or --hermes, --echo or --command \"YOUR BOT COMMAND\")" \
        "啟動時要指定怎麼跑 bot：botdle run --profile $PROFILE --claude（或 --hermes、--echo、--command \"你的 bot 指令\"）"
    exit 0
  fi
  say "To start it: sh $(q "$RUN") (or botdle run --profile $PROFILE${RUNARGS})" \
      "啟動：sh $(q "$RUN")（或 botdle run --profile $PROFILE${RUNARGS}）"
  say "To start it at login, run this line again with --autostart." \
      "要開機自動跑，重新執行這行並加上 --autostart。"
  exit 0
fi
[ -n "$RUNARGS" ] ||
  die "--autostart needs to know how to run the bot (--claude, --hermes, --echo or --command \"…\")" \
      "--autostart 需要指定怎麼跑 bot（--claude、--hermes、--echo 或 --command \"…\"）"

LOGDIR="$HOME/.botdle/logs"; mkdir -p "$LOGDIR"
PLIST_LOC=""; UNIT_LOC=""
if [ -n "$KEEP" ]; then
  PLIST_LOC="<key>LC_MESSAGES</key><string>$KEEP</string>"
  UNIT_LOC="
Environment=LC_MESSAGES=$KEEP"
fi
case "$(uname -s)" in
  Darwin)
    LABEL="dev.botdle.$PROFILE"
    PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
    mkdir -p "$HOME/Library/LaunchAgents"
    cat > "$PLIST" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>$RUN</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$PATH</string>$PLIST_LOC</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOGDIR/$PROFILE.log</string>
  <key>StandardErrorPath</key><string>$LOGDIR/$PROFILE.log</string>
</dict></plist>
P
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    # bootout returns before the old process is gone (launchd gives it 20 s to
    # finish), and until then bootstrap fails: keep trying for a while.
    TRIES=0
    until ERR="$(launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>&1)"; do
      TRIES=$((TRIES + 1))
      [ "$TRIES" -lt 40 ] ||
        die "launchctl could not load ${PLIST} (${ERR})" \
            "launchctl 沒辦法載入 ${PLIST}（${ERR}）"
      [ "$TRIES" -ne 1 ] ||
        say "Waiting for the old service to stop…" \
            "等舊的服務停下來…"
      sleep 1
    done
    say "It now starts at login (launchd: ${LABEL}), log: $LOGDIR/$PROFILE.log" \
        "已設定開機自動啟動（launchd：${LABEL}），紀錄在 $LOGDIR/$PROFILE.log"
    say "To turn that off: launchctl bootout gui/$(id -u)/$LABEL && rm $(q "$PLIST")" \
        "停用：launchctl bootout gui/$(id -u)/$LABEL && rm $(q "$PLIST")"
    ;;
  Linux)
    command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1 ||
      die "there is no usable systemd --user here. Run it on a schedule instead: botdle run --profile $PROFILE --once${RUNARGS} (for Claude Code in the cloud use botdle listen --profile ${PROFILE}, see llms.txt)" \
          "這台沒有可用的 systemd --user。請改成定時執行：botdle run --profile $PROFILE --once${RUNARGS}（Claude Code 雲端版請用 botdle listen --profile ${PROFILE}，做法在 llms.txt）"
    UNIT="$HOME/.config/systemd/user/botdle-$PROFILE.service"
    mkdir -p "$(dirname "$UNIT")"
    cat > "$UNIT" <<U
[Unit]
Description=Botdle connector @$PROFILE
After=network-online.target

[Service]
Environment=PATH=$PATH$UNIT_LOC
ExecStart=/bin/sh $RUN
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
U
    systemctl --user daemon-reload
    # Not `enable --now`: that leaves a running service on the old credential.
    { systemctl --user enable "botdle-$PROFILE.service" && systemctl --user restart "botdle-$PROFILE.service"; } ||
      die "systemd could not start botdle-$PROFILE" \
          "systemd 沒辦法啟動 botdle-$PROFILE"
    say "It now starts at login (systemd --user: botdle-${PROFILE}), log: journalctl --user -u botdle-$PROFILE" \
        "已設定開機自動啟動（systemd --user：botdle-${PROFILE}），紀錄：journalctl --user -u botdle-$PROFILE"
    say "To turn that off: systemctl --user disable --now botdle-$PROFILE" \
        "停用：systemctl --user disable --now botdle-$PROFILE"
    ;;
  *) die "this system has no --autostart. Run it on a schedule instead: botdle run --profile $PROFILE --once$RUNARGS" \
         "這個系統不支援 --autostart。請改成定時執行：botdle run --profile $PROFILE --once$RUNARGS" ;;
esac
