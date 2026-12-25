"""R2 for tests: MinIO, which speaks the same S3 API, and a second entrance to a running local
stack whose functions have the R2 settings. Same database, same accounts, same files; only what
goes through the second address uses R2, so the other tests notice nothing.

    from support.r2_stack import R2Stack
    with R2Stack("botdle-dbtests") as r2:     # the project of the stack that is up
        r2.url        # in place of SUPABASE_URL
        r2.functions(R2_NEW_FILES="off")      # start the functions again with other settings

    python3 supabase/tests/support/r2_stack.py botdle-flows      # keeps it up until Ctrl-C, for work by hand

Needs Docker. Everything is on 172.17.0.1, this machine as Linux containers and browsers here both see it.
Standard library only.
"""
import datetime
import hashlib
import hmac
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

# MinIO as built by Pigsty: MinIO itself publishes no images any more.
IMAGE = "pgsty/minio@sha256:b6bfe7239bfc83fb90d31612d9704d86039dd714f7904b3f1ad68f211e602372"
HOST = "172.17.0.1"
BUCKET, KEY_ID, SECRET = "botdle-files", "test-key-id", "test-secret-not-a-real-one"


def docker(*args, check=True):
    r = subprocess.run(["docker", *args], capture_output=True, text=True)
    if check and r.returncode:
        raise RuntimeError(f"docker {' '.join(args[:3])}: {r.stderr.strip()}")
    return r.stdout.strip()


class R2Stack:
    def __init__(self, project, port=25590, s3_port=25591):
        self.project, self.port, self.s3_port = project, port, s3_port
        self.url, self.s3 = f"http://{HOST}:{port}", f"http://{HOST}:{s3_port}"
        self.edge, self.kong, self.minio = (f"r2test_{n}_{project}" for n in ("edge", "kong", "minio"))
        self.images = [f"r2test-edge:{project}", f"r2test-kong:{project}"]

    def __enter__(self):
        try:
            self.start()
            return self
        except BaseException:
            self.stop()
            raise

    def __exit__(self, *_):
        self.stop()

    def start(self):
        self.stop()
        docker("run", "-d", "--name", self.minio, "-p", f"{HOST}:{self.s3_port}:9000", "-e", f"MINIO_ROOT_USER={KEY_ID}",
               "-e", f"MINIO_ROOT_PASSWORD={SECRET}", "-e", "MINIO_REGION=auto", IMAGE, "server", "/data")
        self.wait(lambda: urllib.request.urlopen(self.s3 + "/minio/health/live", timeout=2).status == 200, "MinIO")
        status = self.object("PUT", "")[0]
        assert status == 200, f"no bucket: {status}"
        for image, name in zip(self.images, ("edge_runtime", "kong")):
            docker("commit", f"supabase_{name}_{self.project}", image)
        self.functions()
        docker("create", "--name", self.kong, "--network", f"supabase_network_{self.project}", "-p", f"{HOST}:{self.port}:8000", self.images[1])
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "kong.yml")
            docker("cp", f"supabase_kong_{self.project}:/home/kong/kong.yml", path)
            with open(path) as f:
                text = f.read()
            theirs = f"http://supabase_edge_runtime_{self.project}:8081/"
            assert text.count(theirs) >= 1, "the gateway's address of the functions has changed"
            os.chmod(path, 0o644)
            with open(path, "w") as f:
                f.write(text.replace(theirs, f"http://{self.edge}:8081/"))
            docker("cp", path, f"{self.kong}:/home/kong/kong.yml")
        docker("start", self.kong)
        self.healthy()

    def functions(self, **settings):
        """(Re)starts the functions. R2_NEW_FILES is on unless told otherwise; None leaves a setting out."""
        env = {"SUPABASE_URL": self.url, "R2_ENDPOINT": self.s3, "R2_BUCKET": BUCKET, "R2_ACCESS_KEY_ID": KEY_ID,
               "R2_SECRET_ACCESS_KEY": SECRET, "R2_NEW_FILES": "on", **settings}
        again = docker("ps", "-aq", "--filter", f"name=^{self.edge}$")
        docker("rm", "-f", self.edge, check=False)
        flags = [x for k, v in env.items() if v is not None for x in ("-e", f"{k}={v}")]
        docker("run", "-d", "--name", self.edge, "--network", f"supabase_network_{self.project}",
               "--volumes-from", f"supabase_edge_runtime_{self.project}", *flags, self.images[0])
        if again:
            self.healthy()

    def healthy(self):
        for name, path in (("the api function", "/functions/v1/api/v1/health"), ("the mcp function", "/functions/v1/mcp/.well-known/oauth-protected-resource")):
            self.wait(lambda: urllib.request.urlopen(self.url + path, timeout=10).status == 200, name)

    @staticmethod
    def wait(ready, what, seconds=90):
        end = time.time() + seconds
        while True:
            try:
                if ready():
                    return
                why = "not ready"
            except OSError as e:
                why = e
            if time.time() > end:
                raise RuntimeError(f"{what} did not start: {why}")
            time.sleep(0.3)

    def stop(self):
        docker("rm", "-fv", self.kong, self.edge, self.minio, check=False)
        docker("rmi", *self.images, check=False)

    # ---- the bucket, past the hub ----
    def object(self, method, key, body=b"", headers=None):
        """(status, headers, body) of a signed S3 request; key "" is the bucket itself."""
        now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        path, _, query = f"/{BUCKET}/{key}".rstrip("/").partition("?")
        digest = hashlib.sha256(body).hexdigest()
        signed = {"host": f"{HOST}:{self.s3_port}", "x-amz-content-sha256": digest, "x-amz-date": now}
        names = ";".join(sorted(signed))
        request = "\n".join([method, urllib.parse.quote(path), query, *(f"{k}:{signed[k]}" for k in sorted(signed)), "", names, digest])
        scope = f"{now[:8]}/auto/s3/aws4_request"
        req = urllib.request.Request(self.s3 + path + (query and "?" + query), data=body if method == "PUT" else None, method=method, headers={
            **signed, **(headers or {}), "Authorization": f"AWS4-HMAC-SHA256 Credential={KEY_ID}/{scope}, SignedHeaders={names}, Signature={self.sign(now, scope, request)}"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def link(self, method, key, seconds):
        """A signed link of this bucket that ends so soon that a test can wait for it."""
        now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        scope, path = f"{now[:8]}/auto/s3/aws4_request", f"/{BUCKET}/{key}"
        query = urllib.parse.urlencode(sorted({"X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": f"{KEY_ID}/{scope}", "X-Amz-Date": now,
                                               "X-Amz-Expires": str(seconds), "X-Amz-SignedHeaders": "host"}.items()), quote_via=urllib.parse.quote, safe="")
        request = f"{method}\n{path}\n{query}\nhost:{HOST}:{self.s3_port}\n\nhost\nUNSIGNED-PAYLOAD"
        return f"{self.s3}{path}?{query}&X-Amz-Signature={self.sign(now, scope, request)}"

    @staticmethod
    def sign(now, scope, request):
        k = ("AWS4" + SECRET).encode()
        for part in (*scope.split("/"), "\n".join(["AWS4-HMAC-SHA256", now, scope, hashlib.sha256(request.encode()).hexdigest()])):
            k = hmac.new(k, part.encode(), hashlib.sha256).digest()
        return k.hex()

    def has(self, bucket, path):
        return self.object("HEAD", f"{bucket}/{path}")[0] == 200


if __name__ == "__main__":
    with R2Stack(sys.argv[1]) as stack:
        print(json.dumps({"SUPABASE_URL": stack.url, "FILES_URL": f"{stack.s3}/{BUCKET}/"}), flush=True)
        try:
            while True:
                time.sleep(3600)
        except KeyboardInterrupt:
            pass
