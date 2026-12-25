# 搬到 botdle.com

程式已經準備好，**還沒切換**。`scripts/sites.json` 的 `"moved"` 是 `false` 時，正式環境和以前一樣。

查證日期：2026-12-25。標「實測」的是在本機用兩個網址走過，見[最後一節](#測過什麼)。

## 已決定（2026-12-26）

主人都照建議。切換的時間另外決定。

| 決定什麼 | 結果 | 一句話理由 |
|---|---|---|
| 放哪裡 | **新網址放 Cloudflare，GitHub Pages 的舊站留著** | 舊站還歸我們管，能先提醒有 🔒 鑰匙的人，也能幾分鐘內切回來 |
| 網址怎麼分 | **程式放 `app.botdle.com`，介紹頁放 `botdle.com`** | 私鑰跟著網址走。介紹頁以後加任何東西，都碰不到私鑰 |

### 放哪裡：兩種放法

| | GitHub Pages 加自訂網域 | Cloudflare（Workers 靜態檔案），舊站留著 |
|---|---|---|
| 舊網址轉過去 | GitHub 自動 301，路徑和 `?` 會保留。官方文件沒寫，是拿公開專案實測的。`#` 後面的由[瀏覽器保留](https://httpwg.org/specs/rfc9110.html#field.location) | 舊頁面用程式轉，路徑、`?`、`#` 都保留（實測） |
| 轉走前能不能先提醒 | **不能**。整站立刻轉走，舊網址裡的私鑰再也打不開 | 能。有鑰匙的瀏覽器會停下來說明，舊網頁也還打得開 |
| 舊的 install.sh、llms.txt | 轉到新網址。只准連 `weiting-tw.github.io` 的機器會抓不到 | 原檔留在原處 |
| 回應標頭 | 文件沒有提到能設定 | 用 [`_headers`](https://developers.cloudflare.com/workers/static-assets/headers/) 設定。已經用來禁止別的網站把 Botdle 放進框架 |
| 發佈流程 | 只換網址 | 指令一樣，推到另外兩個分支，由 [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) 上線 |
| 費用 | 免費，但[不能拿來當 SaaS 或線上生意的主機](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) | 免費：靜態檔案[不計次、不限量](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)，每版最多 [20,000 個檔、單檔 25 MiB](https://developers.cloudflare.com/workers/platform/limits/#static-assets)（現在留 30 版約 8,000 個）。Builds 每月 [3,000 分鐘](https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/) |
| 切回來 | 拿掉自訂網域，再等 GitHub 和各瀏覽器記住的 301 過期 | 重新發佈舊站，幾分鐘 |
| 憑證 | 最多[等 24 小時](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site) | Cloudflare [自動處理](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) |

Cloudflare 自己也建議新的靜態網站[用 Workers，不用 Pages](https://developers.cloudflare.com/pages/)。

**不要在 GitHub Pages 的設定裡填 botdle.com。** 一填，舊站就會整個 301 轉走，上面的好處都沒了。

### 網址怎麼分

| | 全部放 botdle.com | 介紹頁 botdle.com，程式 app.botdle.com |
|---|---|---|
| 私鑰 | 和介紹頁同一個儲存空間 | 自己一個，介紹頁讀不到 |
| 以後加部落格、統計、表單 | 每一樣都可能碰到私鑰 | 不影響 |
| 以後想改 | 要搬出來的是程式：大家再登入一次、再輸入救援碼 | 要動的是介紹頁，沒有人受影響 |
| 代價 | 網址短 | 多一個站要發佈 |

安裝指令仍然是短的：`curl -fsSL https://botdle.com/install.sh | sh`。

## 盤點：切換時每一處會怎樣

| 在哪裡 | 現在 | 切換時 |
|---|---|---|
| `web/app.js` 的 `SITE`（安裝和更新指令、給 agent 的那段話） | 舊網址 | 發佈到新網址時自動換成 `https://botdle.com/`，原始碼不用改 |
| `web/about/` 的 `og:url`、`og:image`、登入按鈕 | 舊網址、相對路徑 | 自動換。舊的介紹頁轉到 `botdle.com`，分享預覽還在 |
| `web/llms.txt`、`web/install.sh` | 舊網址 | 新站的自動換。**舊站的原封不動** |
| `web/index.html`、同意頁的 CSP | `'self'` 加 Supabase | 不用改，沒有寫到網址 |
| `web/icons/site.webmanifest` 的 `id` | `/Botdle/` | 新站是 `/`。瀏覽器當成另一個 app |
| service worker | 沒有 | 不用處理。**推播要等搬完再做**，訂閱帶不過去 |
| 邀請連結 | 用開著的網址產生 | 新站產生新連結。舊連結會轉過去，邀請碼還在 |
| 登入信轉回哪裡 | 用開著的網址 | 自動跟著走，但 Supabase 要先允許新網址（步驟 5） |
| Supabase 的 Site URL | 舊網址 | 主人改（步驟 8） |
| MCP 的 OAuth 同意頁 | Site URL 加 `/oauth/consent/` | 改 Site URL 後就是新的。舊的同意頁會帶著請求轉過去 |
| 已經授權的 MCP agent | 網址是 `…supabase.co/functions/v1/mcp` | 網址沒變。官方文件沒寫 Site URL 對舊授權的影響；Auth 的程式裡沒有用到它。切換後要確認（步驟 10） |
| `api`、`mcp` 的允許來源 | `*` | 不用改 |
| `proxy/mcp-worker.js` | 只寫 Supabase 的網址 | 不用改 |
| 連線程式連到哪裡 | Supabase | 不受影響 |
| 連線程式的自動更新 | GitHub 的 `connector-release` 分支 | 不受影響 |
| 連線程式裡的 3 處舊網址（`INSTALL_LINE`、`BOTDLE_INSTALL_URL`、`--web`） | 舊網址 | 舊站還在，所以都有效。搬完再換，見[搬完以後](#搬完以後) |
| 網頁讀最新版本號 | GitHub 的兩個檔案 | 不受影響 |
| 開著沒關的舊網頁 | 用 `vN/` 資料夾 | 資料夾都留著，照常用到重新整理 |
| 裝好的 app 找新版 | 讀舊網址首頁的版本號 | 舊首頁仍有版本號，app 會載入搬家頁 |
| `README.md`（10 處）、`docs/auto-update.md`、`docs/SECURITY.md`、`docs/e2e-encryption.md` | 舊網址 | 搬完再改 |
| `e2e.trial.note`（「網址也還沒換成專用網域」） | 中英文各一句 | 搬完再改 |
| 測試 | 檢查原始碼裡的舊網址 | 不用改。新網址由 `move.test.mjs`、`move.mjs` 檢查 |

`connector/botdle.py` 這次故意不改：`install.sh` 直接從 `main` 下載它，一合併就會影響正式環境。

## 使用者會遇到什麼

| 誰 | 會怎樣 | 要做什麼 |
|---|---|---|
| 所有人 | 新網址要重新登入 | 收信、點連結 |
| 所有人 | 語言、配色、收起的清單回到預設；沒送出的草稿不會跟過去 | 重選；切換前先送出 |
| 裝在主畫面的人 | 舊 app 打開是搬家頁 | 用瀏覽器開新網址，登入，再加一次，然後刪掉舊的 |
| 有 bot 的人 | 沒有變化 | 什麼都不用做 |
| **有 🔒 鑰匙的人** | 私鑰帶不過去 | **切換前確認救援碼**，見下面 |

### 🔒 頻道的私鑰

瀏覽器不讓一個網址讀另一個網址的[儲存空間](https://developer.mozilla.org/en-US/docs/Web/Security/Same-origin_policy)。用**救援碼**帶過去：在新網址登入，按帳號 → 🔒 頻道的鑰匙 → 輸入救援碼。還原的是同一組鑰匙，別人不用重新核對。

技術上舊網頁可以把鑰匙直接交給新網頁，但不建議：舊網址和其他網站共用，多開一條交出私鑰的路，正好是搬家想避開的風險。

**切換前要提醒誰：** 只有開通試用的帳號會有鑰匙。主人在 Supabase → SQL Editor 執行（只讀取）：

```sql
select u.email, u.last_sign_in_at,
       exists (select 1 from public.e2e_identities i where i.user_id = u.id and i.retired_at is null) as has_keys
from private.e2e_people p join auth.users u on u.id = p.user_id
order by has_keys desc, u.email;
```

`has_keys` 是 `true` 的人，請他在舊網址做這件事：

1. 帳號 → 🔒 頻道的鑰匙 → 查看鑰匙 → **確認救援碼對不對**。
2. 打不開或找不到救援碼：按**換一組新的鑰匙**，存好新的救援碼。

切換前要修的舊問題（網頁載入時，🔒 鑰匙的區塊可能不出現，就沒有地方輸入救援碼）已經在 `main` 修好（#198）。提醒大家之前，先確認目前的正式網站已經發佈了這個修正。

沒有先確認的人也有退路：舊網址發現瀏覽器裡有鑰匙，就不會直接轉走，會說明原因，並留一個「打開舊網頁」（`old.html`）。在那裡仍可換新的救援碼。新網址打得開之後，在舊網頁登出，會刪掉留在那裡的鑰匙。

### 給大家的通知（可以直接貼）

> Botdle 要搬到 app.botdle.com。舊網址會自動帶你過去，請重新登入一次。有裝在主畫面的話，請從新網址再加一次。bot 不用動。

> Botdle is moving to app.botdle.com. The old address will take you there; please sign in once more. If you added it to your Home Screen, add it again from the new address. Your bots need nothing.

## 切換步驟

「API」是可以用 Cloudflare API 做，交給 Claude 也行。「主人」是一定要本人在網頁上按。「發佈」是有這個 repo 推送權限的人跑指令。

步驟 1 到 7 不影響任何使用者，可以提早幾天做。**真正切換的是 8 和 9。**

| 步驟 | 誰 | 狀態 |
|---|---|---|
| 1 到 4、6 | API、發佈 | ✅ 2026-12-26 完成。兩個站都再發佈過一次，逐檔比對相同 |
| 5、7、8 | **主人** | 還沒做 |
| 9、10 | 發佈、主人 | 還沒做 |

### 1. 調整 botdle.com 的設定（API，或主人）✅

Cloudflare 有幾個預設功能會改寫網頁，或擋掉安裝指令和 agent：

| 設定 | 改成 | API |
|---|---|---|
| [Always Use HTTPS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/) | 開 | `PATCH /zones/{zone}/settings/always_use_https` `{"value":"on"}` |
| [Email Address Obfuscation](https://developers.cloudflare.com/waf/tools/scrape-shield/email-address-obfuscation/)（會改寫網頁） | 關 | `PATCH /zones/{zone}/settings/email_obfuscation` `{"value":"off"}` |
| [Browser Integrity Check](https://developers.cloudflare.com/waf/tools/browser-integrity-check/)（可能擋 Python 和 curl） | 關 | `PATCH /zones/{zone}/settings/browser_check` `{"value":"off"}` |
| [Bot Fight Mode](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/)、[擋 AI 爬蟲](https://developers.cloudflare.com/bots/additional-configurations/block-ai-bots/)（agent 要讀 `llms.txt`） | 關 | `PUT /zones/{zone}/bot_management` |
| [Web Analytics 自動插入](https://developers.cloudflare.com/speed/observatory/rum-beacon/)（**做完步驟 3 再關**，見下面） | 關 | `PATCH /zones/{zone}/settings/rum` `{"value":"off"}`，再 `POST /accounts/{account}/rum/site_info` `{"zone_tag":"{zone}","auto_install":false}` |

Web Analytics 要等網域有第一筆 DNS 紀錄才會開始插入程式，之前在清單上查不到這個網域。用 `curl` 也看不到，因為它只改瀏覽器收到的網頁。現在每次發佈的最後，指令會用瀏覽器的 User-Agent 再抓一次首頁，和發佈的不一樣就失敗。

- 主人自己按：Cloudflare → botdle.com → **Security → Settings**、**SSL/TLS → Edge Certificates**、**Web Analytics**。
- API 權限：Zone Settings Write、Bot Management Write、Account Settings Write。
- 確認：用 `GET` 讀回來是上面的值；`rum/site_info` 那筆的 `enabled` 是 `false`。
- 退回：改回原值。先把原值記下來。

### 2. 做出兩個新站的分支（發佈）✅

先把發佈用的那份程式碼更新到最新的 `main`。發佈的指令來自手上這份，網址卻讀 `main` 的。

```bash
node scripts/publish-web.mjs publish https://app.botdle.com/
node scripts/publish-web.mjs publish https://botdle.com/
```

- 確認：兩個指令都說「is on the new branch」。GitHub 上多了 `site-app` 和 `site-www`。
- 退回：刪掉這兩個分支。

### 3. 接上 Cloudflare，以後自動上線（主人一次，其餘 API）✅

原本的步驟 6 併到這裡。不需要用 wrangler 登入，推上分支就會上線。

1. **主人：** Cloudflare → Workers & Pages → 建立 `botdle-app`，連 GitHub，選 `weiting-tw/Botdle`。第一次會請你安裝 Cloudflare 的 GitHub app，只給這一個 repo。
2. **API：** 把 `botdle-app` 的正式分支設成 `site-app`：`PATCH /accounts/{account}/builds/workers/{script_tag}`。Build command 留空，Deploy command 是 `npx wrangler deploy`，不要替其他分支建置，不然每個 PR 都會觸發。
3. **API：** 用同樣的設定建立 `botdle-www`，分支是 `site-www`：`POST /accounts/{account}/builds/workers`。

這一步會產生兩筆 DNS 紀錄和憑證，**不要自己先加**：

| 類型 | 名稱 | 值 | 誰加 |
|---|---|---|---|
| Worker（代理，唯讀） | `app` | `botdle-app` | 第一次上線時自動加 |
| Worker（代理，唯讀） | `botdle.com`（`@`） | `botdle-www` | 第一次上線時自動加 |
| AAAA（代理） | `www` | `100::` | 步驟 4 |

不需要 GitHub Pages 的 A、CNAME 或 TXT 紀錄。

- 確認：`curl -I https://app.botdle.com/` 和 `curl -I https://botdle.com/install.sh` 都是 200，前者有 `content-security-policy: frame-ancestors 'self'`。憑證可能要等幾分鐘。
- 接著關掉步驟 1 的 Web Analytics，再跑一次步驟 2 的兩個指令，都說「Published version …」。它會逐檔比對線上的內容，所以也能抓到步驟 1 漏關、會改寫檔案的設定。
- 退回：Workers & Pages → 該 Worker → Settings → Build 按 Disconnect，再到 Domains & Routes 移除網域，或 `DELETE /accounts/{account}/workers/domains/{id}`。

### 4. `www.botdle.com` 轉到 `botdle.com`（API）✅

1. `POST /zones/{zone}/dns_records`：`{"type":"AAAA","name":"www","content":"100::","proxied":true}`。權限 DNS Write。
2. 加一條 [Single Redirect](https://developers.cloudflare.com/rules/url-forwarding/examples/redirect-www-to-root/)：`https://www.*` → `https://${1}`，301，保留 `?`。

- 確認：`curl -I https://www.botdle.com/` 是 301，`location` 是 `https://botdle.com/`。
- 退回：刪掉那條規則和那筆紀錄。

### 5. Supabase 先允許新網址（主人）

Supabase → 專案 botdle → **Authentication → URL Configuration → Redirect URLs**，加兩條，舊的留著：

- `https://app.botdle.com/**`
- `https://app.botdle.com`（**沒有斜線也要加**。少了它，切換前在新網址同意 MCP 連線會被拒，實測）

確認清單裡還有 `https://weiting-tw.github.io/Botdle/**`。切換後，已寄出的登入信要靠它。Site URL 這一步**不要改**。

- 確認：做步驟 7 時能登入。
- 退回：刪掉這兩條。

### 6. 已併到步驟 3 ✅

### 7. 在新網址試用（主人）

用 `https://app.botdle.com/` 走一次，舊網址照常：登入、傳訊息給 bot、預覽一個 PDF、複製一條邀請連結打開、裝到手機主畫面、輸入救援碼打開 🔒。

同一天提醒有 🔒 鑰匙的人，並發出上面的通知。

- 不順就停在這裡，沒有人受影響。

### 8. 切換 Supabase 的 Site URL（主人）

1. **Authentication → URL Configuration → Site URL** 改成 `https://app.botdle.com/`。
2. **Authentication → OAuth Server → Authorization Path** 要是 `/oauth/consent/`。如果裡面有 `/Botdle`，拿掉。

- 確認：從一個 MCP agent 重新登入，瀏覽器打開的是 `https://app.botdle.com/oauth/consent/…`。
- 退回：Site URL 改回 `https://weiting-tw.github.io/Botdle/`，Authorization Path 改回原值。

### 9. 舊網址開始轉過去（發佈）

1. 開一個 PR，把 `scripts/sites.json` 的 `"moved": false` 改成 `true`，合併。同一個 PR 要改 `web/tests/move.test.mjs` 的第一項檢查（`the move has not been made`），它現在守著「還沒搬」，其他項不用動。
2. 把發佈用的那份程式碼更新到最新的 `main`，再發佈舊站。用搬家前的舊程式碼發佈，會把原本的網頁放回去，而且不會說。

```bash
PUBLISH_NEWS='Botdle 搬到 app.botdle.com 了' node scripts/publish-web.mjs publish https://weiting-tw.github.io/Botdle/
```

- 確認：
  - 用沒有 🔒 鑰匙的瀏覽器開舊網址，會到 `app.botdle.com`。
  - 開 `https://weiting-tw.github.io/Botdle/about/`，會到 `botdle.com`。
  - `curl -fsSL https://weiting-tw.github.io/Botdle/install.sh | head -3` 還是安裝程式。
- 退回：`moved` 改回 `false`，合併，再跑同一個發佈指令。幾分鐘後舊網址就是原本的網頁，沒在舊網址登出過的人，登入和鑰匙都還在（實測）。登出過的人，那裡的鑰匙已經刪掉，要重新登入、輸入救援碼。切換期間的 `old.html` 會一起拿掉。再做步驟 8 的退回。資料都在 Supabase，切來切去不會掉。

### 10. 切換後看一天

- 主人在 `app.botdle.com` 看 bot 清單：切換前在線的都還在線。
- 一個原本就授權過的 MCP agent 還能用。
- Supabase → Logs → Auth 沒有一直出現 `unauthorized request origin`。

## 搬完以後

- **每次發佈**跑這兩個：`publish https://app.botdle.com/` 和 `publish https://botdle.com/`。舊站只有 `install.sh`、`llms.txt` 改了才要再發佈。
- 改 README、上面列的文件、`e2e.trial.note`，和 `connector/botdle.py` 的 3 處網址（照平常的方式升版、簽章發佈）。
- **舊站和 `gh-pages` 不要刪。** 裝好的連線程式、舊的邀請連結和別人存的安裝指令都還會用到。
- 大家都搬完後，可以拿掉 `old.html`。拿掉前，先確認有鑰匙的人都在舊網頁登出過。
- 換到新網址的人，在舊網址的登入資料還留在瀏覽器裡（退回時要用）。確定不退回後，讓舊網址的頁面順便清掉：同一個網域下的其他專案也讀得到。
- 在 `old.html` 產生的邀請連結會開到舊網頁。請大家到新網址再產生。

## 測過什麼

- `node web/tests/move.test.mjs`：每個網址發佈出來的檔案、還沒切換時逐位元組不變、發佈到對的分支、舊網址的頁面該轉走還是停下來、切換和切回來。
- `web/tests/move.mjs`（`web/tests/flows.sh` 會跑）：本機三個網址、真的 Supabase、真的瀏覽器。新網址由 Cloudflare 自己的 `wrangler dev` 提供。走過登入信、邀請連結、MCP 的 OAuth、連線程式安裝和自動更新、救援碼、舊網址轉新網址、切回來，並把兩個新站的每個檔案都抓一次來比對。
- 沒辦法在本機測的：真的 DNS 和憑證、Cloudflare 的步驟 1、Workers Builds、iPhone 主畫面 app 開外部網址。所以才有步驟 7。
