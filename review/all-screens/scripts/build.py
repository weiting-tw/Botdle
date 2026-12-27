"""Makes index.md and the sheets of six from the pictures and their notes: python3 build.py [folder]"""
import json, pathlib, re, sys
from multiprocessing import Pool
from PIL import Image, ImageDraw, ImageFont
here = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else pathlib.Path(__file__).parent.parent)
notes = [json.loads(f.read_text()) for f in sorted((here / "meta").glob("*.json"))]
notes = [n for n in notes if (here / f"{n['name']}.png").exists()]
font = ImageFont.truetype("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", 26)
for f in here.glob("sheet-*.png"): f.unlink()
def smaller(name):  # 256 colours: a third of the size, and the words stay sharp
    f = here / f"{name}.png"; im = Image.open(f)
    if im.mode != "P": im.convert("RGB").quantize(256, dither=Image.Dither.NONE).save(f, optimize=True)
def tiles(n):  # a tall picture stands in pieces side by side, cut where a line is empty: (name, from, to, "1/3")
    w, h = n["size"]["width"], n["size"]["height"]; most = 1000 if w < 600 else 1000
    if h <= most * 1.15: return [(n["name"], 0, None, "")]
    im = Image.open(here / f"{n['name']}.png").convert("L"); k = im.width / w; parts = -(-h // most); cuts = [0]
    for i in range(1, parts):
        at = round(h * i / parts * k)
        plain = lambda y: (lambda lo, hi: hi - lo)(*im.crop((round(im.width * .12), y, round(im.width * .88), y + 1)).getextrema())
        cuts.append(next((y for d in range(0, 260) for y in (at - d, at + d) if 0 < y < im.height - 14 and all(plain(y + j) < 6 for j in range(-12, 13, 3))), at))
    return [(n["name"], a, b, f"（{i + 1}／{parts}）") for i, (a, b) in enumerate(zip(cuts, cuts[1:] + [None]))]
def sheet_of(name, cols, w, rows):
    def piece(n, a, b, _):
        im = Image.open(here / f"{n}.png").convert("RGB"); im = im.crop((0, a, im.width, b or im.height))
        return im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)
    ims = [[(t[0] + t[3], piece(*t)) for t in row] for row in rows]
    high = [max(im.height for _, im in row) + 60 for row in ims]
    sheet = Image.new("RGB", (cols * (w + 20) + 20, sum(high) + 20), "#8a8f98"); draw = ImageDraw.Draw(sheet); y = 10
    for row, h in zip(ims, high):
        for c, (n, im) in enumerate(row):
            x = 20 + c * (w + 20); draw.text((x, y + 8), n, fill="white", font=font); sheet.paste(im, (x, y + 46))
        y += h
    sheet.quantize(256, dither=Image.Dither.NONE).save(here / name, optimize=True)
pool = Pool()
pool.map(smaller, [n["name"] for n in notes])
areas = {}
for n in notes: areas.setdefault((n["name"].split("-")[0], n["size"]["width"] > 600), []).append(n)
sheets, jobs = {}, []
for (area, wide), all_ in areas.items():
    cols, per, w = (2, 4, 970) if wide else (3, 6, 640)
    all_tiles = [tiles(n) for n in all_]; packs = [[]]
    for ts in all_tiles:
        if packs[-1] and len(packs[-1]) + len(ts) > per: packs.append([])
        packs[-1] += ts
    for i, pack in enumerate(packs):
        name = f"sheet-{area}{'-desk' if wide else ''}-{i + 1}.png"
        jobs.append((name, cols, w, [pack[j:j + cols] for j in range(0, len(pack), cols)]))
        for t in pack: sheets[t[0]] = name
pool.starmap(sheet_of, jobs)
out = ["# 所有畫面", "", f"共 {len(notes)} 張。手機 390 寬、繁中、淺色；檔名結尾是 `-desk` 的是電腦版（1280 寬），只有版面和手機不同的才拍。內容都是測試用的假資料。", "",
       "- 字數：畫面上看得到的每個中文字算 1，一段連續的英文或數字算 1，標點不算。假資料的字（訊息、頻道名稱）也算在內。有彈窗時只算彈窗。",
       "- 內容要捲動才看得完的彈窗，把畫面拉長到全部看得到，所以有些圖比手機高。", "- 總覽 `sheet-區域-編號.png`：手機版每張最多 6 格，電腦版最多 4 格。比較長的畫面切成幾段並排，檔名後面寫（1／3）這樣。", "", "## 總覽", ""]
for s in sorted(set(sheets.values()), key=lambda s: [int(p) if p.isdigit() else p for p in re.split(r"(\d+)", s)]): out.append(f"- [{s}]({s})：{'、'.join(n['title'] for n in notes if sheets[n['name']] == s)}")
out += ["", "## 每個畫面（字數由多到少）", "", "| 字數 | 檔名 | 畫面 | 怎麼走到 | 總覽 |", "|---:|---|---|---|---|"]
cell = lambda s: s.replace("|", "\\|").replace("\n", " ")
for n in sorted(notes, key=lambda n: -n["chars"]): out.append(f"| {n['chars']} | [{n['name']}.png]({n['name']}.png) | {cell(n['title'])} | {cell(n['how'])} | [{re.sub('^sheet-|.png$', '', sheets[n['name']])}]({sheets[n['name']]}) |")
(here / "index.md").write_text("\n".join(out) + "\n")
print(len(notes), "pictures,", len(set(sheets.values())), "sheets")
