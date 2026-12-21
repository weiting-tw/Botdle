#!/bin/sh
# Botdle connector installer. Copy the line from the web page's 「新增 bot」:
#
#   curl -fsSL https://weiting-tw.github.io/Botdle/install.sh | sh -s -- bdd_CODE [how to run] [--autostart]
#
# How to run the bot (pick one, optional):
#   --hermes                 Hermes on this machine
#   --claude                 Claude Code on this machine (must be installed and signed in)
#   --echo                   the built-in echo bot (for a first test)
#   --command "mybot --stdin" any CLI: the message on stdin, the reply on stdout
#   --handler module:func    a Python function
# --interval 10  ask every 10 s instead of long-polling; after 10 minutes with
#              no message it asks less often, up to every 2 minutes
#              (--idle-after / --max-interval change those)
# --autostart  keep it running and start it at login (macOS launchd or Linux
#              systemd --user). Without it, the bot runs only when you start it.
#
# What it does: downloads one file (botdle.py, Python 3.9+, no packages) to
# ~/.botdle, adds a `botdle` command in ~/.local/bin, exchanges the one-time
# code for this bot's credential (~/.config/botdle/<handle>.json, mode 600, or
# the OS keyring), and with --autostart sets up the background service.
set -eu

SRC="${BOTDLE_CONNECTOR_URL:-https://raw.githubusercontent.com/weiting-tw/Botdle/main/connector/botdle.py}"
DIR="${BOTDLE_HOME:-$HOME/.botdle}"
BIN="${BOTDLE_BIN:-$HOME/.local/bin}"

say() { printf '%s\n' "$*"; }
die() { printf 'Botdle 安裝沒有完成：%s\n' "$*" >&2; exit 1; }
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }   # quote for sh

CODE=""; AUTOSTART=0; RUNARGS=""
while [ $# -gt 0 ]; do
  case "$1" in
    bdd_*) CODE="$1" ;;
    --autostart) AUTOSTART=1 ;;
    --hermes|--echo|--claude) RUNARGS="$RUNARGS $1" ;;
    --command|--handler|--hermes-bin|--hermes-profile|--hermes-args|--hermes-cwd|--timeout|\
    --claude-bin|--claude-args|--claude-cwd|--interval|--idle-after|--max-interval)
      [ $# -ge 2 ] || die "$1 後面要接值"
      RUNARGS="$RUNARGS $1 $(q "$2")"; shift ;;
    *) die "看不懂的參數：$1" ;;
  esac
  shift
done

PY="$(command -v python3 || true)"
[ -n "$PY" ] || die "找不到 python3。請先安裝 Python 3.9 以上。"
"$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' || die "python3 版本太舊，需要 3.9 以上。"

mkdir -p "$DIR" "$BIN"
curl -fsSL "$SRC" -o "$DIR/botdle.py.new" || die "下載 botdle.py 失敗（${SRC}）"
"$PY" "$DIR/botdle.py.new" --help >/dev/null 2>&1 || die "下載的 botdle.py 不能執行"
mv "$DIR/botdle.py.new" "$DIR/botdle.py"
cat > "$BIN/botdle" <<W
#!/bin/sh
exec $(q "$PY") $(q "$DIR/botdle.py") "\$@"
W
chmod 755 "$BIN/botdle"
say "已安裝 botdle 指令：$BIN/botdle"
case ":$PATH:" in *":$BIN:"*) ;; *) say "（$BIN 不在 PATH 裡，也可以直接用 $PY $DIR/botdle.py）" ;; esac

[ -n "$CODE" ] || { say "沒有連線碼：只安裝了程式。到網頁的「新增 bot」產生一行指令再執行。"; exit 0; }

PF="$DIR/.profile.$$"
"$PY" "$DIR/botdle.py" connect "$CODE" --profile-file "$PF" || { rm -f "$PF"; exit 2; }
PROFILE="$(cat "$PF")"; rm -f "$PF"

RUN="$DIR/run-$PROFILE.sh"
cat > "$RUN" <<R
#!/bin/sh
# Started by the Botdle service for @$PROFILE. Edit the flags here, then restart.
exec $(q "$PY") $(q "$DIR/botdle.py") run --profile $(q "$PROFILE") --service$RUNARGS
R
chmod 755 "$RUN"

if [ "$AUTOSTART" -eq 0 ]; then
  say "啟動：sh $(q "$RUN")（或 botdle run --profile $PROFILE${RUNARGS}）"
  say "要開機自動跑，重新執行這行並加上 --autostart。"
  exit 0
fi
[ -n "$RUNARGS" ] || die "--autostart 需要指定怎麼跑 bot（--claude、--hermes、--echo 或 --command \"…\"）"

LOGDIR="$HOME/.botdle/logs"; mkdir -p "$LOGDIR"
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
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$PATH</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOGDIR/$PROFILE.log</string>
  <key>StandardErrorPath</key><string>$LOGDIR/$PROFILE.log</string>
</dict></plist>
P
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST" || die "launchctl 沒辦法載入 $PLIST"
    say "已設定開機自動啟動（launchd：${LABEL}），紀錄在 $LOGDIR/$PROFILE.log"
    say "停用：launchctl bootout gui/$(id -u)/$LABEL && rm $(q "$PLIST")"
    ;;
  Linux)
    command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1 \
      || die "這台沒有可用的 systemd --user。請改成定時執行：botdle run --profile $PROFILE --once$RUNARGS"
    UNIT="$HOME/.config/systemd/user/botdle-$PROFILE.service"
    mkdir -p "$(dirname "$UNIT")"
    cat > "$UNIT" <<U
[Unit]
Description=Botdle connector @$PROFILE
After=network-online.target

[Service]
Environment=PATH=$PATH
ExecStart=/bin/sh $RUN
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
U
    systemctl --user daemon-reload
    systemctl --user enable --now "botdle-$PROFILE.service" || die "systemd 沒辦法啟動 botdle-$PROFILE"
    say "已設定開機自動啟動（systemd --user：botdle-${PROFILE}），紀錄：journalctl --user -u botdle-$PROFILE"
    say "停用：systemctl --user disable --now botdle-$PROFILE"
    ;;
  *) die "這個系統不支援 --autostart。請改成定時執行：botdle run --profile $PROFILE --once$RUNARGS" ;;
esac
