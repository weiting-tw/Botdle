# 搬到 botdle.com

**2026-12-26 已經切換：舊網址會轉到 `app.botdle.com` 和 `botdle.com`。** 平常只發佈兩個新站；要[退回](#9-舊網址開始轉過去發佈)才再發佈舊網址，唯一的例外見[搬完以後](#搬完以後)。做到哪裡看[切換步驟](#切換步驟)的狀態表。

查證日期：2026-12-25。標「實測」的是在本機用兩個網址走過，見[最後一節](#測過什麼)。

## 已決定（2026-12-26）

主人都照建議。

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

## 盤點：每一處搬家前後

| 在哪裡 | 搬家前 | 搬家後 |
|---|---|---|
| `web/app.js` 的 `SITE`（安裝和更新指令、給 agent 的那段話） | 舊網址 | 發佈到新網址時自動換成 `https://botdle.com/`，原始碼不用改 |
| `web/about/` 的 `og:url`、`og:image`、登入按鈕 | 舊網址、相對路徑 | 自動換。舊的介紹頁轉到 `botdle.com`，分享預覽還在 |
| 政策和支援頁（`/privacy/`、`/terms/`、`/acceptable-use/`、`/support/`） | `docs/policies/` 填完才有。舊網址、相對路徑 | 自動換，和介紹頁一起放 `botdle.com`。`app.botdle.com` 和舊站的同名網址會轉過去 |
| 短版的隱私權政策和服務條款（`/privacy/`、`/terms/` 和 `/zh-Hant/` 下的兩頁） | 沒有 | 只在 `botdle.com`，`docs/policies/values.json` 的 `short` 填完、完整版還沒好時才有。`app.botdle.com` 的連結直接指過去，所以先發佈 `botdle.com` |
| 第三方授權頁（`/licenses/`）和軟體元件清單（`/licenses/sbom.json`） | 發佈時產生，不用等政策。舊網址、相對路徑 | 和政策頁一樣。`app.botdle.com` 的兩個網址各自轉到 `botdle.com` 的同一個；舊站的頁面會轉過去，清單檔留著 |
| `web/llms.txt`、`web/install.sh` | 舊網址 | 新站的自動換。**舊站的原封不動** |
| `web/index.html`、同意頁的 CSP | `'self'` 加 Supabase | 不用改，沒有寫到網址 |
| `web/icons/site.webmanifest` 的 `id` | `/Botdle/` | 新站是 `/`。瀏覽器當成另一個 app |
| 推播和它的 service worker（`sw.js`） | 只有 `app.botdle.com` 有 | 不用處理，見[推播和登入中的裝置](#推播和登入中的裝置) |
| 登入頁的真人檢查（`/human-check/`） | 沒有 | 只放 `botdle.com`，不和私鑰同一個網址。只有 `app.botdle.com` 和舊網址的登入頁能嵌，發佈時自動填。**這一頁第一次上線時，要先發佈 `botdle.com`，再發佈 `app.botdle.com`** |
| 頻道連結（`#c=…`） | 用開著的網址產生 | 舊連結會轉過去，開到同一個頻道（實測） |
| 邀請連結 | 用開著的網址產生 | 新站產生新連結。舊連結會轉過去，邀請碼還在 |
| 登入信轉回哪裡 | 用開著的網址 | 自動跟著走，Supabase 已經允許新網址（步驟 5） |
| Supabase 的 Site URL | 舊網址 | 主人改好了（步驟 8） |
| MCP 的 OAuth 同意頁 | Site URL 加 `/oauth/consent/` | 新網址的 `/oauth/consent/`。舊的同意頁會帶著請求轉過去 |
| 已經授權的 MCP agent | 網址是 `…supabase.co/functions/v1/mcp` | 網址沒變。官方文件沒寫 Site URL 對舊授權的影響；Auth 的程式裡沒有用到它。正在確認（步驟 10） |
| `api`、`mcp` 的允許來源 | `*` | 不用改 |
| MCP 的網址 | `…supabase.co/functions/v1/mcp` | 新的是 `https://mcp.botdle.com/mcp`，舊的照用。網頁顯示哪一個有自己的開關，見 [MCP 的網址](#mcp-的網址) |
| 連線程式連到哪裡 | Supabase | 不受影響 |
| 連線程式的自動更新 | GitHub 的 `connector-release` 分支 | 不受影響 |
| 連線程式裡的 3 處舊網址（`INSTALL_LINE`、`BOTDLE_INSTALL_URL`、`--web`） | 舊網址 | 舊站還在，所以都有效。跟著下一次升版換，見[搬完以後](#搬完以後) |
| 網頁讀最新版本號 | GitHub 的兩個檔案 | 不受影響 |
| 開著沒關的舊網頁 | 用 `vN/` 資料夾 | 資料夾都留著，照常用到重新整理 |
| 裝好的 app 找新版 | 讀舊網址首頁的版本號 | 舊首頁仍有版本號，app 會載入搬家頁 |
| `README.md`、`docs/auto-update.md`、`docs/SECURITY.md`、`docs/e2e-encryption.md` | 舊網址 | 和切換同一個 PR 改好 |
| `e2e.trial.note`（「網址也還沒換成專用網域」） | 中英文各一句 | 和切換同一個 PR 拿掉 |
| 測試 | 檢查原始碼裡的舊網址 | 不用改。新網址由 `move.test.mjs`、`move.mjs` 檢查 |

`connector/botdle.py` 搬家時故意沒改：`install.sh` 直接從 `main` 下載它，一合併就會影響正式環境。

## 使用者會遇到什麼

| 誰 | 會怎樣 | 要做什麼 |
|---|---|---|
| 所有人 | 新網址要重新登入 | 收信、點連結 |
| 所有人 | 語言、配色、收起的清單回到預設；沒送出的草稿不會跟過去 | 重選；草稿要重打 |
| 裝在主畫面的人 | 舊 app 打開是搬家頁 | 用瀏覽器開新網址，登入，再加一次，然後刪掉舊的 |
| 有 bot 的人 | 沒有變化 | 什麼都不用做 |
| **有 🔒 鑰匙的人** | 私鑰帶不過去 | **在新網址輸入救援碼**，見下面 |

### 🔒 頻道的私鑰

瀏覽器不讓一個網址讀另一個網址的[儲存空間](https://developer.mozilla.org/en-US/docs/Web/Security/Same-origin_policy)。用**救援碼**帶過去：在新網址登入，按帳號 → 🔒 頻道的鑰匙 → 輸入救援碼。還原的是同一組鑰匙，別人不用重新核對。

技術上舊網頁可以把鑰匙直接交給新網頁，但不建議：舊網址和其他網站共用，多開一條交出私鑰的路，正好是搬家想避開的風險。

**要提醒誰：** 設定過 🔒 鑰匙的帳號。主人在 Supabase → SQL Editor 執行（只讀取）：

```sql
select u.email, u.last_sign_in_at
from public.e2e_identities i join auth.users u on u.id = i.user_id
where i.retired_at is null
order by u.email;
```

請他們在新網址輸入救援碼。2026-12-26 以後才設定的人，鑰匙本來就在新網址，不用提醒。打不開或找不到救援碼的話：

1. 用原本的瀏覽器開舊網址。它發現瀏覽器裡有鑰匙，就不會直接轉走，會說明原因，並留一個「打開舊網頁」（`old.html`）。
2. 帳號 → 🔒 頻道的鑰匙 → 查看鑰匙 → **換一組新的鑰匙**，存好新的救援碼，再到新網址輸入。

新網址打得開之後，在舊網頁登出，會刪掉留在那裡的鑰匙。

### 推播和登入中的裝置

兩個都是準備搬家之後才加的，2026-12-26 重新檢查過：

| | 舊網址 | `old.html` | `app.botdle.com` |
|---|---|---|---|
| 推播 | 沒有入口、沒有 `sw.js`，瀏覽器裡也沒有註冊 | 一樣沒有，誰都看不到 | 有，每個人都能用 |
| 登入中的裝置 | 直接轉走，看不到 | 可以用 | 可以用 |

- **舊網址不會有留下來收通知的 service worker。** `gh-pages` 從頭到尾沒有發佈過 `sw.js`，發佈程式也只放進新網址那一份。退回時，在新網址開的通知照常收，點了開新網址。
- **同一個瀏覽器在清單上會有兩列**，新舊網址各一次登入。舊的那列可以登出，但退回時就要重新登入。
- 從新網址登出舊的那列，**不會刪掉舊網址裡的 🔒 鑰匙**。打開舊網頁，登入頁會問要不要刪（實測）。

### 給大家的通知（可以直接貼）

> Botdle 搬到 app.botdle.com 了。舊網址會自動帶你過去，請重新登入一次。有裝在主畫面的話，請從新網址再加一次。bot 不用動。

> Botdle has moved to app.botdle.com. The old address takes you there; please sign in once more. If you added it to your Home Screen, add it again from the new address. Your bots need nothing.

## 切換步驟

「API」是可以用 Cloudflare API 做，交給 Claude 也行。「主人」是一定要本人在網頁上按。「發佈」是有這個 repo 推送權限的人跑指令。

步驟 1 到 7 不影響任何使用者。**真正切換的是 8 和 9。** 步驟都留著，退回或重做時照著看。

| 步驟 | 誰 | 狀態 |
|---|---|---|
| 1 到 4、6 | API、發佈 | ✅ 2026-12-26 完成。兩個站都再發佈過一次，逐檔比對相同 |
| 5、7 | **主人** | ✅ 2026-12-26 完成 |
| 8 | **主人** | ✅ 2026-12-26 完成 |
| 9 | 發佈 | ✅ 2026-12-26 完成，台灣時間約 17:58。三個站都從 `fda6eb49` 發佈：`app`、`www` 是 v90，舊網址是 v118。下面的確認全部通過 |
| 10 | 發佈、主人 | 進行中 |

### 1. 調整 botdle.com 的設定（API，或主人）✅

Cloudflare 有幾個預設功能會改寫網頁，或擋掉安裝指令和 agent：

| 設定 | 改成 | API |
|---|---|---|
| [Always Use HTTPS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/) | 開 | `PATCH /zones/{zone}/settings/always_use_https` `{"value":"on"}` |
| [Email Address Obfuscation](https://developers.cloudflare.com/waf/tools/scrape-shield/email-address-obfuscation/)（會改寫網頁） | 關 | `PATCH /zones/{zone}/settings/email_obfuscation` `{"value":"off"}` |
| [Browser Integrity Check](https://developers.cloudflare.com/waf/tools/browser-integrity-check/)（可能擋 Python 和 curl） | 關 | `PATCH /zones/{zone}/settings/browser_check` `{"value":"off"}` |
| [Bot Fight Mode](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/)、[擋 AI 爬蟲](https://developers.cloudflare.com/bots/additional-configurations/block-ai-bots/)（agent 要讀 `llms.txt`） | 關 | `PUT /zones/{zone}/bot_management` |
| [Web Analytics 自動插入](https://developers.cloudflare.com/speed/observatory/rum-beacon/)（**做完步驟 3 再關**，見下面） | 關 | `PATCH /zones/{zone}/settings/rum` `{"value":"off"}`，再 `POST /accounts/{account}/rum/site_info` `{"zone_tag":"{zone}","auto_install":false}` |

Web Analytics 要等網域有第一筆 DNS 紀錄才會開始插入程式，之前在清單上查不到這個網域。用 `curl` 也看不到，因為它只改瀏覽器收到的網頁。現在每次發佈的最後，指令會用瀏覽器的 User-Agent 再抓一次首頁，和發佈的不一樣就失敗。拿到的如果就是上一版的首頁，會等一下再看，最多 5 分鐘。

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

### 5. Supabase 先允許新網址（主人）✅

Supabase → 專案 botdle → **Authentication → URL Configuration → Redirect URLs**，加兩條，舊的留著：

- `https://app.botdle.com/**`
- `https://app.botdle.com`（**沒有斜線也要加**。少了它，切換前在新網址同意 MCP 連線會被拒，實測）

確認清單裡還有 `https://weiting-tw.github.io/Botdle/**`。已寄出的登入信和 `old.html` 的登入要靠它。Site URL 在步驟 8 才改。

- 確認：做步驟 7 時能登入。
- 退回：刪掉這兩條。

### 6. 已併到步驟 3 ✅

### 7. 在新網址試用（主人）✅

用 `https://app.botdle.com/` 走一次（當時舊網址還沒轉走）：登入、傳訊息給 bot、預覽一個 PDF、複製一條邀請連結打開、裝到手機主畫面、輸入救援碼打開 🔒。

同一天提醒有 🔒 鑰匙的人，並發出上面的通知。

- 不順就停在這裡，沒有人受影響。

### 8. 切換 Supabase 的 Site URL（主人）✅

1. **Authentication → URL Configuration → Site URL** 改成 `https://app.botdle.com/`。
2. **Authentication → OAuth Server → Authorization Path** 要是 `/oauth/consent/`。如果裡面有 `/Botdle`，拿掉。

- 確認：從一個 MCP agent 重新登入，瀏覽器打開的是 `https://app.botdle.com/oauth/consent/…`。
- 退回：Site URL 改回 `https://weiting-tw.github.io/Botdle/`，Authorization Path 改回原值。

### 9. 舊網址開始轉過去（發佈）✅

先做完步驟 8，再做這一步：這樣舊網址轉走時，agent 的同意頁已經在新網址。

1. 合併把 `scripts/sites.json` 的 `"moved"` 改成 `true` 的 PR。只合併不會改變線上的任何東西。
2. 把發佈用的那份程式碼更新到最新的 `main`，依序發佈。用搬家前的舊程式碼發佈，會把原本的網頁放回去，而且不會說。前一個說「Published version …」才跑下一個。**最後一個才是切換。**

```bash
node scripts/publish-web.mjs publish https://app.botdle.com/
node scripts/publish-web.mjs publish https://botdle.com/
PUBLISH_NEWS='Botdle 搬到 app.botdle.com 了' node scripts/publish-web.mjs publish https://weiting-tw.github.io/Botdle/
```

- 確認：
  - 用沒有 🔒 鑰匙的瀏覽器開舊網址，會到 `app.botdle.com`。
  - 開 `https://weiting-tw.github.io/Botdle/about/`，會到 `botdle.com`。
  - `curl -fsSL https://weiting-tw.github.io/Botdle/install.sh | head -3` 還是安裝程式。
  - `curl -s -o /dev/null -w '%{http_code}' https://weiting-tw.github.io/Botdle/sw.js` 是 404。
- 退回：開 PR 把 `moved` 改回 `false`（`move.test.mjs` 的第一項一起改回），合併，再跑上面最後一個指令，不加 `PUBLISH_NEWS`。幾分鐘後舊網址就是原本的網頁，沒在舊網址登出過的人，登入和鑰匙都還在（實測）。登出過的人，那裡的鑰匙已經刪掉，要重新登入、輸入救援碼。切換期間的 `old.html` 會一起拿掉。再做步驟 8 的退回。資料都在 Supabase，切來切去不會掉。

### 10. 切換後看一天（進行中）

- 主人在 `app.botdle.com` 看 bot 清單：切換前在線的都還在線。
- 一個原本就授權過的 MCP agent 還能用。
- Supabase → Logs → Auth 沒有一直出現 `unauthorized request origin`。

## MCP 的網址

**結果：** 新的是 `https://mcp.botdle.com/mcp`，由 `proxy/mcp-worker.js`（Cloudflare Worker）轉給原本的函式。舊的 `https://rccnjvmhmorgtmeymwti.supabase.co/functions/v1/mcp` 照常可用，接好的 bot 不用改。

**為什麼：** 以後後端換地方，只改 Worker 裡的一行，用新網址的 bot 不用重接。使用者看到的也是 Botdle 的名字。登入時瀏覽器還是會經過一下 `supabase.co`，那是登入伺服器。

設定在 `scripts/sites.json` 的 `mcp`。`"shown": false` 時，網頁和 `llms.txt` 顯示舊的。這和 `"moved"` 是兩個開關，可以分開切。

### 誰要做什麼

| 誰 | 會怎樣 |
|---|---|
| 已經接上的 bot | 不用動 |
| 新接的 bot | 照網頁顯示的新網址 |
| 自己把網址改成新的人 | agent 會當成新的伺服器，要再登入一次，頻道裡會**多一個 bot**，舊的要自己撤銷。所以不要請大家改。填 `bdl_…` token 的不會多，直接改就好 |

### 步驟

M1 到 M3 不影響任何人。**M4 才會讓網頁顯示新網址。** M1 和 M3 已經完成（2026-12-26）：用 Claude 從新網址登入成功，也列得出頻道。

**M1. 放上 Worker（API）。** Token 權限：Workers Scripts Write、Workers Routes Write。`$ACCOUNT` 是帳號 ID，`$ZONE` 是 botdle.com 的 zone ID。在最新 `main` 的 repo 根目錄執行：

```bash
API=https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/workers
AUTH="Authorization: Bearer $CLOUDFLARE_API_TOKEN"

# 1. 上傳程式。這時還沒有網址
curl -X PUT "$API/scripts/botdle-mcp" -H "$AUTH" \
  -F 'metadata={"main_module":"mcp-worker.js","compatibility_date":"2026-12-01","keep_bindings":["plain_text"]};type=application/json' \
  -F 'mcp-worker.js=@proxy/mcp-worker.js;type=application/javascript+module'

# 2. 關掉 workers.dev 的網址，只留自己的
curl -X POST "$API/scripts/botdle-mcp/subdomain" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"enabled":false,"previews_enabled":false}'

# 3. 接上網址，DNS 紀錄和憑證會自動建立
curl -X PUT "$API/domains" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"hostname":"mcp.botdle.com","service":"botdle-mcp","zone_id":"'"$ZONE"'","zone_name":"botdle.com"}'
```

每個都要回 `"success": true`。用到的 API：[上傳](https://developers.cloudflare.com/workers/platform/infrastructure-as-code/#multipartform-data-upload-api)、[workers.dev](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/subdomain/methods/create/)、[網址](https://developers.cloudflare.com/api/resources/workers/subresources/domains/methods/update/)。有 wrangler 登入的電腦，也可以用 `cd proxy && npx wrangler@4 deploy` 一次做完。

DNS 不要自己先加：

| 類型 | 名稱 | 值 | 誰加 |
|---|---|---|---|
| Worker（代理，唯讀） | `mcp` | `botdle-mcp` | 上面第 3 個指令 |

[步驟 1](#1-調整-botdlecom-的設定api或主人) 的 Browser Integrity Check 和 Bot Fight Mode 要是關的，它們會擋 agent。

- 確認：
  - `curl https://mcp.botdle.com/.well-known/oauth-protected-resource/mcp`，`resource` 是 `https://mcp.botdle.com/mcp`。憑證可能要等幾分鐘。
  - `curl -i -X POST https://mcp.botdle.com/mcp` 是 401，`www-authenticate` 指到上面那個網址。
  - `curl -s -o /dev/null -D - -X POST https://mcp.botdle.com/mcp -H 'Authorization: Bearer bdl_x' -d '{}'` 有 `x-sb-edge-region: ap-northeast-1`：每次呼叫都在資料庫旁邊執行。
  - `https://mcp.botdle.com/` 是一頁說明，`https://mcp.botdle.com/favicon.ico` 是 Botdle 的圖示。
- 退回：
  - **還沒有 bot 用新網址時**，整個移除：`GET "$API/domains?hostname=mcp.botdle.com"` 找到 id，`DELETE "$API/domains/{id}"`，再 `DELETE "$API/scripts/botdle-mcp"`。
  - **已經有 bot 在用時**，網址不能移除，移除了它們就連不上。只換回上一版程式：從舊的 commit 再做一次第 1 個指令，或 Workers & Pages → `botdle-mcp` → Deployments → 上一版 → Rollback。

**M2. 看現在的用量（主人）。** Supabase → Edge Functions → `mcp` → Invocations，看一天幾次，和下面的上限比。

**M3. 用新網址接一個 bot（主人）。** ✅ 在平常用的 agent 新增 MCP 伺服器，填新網址，按「允許」，請它列出頻道。同意頁會在 `app.botdle.com`。

- 確認：agent 說得出頻道的名字，bot 清單多了一個。試完撤銷它。
- 不順就停在這裡，沒有人受影響。

**M4. 網頁改顯示新網址（發佈）。** 開一個 PR，把 `"shown"` 改成 `true`，並把 `README.md`「Connect an MCP agent」的網址換掉（沒換，`mcp-address.test.mjs` 會失敗）。合併後發佈 `app.botdle.com` 和 `botdle.com`；舊網址也發佈一次，那裡的 `llms.txt` 才會更新。

- 確認：網頁「新增 bot」→ MCP 顯示新網址；`llms.txt` 也是。
- 退回：`"shown"` 改回 `false`，README 改回，再發佈。**已經用新網址接上的 bot 還要靠 Worker，不要移除它。**

以後改了 `proxy/`，要再跑一次 M1 的第 1 和第 2 個指令，它不會自動上線。

### OpenAI 的網域驗證

OpenAI 會讀 `https://mcp.botdle.com/.well-known/openai-apps-challenge`，確認網址是我們的。內容放在 Worker 變數 `OPENAI_APPS_CHALLENGE`，不寫進 repo。沒設時是 404。

先部署有這條路徑的 Worker（M1 的第 1 和第 2 個指令），再設變數。

- **設定（主人）：** Cloudflare → Workers & Pages → `botdle-mcp` → Settings → Variables and Secrets → 新增，類型選 Text，名稱 `OPENAI_APPS_CHALLENGE`，值貼上平台給的字串，再按 Deploy。
- **確認：** `curl -i https://mcp.botdle.com/.well-known/openai-apps-challenge` 是 200、`text/plain`，內容和平台給的完全一樣。
- **移除：** 在同一個地方刪掉變數，再按 Deploy。同一個 `curl` 會回到 404。

重新部署不會清掉它：M1 的指令有 [`keep_bindings`](https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/)，wrangler 的設定有 [`keep_vars`](https://developers.cloudflare.com/workers/wrangler/configuration/)。

### 免費方案夠不夠

- Worker 每個帳號[每天 100,000 次](https://developers.cloudflare.com/workers/platform/limits/#daily-requests)，台灣時間早上 8 點歸零。網頁和介紹頁是靜態檔案，不算在內。
- **先用完的會是 Supabase**：免費方案的 Edge Functions 每月 500,000 次，平均一天約 16,000 次，`api` 和 `mcp` 一起算，只有 Worker 上限的六分之一。
- 粗估一個 bot 醒來一次約 6 次請求（連線、列工具、讀訊息、回覆）：

| 用法 | 一個 bot 一天 | Worker 夠幾個 | Supabase 夠幾個 |
|---|---|---|---|
| 每小時檢查 | 約 150 次 | 約 690 個 | 約 110 個 |
| 每 5 分鐘檢查 | 約 1,700 次 | 約 58 個 | 約 9 個 |
| 每分鐘檢查 | 約 8,600 次 | 約 11 個 | 約 1 個 |

這是推算，不是正式環境的數字，所以有步驟 M2。

**Worker 超過時：** Cloudflare 會回自己的[錯誤 1027](https://developers.cloudflare.com/workers/platform/limits/#daily-requests)，用新網址的 bot 到早上 8 點前都連不上。訊息留在 Botdle，恢復後讀得到，不過等太久的會先顯示逾時。舊網址、網頁和裝了連線程式的 bot 不受影響。升級 [Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) 每月 5 美元，含 1,000 萬次。

### 連線會不會斷、來源 IP

- **在哪裡執行：** Worker 轉送時指定 `x-region: ap-northeast-1`，和資料庫同一區。[指定以後](https://supabase.com/docs/guides/functions/regional-invocation)，那一區故障時不會自動換區；資料庫也在那裡，換了也沒用。要拿掉，刪掉 `proxy/mcp-worker.js` 裡用到 `REGION` 的兩行，再部署一次。直接用 Supabase 舊網址的 bot 不受影響，仍在離它近的地方執行。
- **長時間的連線：** 使用者還連著，Worker 就[沒有時間上限](https://developers.cloudflare.com/workers/platform/limits/#duration)。例外是 Cloudflare 更新執行環境時，舊連線有 20 分鐘可以收尾。`mcp` 函式現在每次都是一問一答，沒有長時間的串流，實際上先碰到的是 Supabase 函式自己的時限。
- **大檔案：** 一次最多 [100 MB](https://developers.cloudflare.com/workers/platform/limits/#request-and-response-limits)。`attach_file` 最大 10 MB。
- **來源 IP：** `mcp` 函式沒有用 IP 限流或鎖定，都是認 token，所以不會把大家算成同一個人。Worker 會拿掉呼叫的人自己寫的 IP 標頭。以後函式要是用到 IP，測試會失敗：經過 Worker 之後，Supabase 看到的[都是同一個 Cloudflare 位址](https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-connecting-ip-in-worker-subrequests)，得先讓 Worker 用只有兩邊知道的密鑰把真的 IP 帶過去。

### 連線程式的網址：這次不動

連線程式連的是 `https://rccnjvmhmorgtmeymwti.supabase.co`（`connector/botdle.py` 的 `DEFAULT_HUB`）。配對時，網址會和 token 一起存進每個 bot 的設定檔，之後都用存的那個。

以後要換時：

1. 先讓新網址（例如 `api.botdle.com`）轉給現在的後端，舊的照用。連線程式除了 `functions/v1/api`，還會直接讀 `rest/v1`，兩個都要轉。
2. 發佈新版連線程式：新接的 bot 存新網址，已經裝好的把設定檔裡的舊網址換成新的。
3. **不用重新配對。** token 是後端認的，和網址無關，只要資料一起搬過去就有效。
4. 沒開自動更新的 bot 要手動更新一次。所以要等它們都換完，才能關掉舊後端。

連線程式問得比 MCP 勤很多，全部經過 Worker 會超過免費的每天 100,000 次，到時要先算用量。

## 搬完以後

- **每次發佈**跑這兩個：`publish https://app.botdle.com/` 和 `publish https://botdle.com/`。舊站平常不用發佈，除非要退回，`install.sh`、`llms.txt` 改了，或[搜尋引擎的開關](#給搜尋引擎看的內容)改了。
- 改 `connector/botdle.py` 的 3 處網址，跟著下一次升版、簽章一起發佈。
- **舊站和 `gh-pages` 不要刪。** 裝好的連線程式、舊的邀請連結和別人存的安裝指令都還會用到。
- 大家都搬完後，可以拿掉 `old.html`。拿掉前，先確認有鑰匙的人都在舊網頁登出過。
- 換到新網址的人，在舊網址的登入資料還留在瀏覽器裡（退回時要用）。確定不退回後，讓舊網址的頁面順便清掉：同一個網域下的其他專案也讀得到。
- 在 `old.html` 產生的邀請連結和頻道連結會開到舊網頁。請大家到新網址再複製。

## 給搜尋引擎看的內容

開關是 `scripts/sites.json` 裡 `www` 的 `"search"`。打開時，發佈會多做這些，由 `scripts/pages.mjs` 和 `scripts/sites.mjs` 產生：

- `botdle.com/` 是英文，打開後照讀者選的語言或裝置的語言顯示；`botdle.com/zh-Hant/` 固定是中文。文字都直接寫在 HTML 裡，來源只有 `web/locales/`。少了任何一句，發佈會停下來，線上不變。
- `botdle.com/guides/<名稱>/` 和 `botdle.com/zh-Hant/guides/<名稱>/` 是使用指南，由 `scripts/guides.mjs` 從 `docs/guides/` 產生，介紹頁最下面有連結。
- `botdle.com/pricing/` 和 `botdle.com/zh-Hant/pricing/` 是價格頁，由 `scripts/pricing.mjs` 產生，數字在 `scripts/pricing/plans.json`，介紹頁最上面和最下面都有連結。
- `botdle.com` 有 `robots.txt` 和 `sitemap.xml`。還沒上線的政策頁不會列進去，上線後自動加入。
- `app.botdle.com` 每個回應都帶 `X-Robots-Tag: noindex`，不出現在搜尋結果。**不要用 `robots.txt` 擋 `app.botdle.com`**，也不要在 Cloudflare 開會擋它的設定：擋了，搜尋引擎就讀不到 noindex。
- 舊網址的主頁告訴搜尋引擎，正式的頁面是 `botdle.com`。人還是一樣轉到 `app.botdle.com`。

合併後，先在跑指令的那份 repo 更新到最新的 `main`（`git switch main && git pull`），因為發佈用的是那份的程式。再依序發佈。舊網址的頁面也變了，所以**這次要多發佈一次舊網址**，之後照平常的做法：

```bash
node scripts/publish-web.mjs publish https://app.botdle.com/
node scripts/publish-web.mjs publish https://botdle.com/
node scripts/publish-web.mjs publish https://weiting-tw.github.io/Botdle/
```

- 確認：
  - `curl -s https://botdle.com/zh-Hant/ | grep '<h1>'` 看得到中文標題。
  - `curl -sI https://app.botdle.com/ | grep -i x-robots-tag` 是 `noindex`，`curl -sI https://botdle.com/` 沒有這一行。發佈程式也會檢查，不對就停下來說明。
  - `curl -s https://botdle.com/robots.txt | grep '^Sitemap: https://botdle.com/sitemap.xml'` 找得到那一行（退回後應該找不到），`https://botdle.com/sitemap.xml` 打得開。只看 `robots.txt` 打不打得開不準：沒有我們的檔案時，Cloudflare 會給它自己的。Cloudflare 在前面加的幾行，發佈時會略過；如果那幾行擋了搜尋引擎，發佈會停下來並印出來。
  - `curl -s https://app.botdle.com/robots.txt` 沒有對 `*` 或搜尋引擎寫 `Disallow: /`。
- 退回：開 PR 把 `"search"` 改成 `false`（`pages.test.mjs` 的第一項一起改），合併，再跑上面三個指令。`/zh-Hant/`、`/guides/`、`/pricing/`、`robots.txt`、`sitemap.xml` 會拿掉，app 的 noindex 也會拿掉。搜尋結果要等搜尋引擎下次來才會變。**不要直接 revert 那些 PR**：舊的發佈程式不認得新的頁面和檔案，已經上線的會留著。

## 測過什麼

- `node web/tests/move.test.mjs`：每個網址發佈出來的檔案、還沒切換時逐位元組不變、發佈到對的分支、舊網址的頁面該轉走還是停下來、切換和切回來。
- `node web/tests/pages.test.mjs`：給搜尋引擎看的中英文頁面、`sitemap.xml`、`robots.txt`、noindex，以及開關關掉後都拿掉。
- `node web/tests/guides.test.mjs`：使用指南的中英文頁面和連結、文中的按鈕名稱和數字和產品一致、發佈和拿掉。
- `node web/tests/pricing.test.mjs`：價格頁的中英文頁面，以及數字和 migration 一致。
- `web/tests/move.mjs`（`web/tests/flows.sh` 會跑）：本機三個網址、真的 Supabase、真的瀏覽器。新網址由 Cloudflare 自己的 `wrangler dev` 提供。走過登入信、邀請連結、MCP 的 OAuth、連線程式安裝和自動更新、救援碼、頻道連結、推播只在新網址、登入中的裝置、舊網址轉新網址、切回來，並把兩個新站的每個檔案都抓一次來比對。
- 沒辦法在本機測的：真的 DNS 和憑證、Cloudflare 的步驟 1、Workers Builds、iPhone 主畫面 app 開外部網址。所以才有步驟 7。
