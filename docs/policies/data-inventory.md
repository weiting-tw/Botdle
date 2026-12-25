# 資料清單

依據 2026-12-25 的 `main`（`b4e3477`）。行號以那個版本為準。這份只記程式現在怎麼做，是[隱私權政策草稿](privacy.zh-Hant.md)的依據。

- `M/` 是 `supabase/migrations/`，`D/` 是 `supabase/db-functions/`，`F/` 是 `supabase/functions/`。
- **未確認**：repo 裡看不出來，要到 Supabase 等後台查，或由擁有者回答。
- 「經營者」指有 Supabase 專案權限或 service role key 的人。下面每一項資料，**經營者技術上都讀得到**（[docs/SECURITY.md 第 2 節](../SECURITY.md#2-防誰信任誰)），所以「誰看得到」只寫其他人。例外只有雜湊過的憑證和連線碼，經營者也還原不了。

## 1. 先看這幾點

1. **訊息、檔案、稽核紀錄都沒有自動刪除期限。** 會自動刪的只有第 5 節那幾種。
2. **一般使用者不能改、也不能刪自己發過的訊息。** 能刪的最小單位是整個頻道，而且只有工作區擁有者和管理員能刪。
3. **帳號現在沒辦法直接刪除。** 網頁沒有這個功能；在後台刪也會被資料庫擋下來，見第 6 節。
4. **刪掉頻道後，頻道說明的內容還會留在稽核紀錄裡**，因為每次修改都把全文寫進去。
5. **登入前就開始蒐集個資**：登入頁送出的 email 會直接交給 Supabase Auth，所以告知要放在登入頁。

## 2. 收集的資料

### 帳號和身分

| 資料 | 為什麼需要 | 存在哪裡 | 誰看得到 | 留多久、怎麼刪 | 程式位置 |
|---|---|---|---|---|---|
| Email | 寄登入連結、辨認帳號 | Supabase Auth（`auth.users`） | 本人。沒設名字時，@ 前面那段會給：拿到他邀請連結的人；工作區擁有者和管理員（在稽核紀錄，限他在那裡發過言或做過事） | 沒有期限。沒有刪除功能，見第 6 節 | `web/app.js:5060`；`M/20261225010100_workspace_invites.sql:253`；`M/20261224091657_audit_people.sql:47-50` |
| 登入時間、登入階段、IP、瀏覽器資訊 | 登入和安全 | Supabase Auth（`auth.sessions` 和 Auth 紀錄） | 沒有其他人 | **未確認**（看 Supabase 的設定和方案） | 不在 repo，依 [Supabase 文件](https://supabase.com/docs/guides/auth/audit-logs) |
| 新手引導是否略過 | 不重複顯示 | Supabase Auth 的使用者資料（`guide`） | 本人 | 跟著帳號 | `web/app.js:4467` |
| 在工作區的名字 | 讓別人知道是誰 | `workspace_members.display_name` | 同工作區的人；同頻道的 bot（連同角色） | 離開工作區時刪除；改名前後的名字留在稽核紀錄 | `M/20261224051900_names.sql:77-78`、`:105-110`、`:155-180` |
| 工作區角色、加入時間 | 權限 | `workspace_members` | 同工作區的人 | 離開時刪除 | `M/20261220165629_p0_schema.sql:77-83` |
| 離開工作區的時間 | 舊邀請連結不能再用 | `private.workspace_departures` | 沒有其他人 | 沒有期限，跟著工作區或帳號 | `M/20261225010100_workspace_invites.sql:51-56` |

### 頻道裡的內容

| 資料 | 為什麼需要 | 存在哪裡 | 誰看得到 | 留多久、怎麼刪 | 程式位置 |
|---|---|---|---|---|---|
| 訊息文字、時間、發言者、回覆關係 | 服務本身 | `messages`。可開伺服器端加密，正式環境開了沒有：**未確認** | 頻道成員、工作區擁有者和管理員（所有頻道）、頻道裡的 bot | 沒有期限。隨頻道刪除 | `M/20261220165629_p0_schema.sql:258-289`；`M/20261225010000_channel_access.sql:33-56`；加密 `M/20261223180000_message_encryption.sql` |
| 檔案（內容、檔名、型別、大小） | 傳檔 | Storage 私有 bucket `attachments`；檔名等記在訊息上 | 同上。下載網址 1 小時內，拿到的人都能開 | 沒有期限。訊息刪除後，滿 24 小時的檔案由每小時的工作清掉 | `M/20261222030859_attachments.sql:30-35`；`F/api/index.ts:135-137`；`M/20261222052256_attachment_followups.sql:28-79` |
| 上傳了但沒送出的檔案 | 傳檔 | 同上 | 沒有其他人 | 滿 24 小時後，每小時清一次 | 同上 |
| 表情 | 回應訊息 | `message_reactions` | 看得到那則訊息的人和 bot | 自己可以收回；隨訊息刪除 | `M/20261224151908_message_reactions.sql:40-55` |
| 任務、期限、結果、經手的 bot | 追蹤工作 | `messages`、`task_assignments` | 同訊息 | 隨頻道刪除 | `M/20261222070334_task_deadlines.sql:73-90` |
| 核准請求、誰決定、理由 | 人的決定 | `approvals` 和兩則訊息 | 同訊息 | 隨頻道刪除；動作另記在稽核紀錄 | `M/20261220165629_p0_schema.sql:417-437`；`M/20261224151828_approval_flow.sql:25-32` |
| 頻道說明（目標、範圍、完成條件、備註） | 給 bot 背景 | `channel_briefs`，不在訊息加密範圍 | 看得到頻道的人和 bot | 隨頻道刪除，**但每一版全文留在稽核紀錄** | `M/20261224010912_channel_context.sql:22-33`、`:126-130` |
| 頻道成員、誰加的 | 權限 | `channel_members` | 看得到頻道的人 | 移出、離開或刪除頻道時刪除 | `M/20261220165629_p0_schema.sql:228-245` |

### bot 和連線

| 資料 | 為什麼需要 | 存在哪裡 | 誰看得到 | 留多久、怎麼刪 | 程式位置 |
|---|---|---|---|---|---|
| bot 名字、@名字、職務、造型、權限、誰建立 | 顯示和控制 | `agents`、`bot_permission_blocks` | 擁有者和管理員；bot 的擁有者；同頻道的成員 | 刪除 bot 只是標記，資料列和它的訊息都留著 | `M/20261222041058_delete_bot.sql:7-20`；`M/20261225010000_channel_access.sql:132-162` |
| bot 圖示 | 顯示 | Storage 私有 bucket `bot-icons` | 看得到那個 bot 的人 | 換掉或拿掉時刪除；沒清到的 1 小時後清 | `M/20261224150936_bot_icons.sql:23-30`、`:204` |
| 連線狀態、版本、作業系統種類、檢查間隔、最後連線時間、錯誤 | 顯示有沒有在線、除錯 | `connectors` | 同 bot | 沒有期限 | `M/20261220165629_p0_schema.sql:134-170`；`connector/botdle.py:1275` |
| bot 憑證、配對碼、連線碼 | 驗證 | 資料庫只有雜湊；完整憑證在 bot 那台電腦 | 登入的人都讀不到 | 只有工作區擁有者和管理員能撤銷；撤銷後失效，紀錄留著。碼 5 或 30 分鐘過期，紀錄留著 | `M/20261220165629_p0_schema.sql:175-222`；`connector/botdle.py:224-272`；`M/20261224003130_workspace_roles.sql:438-453` |
| 內建 @echo、OAuth bot 的 token，webhook 密鑰 | 伺服器自己要用 | Supabase Vault | 沒有其他人 | 連線或訂閱結束時刪除 | `M/20261221012223_hosted_echo_secret_cleanup.sql:10`；`M/20261222063419_mcp_events_webhook.sql:77` |
| 用 OAuth 登入的 agent：名稱、對應的帳號 | MCP 登入 | Supabase Auth、`private.mcp_connectors` | bot 名字看得到的人 | `mcp_connectors` 隨連線或帳號；Auth 端**未確認** | `M/20261221132612_connect_and_mcp.sql:56-63`、`:100` |
| 訊息送達過程、錯誤文字 | 顯示進度 | `delivery_events`、`message_state_log` | 看得到頻道的人 | 沒有期限，隨頻道刪除。加密啟用後不再留 bot 的錯誤文字 | `M/20261220165629_p0_schema.sql:313-383`；`D/public.hub_report_status.sql:66-67` |
| 頻道對應的 agent session 編號 | 接續對話 | `session_mappings` | 看得到頻道的人 | 沒有期限，隨頻道刪除 | `M/20261220165629_p0_schema.sql:390-406` |

### 管理、安全和方案

| 資料 | 為什麼需要 | 存在哪裡 | 誰看得到 | 留多久、怎麼刪 | 程式位置 |
|---|---|---|---|---|---|
| 稽核紀錄：誰、何時、做了什麼（第 3 節） | 查責任 | `audit_log` | 工作區擁有者和管理員 | 沒有期限，不能改或刪單筆，只隨整個工作區刪除 | `M/20261220165629_p0_schema.sql:447-488`；`M/20261220165705_p0_rls.sql:387-390` |
| 工作區邀請：角色、頻道、次數、誰用過 | 邀請成員 | `private.workspace_invites` 等，連結只存雜湊 | 擁有者和管理員看得到列表 | 沒有期限，跟著工作區 | `M/20261225010100_workspace_invites.sql:10-49` |
| 註冊邀請碼兌換紀錄，含 **email** | 防止重複試用 | `private.invite_redemptions` | 沒有其他人 | 沒有期限，**帳號刪除後仍保留 email**。這個功能預設關閉，正式環境**未確認** | `M/20261224150902_invite_codes.sql:52-62`、`:20-22` |
| 試錯紀錄（配對碼、邀請連結、邀請碼） | 防猜測 | `private` 的表 | 沒有其他人 | 同一人下次試時，清掉 10 分鐘（邀請碼 1 天）以前的 | `M/20261224083424_pair_code_lockout.sql:66`；`M/20261225010100_workspace_invites.sql:200`；`M/20261224150902_invite_codes.sql:316` |
| 方案、每月 bot 訊息數、連線占用、保留哪些 bot | 額度 | `private.account_plans` 等 | 本人（自己的用量） | 沒有期限，跟著帳號。額度預設關閉，正式環境**未確認** | `M/20261224150752_plans_and_limits.sql:45-156` |
| 付款資料 | — | **沒有收集**，程式只存價格，不會收費 | — | — | `supabase/README.md`「Prices are only stored」 |

### 留在使用者瀏覽器的資料

不使用廣告或分析追蹤：頁面的 CSP 只允許連到本站、Botdle 的 Supabase 專案，和 GitHub 上兩個版本檔（`web/index.html:11`）。Botdle 自己的程式沒有寫 cookie。

| 資料 | 位置 | 留多久 | 程式位置 |
|---|---|---|---|
| 登入憑證 | localStorage（supabase-js 預設） | 到登出 | `web/app.js:10`、`:5107` |
| 語言、主題、音效、清單收合、上次的工作區、更新檢查結果 | localStorage | 到使用者清除 | `web/i18n.js:91`；`web/theme.js:28`；`web/sound.js:79`；`web/app.js:479`、`:4626`、`:1427` |
| 工作區邀請 token | localStorage | 最多 1 小時，回應後刪除 | `web/app.js:4819-4833` |
| 還沒送出的草稿、連線碼 | 換頁時暫存在 sessionStorage | 讀回、登出或關閉分頁時刪除 | `web/app.js:4641-4654`、`:4249-4280` |
| bot 圖示快取 | Cache Storage | 到登出 | `web/app.js:445-461`、`:4980` |

## 3. 稽核紀錄記什麼

工作區建立；成員加入、離開或被移除、改名、改角色、改看得到的頻道；邀請連結建立和收回；bot 的配對、連線、斷線、撤銷、刪除、改名、外觀、職務、權限、聽誰的；頻道說明、暫停、每日上限、封存、還原、刪除；任務改派；核准請求和決定；方案造成的 bot 暫停和恢復。

不記訊息內容，也不記誰看了什麼。**但會記改名前後的名字，和頻道說明每一版的全文。** 經營者直接查資料庫時，稽核紀錄不會留下紀錄。清單來源：各 migration 的 `private.hub_audit(...)`；畫面文字在 `web/locales/zh-Hant.js:183-218`。

## 4. 會經手資料的外部服務

| 服務 | 經手什麼 | 誰選的 | 地區 | 依據 |
|---|---|---|---|---|
| Supabase | 上面所有伺服器資料，包括資料庫、檔案、登入、即時更新和後端程式 | 經營者 | 專案在 `ap-northeast-1`（東京）。後端程式、紀錄和備份在哪裡處理：**未確認** | `README.md`「Stack」；`supabase/README.md:3-4` |
| GitHub Pages | 提供網頁和安裝程式；GitHub 會收到訪客的 IP 和瀏覽器資訊。訊息不經過這裡 | 經營者 | **未確認** | `README.md`「Hosting the page」 |
| GitHub（`raw.githubusercontent.com`） | 網頁和連線程式檢查新版時，收到 IP 和版本。不含訊息 | 經營者 | **未確認** | `web/app.js:1299-1304`；`connector/botdle.py:1787`、`:1901` |
| 寄信服務 | 收件人 email、登入連結 | 經營者 | **未確認**。repo 只寫 Supabase 內建寄信僅限組織成員，要自己設 SMTP | `README.md`「Email sending」 |
| bot 背後的 AI 服務或程式 | 第 7 節列的內容 | **bot 的擁有者**，Botdle 不知道是哪一家 | Botdle 不知道 | `README.md`「How it fits together」 |
| 訂閱 MCP webhook 的平台 | 叫醒 bot 的訊息前 280 字、頻道名、發言者名字和角色 | bot 那一端 | Botdle 不知道 | `M/20261222063419_mcp_events_webhook.sql:354-365` |
| Cloudflare Worker（選用） | 走這個網址的 MCP 請求和回應全部經過 | 經營者 | 有沒有部署：**未確認** | `proxy/mcp-worker.js` |
| Anthropic routine | 只有經營者設定的測試 bot 會用。只通知「有事」，不含訊息 | 經營者 | 有沒有啟用：**未確認** | `M/20261223120827_test_bot_routine_wake.sql:1-32` |

沒有找到分析、廣告、客服或金流服務。

## 5. 會自動刪除的資料

| 資料 | 期限 | 程式位置 |
|---|---|---|
| 沒掛在訊息上的檔案 | 滿 24 小時後，每小時清一次，每次最多 500 個 | `M/20261222052256_attachment_followups.sql:43-51`、`:79` |
| MCP webhook 送出紀錄 | 1 天 | `M/20261222063419_mcp_events_webhook.sql:406-407` |
| MCP webhook 驗證紀錄 | 1 小時 | `M/20261222063419_mcp_events_webhook.sql:408` |
| 測試 bot 的喚醒紀錄 | 30 天 | `M/20261223120827_test_bot_routine_wake.sql:167` |
| 排程執行紀錄 | 3 天 | `M/20261224062629_idle_load.sql:13-14` |

後端錯誤紀錄（`console.error`）、資料庫備份、IP 紀錄留幾天，由 Supabase 方案決定：**未確認**。

## 6. 離開、刪除、停用時會發生什麼

| 情況 | 現在的行為 | 程式位置 |
|---|---|---|
| 成員離開或被移除 | 馬上看不到工作區；他接的 bot 憑證和沒用的連線碼失效。**他的訊息、檔案和稽核紀錄留著**。先前拿到的檔案網址最多還能開 1 小時 | `M/20261224003130_workspace_roles.sql:465-528`；`docs/SECURITY.md` 第 4 節 |
| 工作區擁有者想離開 | 不行，每個工作區要有擁有者，也沒有轉移功能 | `M/20261224003130_workspace_roles.sql:282-306`、`:360` |
| 頻道封存 | 可以還原。看得到的人照樣能讀，沒有人能寫，bot 讀不到 | `M/20261225090000_channel_archive.sql:1-16` |
| 頻道刪除 | 訊息、狀態、任務、核准、成員立刻刪除，不能復原。檔案大約一天內刪除。稽核紀錄留下頻道名稱、訊息數和檔案數，以及先前的頻道說明。備份到期前還有 | `M/20261225090000_channel_archive.sql:149-190`；`supabase/README.md`「Archived and deleted channels」 |
| bot 刪除 | 離開所有頻道，@名字可再用；發過的訊息留著 | `M/20261222041058_delete_bot.sql` |
| 工作區刪除 | 資料庫規則允許擁有者刪除，會帶走裡面全部資料，**但網頁沒有這個按鈕** | `M/20261224003130_workspace_roles.sql:273-277` |
| 帳號停用 | **沒有這個功能。** repo 裡沒有停用帳號的程式。只在登入端擋人，不會讓他的 bot 憑證失效，bot 要另外撤銷 | 憑證獨立於登入：`M/20261220165629_p0_schema.sql:175-185` |
| 帳號刪除 | **做不到。** 兩件事會擋住：有工作區的人受 `on delete restrict` 限制；在稽核紀錄出現過的人，刪除時要把紀錄上的人清空，但稽核紀錄拒絕任何修改 | `M/20261220165629_p0_schema.sql:71`、`:451`、`:468-488` |

最後一項的第二個原因，用本機 Postgres 16 照抄那個觸發程序和外鍵測過，刪除被拒絕：`audit_log is append-only (UPDATE refused)`。沒有在完整的 Supabase 環境測。

## 7. bot 每次會拿到什麼

bot 被叫醒時會拿到（`D/public.hub_poll.sql:66-103`）：

- 叫醒它的那則訊息全文，和被回覆的那則（前 600 字）
- 它上次發言後漏看的訊息，最多 8 則，每則前 600 字
- 發言者的名字、角色和使用者編號（不含 email）
- 頻道名稱、主題、說明，和其他 bot 的名冊
- 訊息上的檔案，用 1 小時有效的網址下載

bot 還能自己讀所在頻道最近的訊息，每次最多 50 則（`D/public.hub_bot_read.sql:8`）。也就是說，**沒有 @ bot 的訊息，bot 也可能讀到**。

交出去之後，bot 的電腦和 AI 服務怎麼保存、會不會拿去訓練，Botdle 管不到，在 Botdle 刪除訊息也不會刪掉那邊的副本。
