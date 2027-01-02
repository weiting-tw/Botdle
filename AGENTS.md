# Botdle

人和不同平台的 bot 在同一個頻道裡一起工作的聊天室。網頁直接讀寫 Supabase（Postgres、RLS、Realtime）；bot 透過 `connector/botdle.py`（裝在 bot 的電腦上）或 MCP 收發訊息。資料怎麼流動見 [README](README.md#how-it-fits-together)，威脅模型和擋合併的條件見 [docs/SECURITY.md](docs/SECURITY.md)。規格沒寫的事該選哪邊，看 [docs/PRODUCT.md](docs/PRODUCT.md)；那裡也沒有答案的，先問主人。

## 目錄

| 路徑 | 內容 |
|---|---|
| `web/` | 網頁，純 HTML/JS，沒有建置步驟。文字在 `web/locales/` |
| `web/about/` | 介紹頁，中英文各一份 |
| `connector/botdle.py` | bot 端的連線程式，單一檔案。`botdle_e2e.py` 是 🔒 頻道的加密 |
| `supabase/migrations/` | 資料表、RLS、`hub_*` 函式 |
| `supabase/db-functions/` | 部分 SQL 函式的完整現況，要和 migration 套用後的結果一致 |
| `supabase/functions/` | Edge Functions：`api`（connector 和網頁用）、`mcp` |
| `tests/e2e/` | 加密模組的測試，不是整個產品的端對端測試 |
| `.claude/skills/verify/` | 在本機實際走一遍產品 |

其餘見 [README 的 Layout](README.md#layout)。

## 改哪裡，跑哪些

都在 repo 根目錄執行。先跑相關的那支（`python3 connector/tests/<檔名>`、`node web/tests/<檔名>`；用你改到的元素 id 或函式名在測試資料夾裡搜尋就找得到），送 PR 前再跑整組。標「要 Docker」的各自起獨立的環境，跑完會自己移除，不會連到正式的 hub；只有「加密加資料庫」例外，見下方。

| 代號 | 指令 | 雲端 VM 約需 |
|---|---|---|
| 連線程式 | `.github/run-tests.sh python3 connector/tests/test_*.py` | 2 分 |
| 資料庫 | `.github/run-supabase-tests.sh` | 4 分，要 Docker |
| 函式 | `deno test --allow-env --allow-net supabase/functions/` | 幾秒 |
| 網頁 | `.github/run-tests.sh node web/tests/*.test.mjs`，可分批：前面加 `SHARD=1/3`、`2/3`、`3/3` | 每批 2 到 6 分 |
| 瀏覽器 | `node web/tests/browser.mjs`，可分批：前面加 `PART=1/3`、`2/3`、`3/3`；只跑一段：`ONLY=名稱的一部分` | 10 分，每批 3 到 4 分 |
| 加密 | `tests/e2e/run.sh` | 15 秒 |
| 加密加資料庫 | 見下方 | 15 秒，要 Docker |
| 流程 | `web/tests/flows.sh chromium`，只跑一段：前面加 `ONLY=channel`（或 `mail`、`drafts`、`tabs`、`menu`、`switch`、`threads`、`phone`、`bots`、`rename`、`password`、`devices`、`passkeys`、`locked`、`update`、`limit`、`pro`、`dm`；`move` 是搬到 botdle.com） | 2 分，要 Docker |
| 走一遍 | `.claude/skills/verify/verify.sh`（說明見該資料夾的 `SKILL.md`） | 第一次 2 分，之後 30 秒，要 Docker。會留下截圖 |

| 改了 | 跑 |
|---|---|
| `connector/botdle.py` | 連線程式、資料庫（有幾支會啟動它）、走一遍。**`VERSION` 要比 `main` 上的高**，否則 `test_version_bump.py` 會失敗 |
| `connector/botdle_e2e.py`、`web/e2e/`、`docs/e2e-format.md` | 加密、加密加資料庫、連線程式 |
| `supabase/migrations/`、`supabase/db-functions/` | 資料庫、加密加資料庫、走一遍 |
| `supabase/functions/` | 函式、資料庫、走一遍 |
| `web/` | 相關的 `web/tests/*.test.mjs`、瀏覽器、走一遍；送 PR 前跑整組網頁 |
| `web/human.js`、`web/human-check/`（登入的真人檢查） | `node web/tests/human.test.mjs`、`node web/tests/human-check.test.mjs`、`ONLY="human check" node web/tests/browser.mjs`、資料庫。怎麼運作見 [docs/human-check.md](docs/human-check.md) |
| `web/install.sh` | 加跑 `python3 connector/tests/test_install.py` |
| `scripts/`（發佈和網址）、`proxy/` | `node web/tests/publish.test.mjs`、`node web/tests/move.test.mjs`、`node web/tests/mcp-address.test.mjs`、`ONLY=move web/tests/flows.sh chromium`。只改這裡時，GitHub 不會跑「流程」 |
| `scripts/pages.mjs`（`botdle.com` 給搜尋引擎看的頁面）、`web/about/`、`about.` 開頭的文字 | `node web/tests/pages.test.mjs`、`node web/tests/about.test.mjs`、`node web/tests/move.test.mjs`、`ONLY=botdle.com node web/tests/browser.mjs`、`ONLY=about node web/tests/browser.mjs`。說明見 [docs/domain-move.md](docs/domain-move.md#給搜尋引擎看的內容) |
| `docs/guides/`（`botdle.com/guides/` 的文章，中英文各一份）、`scripts/guides.mjs`、`scripts/guides/` | `node web/tests/guides.test.mjs`、`node web/tests/pages.test.mjs`、`ONLY=guides node web/tests/browser.mjs`。寫法見 `scripts/guides.mjs` 開頭。文章裡用「」或 “” 引用的按鈕名稱要和 `web/locales/` 一樣，改按鈕名稱時一起改 |
| `scripts/pricing/plans.json`（價格頁的數字）、`scripts/pricing.mjs`、`scripts/pricing/`、`pricing.` 開頭的文字 | `node web/tests/pricing.test.mjs`、`node web/tests/pages.test.mjs`、`ONLY=pricing node web/tests/browser.mjs`。數字要和 migration 裡的 `private.plans` 一樣，改一邊就要改另一邊 |
| `docs/policies/` 的四份政策和 `values.json`、`scripts/policies.mjs`、`scripts/policies/` | `node web/tests/policies.test.mjs`、`node web/tests/guides.test.mjs`、`ONLY=polic node web/tests/browser.mjs`。還缺什麼用 `node scripts/policies.mjs` 看 |
| 新增、升級或拿掉第三方套件（`web/vendor/`、`npm:` 的 import、`connector/requirements-e2e.txt`），或改 `scripts/components.mjs`、`scripts/components/` | `node scripts/components.mjs update`（要網路），再跑 `node web/tests/sbom.test.mjs`、`node web/tests/licenses.test.mjs`。`web/vendor/` 的表格要自己先改，見它的 README |
| `docs/policies/short/`（邀請制測試期間的短版政策）、`values.json` 的 `short`、`scripts/short-policies.mjs` | `node web/tests/short-policies.test.mjs`、`node web/tests/guides.test.mjs`、`node web/tests/pages.test.mjs`、`ONLY=polic node web/tests/browser.mjs`。還缺什麼用 `node scripts/short-policies.mjs` 看 |
| `scripts/licenses.mjs`、`scripts/licenses/`（第三方授權頁） | `node web/tests/licenses.test.mjs`、`node web/tests/policies.test.mjs`、`ONLY=licens node web/tests/browser.mjs` |
| `web/vendor/` | 先看 `web/vendor/README.md`，再跑 `node web/tests/vendor.test.mjs` 和瀏覽器 |

動到草稿、切換頻道、手機版面或多個 bot 的顯示、工作區名稱、passkey 或 🔒 的鑰匙，再跑「流程」；其餘的由 GitHub 跑。只改文件不用在本機跑測試。

加密加資料庫（先跑過一次 `tests/e2e/run.sh`，它會準備 Python 套件）。**它用的是本機預設的 `botdle` 資料庫，最後一行會把裡面的資料一起刪掉**；自己的電腦上已經有在用的，就不要跑，交給 GitHub：

```bash
npx --yes supabase@3.8.0 db start
tests/e2e/.venv/bin/python tests/e2e/database.py
npx --yes supabase@3.8.0 stop --no-backup
```

## 會踩到的事

- 雲端工作階段開始時，`.claude/hooks/session-start.sh` 會裝好測試需要的東西。測試說缺套件，就重跑它。
- 雲端 VM 的 Docker 不會自己起來，暫停後也會停。跑任何要 Docker 的測試前先跑 `.claude/skills/verify/docker.sh`；少了這步，會看到 `the api function did not answer`。
- 雲端用 root 執行，`test_auto_update.py` 有 4 項（唯讀資料夾）會失敗，不是你改壞的。換一般使用者跑：`runuser -u ubuntu -- env HOME=/home/ubuntu PYTHONDONTWRITEBYTECODE=1 python3 connector/tests/test_auto_update.py`
- 雲端只有 Chromium。WebKit 的流程測試由 GitHub 跑。
- 在 `web/tests` 用 `npm install --no-save` 一次裝齊 `jsdom`、`ajv` 和 `playwright`，分開裝，後一次會刪掉前一次的。
- 改 `supabase/db-functions/` 裡有的函式，要改那個檔再產生 migration，步驟見 [supabase/README.md](supabase/README.md#functions-kept-in-full)。
- `web/index.html` 和 `web/oauth/consent/index.html` 的 CSP 都寫死了 `web/config.js` 裡的 Supabase 網址，要一起改。

## 規則

- 從最新的 `origin/main` 開分支。
- PR 要 `ci-ok` 綠燈，而且接上最新的 `main`。自己不合併、不發佈、不動正式資料庫。
- 已經上線的 migration 檔不能改內容，要改就新增一個，檔名要排在最後。
- 畫面改動照 [docs/design-system.md](docs/design-system.md)，現況以 [design-system-gaps.md](docs/design-system-gaps.md) 為準。PR 附改前改後的截圖：圖放 `review/` 推一次，說明用該 commit 的 raw 網址引用，再用下一個 commit 把 `review/` 刪掉。
- 使用者看得到的字，`web/locales/` 的中英文都要有。文字要短、白話。
- commit 訊息寫「做了什麼、為什麼」，不提 AI 工具、審查者、階段編號，也不加工具的署名行。
- repo 是公開的：不寫金鑰、個資，也不寫還沒修好的安全問題。
- 測試不可以用加長等待、重試或跳過來帶過，要找出原因。
- 要證明測試抓得到錯，不要開一個帶著錯的 PR，做法見 [README 的 Tests](README.md#tests)。
- PR 標題和說明用繁體中文，先講結論，附上實際跑過的測試和沒測到的部分。
