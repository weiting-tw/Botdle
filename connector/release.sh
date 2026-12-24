#!/bin/sh
# Publish connector/botdle.py to the bots that update themselves: sign the copy
# on origin/main and push it as the one file on the connector-release branch.
# Merging into main publishes nothing; this does.
#
#   sh connector/release.sh
#
# The signature must also pass the keys of the release that is out now, which
# the running bots check with. --manual-reinstall skips that one check, for a
# key that is lost or leaked: every machine then has to be installed by hand.
#
# Signing key: BOTDLE_SIGN_KEY, else `git config botdle.signkey`. A private key
# file, or a .pub file whose private key is in an ssh-agent (Secretive); name
# that agent's socket in BOTDLE_SIGN_AGENT or `git config botdle.signagent`.
# Signing ssh-keygen: BOTDLE_SIGN_KEYGEN, else `git config botdle.signkeygen`,
# else ssh-keygen. A security key needs one built with FIDO support, which the
# macOS one isn't. Signatures are checked with the ssh-keygen the bots use.
# Remote: BOTDLE_RELEASE_REMOTE (origin). See docs/auto-update.md.
#
# Before signing it lists what changed since the last release from this clone
# (`git config botdle.lastrelease`); without that, it asks for the version number.
set -eu

REMOTE="${BOTDLE_RELEASE_REMOTE:-origin}"
BRANCH="connector-release"
FILE="botdle.py.signed"

say() { printf '%s\n' "$*"; }
die() { printf '沒有發佈：%s\n' "$*" >&2; exit 1; }

REINSTALL=0
case "$#:${1:-}" in
  0:) ;;
  1:--manual-reinstall) REINSTALL=1 ;;
  *) die "看不懂的參數：$*" ;;
esac

cd "$(dirname "$0")/.."
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
trap 'exit 1' HUP INT TERM

# helper ACTION FILE...: reads botdle.py without running it.
helper() {
  python3 -I - "$@" <<'PY'
import ast, re, sys, unicodedata

END = b"-----END SSH SIGNATURE-----\n"


def constants(path):
    found = {}
    with open(path, "rb") as f:
        tree = ast.parse(f.read())
    for node in tree.body:
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
            name = node.targets[0].id
            if name == "RELEASE_KEYS":
                found[name] = ast.literal_eval(node.value)
    return found


def version(path):
    # The same reading as _version_in() in botdle.py: the bots refuse anything else.
    with open(path, "rb") as f:
        found = re.findall(rb'^VERSION = "botdle-py/([0-9.]+)"$', f.read(), re.M)
    if len(found) != 1 or not re.fullmatch(rb"[0-9]{1,6}(\.[0-9]{1,6}){2}", found[0]):
        sys.exit('VERSION 格式不對：botdle.py 要剛好有一行 VERSION = "botdle-py/N.N.N"'
                 '（每段 1 到 6 位數，後面不能有註解）')
    number = found[0].decode()
    return f"botdle-py/{number}", tuple(int(x) for x in number.split("."))


action, args = sys.argv[1], sys.argv[2:]
if action == "version":
    print(version(args[0])[0])
elif action == "newer":
    sys.exit(0 if version(args[0])[1] > version(args[1])[1] else 1)
elif action == "allowed":
    keys = constants(args[0]).get("RELEASE_KEYS") or ()
    if not keys:
        sys.exit(1)
    for key in keys:
        print(f'botdle-release namespaces="botdle-connector" {key}')
elif action == "printable":     # drops what a terminal would obey, or what turns, hides or breaks the text
    with open(args[0], encoding="utf-8", errors="replace") as f:
        text = "".join(c for c in f.read() if c == "\n" or unicodedata.category(c) not in ("Cc", "Cf", "Zl", "Zp"))
    sys.stdout.buffer.write(text.encode())
elif action == "split":     # SIGNED SIGNATURE BODY
    with open(args[0], "rb") as f:
        data = f.read()
    cut = data.index(END) + len(END)
    for path, part in ((args[1], data[:cut]), (args[2], data[cut:])):
        with open(path, "wb") as f:
            f.write(part)
PY
}

# The system one first, whatever signs, as the bots do (SSH_KEYGEN in botdle.py).
# They also pass over one that doesn't know -Y; this doesn't check for that.
CHECKER=/usr/bin/ssh-keygen
[ -x "$CHECKER" ] || CHECKER=ssh-keygen

verify() {  # SIGNATURE BODY [ALLOWED]
  "$CHECKER" -Y verify -f "${3:-$TMP/allowed}" -I botdle-release -n botdle-connector -s "$1" < "$2" >/dev/null
}

git fetch -q "$REMOTE" main || die "git fetch 失敗"
MAIN="$(git rev-parse FETCH_HEAD)"
git cat-file blob "$MAIN:connector/botdle.py" > "$TMP/botdle.py" || die "讀不到 main 上的 connector/botdle.py"
cmp -s "$TMP/botdle.py" connector/botdle.py \
  || die "這裡的 connector/botdle.py 和 $REMOTE 的 main 不一樣。先切到最新的 main（git switch main && git pull）"
helper allowed "$TMP/botdle.py" > "$TMP/allowed" \
  || die "main 上的 botdle.py 沒有公鑰（RELEASE_KEYS 是空的），先照 docs/auto-update.md 設定"
VER="$(helper version "$TMP/botdle.py")" || die "版本號讀不出來"

OLD=""
HEADS="$(git ls-remote "$REMOTE" "refs/heads/$BRANCH")" || die "連不上 $REMOTE"
if [ -n "$HEADS" ]; then
  git fetch -q "$REMOTE" "$BRANCH" || die "抓不到 $BRANCH 分支"
  OLD="$(git rev-parse FETCH_HEAD)"
  git cat-file blob "$OLD:$FILE" > "$TMP/old.signed" || die "$BRANCH 分支上沒有 $FILE"
  helper split "$TMP/old.signed" "$TMP/old.sig" "$TMP/old.py" || die "看不懂目前發佈的檔"
  helper newer "$TMP/botdle.py" "$TMP/old.py" \
    || die "$VER 沒有比已發佈的 $(helper version "$TMP/old.py") 新，先把 VERSION 調高"
fi

say "版本：$VER"
say "commit：$MAIN"
# The list starts from what was last released from this clone, as recorded here:
# nothing the remote says decides what gets shown before signing.
SINCE="$(git config --local botdle.lastrelease || true)"
if [ -n "$SINCE" ] && git merge-base --is-ancestor "$SINCE" "$MAIN" 2>/dev/null; then
  say "上次發佈之後改到 connector/botdle.py 的 commit："
  { git log --no-decorate --format='  %h %s' "$SINCE..$MAIN" -- connector/botdle.py \
      && git diff --no-color --stat "$SINCE" "$MAIN" -- connector/botdle.py; } > "$TMP/changes" \
    || die "列不出改動清單"
  helper printable "$TMP/changes"
else
  say "沒有改動清單：這份 clone 沒有記錄上次發佈的 commit，或它不在 main 的歷史裡。"
  say "確定要發佈目前的 main，請輸入版本號（例如 ${VER#botdle-py/}）："
  read -r ANSWER || die "讀不到輸入"
  [ "$ANSWER" = "${VER#botdle-py/}" ] || die "版本號不符"
fi

KEY="${BOTDLE_SIGN_KEY:-$(git config --path botdle.signkey || true)}"
[ -n "$KEY" ] || die "沒有簽章金鑰：git config botdle.signkey <金鑰檔>"
AGENT="${BOTDLE_SIGN_AGENT:-$(git config --path botdle.signagent || true)}"
SIGNER="${BOTDLE_SIGN_KEYGEN:-$(git config --path botdle.signkeygen || true)}"
if [ -n "$SIGNER" ]; then
  [ -f "$SIGNER" ] && [ -x "$SIGNER" ] || die "簽章用的 ssh-keygen 不能執行：${SIGNER}（檢查 BOTDLE_SIGN_KEYGEN 或 git config botdle.signkeygen）"
fi
say "簽章中（需要的話請輸入金鑰檔密碼；安全金鑰閃燈時按一下，或按 Touch ID）…"
env ${AGENT:+"SSH_AUTH_SOCK=$AGENT"} "${SIGNER:-ssh-keygen}" -Y sign -n botdle-connector -f "$KEY" "$TMP/botdle.py" || die "簽章沒有完成"
# The signing tool could write to the file: publish only what main has.
git cat-file blob "$MAIN:connector/botdle.py" | cmp -s - "$TMP/botdle.py" || die "簽章工具改過要發佈的檔"
helper allowed "$TMP/botdle.py" > "$TMP/allowed" || die "讀不到 RELEASE_KEYS"
verify "$TMP/botdle.py.sig" "$TMP/botdle.py" \
  || die "驗章沒有通過：這把金鑰不在 main 上 botdle.py 的 RELEASE_KEYS 裡"
if [ -n "$OLD" ] && [ "$REINSTALL" -eq 0 ]; then
  helper allowed "$TMP/old.py" > "$TMP/old.allowed" \
    && verify "$TMP/botdle.py.sig" "$TMP/botdle.py" "$TMP/old.allowed" \
    || die "現有的 bot 會拒收這個簽章：它們用已發佈那版的 RELEASE_KEYS 驗章。請改用舊金鑰簽。舊金鑰遺失或外洩、要在每台手動重新安裝時，才加 --manual-reinstall"
fi
cat "$TMP/botdle.py.sig" "$TMP/botdle.py" > "$TMP/$FILE"

BLOB="$(git hash-object -w --no-filters "$TMP/$FILE")"
TREE="$(printf '100644 blob %s\t%s\n' "$BLOB" "$FILE" | git mktree)"
COMMIT="$(git commit-tree "$TREE" ${OLD:+-p "$OLD"} -m "Release $VER" -m "Source: $MAIN")"
git push -q "$REMOTE" "$COMMIT:refs/heads/$BRANCH" || die "推送失敗"

# What the bots will get.
git fetch -q "$REMOTE" "$BRANCH" || die "推上去了，但讀回失敗，請再檢查 $BRANCH 分支"
git cat-file blob "FETCH_HEAD:$FILE" > "$TMP/back.signed" \
  && cmp -s "$TMP/back.signed" "$TMP/$FILE" \
  && helper split "$TMP/back.signed" "$TMP/back.sig" "$TMP/back.py" \
  && verify "$TMP/back.sig" "$TMP/back.py" \
  || die "推上去了，但讀回的內容不對，請檢查 $BRANCH 分支"
git config --local botdle.lastrelease "$MAIN" || say "沒辦法記下這次發佈的 commit，下次要再輸入版本號。"
if [ "$REINSTALL" -eq 1 ]; then
  say "已發佈 ${VER}。沒有檢查舊金鑰：現有的 bot 可能拒收，請在每台手動重新安裝。"
else
  say "已發佈 ${VER}。開著自動更新的 bot 之後會自己換版。"
fi
