# 畫面整理：現況和提案

只有文件和示意圖，沒有改到產品。

- [inventory.md](inventory.md)：現在畫面上看得到的 292 個按鈕、開關和設定，最後是最亂的 5 個地方。
- [screens/](screens/)：現在的畫面。檔名是「場景-裝置-明暗」，`-full` 是整頁。

## 截圖怎麼來的

真的網頁程式，配假的伺服器和假資料，不會連到外面。人名、信箱、內容都是編的。

```
node docs/design-review/2026-12-26/tools/capture.mjs       # 全部，約一分半
node docs/design-review/2026-12-26/tools/capture.mjs 04    # 只拍一個場景
```

需要 Playwright 的 Chromium、`cwebp` 和一套繁體中文字型。拍完還是要自己看過。
