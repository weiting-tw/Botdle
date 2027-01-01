"""Pack botdle_e2e.py and requirements-e2e.txt into botdle.py (E2E_FILES), which stays one file
with one signature. Run it after every change to either of them:

    python3 connector/pack_e2e.py
"""
import base64
import json
import re
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
NAMES = ("botdle_e2e.py", "requirements-e2e.txt")

if __name__ == "__main__":
    data = json.dumps({n: (HERE / n).read_text(encoding="utf-8") for n in NAMES}).encode()
    packed = base64.b85encode(zlib.compress(data, 9)).decode()
    text = "\n".join(packed[i:i + 120] for i in range(0, len(packed), 120))
    program = HERE / "botdle.py"
    source, found = re.subn(r'(?<=^E2E_FILES = """\n)[^"]*(?=^""")', lambda _: text + "\n",
                            program.read_text(encoding="utf-8"), flags=re.M)
    assert found == 1
    program.write_text(source, encoding="utf-8")
