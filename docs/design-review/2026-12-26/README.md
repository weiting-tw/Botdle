# 畫面整理：現況和提案

只有文件和示意圖，沒有改到產品。先看 [proposal.md](proposal.md)。

- [proposal.md](proposal.md)：兩個改法、建議選哪個、怎麼分批做。
- [proposals/index.html](proposals/index.html)：示意圖，下載整個資料夾後用瀏覽器打開；截圖在 [proposals/shots/](proposals/shots/)。
- [proposals/moves.md](proposals/moves.md)：292 個功能各搬到哪、從幾下變成幾下。
- [inventory.md](inventory.md)：現在畫面上看得到的 292 個按鈕、開關和設定，最後是最亂的 5 個地方。
- [screens/](screens/)：現在的畫面。檔名是「場景-裝置-明暗」，`-full` 是整頁。

## 截圖怎麼來的

真的網頁程式，配假的伺服器和假資料，不會連到外面。人名、信箱、內容都是編的。

```
node docs/design-review/2026-12-26/tools/capture.mjs       # 全部，約一分半
node docs/design-review/2026-12-26/tools/capture.mjs 04    # 只拍一個場景
```

示意圖改 `tools/mocks.mjs` 或 `proposals/mock.css`，再跑 `node docs/design-review/2026-12-26/tools/mocks.mjs`。`proposals/base.css` 是 `web/style.css` 在 62f2a28 的原樣。

需要 Playwright 的 Chromium、`cwebp` 和一套繁體中文字型。拍完還是要自己看過。
