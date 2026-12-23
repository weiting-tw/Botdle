#!/usr/bin/env python3
"""Makes the Office files office.test.mjs reads: pip install python-docx python-pptx openpyxl"""
import datetime
import struct
import zlib
from io import BytesIO

import docx
import openpyxl
import pptx
from docx.enum.text import WD_ALIGN_PARAGRAPH
from openpyxl.styles import Font
from pptx.util import Inches


def png(w, h, rgb):
    raw = b"".join(b"\0" + bytes(rgb) * w for _ in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    return BytesIO(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
                   + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


d = docx.Document()
d.add_heading("企劃書", 0)
d.add_heading("第一章 目標", 1)
p = d.add_paragraph("這是")
p.add_run("粗體").bold = True
p.add_run("和<script>alert(1)</script>文字")
d.add_paragraph("靠右").alignment = WD_ALIGN_PARAGRAPH.RIGHT
d.add_paragraph("項目甲", style="List Bullet")
d.add_paragraph("步驟一", style="List Number")
d.add_paragraph("步驟二", style="List Number")
t = d.add_table(rows=3, cols=3)
t.cell(0, 0).merge(t.cell(0, 1)).text = "橫向合併"
t.cell(1, 0).merge(t.cell(2, 0)).text = "直向合併"
t.cell(2, 2).text = "右下"
d.add_picture(png(40, 20, (200, 30, 30)), width=docx.shared.Inches(1))
d.save("sample.docx")

s = pptx.Presentation()
a = s.slides.add_slide(s.slide_layouts[0])
a.shapes.title.text = "季度報告"
a.placeholders[1].text = "2026 第四季"
b = s.slides.add_slide(s.slide_layouts[1])
b.shapes.add_textbox(Inches(1), Inches(6.5), Inches(4), Inches(0.5)).text_frame.text = "最下面的字"
b.shapes.title.text = "重點"
tf = b.placeholders[1].text_frame
tf.text = "第一點"
q = tf.add_paragraph()
q.text, q.level = "細項", 1
c = s.slides.add_slide(s.slide_layouts[6])
g = c.shapes.add_table(2, 2, Inches(1), Inches(1), Inches(4), Inches(1)).table
g.cell(0, 0).merge(g.cell(0, 1))
g.cell(0, 0).text = "合併的表頭"
g.cell(1, 1).text = "值"
c.shapes.add_picture(png(30, 30, (30, 30, 200)), Inches(1), Inches(3))
s.save("sample.pptx")

w = openpyxl.Workbook()
x = w.active
x.title = "銷售"
x.append(["品項", "數量", "單價", "日期", "占比"])
x["A1"].font = Font(bold=True)
x.append(["=危險<img src=x>", 1234, 1234.5, datetime.date(2026, 12, 22), 0.256])
x["A2"].data_type = "s"
x["C2"].number_format = '"NT$"#,##0.00'
x["D2"].number_format = "yyyy/mm/dd"
x["E2"].number_format = "0.0%"
x["A3"], x["B3"], x["C3"] = "時間", datetime.datetime(2026, 1, 2, 3, 4), datetime.time(9, 5)
x["A5"] = "合併"
x.merge_cells("A5:C6")
x["B7"] = "=SUM(B2:B3)"
y = w.create_sheet("第二張")
y["B2"] = "第二張的內容"
w.create_sheet("藏起來").sheet_state = "hidden"
z = w.create_sheet("很長")
for i in range(1, 701):
    z.append([i, "列"])
w.save("sample.xlsx")
