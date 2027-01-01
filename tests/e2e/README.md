# 端對端加密的測試

測 `web/e2e/e2e.js` 和 `connector/botdle_e2e.py` 是不是都照 [docs/e2e-format.md](../../docs/e2e-format.md) 做，而且彼此相通。測試依文件寫，不依程式寫；兩邊不同時以文件為準。

## 執行

```sh
tests/e2e/run.sh                            # 全部
PYTHON=/usr/bin/python3 tests/e2e/run.sh    # 指定 Python（3.9 以上）
tests/e2e/run.sh Rules                      # 只跑一部分
```

需要 Node 22 以上。Python 套件裝在 `tests/e2e/.venv`，不需要 npm。

| 部分 | 內容 |
|---|---|
| `Rules`、`Messages` | 兩個模組拿同一把金鑰、收同一份輸入，答案或拒絕代碼必須相同 |
| `IssuerJs`、`IssuerPython` | 每個人是一個獨立程序，走完整流程；管理者用 JS，或用 Python |
| `Vectors` | `vectors.json` 的固定資料，和 RFC 9180 的官方資料 |

最後會檢查文件第 7 節的每個代碼，兩個模組都至少給過一次。

## 檔案

- `kit.py`：測試自己照文件做的一份工具，用來做出偽造或寫壞的名單、訊息、備份。不使用受測的模組。
- `worker.mjs`（指令在 `ops.mjs`）、`worker.py`：一個程序代表一個人或一個 bot，每行一個 JSON 指令。
- `vectors.json`：由 `make_vectors.py` 產生，只有格式改了才需要重做：`tests/e2e/.venv/bin/python tests/e2e/make_vectors.py`。裡面沒有私鑰，測試私鑰是一段標明用途的文字的 SHA-256。救援碼和 PRF 結果也是只給測試用的固定值。

## 和資料庫一起跑

`tests/e2e/.venv/bin/python tests/e2e/database.py`：網頁的模組和連線程式的模組，用真的金鑰透過資料庫存取救援備份和 passkey 備份、建立 🔒 頻道、收發、補舊金鑰、換期。需要套用過所有 migration 的測試資料庫（`supabase db start`，或用 `PSQL` 指定）。CI 的 `database` 會跑。

`python3 tests/e2e/connector.py`：同一個資料庫，加上真的 API（`hub.mjs` 直接執行 `supabase/functions/api/index.ts`）和真的 `botdle.py`，從綁定、`key`、`trust` 走到回覆、換期、移除，並檢查資料庫裡沒有內容。CI 也會跑。

## 另外手動跑的

先跑過一次 `run.sh`，再執行：

```sh
tests/e2e/.venv/bin/python tests/e2e/browser_proof.py   # 真的瀏覽器（macOS）
tests/e2e/.venv/bin/python tests/e2e/mutants.py         # 逐一拿掉模組裡的檢查，看測試會不會失敗
```

`browser_proof.py` 用已安裝的 Chrome、Firefox 和系統的 WebKit 測：私鑰不能匯出、瀏覽器關掉再開後還在、和 Python 互通、另一個分頁不能用舊的存檔蓋掉新的、登出後金鑰不見而留下的紀錄擋得住舊名單、清除有效。`vectors.json` 也在每個瀏覽器各跑一次。測試頁套用 `web/index.html` 的 CSP。不下載瀏覽器，也不動鑰匙圈。它沒有測 Safari 本身，也沒有測手機。

`mutants.py` 全部要跑好幾分鐘，`store.js` 的部分需要 Chrome。可以加上字詞只跑一部分，例如 `mutants.py py replay`。有漏網的就代表少了一個測試；從外面看不出差別的列在檔案最後的 `EQUIVALENT`，附上原因。
