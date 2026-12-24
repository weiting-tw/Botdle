"""效能量測（選用）：docs/e2e-prototype/.venv/bin/python docs/e2e-prototype/bench.py"""
import platform
import time
import uuid

import cryptography

import e2e

alice = e2e.Identity("alice", "person")
channel = str(uuid.uuid4())
grant, _ = e2e.create_grant(alice, channel, 1, None, [{**alice.pub, "manage": True}])
room = e2e.Channel(alice, channel, {"alice": e2e.fingerprint(alice.pub)}, {"epoch": 1, "hash": e2e.grant_hash(grant)})
room.accept(grant)
rows = [room.seal({"id": str(uuid.uuid4()), "type": "message", "sent_at": "2030-01-02T03:04:05.000Z"}, {"text": "x" * 500})
        for _ in range(20000)]
print("Python %s，cryptography %s" % (platform.python_version(), cryptography.__version__))
for count in (650, 20000):
    times = []
    for _ in range(3):
        start = time.perf_counter()
        for row in rows[:count]:
            room.open(row)
        times.append("%d" % round((time.perf_counter() - start) * 1000))
    print("驗證並解密 %d 則：三次 %s ms" % (count, " / ".join(times)))
