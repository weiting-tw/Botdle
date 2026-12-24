"""Offline tests for connector/release.sh, against a local bare repo.

    python3 connector/tests/test_release.py

Every key is made in a temp folder for the run. HOME and the git config point
there too, so no real key, agent or remote is touched. A security key is stood
in for by sk_sign.py, behind a fake signing ssh-keygen.
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
import sk_sign  # noqa: E402  (next to this file)

ROOT = Path(__file__).resolve().parent.parent.parent
RELEASE = ROOT / "connector" / "release.sh"
# The one the bots check with (SSH_KEYGEN in botdle.py).
SYSTEM_KEYGEN = "/usr/bin/ssh-keygen" if os.access("/usr/bin/ssh-keygen", os.X_OK) else "ssh-keygen"
results = []


def check(name, ok, info=""):
    results.append((name, ok))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else "  " + str(info)[-600:]))


def main():
    tmp = Path(tempfile.mkdtemp())
    bare, work, stub, keys, marker = tmp / "hub.git", tmp / "work", tmp / "stub", tmp / "keys", tmp / "executed"
    for d in (stub, keys, work / "connector"):
        d.mkdir(parents=True)
    env = {k: v for k, v in os.environ.items() if not k.startswith(("BOTDLE_", "GIT_", "SSH_"))}
    env.update(HOME=str(tmp), GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1",
               GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.com",
               GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.com")

    def run(*cmd, cwd=work, answer="", **extra):
        return subprocess.run(cmd, cwd=cwd, env=dict(env, **extra), capture_output=True, text=True, errors="replace",
                              input=answer, timeout=60)

    def git(*args, cwd=work):
        r = run("git", *args, cwd=cwd)
        if r.returncode != 0:
            raise RuntimeError(f"git {args}: {r.stderr}")
        return r.stdout.strip()

    for name in ("main", "other"):
        run("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", name, "-f", str(keys / name))
    key, other = keys / "main", keys / "other"
    public = " ".join((keys / "main.pub").read_text().split()[:2])

    def source(version, release_keys=(public,), note=""):
        # Running this file would leave a mark: release.sh may only parse it.
        return (f'"""{note}"""\nopen({str(marker)!r}, "w").close()\n'
                f'VERSION = "botdle-py/{version}"\nRELEASE_KEYS = {release_keys!r}\n')

    def publish_main(body, message):
        (work / "connector" / "botdle.py").write_text(body)
        git("commit", "-qam", message)
        git("push", "-q", "origin", "main")

    def refs():
        return git("for-each-ref", cwd=bare)

    def released():
        return subprocess.run(["git", "cat-file", "blob", "connector-release:botdle.py.signed"], cwd=bare,
                              env=env, capture_output=True, check=True).stdout

    def verified(blob, body, signer=public):
        end = b"-----END SSH SIGNATURE-----\n"
        sig, content = blob[:blob.index(end) + len(end)], blob[blob.index(end) + len(end):]
        (tmp / "sig").write_bytes(sig)
        (tmp / "allowed").write_text(f'botdle-release namespaces="botdle-connector" {signer}\n')
        r = subprocess.run([SYSTEM_KEYGEN, "-Y", "verify", "-f", str(tmp / "allowed"), "-I", "botdle-release",
                            "-n", "botdle-connector", "-s", str(tmp / "sig")], input=content, capture_output=True)
        return r.returncode == 0 and content == body.encode()

    def release(*args, sign_key=key, answer="", **extra):
        if sign_key:
            extra["BOTDLE_SIGN_KEY"] = str(sign_key)
        r = run("sh", str(work / "connector" / "release.sh"), *args, answer=answer, **extra)
        return r, r.stdout + r.stderr

    def refused(name, words, *args, **kw):
        before = refs()
        r, out = release(*args, **kw)
        check(f"{name}: stops, says why and leaves the remote as it was",
              r.returncode != 0 and words in out and refs() == before, out)

    git("init", "-q", "--bare", "-b", "main", str(bare), cwd=tmp)
    git("init", "-q", "-b", "main")
    git("remote", "add", "origin", str(bare))
    shutil.copy(RELEASE, work / "connector" / "release.sh")
    (work / "connector" / "botdle.py").write_text(source("0.9.0"))
    git("add", "connector")
    git("commit", "-qm", "Add the connector")
    git("push", "-q", "origin", "main")

    def baseline():
        return run("git", "config", "--local", "botdle.lastrelease").stdout.strip()

    refused("no signing key set", "botdle.signkey", sign_key=None, answer="0.9.0\n")
    refused("a key that RELEASE_KEYS doesn't list", "驗章沒有通過", sign_key=other, answer="0.9.0\n")
    refused("no list of changes and nothing typed", "讀不到輸入")
    refused("no list of changes and another number typed", "版本號不符", answer="0.9.1\n")

    head = git("rev-parse", "HEAD")
    r, out = release(answer="0.9.0\n")
    check("the first release says there is no list of changes", "沒有改動清單" in out, out)
    check("it records the released commit in git config", baseline() == head, baseline())
    check("the first release publishes the signed file on connector-release",
          r.returncode == 0 and verified(released(), source("0.9.0")) and "botdle-py/0.9.0" in out and head in out, out)
    check("the release branch holds that one file",
          git("ls-tree", "--name-only", "connector-release", cwd=bare) == "botdle.py.signed")
    check("it leaves the working folder and the branch alone",
          git("status", "--porcelain") == "" and git("rev-parse", "HEAD") == head
          and git("rev-parse", "--abbrev-ref", "HEAD") == "main", git("status"))
    check("botdle.py is parsed, never run", not marker.exists())

    publish_main(source("0.9.0", note="changed"), "Change without a new version")
    refused("the same version again", "沒有比已發佈的")
    publish_main(source("0.8.9"), "Go back a version")
    refused("an older version", "沒有比已發佈的")

    publish_main(source("0.10.0"), "Say hello to the channel")
    first = git("rev-parse", "connector-release", cwd=bare)
    (work / "connector" / "botdle.py").write_text(source("0.11.0"))
    refused("botdle.py edited but not committed", "不一樣")
    git("commit", "-qam", "Only here")
    refused("a commit that is not on origin/main", "不一樣")
    git("reset", "-q", "--hard", "origin/main")

    (stub / "ssh-keygen").write_text(f'#!/bin/sh\ncase "$*" in *"-Y sign"*) exit 255 ;; esac\n'
                                     f'exec {shutil.which("ssh-keygen")} "$@"\n')
    (stub / "ssh-keygen").chmod(0o755)
    refused("signing cancelled", "簽章沒有完成", PATH=f"{stub}:{env['PATH']}")

    hook = bare / "hooks" / "pre-receive"
    hook.write_text("#!/bin/sh\nexit 1\n")
    hook.chmod(0o755)
    refused("a push the remote rejects", "推送失敗")
    check("a release that failed leaves the recorded commit as it was", baseline() == head, baseline())
    hook.unlink()

    r, out = release()
    check("the next release goes on top of the last one (0.10.0 is newer than 0.9.0)",
          r.returncode == 0 and verified(released(), source("0.10.0"))
          and git("rev-parse", "connector-release^", cwd=bare) == first, out)
    check("it lists what changed in botdle.py since the last release",
          "Say hello to the channel" in out and "Change without a new version" in out
          and "Add the connector" not in out and "1 file changed" in out, out)

    # What the list starts from is kept here, not taken from the release branch.
    run("git", "config", "--unset", "botdle.lastrelease")
    publish_main(source("0.10.1"), "On a new computer")
    refused("on a computer that recorded nothing", "沒有改動清單")
    git("config", "botdle.lastrelease", git("commit-tree", "HEAD^{tree}", "-m", "elsewhere"))
    refused("a recorded commit that main doesn't come from", "沒有改動清單")
    r, out = release(answer="0.10.1\n")
    check("typing the version number publishes without the list",
          r.returncode == 0 and verified(released(), source("0.10.1")) and baseline() == git("rev-parse", "HEAD"), out)

    publish_main(source("0.10.2"), "改了中文標題 \x1b]0;title\x07\x1b[2K\x9b31m\x7f end"
                 " a\u202eb\u2066c\u200bd\u2028e\u2029f\ufeffg")
    r, out = release()
    check("commit titles are printed without terminal control characters, Chinese kept",
          r.returncode == 0 and "改了中文標題" in out and "end" in out
          and not re.search("[\x00-\x08\x0b-\x1f\x7f-\x9f]", out), repr(out))
    check("and without characters that turn, hide or break the text", "end abcdefg\n" in out, repr(out))

    line = 'VERSION = "botdle-py/0.10.3"'
    for name, body in (
            ("a comment after VERSION", source("0.10.3").replace(line, line + "  # next")),
            ("a VERSION of two numbers", source("0.11")),
            ("a VERSION part of seven digits", source("0.10.1000000")),
            ("VERSION in single quotes", source("0.10.3").replace(line, "VERSION = 'botdle-py/0.10.3'")),
            ("two VERSION lines", source("0.10.3") + line + "\n")):
        publish_main(body, name)
        refused(name, "VERSION 格式", answer="0.10.3\n")

    publish_main(source("0.11.0", release_keys=()), "Drop the keys")
    refused("no public key in botdle.py", "RELEASE_KEYS 是空的")

    # A .pub file whose private key is only in an agent, set through git config.
    publish_main(source("0.12.0"), "Put the keys back")
    pubdir = tmp / "pubonly"
    pubdir.mkdir()
    shutil.copy(keys / "main.pub", pubdir / "k.pub")
    sock = Path(tempfile.mkdtemp(dir="/tmp")) / "a"   # socket paths have a short limit
    agent = subprocess.Popen(["ssh-agent", "-D", "-a", str(sock)], env=env, stdout=subprocess.DEVNULL)
    try:
        for _ in range(100):
            if sock.exists():
                break
            agent.poll()
            subprocess.run(["sleep", "0.05"])
        run("ssh-add", str(key), SSH_AUTH_SOCK=str(sock))
        git("config", "botdle.signkey", str(pubdir / "k.pub"))
        git("config", "botdle.signagent", str(sock))
        r, out = release(sign_key=None)
        check("a public key file signs through the agent named in git config",
              r.returncode == 0 and verified(released(), source("0.12.0")), out)
        publish_main(source("0.13.0"), "Again")
        git("config", "botdle.signagent", str(tmp / "nowhere"))
        # A local push hands its environment to the hook of the remote.
        seen = tmp / "push-sock"
        hook = bare / "hooks" / "pre-receive"
        hook.write_text(f'#!/bin/sh\nprintf %s "$SSH_AUTH_SOCK" > "{seen}"\n')
        hook.chmod(0o755)
        r, out = release(sign_key=None, BOTDLE_SIGN_AGENT=str(sock), SSH_AUTH_SOCK="/tmp/push-agent")
        hook.unlink()
        check("BOTDLE_SIGN_AGENT comes before git config",
              r.returncode == 0 and verified(released(), source("0.13.0")), out)
        check("git push keeps its own ssh-agent", seen.read_text() == "/tmp/push-agent", seen.read_text())
        git("config", "--unset", "botdle.signkey")
        git("config", "--unset", "botdle.signagent")
    finally:
        agent.kill()
        shutil.rmtree(sock.parent)

    # Changing keys: the bots that run now check with the keys of the last release.
    new = " ".join((keys / "other.pub").read_text().split()[:2])
    publish_main(source("0.14.0", release_keys=(public, new)), "Trust a second key")
    refused("a new key before the bots know it", "現有的 bot 會拒收", sign_key=other)
    r, out = release()
    check("the release that adds a key is signed with the old one",
          r.returncode == 0 and verified(released(), source("0.14.0", release_keys=(public, new))), out)
    publish_main(source("0.15.0", release_keys=(new,)), "Drop the old key")
    r, out = release(sign_key=other)
    check("after that the new key signs on its own",
          r.returncode == 0 and verified(released(), source("0.15.0", release_keys=(new,)), new), out)

    # The old key is lost: every machine is installed again by hand.
    publish_main(source("0.16.0"), "Go to another key")
    refused("the old key is lost and nothing says so", "--manual-reinstall")
    refused("--manual-reinstall with a key that main doesn't list", "驗章沒有通過", "--manual-reinstall", sign_key=other)
    refused("an argument it doesn't know", "看不懂的參數", "--force")
    r, out = release("--manual-reinstall")
    check("--manual-reinstall publishes what the running bots will refuse",
          r.returncode == 0 and verified(released(), source("0.16.0")) and "手動重新安裝" in out, out)

    # The remote ends up with something other than what was pushed.
    publish_main(source("0.17.0"), "One more")
    hook = bare / "hooks" / "post-receive"
    hook.write_text(f"#!/bin/sh\ngit update-ref refs/heads/connector-release {first}\n")
    hook.chmod(0o755)
    r, out = release()
    check("a release that doesn't read back isn't recorded", baseline() != git("rev-parse", "HEAD"), baseline())
    check("it reads the release back and reports when the remote differs",
          r.returncode != 0 and "讀回" in out and "已發佈" not in out, out)

    # A security key: only the ssh-keygen named for signing can sign with it.
    hook.unlink()
    pem = keys / "sk.pem"
    sk_public = sk_sign.new_key(pem)
    calls, wrong, edits = tmp / "signer-calls", tmp / "sign-wrong", tmp / "sign-edited"
    signer = tmp / "signer" / "ssh-keygen"     # not on PATH
    signer.parent.mkdir()
    signer.write_text(f"""#!{sys.executable}
import os, sys
from pathlib import Path
sys.dont_write_bytecode = True
sys.path.insert(0, {str(Path(__file__).resolve().parent)!r})
import sk_sign
args = sys.argv[1:]
with open({str(calls)!r}, "a") as f:
    f.write(" ".join(args) + "\\n")
if args[:2] != ["-Y", "sign"]:
    sys.exit(1)
if os.path.exists({str(edits)!r}):
    with open(args[-1], "ab") as f:
        f.write(b"# added by the signing tool\\n")
data = Path(args[-1]).read_bytes() + (b"x" if os.path.exists({str(wrong)!r}) else b"")
Path(args[-1] + ".sig").write_bytes(sk_sign.sign(Path(args[args.index("-f") + 1]), data))
""")
    signer.chmod(0o755)
    both = (public, sk_public)
    publish_main(source("0.18.0", release_keys=both), "Trust a security key")
    r, out = release()
    check("the release that adds the security key is signed with the old one",
          r.returncode == 0 and verified(released(), source("0.18.0", release_keys=both)), out)

    publish_main(source("0.19.0", release_keys=both), "Sign with the security key")
    missing, plain = tmp / "nowhere" / "ssh-keygen", tmp / "not-executable"
    plain.write_text("")
    for name, path in (("a signing ssh-keygen that isn't there", missing),
                       ("a signing ssh-keygen that can't be run", plain),
                       ("a folder as the signing ssh-keygen", signer.parent)):
        refused(name, "不能執行", sign_key=pem, BOTDLE_SIGN_KEYGEN=str(path))
    r, out = release(sign_key=pem, BOTDLE_SIGN_KEYGEN=str(missing))
    check("it stops before it starts signing", "簽章中" not in out, out)
    wrong.touch()
    refused("a signing tool that signs other bytes", "驗章沒有通過", sign_key=pem, BOTDLE_SIGN_KEYGEN=str(signer))
    wrong.unlink()
    edits.touch()
    refused("a signing tool that edits the file and then signs it", "簽章工具改過要發佈的檔",
            sign_key=pem, BOTDLE_SIGN_KEYGEN=str(signer))
    edits.unlink()
    calls.write_text("")
    git("config", "botdle.signkeygen", str(missing))       # the environment comes first
    r, out = release(sign_key=pem, BOTDLE_SIGN_KEYGEN=str(signer))
    check("BOTDLE_SIGN_KEYGEN signs, before git config",
          r.returncode == 0 and verified(released(), source("0.19.0", release_keys=both), sk_public), out)
    check("the prompt covers passphrase, security key and Touch ID",
          all(w in out for w in ("金鑰檔密碼", "安全金鑰", "Touch ID")), out)

    publish_main(source("0.20.0", release_keys=both), "Sign as git config says")
    refused("a git config path that isn't there", "不能執行", sign_key=pem)
    git("config", "botdle.signkeygen", "~/signer/ssh-keygen")      # HOME is tmp
    r, out = release(sign_key=pem)
    check("git config botdle.signkeygen signs, ~ expanded",
          r.returncode == 0 and verified(released(), source("0.20.0", release_keys=both), sk_public), out)
    used = calls.read_text().splitlines()
    check("the signing ssh-keygen only signs; checking is left to the system one",
          len(used) == 2 and all(c.startswith("-Y sign ") for c in used), used)
    git("config", "--unset", "botdle.signkeygen")

    # The backup: a P-384 key, as Secretive makes, held by an agent. No other ssh-keygen is needed.
    for name in ("p384", "p384-other"):
        run("ssh-keygen", "-q", "-t", "ecdsa", "-b", "384", "-N", "", "-C", name, "-f", str(keys / name))
    backup = " ".join((keys / "p384.pub").read_text().split()[:2])
    pair = (sk_public, backup)
    publish_main(source("0.21.0", release_keys=pair), "Trust a P-384 key")
    r, out = release(sign_key=pem, BOTDLE_SIGN_KEYGEN=str(signer))
    check("the release that adds the P-384 key is signed with the security key",
          r.returncode == 0 and verified(released(), source("0.21.0", release_keys=pair), sk_public), out)
    publish_main(source("0.22.0", release_keys=pair), "Sign with the backup")
    refused("another P-384 key", "驗章沒有通過", sign_key=keys / "p384-other")
    sock = Path(tempfile.mkdtemp(dir="/tmp")) / "a"
    agent = subprocess.Popen(["ssh-agent", "-D", "-a", str(sock)], env=env, stdout=subprocess.DEVNULL)
    try:
        for _ in range(100):
            if run("ssh-add", "-q", str(keys / "p384"), SSH_AUTH_SOCK=str(sock)).returncode == 0:
                break
            subprocess.run(["sleep", "0.05"])
        (keys / "p384").unlink()
        r, out = release(sign_key=keys / "p384.pub", BOTDLE_SIGN_AGENT=str(sock))
    finally:
        agent.kill()
        shutil.rmtree(sock.parent)
    body = source("0.22.0", release_keys=pair)
    check("the P-384 key signs through its agent", r.returncode == 0 and verified(released(), body, backup), out)
    check("and a changed file doesn't pass", not verified(released() + b"#", body + "#", backup))

    found = re.findall(r"\$\w+(?=[^\x00-\x7f])", RELEASE.read_text(), re.A)
    check("no $NAME touches a non-ASCII character (macOS sh reads it as part of the name)", not found, found)
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
