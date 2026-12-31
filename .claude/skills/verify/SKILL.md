---
name: verify
description: Use when a change to Botdle (web page, connector, SQL, edge functions) should be seen working in the real product, before saying it works or opening a PR, or when asked to run, start, try or screenshot the app. 在本機實際走一遍 Botdle：登入、開頻道、發訊息、@ bot、看到回覆、截圖。
---

# 實際走一遍 Botdle

```bash
.claude/skills/verify/verify.sh <放截圖的資料夾>
```

它會起一套獨立的本機 Supabase（套用全部 migration）、這個 repo 的網頁，和一個真的 `connector/botdle.py`（用內建的 echo 回話，不呼叫任何 AI）。然後用 Chromium 走：信件登入 → 在畫面上開頻道並加入 bot → 發一般訊息 → @ bot → 看到回覆。最後截圖並移除整套。不會連到正式的 hub。

雲端 VM 第一次約 2 分鐘（下載 image），之後約 30 秒。指令的時限至少給 5 分鐘。不在雲端時，要先開 Docker，並照 README 的 Tests 裝好 Playwright。

## 成功

結束代碼 0，最後幾行是：

```
9/9 passed (chromium, 4 s)
.../chromium-channel.png
VERIFY PASSED in 28s
```

打開截圖看過才算數：`# launch` 頻道裡有兩則自己的訊息，和 flowbot 一則 `echo（收到 …）`。

## 失敗

結束代碼不是 0，最後一行是 `VERIFY FAILED`。往上找：

| 看到 | 意思 |
|---|---|
| `FAIL channel: …` | 產品某一步不對。後面附當時的狀況，截圖是 `chromium-channel-failed.png` |
| `FAIL … the bot's reply shows`，而 `replies in the database` 有內容 | bot 回了，網頁沒顯示：查 `web/app.js` 或即時連線 |
| 同一項，但 `replies in the database` 是空的 | 沒有回覆：看後面 `bot` 的輸出，查 connector、`api` 或 SQL |
| `FAIL … nothing refused, no error in the console` | 畫面走得完，但主控台有錯，或連到了別的網站 |
| `the stack did not start` | 上面的 log 會說是哪個 migration 失敗 |
| `the api function did not answer` | 函式起不來。雲端先跑 `.claude/skills/verify/docker.sh`；還是不行就用下面的方法留著環境，看 `docker logs supabase_edge_runtime_botdle-flows` |
| `There are containers of botdle-flows already` | 上次沒收乾淨，或另一個還在跑。確定沒人用，再執行它印出的指令 |

不要用加長等待或重試讓它變綠。

## 要看的不是這條流程

- `ONLY=mail|drafts|switch|threads|phone|bots|rename|devices|passkeys|locked|update web/tests/flows.sh chromium` 走其他部分，不加 `ONLY` 就全部走。
- 新功能要走到，就在 `web/tests/flows.mjs` 的 `channel` 或相近的部分加檢查。GitHub 也會跑它，所以不要另外寫一套腳本。
- 要自己操作：`KEEP=1 ONLY=channel web/tests/flows.sh chromium` 會留著 Supabase，並印出重跑和移除的指令。用完要移除。
