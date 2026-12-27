# 重新拍這些圖

要先有 `web/tests/node_modules`（見 `AGENTS.md`）。在 repo 根目錄執行：

```bash
for f in login chat work file bot set room lock key; do node review/all-screens/scripts/$f.mjs; done
python3 review/all-screens/scripts/build.py     # 做出 index.md 和總覽
python3 review/all-screens/scripts/unseen.py    # 列出還沒出現在任何一張圖上的句子
```

只拍一部分：`node review/all-screens/scripts/lock.mjs 名稱的一部分`。拍別的版本：前面加 `ROOT=那份程式的資料夾 OUT=放圖的資料夾`。
