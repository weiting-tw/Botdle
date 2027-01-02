# 資料清單

依據 2026-12-26 的 `main`（`38eb3ad`）。行號以那個版本為準。這份只記程式現在怎麼做，是[隱私權政策草稿](privacy.zh-Hant.md)的依據。

- `M/` 是 `supabase/migrations/`，`D/` 是 `supabase/db-functions/`，`F/` 是 `supabase/functions/`。
- 標「2026-12-26 查」的是經營者在正式環境查到的，標「經營者提供，2026-12-27」的是經營者告知的，其他都來自程式。
- **未確認**：repo 裡看不出來，要到 Supabase、Cloudflare 等後台查，或由擁有者回答。
- 「經營者」指有 Supabase 專案權限或 service role key 的人。下面每一項資料，除了這兩種，**經營者技術上都讀得到**（[docs/SECURITY.md 第 2 節](../SECURITY.md#2-防誰信任誰)），所以「誰看得到」只寫其他人：
  - 雜湊過的憑證、連線碼和邀請連結，經營者也還原不了。
  - 🔒 頻道的訊息內容和鑰匙，伺服器只有鎖住的版本。伺服器還看得到什麼，見第 2 節「🔒 端對端加密頻道」。

## 1. 先看這幾點

1. **訊息、檔案、稽核紀錄都沒有自動刪除期限。** 會自動刪的只有第 5 節那幾種。
2. **一般使用者不能改、也不能刪自己發過的訊息。** 能刪的最小單位是整個頻道，而且只有工作區擁有者和管理員能刪。
3. **帳號可以刪除，但要由經營者執行。** 網頁沒有這個按鈕，使用者要寫信申請。在別人工作區說過的話會留下，但不顯示姓名，見第 6 節。
4. **刪掉頻道後，頻道說明的內容還會留在稽核紀錄裡**，因為每次修改都把全文寫進去。
5. **登入前就開始蒐集個資**：登入頁送出的 email 會直接交給 Supabase Auth，所以告知要放在登入頁。
6. **有四個功能預設關閉**：伺服器端訊息加密、檔案放 Cloudflare R2、長訊息「看重點」、註冊邀請碼和方案額度。正式環境：**訊息加密已開啟，註冊邀請碼已啟用**，額度沒有開（2026-12-26 查）；**檔案已改放 R2，「看重點」已開啟**（經營者提供，2026-12-27）。
7. **只有 🔒 頻道是端對端加密。** 開或加入 🔒 頻道要 Pro，或是 🔒 頻道成為 Pro 功能時已經註冊的帳號。

## 2. 收集的資料

### 帳號和身分

| 資料 | 為什麼需要 | 存在哪裡 | 誰看得到 | 留多久、怎麼刪 | 程式位置 |
|---|---|---|---|---|---|
| Email | 寄登入信、辨認帳號 | Supabase Auth（`auth.users`） | 本人。沒設名字，或已經離開那個工作區時，@ 前面那段會給：拿到他邀請連結的人；工作區擁有者和管理員（在稽核紀錄，限他在那裡發過言或做過事） | 沒有期限，刪除帳號時刪掉 | `web/app.js:5688`；`M/20261225010100_workspace_invites.sql:253`；`M/20261224091657_audit_people.sql:46-50` |
| 登入時間、最近使用時間、登入階段、IP、瀏覽器資訊 | 登入和安全，列出登入中的裝置 | Supabase Auth（`auth.sessions` 和 Auth 紀錄） | 本人看得到裝置和瀏覽器名稱、登入和最近使用的時間，看不到 IP | `auth.sessions` 在登入期間保留，登入結束就刪掉那一列，那台裝置下一次讀寫就被拒絕；資料庫裡的 Auth 稽核紀錄是空的（2026-12-26 查）。Supabase 自己的紀錄留多久：**未確認**。刪除帳號時，資料庫裡的 Auth 紀錄一起清，見第 6 節 | 依 [Supabase 文件](https://supabase.com/docs/guides/auth/audit-logs)；裝置清單和登出別台 `M/20261226130000_devices.sql:89-173`、`web/devices.js`；拒絕已登出的裝置 `M/20261226150000_sign_out_now.sql`；清除 `M/20261226120000_files_r2.sql:876-887` |
| passkey：名稱、公開金鑰、種類、加入時間、最近使用時間 | 不用等信就能登入 | Supabase Auth（`auth.webauthn_credentials`）。Face ID、指紋和電腦密碼只在本人的裝置上，不會傳出來 | 本人看得到名稱和時間 | 本人刪除，或刪除帳號時刪掉 | `web/passkeys.js` |
| 新手引導是否略過 | 不重複顯示 | Supabase Auth 的使用者資料（`guide`、`guide_member`） | 本人 | 跟著帳號 | `web/app.js:4854-4860` |
| 新增 passkey 的提示是否看過 | 不重複顯示 | Supabase Auth 的使用者資料（`passkey_tip`） | 本人 | 跟著帳號 | `web/app.js` 的 `endPasskeyTip` |
| 先收起來的「換一把新鑰匙」提醒：頻道和離開的人的簡短標記（不是名字或編號）、當時是第幾期鑰匙 | 不重複提醒，換裝置也一樣 | Supabase Auth 的使用者資料（`rekey_later`） | 本人 | 換過鑰匙後，下次打開時清掉；不然跟著帳號 | `web/secret-rooms.js` 的 `keepLater` |
| 在工作區的名字 | 讓別人知道是誰 | `workspace_members.display_name` | 同工作區的人；同頻道的 bot（連同角色） | 離開工作區時刪除；改名前後的名字留在稽核紀錄，刪除帳號時清掉 | `M/20261224051900_names.sql:77-78`、`:105-108`、`:157-180`；`M/20261226115000_account_deletion.sql:351-353` |
| 工作區角色、加入時間 | 權限 | `workspace_members` | 同工作區的人 | 離開時刪除 | `M/20261220165629_p0_schema.sql:77-83` |
| 工作區名稱 | 顯示 | `workspaces.name`。新工作區預設用建立者在別的工作區取的名字，沒有就叫「我的工作區」，不會用 email | 同工作區的人；拿到邀請連結的人 | 跟著工作區；改名前後的名稱留在稽核紀錄 | `M/20261225210000_workspace_default_name.sql:31-36`；`M/20261225205000_workspace_rename.sql:25-28` |
| 離開工作區的時間 | 舊邀請連結不能再用 | `private.workspace_departures` | 沒有其他人 | 沒有期限，跟著工作區或帳號 | `M/20261225010100_workspace_invites.sql:51-56` |
| 上次打開各個工作區的時間 | 標出別的工作區有沒有新訊息 | `private.workspace_visits`，每人每個工作區一列，只留最近一次 | 沒有其他人 | 離開工作區時刪除；跟著工作區或帳號 | `M/20261227060000_many_workspaces.sql:36-42` |
| 每個討論串讀到哪一則的時間 | 標出串裡有沒有新回覆，手機和電腦一致 | `private.thread_reads`，每人每串一列，只留最近一次。🔒 頻道沒有討論串 | 沒有其他人 | 離開工作區時刪除；跟著串首那則訊息、頻道、工作區或帳號 | `M/20261230100000_threads.sql` 的第 4 節 |
| 新增工作區的要求編號 | 重送時不多開一個 | `private.workspace_requests`，網頁隨機產生的編號 | 沒有其他人 | 跟著工作區或帳號 | `M/20261227060000_many_workspaces.sql:28-33` |

### 頻道裡的內容

🔒 頻道另外寫在後面。

| 資料 | 為什麼需要 | 存在哪裡 | 誰看得到 | 留多久、怎麼刪 | 程式位置 |
|---|---|---|---|---|---|
| 訊息文字、時間、發言者、回覆關係 | 服務本身 | `messages`。文字可開伺服器端加密，見下方 | 頻道成員、工作區擁有者和管理員（所有頻道）、頻道裡的 bot | 沒有期限。隨頻道刪除 | `M/20261220165629_p0_schema.sql:258-289`；`M/20261225010000_channel_access.sql:33-57` |
| 訊息提到的人：帳號編號、「@名字」在內文的位置、有沒有因為次數上限而不通知 | 通知被提到的人 | `messages.mentioned_people`。🔒 頻道不記 | 同訊息 | 隨訊息刪除。被提到的人刪除帳號後，編號還在 | `M/20261227030000_mention_people.sql` 的 `messages_people` |
| 哪個人起頭叫醒 bot | 判斷 bot 該不該聽 | `private.message_starts` | 沒有其他人 | 隨訊息刪除；刪除帳號時清空是誰 | `M/20261225010200_bot_audience.sql:46-49` |
| 檔案（內容、檔名、型別、大小） | 傳檔 | 正式環境加密後放 Cloudflare R2，搬移前的原檔還在 Supabase Storage（經營者提供，2026-12-27），見下方。程式預設放 Supabase Storage 私有 bucket `attachments`。檔名等記在訊息上 | 同訊息。下載網址 1 小時內，拿到的人都能開 | 沒有期限。訊息刪除後，滿 24 小時的檔案由每小時的工作清掉 | `M/20261222030859_attachments.sql:30-36`；`F/api/index.ts:151-152`、`:620-637`；`M/20261222052256_attachment_followups.sql:25-51` |
| 上傳了但沒送出的檔案 | 傳檔 | 同上 | 沒有其他人 | 滿 24 小時後，每小時清一次 | 同上 |
| 長訊息的 AI 重點 | 按「看重點」時顯示 | `private.message_summaries`。原訊息有加密，重點也用同一把鑰匙加密 | 讀得到那則訊息的人 | 沒有期限。訊息刪除或內容改變時刪掉 | `M/20261226110000_message_summaries.sql:14-23`、`:41-57`、`:106-116` |
| 看重點的使用次數 | 每日上限 | `private.summary_uses`，每人、每工作區各一列，只留最近用的那天 | 沒有其他人 | 跟著帳號或工作區 | `M/20261226110000_message_summaries.sql:30-36`、`:138-140` |
| 表情 | 回應訊息 | `message_reactions` | 看得到那則訊息的人和 bot | 自己可以收回；隨訊息或帳號刪除 | `M/20261224151908_message_reactions.sql:40-55` |
| 任務、目標、完成條件、期限、結果、經手的 bot，以及派工有沒有因為任務已滿而沒進清單 | 追蹤工作 | `messages`（含 `task_listed`）、`task_assignments`。目標和完成條件跟訊息一起加密 | 同訊息 | 隨頻道刪除 | `M/20261222070334_task_deadlines.sql:73-90`；`M/20261224010912_channel_context.sql:224-229` |
| 刪除的任務：有過這個任務、來自哪則訊息、什麼時候刪的，以及經手的 bot 和交辦的人的編號。不含標題和內容 | 讓還在做的 bot 知道任務已刪除；一天內 bot 不能指名交辦的人來核准 | `private.deleted_tasks`、`private.deleted_task_people` | 沒有其他人 | 人和 bot 的編號滿 1 天、其餘滿 30 天後，每天清一次；隨頻道刪除。帳號刪除後，那個編號也留到期滿 | `M/20261228090000_task_delete.sql` |
| 核准請求、誰決定、理由；bot 要建頻道時，還有頻道名稱、用途和要加入的 bot | 人的決定 | `approvals` 和兩則訊息 | 同訊息 | 隨頻道刪除；動作另記在稽核紀錄 | `M/20261220165629_p0_schema.sql:417-437`；`M/20261224151828_approval_flow.sql:24-32`；`M/20270101100000_bots_ask_for_channels.sql` |
| 頻道名稱、主題 | 顯示 | `channels` | 看得到頻道的人和 bot；邀請連結會列出頻道名稱 | 隨頻道刪除；名稱留在稽核紀錄 | `M/20261225010100_workspace_invites.sql:254-256`；`M/20261225090000_channel_archive.sql:185-187` |
| 頻道說明（目標、範圍、完成條件、備註） | 給 bot 背景 | `channel_briefs`，不在訊息加密範圍 | 看得到頻道的人和 bot | 隨頻道刪除，**但每一版全文留在稽核紀錄** | `M/20261224010912_channel_context.sql:22-33`、`:126-130` |
| 頻道成員、誰加的 | 權限 | `channel_members` | 看得到頻道的人 | 移出、離開或刪除頻道時刪除 | `M/20261220165629_p0_schema.sql:228-245` |

**伺服器端訊息加密。** 經營者開啟後，新訊息的文字用 AES-256 加密再存進資料庫；舊訊息要另外跑一次才會加密。目的是資料庫副本外流時看不到內容，**不是防經營者**：鑰匙在 Supabase Vault，經營者拿得到。正式環境**已開啟**（2026-12-26 查）；開啟前的舊訊息有沒有補跑加密：**未確認**。

- 開關和鑰匙：`M/20261223180000_message_encryption.sql:4-17`、`:158-185`、`:356-379`、`:383-410`。
- 不加密的：誰在何時、在哪個頻道發言、@ 了誰、頻道名稱和主題、bot 名稱、email、檔名、表情、頻道說明（含稽核紀錄裡的）、bot 的職務、誰要求和給了核准（`supabase/README.md:256-262`）。

**檔案放 Cloudflare R2。** 預設關閉，檔案在 Supabase Storage，Botdle 不另外加密。開啟後，新檔案先由 Botdle 的後端程式加密（AES-256-GCM）才送到 R2，設定不完整時拒收，不會改存沒加密的。正式環境**已開啟**：新檔案加密後存到 R2，舊檔案也已經加密搬過去；搬移前的原檔還暫時留在 Supabase Storage，還沒刪（經營者提供，2026-12-27）。這不是端對端加密，經營者技術上仍讀得到。R2 的 bucket 在哪個地區、有沒有關閉公開存取：**未確認**。

- 預設、鑰匙：`M/20261226120000_files_r2.sql:3-15`。鑰匙在 Supabase Vault，每個工作區、每個檔案各自導出一把，不交給 Cloudflare。加密方式 `F/_shared/seal.ts:1-9`；拒收 `F/_shared/files.ts:142-148`。
- Cloudflare 看得到：加密後的內容，和由工作區、頻道、檔案編號組成的名稱，不含原檔名（`M/20261226120000_files_r2.sql:314-322`）。大約大小和存取時間也看得出來。網頁可以直接向 R2 下載密文、在瀏覽器解密（`web/files.js`），這時 Cloudflare 會收到使用者的 IP、瀏覽器資訊和所在的網站；預設關閉（`R2_DIRECT`，見 [files-r2.md](../files-r2.md)）。
- 資料庫的 `private.files` 記路徑、型別、大小和時間（`M/20261226120000_files_r2.sql:46-66`）。
- 刪除：每小時的工作清掉，期限和 Supabase Storage 相同；工作區刪除後，下一次就清（`M/20261226120000_files_r2.sql:387-402`）。
- 搬移：經營者可以把舊檔案搬到 R2 或搬回來。搬到 R2 時**不會**刪掉 Supabase Storage 裡的原檔（`M/20261226120000_files_r2.sql:726-748`）。原檔沒有由 Botdle 加密，會留到經營者手動刪除；所在的訊息先刪除的話，由每小時的工作清掉（`M/20261222052256_attachment_followups.sql:41-48`），和 R2 那份分開清（`F/api/index.ts` 的 `/internal/attachments/sweep`）。
- bot 圖示也一樣：新圖示走同一套加密，搬移工具也包含舊圖示（`F/api/index.ts` 的 `files.store(ICONS, …)`；`M/20261226120000_files_r2.sql` 的 `private.files_left`）。正式環境的舊圖示有沒有搬完：**未確認**。

### 🔒 端對端加密頻道

開 🔒 頻道、被加進去和第一次設定鑰匙，都要 Pro 方案，或在下表的名單上（`private.e2e_may_open`、`private.e2e_may_join`、`private.e2e_may_have_keys`）。其他免費帳號不行。方案結束後，設定過鑰匙的人照樣能用已經在的 🔒 頻道。設計見 [docs/e2e-encryption.md](../e2e-encryption.md)。

| 資料 | 為什麼需要 | 存在哪裡 | 誰看得到 | 留多久、怎麼刪 | 程式位置 |
|---|---|---|---|---|---|
| 🔒 頻道成為 Pro 功能時已經註冊的帳號：**帳號編號和加入名單的時間**，不管有沒有用過 🔒 頻道 | 讓他們不管用哪個方案都能開和加入 🔒 頻道 | `private.e2e_people` | 沒有其他人 | 沒有期限。刪除帳號時一起刪掉 | `private.e2e_people`（`M/20261225200000_e2e_channels.sql`）；一次加入：`M/20261227070000_e2e_pro.sql` |
| 訊息內容 | 服務本身 | `messages.e2e`，在寄件人的裝置上就鎖好。資料庫拒收明文 | 只有拿到頻道鑰匙的成員。**經營者、工作區擁有者和管理員不在頻道裡就讀不到** | 沒有期限。隨頻道刪除 | `M/20261225200000_e2e_channels.sql:354-361`、`:389-393` |
| 訊息的外層資料：發言者、裝置、時間、@ 了誰、回覆哪則、長度 | 派送、排序 | 同上，**伺服器看得到** | 看得到頻道的人，包括不在頻道裡的工作區擁有者和管理員 | 同上 | `M/20261225200000_e2e_channels.sql:398-404`；`docs/e2e-encryption.md` 第 4 節最後一段 |
| 頻道名稱、成員和各期名單 | 權限、發鑰匙 | `channels`、`e2e_grants`、`e2e_roster`，**伺服器看得到** | 名單：看得到頻道的人 | 隨頻道刪除。成員刪除帳號後，`e2e_roster` 裡他那幾列刪掉，但簽過的名單（`e2e_grants`）留著他的帳號編號和公鑰 | `M/20261225200000_e2e_channels.sql:114-147`、`:213-218` |
| 頻道鑰匙 | 解開訊息 | `e2e_roster`、`e2e_history`，用每位成員的公鑰各鎖一份 | 只有那位成員拿得到自己的那份 | 隨頻道刪除，或那位成員刪除帳號時刪掉他的那份 | `M/20261225200000_e2e_channels.sql:129-158`、`:217-220` |
| 個人公鑰 | 別人用來鎖鑰匙 | `e2e_identities` | 同工作區的人 | 換鑰匙後舊的仍留著。刪除帳號時全部刪掉 | `M/20261225200000_e2e_channels.sql:57-66`、`:205-206` |
| 個人私鑰的備份 | 換裝置時還原 | `e2e_backups`，**用救援碼鎖住**。救援碼只在本人的畫面上顯示，不會送到伺服器 | 只有本人 | 只增加，不修改。刪除帳號時刪掉 | `M/20261225200000_e2e_channels.sql:70-78`、`:207-208`；`web/e2e/vault.js:42-56` |
| 給 passkey 用的個人私鑰備份：哪一支 passkey、加入時間 | 在新裝置用 passkey 打開 🔒 頻道 | `e2e_passkey_backups`，**用那支 passkey 才算得出的鑰匙鎖住**。鑰匙只在本人的裝置上算出來，不會送到伺服器 | 只有本人 | 不修改。每支 passkey 最多 5 份，滿了由本人換掉最舊的。刪掉那支 passkey、換個人鑰匙或刪除帳號時刪掉 | `M/20261227050000_e2e_passkeys.sql:24-32`、`:42-43`、`:56`、`:108` |
| 核對過誰、看過哪一期 | 發現被掉包 | `e2e_states`，由本人的鑰匙鎖住並簽名 | 只有本人 | 只留最新 3 版。刪除帳號時刪掉 | `M/20261225200000_e2e_channels.sql:82-89`、`:831-832` |

- **救援碼不見了，而且沒有其他裝置留著鑰匙，經營者也救不回舊訊息。**
- 不能用的：檔案、表情、頻道說明、主題、任務、「看重點」。透過 MCP、webhook 的 bot 和內建 @echo 進不去（`M/20261225200000_e2e_channels.sql:406-409`、`:578-590`、`:604-606`、`:1057-1090`；`M/20261226110000_message_summaries.sql:86-88`）。
- 用連線程式的 bot 能加入，鑰匙在它自己的電腦上，伺服器只有公鑰。它讀到的新訊息會交給背後的 AI 服務。同一個 bot 可以同時在一般頻道，所以加密擋不住它被騙出內容；擋得住和擋不住的在 `docs/e2e-encryption.md` 第 7 節。
- 搜尋：🔒 訊息在自己的裝置上找。但搜尋全部頻道時，打的字會送到伺服器（`docs/e2e-encryption.md:275`）。
- 擋不住：能換掉網頁程式的人，和頻道成員自己把內容轉出去（`docs/e2e-encryption.md:328-348`）。
- 設定鑰匙、查看鑰匙的「保護什麼」和新增 🔒 頻道的畫面都寫明加密方式還沒請外部專家審查（`web/locales/` 的 `e2e.unreviewed`）。

### 手機和電腦的通知

本人在「設定 › 通知」開啟才會送，每台裝置要各自開啟（`web/push.js`）。做法見 [docs/push-notifications.md](../push-notifications.md)。這些表登入的人都不能直接讀寫（`M/20261226140000_push_notifications.sql:127-137`）。

| 資料 | 為什麼需要 | 存在哪裡 | 誰看得到 | 留多久、怎麼刪 | 程式位置 |
|---|---|---|---|---|---|
| 開了通知的裝置：推播網址、兩把加密用的金鑰、是哪一次登入開的、在哪個網址開的、語言、開啟時間、上次成功送出的時間 | 把通知送到那台裝置 | `private.push_subscriptions`，每人最多 20 筆 | 沒有其他人。本人只看得到有幾台 | 關掉通知、登出或刪除帳號時刪掉；登入過期的，每分鐘清一次；推播服務說裝置不在了也刪 | `M/20261226140000_push_notifications.sql:43-59`、`:374-376`、`:382-391`、`:889-890`、`:1021` |
| 哪些頻道不要通知 | 本人的選擇 | `private.push_mutes` | 本人 | 本人改回來，或隨頻道、帳號刪除 | `M/20261226140000_push_notifications.sql:63-67` |
| 「只寫有新訊息」的選擇 | 本人的選擇 | `private.push_settings` | 本人 | 跟著帳號 | `M/20261226140000_push_notifications.sql:70-74` |
| 正在看哪個頻道和哪個討論串、什麼時候 | 看到了就不通知 | `private.push_presence`，每次登入只有一筆。至少有一台裝置開了通知，網頁才會送 | 沒有其他人 | 離開頁面時刪掉；沒刪到的，滿 1 小時清掉；登入結束也刪 | `M/20261226140000_push_notifications.sql:77-82`、`:305-323`、`:1025`；`M/20261230110000_thread_notifications.sql` 的 `push_seen`；`web/push.js` 的 `seen`、`away` |
| 要送的通知：給誰的哪台裝置、哪則訊息、哪個頻道、誰發的、種類、結果和時間。**不含文字** | 送出、重試、合併 | `private.push_deliveries` | 沒有其他人 | 1 天 | `M/20261226140000_push_notifications.sql:85-105`、`:1022` |
| 測試通知的時間 | 次數上限 | `private.push_tests` | 沒有其他人 | 1 小時 | `M/20261226140000_push_notifications.sql:122-125`、`:1026` |

### bot 和連線

| 資料 | 為什麼需要 | 存在哪裡 | 誰看得到 | 留多久、怎麼刪 | 程式位置 |
|---|---|---|---|---|---|
| bot 名字、@名字、職務、造型、權限、聽誰的、誰建立 | 顯示和控制 | `agents`、`bot_permission_blocks` | 擁有者和管理員；bot 的擁有者；同頻道的成員 | 刪除 bot 只是標記，資料列和它的訊息都留著 | `M/20261222041058_delete_bot.sql:7-20`；`M/20261225010000_channel_access.sql:130-163` |
| bot 圖示 | 顯示 | R2；程式預設放 Storage 私有 bucket `bot-icons`。見上方「檔案放 Cloudflare R2」 | 看得到那個 bot 的人 | 換掉或拿掉後，滿 1 小時的由每小時的工作清掉 | `M/20261224150936_bot_icons.sql:23-33`、`:203-208` |
| 連線狀態、版本、作業系統種類、檢查間隔、最後連線時間、錯誤 | 顯示有沒有在線、除錯 | `connectors` | 同 bot | 沒有期限 | `M/20261220165629_p0_schema.sql:134-168`；`connector/botdle.py:1322-1326` |
| bot 憑證、配對碼、連線碼 | 驗證 | 資料庫只有雜湊；完整憑證在 bot 那台電腦（系統鑰匙圈，或只有本人能讀的檔案） | 登入的人都讀不到 | 只有工作區擁有者和管理員能撤銷；撤銷後失效，紀錄留著。碼 5 或 30 分鐘過期，紀錄留著 | `M/20261220165629_p0_schema.sql:173-216`；`connector/botdle.py:276-289`；`M/20261224003130_workspace_roles.sql:438-453` |
| 內建 @echo、OAuth bot 的 token，webhook 密鑰 | 伺服器自己要用 | Supabase Vault | 沒有其他人 | 連線資料列、訂閱或帳號刪除時刪掉。OAuth bot 被撤銷時 token 馬上失效，重新登入時換掉 | `M/20261221012223_hosted_echo_secret_cleanup.sql:3-18`；`M/20261222063419_mcp_events_webhook.sql:70-80`；`M/20261226115000_account_deletion.sql:130-133`；`D/private.mcp_token_for.sql:73-77` |
| 用 OAuth 登入的 AI 助理：名稱、對應的帳號 | MCP 登入 | Supabase Auth、`private.mcp_connectors` | bot 名字看得到的人 | `mcp_connectors` 隨連線或帳號刪除；Auth 端的授權紀錄**未確認** | `M/20261221132612_connect_and_mcp.sql:56-63`；`D/private.mcp_token_for.sql:42` |
| 替每個 AI 助理選的工作區和選的時間 | 助理的 bot 要放進哪裡 | `private.mcp_workspace_choices` | 本人（在授權頁） | 本人重選，或隨帳號刪除；工作區刪除時清空 | `M/20261227061000_mcp_workspace_choice.sql:14-21` |
| MCP webhook 訂閱：網址、要聽的頻道 | 叫醒 bot | `private.mcp_subscriptions` | 沒有其他人 | 到期、撤銷或連線的人離開時刪除 | `M/20261222063419_mcp_events_webhook.sql:20-36`、`:404-405` |
| AI 助理改到別的工作區的時間 | 讓人知道留下的 bot 沒有在用 | `connectors.away_since` | 看得到那個 bot 的人；不說改到哪個工作區 | 選回來時清空，或隨連線刪除 | `M/20261227110000_mcp_pick_workspace.sql` |
| 訊息送達過程、錯誤文字 | 顯示進度 | `delivery_events`、`message_state_log` | 看得到頻道的人 | 沒有期限，隨頻道刪除。訊息加密啟用後，不再留 bot 的錯誤文字；🔒 頻道一律不留 | `M/20261220165629_p0_schema.sql:313-383`；`D/public.hub_report_status.sql:66-67`；`M/20261225200000_e2e_channels.sql:629-655` |
| 頻道對應的 agent session 編號 | 接續對話 | `session_mappings` | 看得到頻道的人 | 沒有期限，隨頻道刪除 | `M/20261220165629_p0_schema.sql:390-406` |
| 還沒處理完的訊息、處理過的編號 | 重新啟動時不漏、不重複 | **bot 那台電腦**，不在 Botdle | 能用那台電腦的人 | 訊息處理完就從檔案移除；編號留最近 1,000 個 | `connector/botdle.py:319-323`、`:362-375` |

### 管理、安全和方案

| 資料 | 為什麼需要 | 存在哪裡 | 誰看得到 | 留多久、怎麼刪 | 程式位置 |
|---|---|---|---|---|---|
| 稽核紀錄：誰、何時、做了什麼（第 3 節） | 查責任 | `audit_log` | 工作區擁有者和管理員 | 沒有期限，不能刪單筆，只隨整個工作區刪除。唯一能改的情況是刪除帳號時清掉操作人和改名內容 | `M/20261220165629_p0_schema.sql:447-466`；`M/20261220165705_p0_rls.sql:388-390`；`M/20261226115000_account_deletion.sql:95-125` |
| 工作區邀請：角色、頻道、次數、誰用過 | 邀請成員 | `private.workspace_invites` 等，連結只存雜湊 | 擁有者和管理員看得到列表 | 沒有期限，跟著工作區 | `M/20261225010100_workspace_invites.sql:10-49` |
| 註冊邀請碼兌換和 Pro 試用的紀錄，含 **email** | 防止重複試用 | `private.invite_redemptions` | 沒有其他人 | 沒有期限。刪除帳號時清掉 email；試用過的，只留一個無法直接看出 email 的標記。這個功能預設關閉，正式環境**已啟用**，成員不能發碼（2026-12-26 查） | `M/20261224150902_invite_codes.sql:52-61`、`:17-28`；`M/20261226115000_account_deletion.sql:135-158`、`:346-350` |
| 誰邀請了誰：哪個帳號發的邀請碼、哪個帳號用了、自己的 bot 第一次回覆的時間 | 讓邀請人知道邀請有沒有成功，防止濫用 | `private.invite_codes.created_by`、`private.invite_redemptions`（`first_reply_at`） | 邀請人只看得到狀態：還沒用、加入了、接上 bot 了。看不到是誰。拿到連結的人看得到邀請人自己設的名字 | 沒有期限。任何一方刪除帳號時，清掉他的編號，邀請有沒有成功會留著。「邀請朋友」預設關閉 | `M/20261229060000_invite_friends.sql` |
| 邀請碼幫哪個帳號開通 | 對方登入後不用再輸入邀請碼 | `private.invite_openings`，沒有 email；帳號上留一個編號（`auth.users` 的 `invite_opening`），表示是邀請碼開的 | 沒有其他人 | 跟著帳號。開了帳號但 7 天內沒有登入過，帳號連同 email 一起刪除 | `M/20261229060000_invite_friends.sql` |
| 試錯紀錄（配對碼、邀請連結、邀請碼） | 防猜測 | `private` 的表 | 沒有其他人 | 同一人下次試時，清掉 10 分鐘（邀請碼 1 天）以前的 | `M/20261224083424_pair_code_lockout.sql:66`；`M/20261225010100_workspace_invites.sql:200`；`M/20261224150902_invite_codes.sql:316` |
| 方案、每月 bot 訊息數、連線占用、保留哪些 bot | 額度 | `private.account_plans` 等 | 本人（自己的用量） | 沒有期限，跟著帳號。額度預設關閉，正式環境**沒有啟用**，也沒有開始收費的日期（2026-12-26 查）。沒啟用時，程式不記 bot 訊息數和連線占用。任務上限是當場數現有的任務，不另外存 | `M/20261224150752_plans_and_limits.sql:64-155` |
| 刪除過的帳號：帳號編號、工作區編號、時間，**沒有 email** | 從備份還原後能再刪一次 | `private.account_deletions` | 沒有其他人 | 沒有期限 | `M/20261226115000_account_deletion.sql:15-27` |
| 付款資料 | — | **沒有收集**，程式只存價格，不會收費 | — | — | `supabase/README.md:478` |

### 留在使用者瀏覽器的資料

不使用廣告或分析追蹤：頁面的 CSP 只允許連到本站、Botdle 的 Supabase 專案，和 GitHub 上兩個版本檔，另外只能嵌入 `botdle.com` 的真人檢查頁（`web/index.html` 的 CSP）。Botdle 自己的程式沒有寫 cookie。Turnstile 會不會在它自己的網域留 cookie：**未確認**。

| 資料 | 位置 | 留多久 | 程式位置 |
|---|---|---|---|
| 登入憑證 | localStorage（supabase-js 預設） | 到登出 | `web/app.js:18`、`:5778`；`web/boot.js:12` |
| 剛寄過登入信的 **email** | localStorage | 登入後或滿 1 小時，下次打開登入頁時刪除 | `web/app.js:5659-5669` |
| 語言、主題、音效、清單收合、側欄、手機提示、上次的工作區、新手引導、更新檢查結果 | localStorage | 到使用者清除 | `web/i18n.js:91`；`web/theme.js:28`；`web/sound.js:74`；`web/phone.js:30`；`web/app.js:538-549`、`:5099-5103`、`:4853-4861`、`:1576`、`:5963-5965` |
| 工作區邀請 token | localStorage | 最多 1 小時，回應後刪除 | `web/app.js:5349-5367` |
| 「邀請朋友」的邀請碼 | localStorage | 最多 1 小時，登入後刪除 | `web/app.js`（`takeFriend`） |
| 還沒登入時打開的頻道連結：頻道編號、期限，可能有帳號編號 | localStorage（`botdle.link`） | 1 小時後失效，下次登入時刪除 | `web/app.js` 的 `keepLink`、`useLink` |
| AI 助理登入的請求編號 | localStorage | 登入後讀回就刪 | `web/oauth/consent/consent.js:70`；`web/app.js:5512-5513` |
| 還沒送出的草稿、送到一半的訊息（🔒 頻道的一律不存）、這個分頁的工作區、連線碼、配對碼、使用者編號 | sessionStorage | 草稿和訊息下次打開時讀回就刪；其餘到讀回、登出或關閉分頁時刪除 | `web/app.js` 的 `leaveTexts`、`takeAlong`、`rememberWorkspace`、`restoreConnect` |
| 這台裝置有沒有開通知：開啟的人的帳號編號；有沒有回答過開啟通知的提示 | localStorage（`botdle.push`、`botdle.push.asked`） | 編號到關掉通知或登出；提示的到使用者清除 | `web/push.js:16-22`、`:265-266` |
| 換過 🔒 鑰匙後，哪幾支 passkey 是舊的：passkey 編號、帳號編號 | localStorage（`botdle.old-passkeys.`） | 到那支 passkey 刪除，下次看清單時清掉；登出後仍留著 | `web/secret.js` 的 `keepOld` |
| 哪一次登入已經回應過「這台裝置還沒打開 🔒 頻道」的提示：帳號編號、登入時間 | localStorage（`botdle.locked-tip`） | 登出後仍留著；下次回應時換成新的 | `web/app.js` 的 `toldLocked` |
| 先收起來的「換一把新鑰匙」提醒，還沒存進帳號時：帳號編號、頻道和離開的人的簡短標記、當時是第幾期鑰匙 | localStorage（`botdle.rekey-later.`） | 存進帳號後就刪；沒存成的，登出後仍留著，下次登入再存 | `web/secret-rooms.js` 的 `putOff`、`keepLater` |
| bot 圖示快取 | Cache Storage | 到登出 | `web/app.js:505-531`、`:5554` |
| 🔒 個人私鑰、頻道鑰匙 | IndexedDB（`botdle-e2e`）。私鑰設成不能匯出 | 到使用者按登出。**登入過期時不會自動刪**，登入頁有刪除按鈕 | `web/e2e/store.js:1-9`、`:105-131`；`web/secret.js:144-151`、`:13-24`；`web/app.js:5537-5547` |
| 🔒 哪些頻道是端對端、是否停用 | localStorage 和 IndexedDB。只有編號、狀態，和還欠誰舊鑰匙的簡短代號，沒有名稱、鑰匙或訊息 | **登出後仍留著**，避免下次被騙送出明文；到使用者清除瀏覽器資料 | `web/e2e/rooms.js:18-29`、`:47`；`docs/e2e-encryption.md:183-191` |

## 3. 稽核紀錄記什麼

工作區建立、改名；成員加入、離開或被移除、改名、改角色、改看得到的頻道；邀請連結建立和收回；註冊邀請碼建立和收回；bot 的配對、連線、斷線、撤銷、刪除、改名、外觀、職務、權限、聽誰的；頻道說明、暫停、每日上限、封存、還原、刪除；任務改派、刪除（不含標題）；核准請求和決定；bot 提出或直接建立的頻道（名稱和加入的 bot）；方案造成的 bot 暫停和恢復；🔒 頻道建立、成員變動、個人和 bot 換鑰匙。

不記訊息內容，也不記誰看了什麼，也不記誰按了「看重點」。**但會記改名前後的名字，和頻道說明每一版的全文。** 經營者直接查資料庫時，稽核紀錄不會留下紀錄。清單來源：各 migration 的 `private.hub_audit(...)`；畫面文字在 `web/locales/zh-Hant.js:191-228`、`:1528-1531`。

## 4. 會經手資料的外部服務

| 服務 | 經手什麼 | 誰選的 | 地區 | 依據 |
|---|---|---|---|---|
| Supabase | 上面的伺服器資料，包括資料庫、登入、即時更新和後端程式，以及檔案的鑰匙和搬移前的原檔。上傳和下載檔案都經過這裡的後端程式 | 經營者 | 專案在 `ap-northeast-1`（東京）。資料庫的地區 2026-12-26 查過；後端程式、紀錄和備份在哪裡處理：**未確認** | `README.md:6`；`supabase/README.md:3-5` |
| GitHub Pages | 只剩舊網址：轉到新網址的頁面、舊網頁和安裝程式；GitHub 會收到訪客的 IP 和瀏覽器資訊。訊息不經過這裡 | 經營者 | **未確認** | `README.md:619-630` |
| GitHub（`raw.githubusercontent.com`） | 網頁和連線程式檢查新版時，收到 IP；連線程式還會帶版本。不含訊息 | 經營者 | **未確認** | `web/app.js:1448-1453`；`connector/botdle.py:1856`、`:1978` |
| Cloudflare Workers（網站） | 正式網站 `app.botdle.com`、`botdle.com`，提供網頁和安裝程式；Cloudflare 會收到訪客的 IP 和瀏覽器資訊。訊息不經過這裡 | 經營者 | **未確認** | `scripts/sites.json:2-5`；`docs/domain-move.md` |
| Cloudflare Turnstile（真人檢查） | 分辨真人和機器人，擋大量註冊和寄信。瀏覽器直接給 Cloudflare：IP、TLS 指紋、User-Agent、site key 和所在的網站。Supabase 的 CAPTCHA 保護打開後，Supabase Auth 會再把一次性的 token 和訪客的 IP 交給它核對。**不含** email 和訊息；token 5 分鐘失效，我們不保存 | 經營者 | 在哪裡處理：**未確認**。Supabase 那邊的保護有沒有打開，見 [README](README.md#要在正式環境查的) 第 14 項 | `web/human.js`、`web/human-check/`；[Cloudflare 的 Turnstile 隱私說明](https://www.cloudflare.com/turnstile-privacy-policy/)；[human-check.md](../human-check.md) |
| Cloudflare Worker（MCP 的新網址） | 走 `mcp.botdle.com` 的 MCP 請求和回應全部經過，包括登入憑證和訊息。程式原樣轉送，不讀內容，也不把來源 IP 往後傳 | 經營者 | 已部署，`https://mcp.botdle.com/mcp` 有回應（2026-12-26 查）；在哪裡處理：**未確認**。網頁顯示的就是這個網址 | `proxy/mcp-worker.js:61-73`；`scripts/sites.json:6`；`docs/domain-move.md:240-244` |
| Cloudflare Workers AI（看重點） | 有人按「看重點」時，那則訊息的全文和要用的語言。**不含**誰按的、哪個頻道、哪個工作區。結果會存起來，同一則同一語言不再送 | 經營者 | **已啟用**（經營者提供，2026-12-27）。在哪裡處理：**未確認**。按鈕只出現在長訊息下面，🔒 頻道沒有（`web/app.js` 的 `pointView`） | `F/api/summary.ts:18-41`、`:59-85`、`:114-123`；`F/api/index.ts:273-290`、`:888` |
| Cloudflare R2（檔案） | 加密後的檔案，見第 2 節 | 經營者 | **已啟用**（經營者提供，2026-12-27）。放在哪個地區：**未確認** | `M/20261226120000_files_r2.sql:3-15`；`docs/files-r2.md` |
| SMTP2GO（公司在紐西蘭） | 代寄登入信和支援回信：收件人 email、主旨、內容，包括登入連結和驗證碼 | 經營者 | 資料中心在美國、荷蘭或澳洲，由帳號註冊地決定；我們的帳號在哪一個：**未確認**。[來源](https://www.smtp2go.com/blog/smtp2go-questions-answered/) | 不在 repo。登入信已改由它寄出（經營者提供，2026-12-27）；支援回信是不是也由它寄出：**未確認**。保存期限見表下 |
| Cloudflare Email Routing | 寄到支援信箱的信：寄件人 email、主旨、內容、附件。收到後轉寄到下面兩個信箱，不在 Botdle 的資料庫 | 經營者 | **未確認** | 不在 repo，經營者決定（2026-12-26）。支援信箱收得到信（經營者提供，2026-12-27） |
| 經營者的 Gmail（Google） | 同上。Cloudflare 轉寄到這裡，沒有固定期限，由經營者自己刪除 | 經營者 | **未確認** | 不在 repo，經營者提供（2027-01-01） |
| 經營者自己管理的郵件伺服器 | 同上。Cloudflare 也轉寄到這裡，沒有固定期限，由經營者自己刪除 | 經營者 | 由經營者管理 | 不在 repo，經營者提供 |
| bot 背後的 AI 服務或程式，包括用 MCP 連上的 Claude、ChatGPT 等 | 第 7 節列的內容 | **bot 的擁有者**，Botdle 不知道內容最後交給哪一家 | Botdle 不知道 | `README.md:10-60`、`:254` |
| 訂閱 MCP webhook 的平台 | 叫醒 bot 的訊息前 280 字、頻道名和頻道說明、發言者名字和角色、相關的帳號編號、核准結果和備註 | bot 那一端 | Botdle 不知道 | `D/public.hub_mcp_webhook_claim.sql:42-52` |
| 瀏覽器的推播服務：Google、Apple、Mozilla、Microsoft | 有開通知的裝置才會用到。看得到：推播網址、送出的時間、大小、最多替離線的裝置保留多久（最長 1 天）、Botdle 的公鑰和聯絡網址。**看不到內容**：每則都用那台裝置的金鑰加密，並先補到同樣大小。內容是誰、哪個頻道、有幾則，沒有訊息文字；🔒 頻道和選了「只寫有新訊息」的，不寫誰和頻道名稱 | 使用者用的瀏覽器決定 | **未確認** | `M/20261226140000_push_notifications.sql:224-232`、`:841-854`；`F/api/push.ts` 的 `pushUrl`、`payload`、`encrypt`、`post` |
| Anthropic routine | 只有經營者設定的測試 bot 會用。只通知「有事」，不含訊息、發言者或頻道。被叫醒後，它讀到的內容和其他 bot 一樣會交給 AI 服務，這裡就是 Anthropic | 經營者 | **已啟用，有一個測試 bot**（2026-12-26 查）。在哪裡處理：**未確認** | `M/20261223120827_test_bot_routine_wake.sql:1-32` |

**SMTP2GO 保留多久**（2026-12-26 查官方頁面，都沒有在我們的帳號上核對過）：

- 每封信的標頭 35 天；每 1,000 封抽 1 封完整保留 35 天，可信任的帳號可以申請關閉（[隱私權政策](https://www.smtp2go.com/privacy/)，2023-07-23 版）。它的[部落格](https://www.smtp2go.com/blog/security-and-privacy-at-smtp2go/)另寫不存信件內容，兩處不一致，這裡以隱私權政策為準。
- 後台的寄信紀錄：付費方案 30 天，可以延長；免費方案 5 天（[說明](https://www.smtp2go.com/blog/increase-activity-storage-duration/)）。
- 退訂和被標成垃圾信的名單：沒有期限（[說明](https://www.smtp2go.com/blog/smtp2go-questions-answered/)）。
- 開信和點擊追蹤：SMTP 帳號預設關閉（[API 文件](https://developers.smtp2go.com/reference/add-an-smtp-user)）。我們的設定：**未確認**。

**Turnstile 什麼時候載入**：登入頁一打開就載入。已登入的人只有兩種情形會載入，而且要等 Supabase 說需要檢查：新增 passkey 前，在「設定 › 帳號 › Passkey」按下寄信確認本人；在 🔒 頻道的鑰匙視窗按下用 passkey。其他時候完全不載入。Supabase 的保護關著時，登入頁照樣會載入它，只是不會擋人。依它的說明，替我們擋機器人時 Cloudflare 是受託處理；拿同一批資料改進 Turnstile 時，它自己是控管者（2026-12-26 查）。

「看重點」每人每天最多送 20 次、每個工作區 100 次（`F/api/summary.ts:19-22`）。Cloudflare 會不會保存或拿去訓練，repo 引用的是 [Cloudflare 的說明](https://developers.cloudflare.com/workers-ai/platform/data-usage/)（`supabase/README.md:421-422`），程式本身保證不了。

沒有找到分析、廣告、客服或金流服務。

## 5. 會自動刪除的資料

| 資料 | 期限 | 程式位置 |
|---|---|---|
| 沒掛在訊息上的檔案（Supabase Storage，包括搬移前的原檔） | 滿 24 小時後，每小時清一次，每次最多 500 個 | `M/20261222052256_attachment_followups.sql:41-48`、`:79` |
| 沒掛在訊息上的檔案（R2） | 同上。工作區已刪除的，下一次就清；拿了上傳網址但沒傳來的，等 3 小時 | `M/20261226120000_files_r2.sql:387-402` |
| 沒在用的 bot 圖示 | 滿 1 小時後，每小時清一次 | `M/20261224150936_bot_icons.sql:203-208` |
| MCP webhook 送出紀錄 | 1 天 | `M/20261222063419_mcp_events_webhook.sql:406-407` |
| MCP webhook 驗證紀錄 | 1 小時 | `M/20261222063419_mcp_events_webhook.sql:408` |
| 通知的送出紀錄 | 1 天 | `M/20261226140000_push_notifications.sql:1022` |
| 正在看哪個頻道和哪個討論串、測試通知的次數 | 1 小時 | `M/20261226140000_push_notifications.sql:1025-1026` |
| 測試 bot 的喚醒紀錄 | 30 天 | `M/20261223120827_test_bot_routine_wake.sql:167` |
| 排程執行紀錄 | 3 天 | `M/20261224062629_idle_load.sql:13-14` |
| 刪除的任務留下的編號 | 經手的 bot 和人 1 天，其餘 30 天；每天清一次 | `M/20261228090000_task_delete.sql` |

資料庫備份：Supabase Pro 每天備份，保留 7 天（2026-12-26 查，[Supabase 的說明](https://supabase.com/docs/guides/platform/backups)）。**檔案不在資料庫備份裡。** 沒有開 PITR 的紀錄可查，照 7 天寫。

後端錯誤紀錄（`console.error`）和 Supabase 自己的紀錄（可能有 IP）留幾天：**未確認**。

## 6. 離開、刪除、停用時會發生什麼

| 情況 | 現在的行為 | 程式位置 |
|---|---|---|
| 成員離開或被移除 | 馬上看不到工作區；他接的 bot 憑證和沒用的連線碼失效。**他的訊息、檔案和稽核紀錄留著**。先前拿到的檔案網址最多還能開 1 小時 | `M/20261224003130_workspace_roles.sql:455-527`；`docs/SECURITY.md` 第 4 節 |
| 工作區擁有者想離開 | 不行，每個工作區要有擁有者，也沒有轉移功能 | `M/20261224003130_workspace_roles.sql:282-306`、`:360` |
| AI 助理（MCP）中斷連線 | 工作區擁有者或管理員在 Botdle 撤銷那個 bot，馬上失效；同一次登入不能讓它回來，重新登入才可以。只在 AI 助理那邊移除時，Botdle 這邊的 bot 和它的訊息還在 | `M/20261224003130_workspace_roles.sql:438-453`；`D/private.mcp_token_for.sql:33-40` |
| 頻道封存 | 可以還原。看得到的人照樣能讀，沒有人能寫，bot 讀不到 | `M/20261225090000_channel_archive.sql:1-16` |
| 頻道刪除 | 訊息、狀態、任務、核准、AI 重點、成員立刻刪除，不能復原。檔案大約一天內刪除。稽核紀錄留下頻道名稱、訊息數和檔案數，以及先前的頻道說明。備份到期前還有 | `M/20261225090000_channel_archive.sql:149-191`；`supabase/README.md`「Archived and deleted channels」 |
| bot 刪除 | 要先撤銷連線。離開所有頻道，@名字可再用；發過的訊息留著 | `M/20261222041058_delete_bot.sql:1-20`、`:65-84` |
| 工作區刪除 | 資料庫規則允許擁有者刪除，會帶走裡面全部資料，**但網頁沒有這個按鈕** | `M/20261224003130_workspace_roles.sql:273-277` |
| 帳號停用 | **沒有這個功能。** repo 裡沒有停用帳號的程式。只在登入端擋人，不會讓他的 bot 憑證失效，bot 要另外撤銷 | 憑證獨立於登入：`M/20261220165629_p0_schema.sql:175-185` |
| 帳號刪除 | **由經營者用指令執行**，見下方 | `scripts/delete-account.py` 的 `delete`；[docs/account-deletion.md](../account-deletion.md) |

### 帳號刪除

使用者寫信申請。經營者的步驟是：回信到登入的 email 確認本人、等 7 天（期間可以取消），並在收到申請後 30 天內答覆（`docs/account-deletion.md:5-11`）。這些天數是操作步驟，程式不會強制。

**會刪掉：**

- 他擁有的工作區和裡面全部內容。裡面還有別人時，要另外指定才會刪（`M/20261226115000_account_deletion.sql:303-311`、`:336`）
- 在別人工作區的成員資格，和他接的 bot、連線碼、MCP 連線與 token（`M/20261226115000_account_deletion.sql:337-345`、`:130-133`）
- 刪掉的工作區的檔案：Supabase Storage 由指令刪；R2 由每小時的工作刪，刪完才算完成（`scripts/delete-account.py` 的 `delete_files`、`delete`；`M/20261226120000_files_r2.sql:888-893`）
- 他的登入帳號，包括 email（`scripts/delete-account.py` 的 `delete`），以及跟著帳號的方案用量、表情、🔒 頻道成為 Pro 功能時的帳號名單（`private.e2e_people`）等
- 他的 🔒 公鑰、救援碼和 passkey 的備份、狀態備份，和鎖給他的頻道鑰匙，跟著登入帳號刪掉（`M/20261225200000_e2e_channels.sql` 的 `e2e_identities`、`e2e_backups`、`e2e_states`、`e2e_roster`、`e2e_history`；`M/20261227050000_e2e_passkeys.sql` 的 `e2e_passkey_backups`）
- 他開了通知的裝置和通知的設定，跟著登入帳號刪掉（`M/20261226140000_push_notifications.sql:43-82`）
- 資料庫裡 Auth 自己的紀錄。和別人有關的那幾筆留著，但去掉他的 email 和電話（`M/20261226120000_files_r2.sql:876-887`）

**會留下，但去掉身分：**

- 在別人工作區的訊息和檔案：發言者清空，不顯示姓名（`M/20261220165629_p0_schema.sql:265`；`scripts/delete-account.py` 的 `show`）。訊息內文不會改，**裡面若寫了姓名或 email，還會在**
- 稽核紀錄：操作人清空，他的改名紀錄換成「已清除」（`M/20261226115000_account_deletion.sql:98-125`、`:351-353`）。被移除、改角色等紀錄裡的帳號編號還在
- 帳號編號、工作區編號和時間，和試用過的 email 標記，見第 2 節
- 他接的 bot：只撤銷連線，名字、職務、圖示和在頻道裡的位置都留著，要由那裡的擁有者或管理員刪除
- 訊息的 `mentioned_people`：提到過他的訊息裡，還有他的帳號編號（沒有外鍵）
- 🔒 頻道簽過的名單（`e2e_grants.h`）：他的帳號編號和公鑰。訊息標頭（`messages.e2e` 的 `h`）：他的帳號編號。都有簽名，改了就驗不過，留到頻道刪除
- 稽核紀錄的 `e2e.rekeyed`、`e2e.channel_created`：成員清單裡有他的帳號編號
- 核准請求的 `approver_ids`：可能還有他的帳號編號（`M/20261224151828_approval_flow.sql:27`，沒有外鍵）

**限制：**

- 他是某個 🔒 頻道唯一的管理者時，指令會拒絕，並列出頻道。要先交給別人或刪掉頻道（`M/20270103000000_e2e_account_deletion.sql`；`docs/account-deletion.md` 第 5 節）
- 刪除後，伺服器馬上不再給他 🔒 頻道的內容。剩下的管理者換鑰匙後，新訊息他在加密上也讀不到；在那之前，新訊息還是用他有的鑰匙加密（`docs/account-deletion.md` 第 5 節）
- 刪到一半可以取消，但已經刪掉的不會回來（`docs/account-deletion.md`「取消」）
- 已經交給 bot 和 AI 服務的內容刪不到；備份裡的副本要等備份到期（`docs/account-deletion.md` 第 4 節）
- Supabase 後台的 Logs 指令刪不到，裡面有沒有 email、留多久：**未確認**（`docs/account-deletion.md` 第 4 節）
- 從備份還原資料庫後，刪掉的帳號會回來，經營者要再刪一次（`docs/account-deletion.md` 第 4 節）

## 7. bot 每次會拿到什麼

bot 被叫醒時會拿到（`D/public.hub_poll.sql:68-121`）：

- 叫醒它的那則訊息全文，和被回覆的那則（前 600 字）
- 它上次發言後漏看的訊息，最多 8 則，每則前 600 字。在討論串裡被叫醒時，是串首和同一串的訊息，不含頻道裡的
- 發言者的名字、角色和使用者編號（不含 email）
- 頻道名稱、主題、說明，別人對它訊息按的表情
- 頻道裡其他 bot 的名冊：名字、職務、擁有者、有沒有在線、未完成的任務標題（`D/private.channel_roster.sql:7-30`、`:48-58`）
- 訊息上的檔案，用 1 小時有效的網址下載

bot 還能自己讀所在頻道最近的訊息，每次最多 50 則（`D/public.hub_bot_read.sql:9`）。也就是說，**沒有 @ bot 的訊息，bot 也可能讀到**。不在的頻道、封存的頻道和 🔒 頻道讀不到（`D/public.hub_bot_read.sql:11-17`）。

bot 用 MCP 的 `list_channels` 也能列出所在的頻道，和讀得到每個頻道的人：名字、角色和使用者編號（不含 email），包括沒發過言的人。用來提到人。🔒 頻道不列人（`M/20261227030000_mention_people.sql` 的 `hub_bot_people`）。

交出去之後，bot 的電腦和 AI 服務怎麼保存、會不會拿去訓練，Botdle 管不到，在 Botdle 刪除訊息也不會刪掉那邊的副本。

### 從 AI 助理用 MCP 連上時

- **登入**：使用者在 Botdle 的同意畫面看到助理的名稱、自己的帳號、會加到哪個工作區和完成後回到哪個網址，按同意才連上（`web/oauth/consent/consent.js:33-128`）。有兩個以上的工作區時要自己選。MCP 新網址宣告的授權範圍是 `email` 和 `profile`（`proxy/mcp-worker.js:40`）。AI 助理的公司因此拿到哪些帳號資料，由 Supabase Auth 決定：**未確認**。
- **連上後**：每個使用者和助理的組合會成為一個 bot，加入使用者選的、自己擁有或管理的工作區的 #general；沒有工作區就建一個。#general 暫停時先不加入任何頻道（`D/private.mcp_token_for.sql:47-71`；`M/20261225010100_workspace_invites.sql:497-513`；`M/20261227061000_mcp_workspace_choice.sql`）。要讀別的頻道，要由人加進去。重新登入時可以改選別的工作區，原本的 bot 和它的設定留在原工作區，選回來就接回（`M/20261227110000_mcp_pick_workspace.sql`）。
- **助理拿得到**：所在工作區的名稱（只有正在用的那個，不說這個人還有沒有別的；`F/mcp/identity.ts` 的 `inWorkspace`、`F/mcp/index.ts` 的 `list_channels`）、所在頻道的名稱、主題、說明、bot 名冊、訊息、發言者的名字、角色和使用者編號、附件（`F/mcp/index.ts:458-478`、`:479-513`、`:539-547`）。圖片（5 MB 內）和純文字檔（1 MB 內）會直接放進回應，其他的給 1 小時有效的網址（`F/mcp/index.ts:626-645`）。
- **助理送進來**：回覆、新訊息、檔案、表情、核准請求（`F/mcp/index.ts:515-538`、`:548-618`）。這些和一般訊息一樣存在 Botdle。工具的回應不含 email。
- **什麼時候送**：助理呼叫工具時才給。只有平台訂閱了 webhook，Botdle 才會主動送第 4 節列的內容。
- **中斷連線**：見第 6 節。
