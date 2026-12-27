"""The dictionary keys that are on no picture yet: python3 unseen.py [prefix ...]"""
import json, pathlib, re, sys
here = pathlib.Path(__file__).parent.parent; root = here.parent.parent
seen = {k for f in (here / "meta").glob("*.json") for k in json.loads(f.read_text())["keys"]}
for line in (root / "web/locales/zh-Hant.js").read_text().splitlines():
    m = re.match(r'\s+"([\w.]+)": (.*)', line)
    if m and m[1] not in seen and (len(sys.argv) < 2 or m[1].split(".")[0] in sys.argv[1:]): print(m[1], m[2][:150])
