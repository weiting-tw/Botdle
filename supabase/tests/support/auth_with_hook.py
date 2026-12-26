"""A second Auth beside the one of a running local stack, the same but for the settings given here: same database,
same accounts, same mails, same keys. The stack itself, and every other test, keeps the Auth it has.

    with SecondAuth("botdle-dbtests", GOTRUE_HOOK_CUSTOM_ACCESS_TOKEN_ENABLED="true", ...) as url:
        ...  # url/otp, url/token: without the /auth/v1 of the gateway

mounts: files it needs, as docker -v takes them.
Needs Docker. Standard library only.
"""
import json
import subprocess
import time
import urllib.error
import urllib.request


def docker(*args, check=True):
    r = subprocess.run(["docker", *args], capture_output=True, text=True)
    if check and r.returncode:
        raise RuntimeError(f"docker {' '.join(args[:3])}: {r.stderr.strip()}")
    return r.stdout.strip()


class SecondAuth:
    def __init__(self, project, port=25592, mounts=(), **settings):
        self.first, self.name = f"supabase_auth_{project}", f"second_auth_{project}"
        self.network, self.port, self.settings = f"supabase_network_{project}", port, settings
        self.mounts = [x for m in mounts for x in ("-v", m)]

    def __enter__(self):
        docker("rm", "-f", self.name, check=False)
        config = json.loads(docker("inspect", self.first))[0]["Config"]
        env = {**dict(x.split("=", 1) for x in config["Env"]), **self.settings}
        flags = [x for k, v in env.items() for x in ("-e", f"{k}={v}")]
        try:
            docker("run", "-d", "--name", self.name, "--network", self.network, "-p", f"127.0.0.1:{self.port}:9999", *self.mounts, *flags, config["Image"], *(config["Cmd"] or []))
            url, end = f"http://127.0.0.1:{self.port}", time.time() + 30
            while True:
                try:
                    with urllib.request.urlopen(f"{url}/health", timeout=2):
                        return url
                except (urllib.error.URLError, OSError):
                    if time.time() > end:
                        raise RuntimeError("the second Auth did not start: " + docker("logs", "--tail", "20", self.name, check=False)) from None
                    time.sleep(0.2)
        except BaseException:
            self.__exit__()
            raise

    def __exit__(self, *_):
        docker("rm", "-f", self.name, check=False)
