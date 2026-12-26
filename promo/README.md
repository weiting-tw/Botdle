# 示範影片

約 40 秒、沒有聲音的產品示範，中文和英文、直式和橫式共四支，另有給貼文用的靜態圖。

| 路徑 | 內容 |
|---|---|
| `video/` | 四支影片：直式 1080×1920、橫式 1920×1080 |
| `stills/` | 靜態圖 1080×1350，每種語言四張 |
| `content.json` | 所有文字：字幕、對話、結尾。內容都是虛構的 |

畫面是真的網頁、本機的 Supabase 和真的 `connector/botdle.py`；bot 的回覆由腳本照 `content.json` 說。外框、字幕和點擊的圓圈是剪輯時加上的。

## 只換最後一格

改 `content.json` 裡的 `end`，再執行：

```bash
node promo/end-card.mjs
```

不用重錄，前面的畫面不會變。它會說這台電腦的 ffmpeg 能不能直接接上；不能的話要整支重做。

## 整支重做

需要 `web/tests/flows.sh` 要的東西（見 [README 的 Tests](../README.md#tests)）、有 libx264 的 ffmpeg，以及 Inter 和 Noto Sans CJK 字型（Debian、Ubuntu：`fonts-inter`、`fonts-noto-cjk`）。

```bash
promo/record.sh          # 錄影，約 10 分鐘，存到 raw/（不進版控）
node promo/compose.mjs   # 剪輯，約 2 分鐘
```

兩個指令後面都可以加 `zh` 或 `en`、`portrait` 或 `landscape`，只做其中一支。每段停多久在 `compose.mjs` 最上面的表。對話改長了，要重看 `STILLS` 的裁切位置。
