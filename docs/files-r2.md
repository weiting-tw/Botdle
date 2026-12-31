# 檔案加密後放到 Cloudflare R2

狀態：**程式預設關閉，正式環境已開啟。** 新檔案加密後存到 R2，舊檔案也已經搬過去；搬移前的原檔還留在 Supabase Storage（第 9 節步驟 11）。以上由經營者提供，2026-12-27。
以下寫於 2026-12-25，還沒開啟的時候；文中的「現在」是指那時，價格和 Cloudflare、Supabase 的說明也是這天查的。自動測試用 MinIO（同樣講 S3 的服務），不會碰到真正的 R2。

## 1. 結論

**檔案由 `api` 函式加密後才放進 R2，金鑰放在 Supabase Vault。上傳和下載都經過 `api`。**

- 只拿到 R2 的人，看到的都是密文。金鑰在另一家公司的服務裡。
- 誰看得到哪個檔案，規則和現在一樣，檢查的地方也一樣。
- 要拿檔案的瀏覽器、連線程式、MCP 都不用知道 R2 在哪，也不用自己解密。已經裝好的連線程式不用更新。
- 這是**伺服器端加密**：Botdle 的伺服器解得開，能管理 Supabase 專案的人也解得開。和現在的訊息加密一樣，不是「只有你看得到」。

**三件事要先知道：**

1. **現在搬不會省錢**（第 7 節）。59 MB 在兩邊都是免費額度內。理由是把檔案和金鑰分開放，不是費用。
2. **下載流量仍然算 Supabase 的**，因為檔案經過 `api` 解密。R2 不收流量費的好處，這個做法用不到。以後流量大了，可以把解密搬到 Worker（第 2 節的 B），格式不用改。
3. **沒開 R2 時，檔案和今天一樣存在 Supabase Storage，Botdle 不加密。** 金鑰也在 Supabase，在那裡加密等於把鑰匙和鎖放在一起，而且會改變現在的正式環境。

**2026-12-29 更新：網頁改成自己從 R2 拿密文、在瀏覽器解密**（[第 11 節](#11-網頁自己從-r2-下載在瀏覽器解密)）。上面第 2 點從此只適用於 bot、AI 助理和 bot 圖示。它有自己的開關，沒打開時一切照本文其他部分。

## 2. 比較過的做法

| | A. 瀏覽器直接用 R2 的簽名網址 | B. files.botdle.com 上的 Worker | **C. `api` 函式加解密（採用）** |
|---|---|---|---|
| 誰解密 | 瀏覽器和連線程式各自解密，或 R2 用 SSE-C 解 | Worker | `api` 函式 |
| 金鑰要給誰 | 每個能看檔案的人的瀏覽器 | Cloudflare，**和檔案同一家** | 不離開 Supabase |
| `<img>`、`<video>` 能直接用嗎 | 不能：瀏覽器不能替它們加 SSE-C 要的標頭；自己解密就要重寫圖片、影片拖曳和下載 | 能 | 能 |
| 已安裝的連線程式 | 不能用：只接受 hub 自己網址上的檔案，也不會解密 | 不能用，要另外走 hub | 能，不用更新 |
| 擋住太大的檔案 | 文件沒說簽名網址能限制大小（第 3 節） | 自己的程式檢查 | 自己的程式檢查 |
| 用自己的網域 | 不能 | 能 | 不需要 |
| 要多管的東西 | CORS、CSP 裡的帳號網址 | 多一個要部署的程式、一把簽名金鑰、CORS、網域 | 只有 bucket |
| 流量費 | 沒有 | 沒有 | 和現在一樣，算 Supabase 的 |
| 固定費用 | 沒有 | 解密大檔會超過免費方案每次 10 ms 的 CPU，要付費方案，每月至少 5 美元 | 沒有 |

**只比「不加密」的話，A 和 B 誰簡單？** A 少一個程式，但大小沒有文件保證，也不能用自己的網域。B 大小管得住、網址好看，但多一個要部署和看顧的程式。
加上「金鑰不和檔案放在一起」和「舊的連線程式照用」之後，C 最簡單，所以採用 C。

**2026-12-29：網頁改用 A，其他照舊用 C。** A 當時沒選，是因為圖片、影片拖曳和下載都要自己做，現在做了；大小限制只和上傳有關，上傳沒有改。

**什麼時候該換成 B：** Supabase 的流量超過方案內含量（Pro 是每月 250 GB）而且持續成長。那時要接受 Worker 拿得到金鑰。加解密寫在 [`_shared/seal.ts`](../supabase/functions/_shared/seal.ts)，只用瀏覽器和 Worker 都有的 Web Crypto，可以直接搬過去。

來源：[SSE-C](https://developers.cloudflare.com/r2/examples/ssec/)、[Workers 價格](https://developers.cloudflare.com/workers/platform/pricing/)、[Workers 限制](https://developers.cloudflare.com/workers/platform/limits/)。

## 3. R2 的官方說明查到什麼

| 問題 | 答案 | 來源 |
|---|---|---|
| 簽名網址能限制類型嗎 | 能，簽名時把 `Content-Type` 一起簽進去 | [Presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/) |
| 能限制大小嗎 | **文件沒寫。** 也不支援能設大小範圍的表單上傳（POST） | 同上 |
| 能用自己的網域嗎 | **不能。** 簽名網址只能用 `<帳號>.r2.cloudflarestorage.com` | 同上 |
| 能用多久、能用幾次 | 1 秒到 7 天；期限內可以重複用 | 同上 |
| CORS 怎麼設 | bucket → Settings → CORS Policy，填 JSON。瀏覽器直接連 R2 才需要，**這個做法不用設** | [CORS](https://developers.cloudflare.com/r2/buckets/cors/) |
| 能避免覆蓋嗎 | 能，上傳時帶 `If-None-Match: *` | [S3 相容性](https://developers.cloudflare.com/r2/api/s3/api/) |
| 上傳可以不說大小嗎 | 不行，沒有 `Content-Length` 會回 411，所以 `api` 要先把整個檔案加密完再送 | [錯誤碼](https://developers.cloudflare.com/r2/api/error-codes/) |

## 4. 流程

`api` 給的網址長這樣，伺服器自己簽名，不是 R2 的簽名網址：
`https://<專案>.supabase.co/functions/v1/api/files/<bucket>/<路徑>?e=<到期時間>&s=<簽名>`。
簽名包含方法（上傳或下載）、檔案、到期時間，改任何一個就失效。

| 事情 | 怎麼做 | 權限在哪一步檢查 |
|---|---|---|
| **上傳附件** | 1. 向 `api` 要上傳網址，2 小時有效。2. 把檔案 PUT 到那個網址，`api` 核對類型和大小、加密、存進 R2，並在資料庫記下「到了」。3. 寫訊息時附上檔案 | 1：SQL 查這個人或 bot 能不能在頻道發言、型別和大小可不可以。2：簽名；同一個網址只收一次。3：`private.attachments_check` 再查一次頻道、型別、大小 |
| **看圖、下載** | 讀訊息時 `api` 或 `mcp` 給下載網址，1 小時有效。打開網址時 `api` 從 R2 拿密文、解開、送出 | 給網址時：人看資料列規則（RLS），bot 看頻道成員。**離開頻道後拿不到新網址；舊網址最多再用 1 小時，和現在一樣** |
| **影片拖曳** | 瀏覽器要哪一段，`api` 只拿那一段的密文來解 | 同上 |
| **縮圖** | 沒有另外做縮圖。頁面把原圖縮小顯示，和現在一樣 | 同上 |
| **MCP 讀附件** | `get_attachment` 直接解開，把圖片或文字放進回答 | `hub_bot_attachment`：bot 要在那個頻道 |
| **bot 圖示** | 上傳時 `api` 檢查圖片後加密存起來。頁面看到圖示路徑前面有 `r2/`，就向 `api` 要網址，抓一次後留在裝置上 | `icon_files_for_me`，和現在的 Storage 規則是同一個函式（`private.icon_readable`） |
| **刪除** | 換圖示時馬上刪；附件跟著訊息或頻道刪除後，由定期清理刪 | 只有伺服器能刪 |
| **刪除帳號** | [`delete-account.py`](account-deletion.md) 直接刪 Supabase Storage 裡的；R2 裡的交給定期清理，並寫出還有幾個在等 | service role key |
| **定期清理** | 每小時一次，和現在同一個工作。24 小時內沒有掛在訊息上的附件、1 小時內沒有 bot 在用的圖示都會刪，R2 和 Supabase Storage 都清。工作區刪掉後，它在 R2 的檔案下一次就清，不等 24 小時；檔案還沒到的等 3 小時，那時上傳網址已經過期，不會有檔案晚到而沒人知道 | Vault 裡的工作金鑰 |
| **搜尋** | 只搜尋訊息文字，和檔案放哪裡無關 | 不變 |

## 5. 原本查 `storage.objects` 的地方改查什麼

`storage.objects` 只知道 Supabase Storage 裡有什麼。R2 裡的檔案記在新的表 `private.files`：路徑、型別、大小（加密前）、用哪把金鑰、什麼時候到的、搬移時的雜湊。

| 判斷 | 以前 | 現在 |
|---|---|---|
| 訊息附的檔案在不在、型別大小對不對 | `attachments_check` 查 `storage.objects` | 查 `private.file_stored`：先看 `private.files`，沒有再看 `storage.objects` |
| 新圖示在不在 | `hub_set_icon` 查 `storage.objects` | 同上 |
| 哪些檔案沒人用 | `hub_attachment_orphans`、`hub_icon_orphans` | 這兩個不變，繼續管 Supabase Storage；R2 的由 `hub_file_orphans` 管，條件相同 |
| 誰能讀圖示 | Storage 規則 `bot_icons_read` | 舊圖示不變；R2 的由 `icon_files_for_me` 用同一個條件 |

「到了」只由 `api` 或 `mcp` 在 R2 收下之後才寫，使用者沒有辦法自己宣稱。

## 6. 加密

### 格式

- 每個檔案切成 64 KB 一塊，各自用 AES-256-GCM 加密，所以能只解一段。每塊多 16 bytes，每個檔案多 36 bytes。
- 每個檔案有自己的金鑰，由工作區金鑰、亂數、檔案路徑和大小算出（HKDF-SHA-256）。有人在 R2 裡改內容、截斷、把兩個檔案對調，都會解不開，不會送出錯的內容。
- R2 上看得到：工作區、頻道和檔案的編號、大約大小、時間。看不到內容、型別和附件的檔名。

### 金鑰放哪、誰拿得到

| 金鑰 | 在哪 | 誰拿得到 |
|---|---|---|
| 主金鑰（256 位元亂數） | Supabase Vault，名稱 `botdle_file_key_<編號>`；擁有者另外留一份備份 | 能用專案擁有者身分跑 SQL 的人 |
| 工作區金鑰 | 不存。用主金鑰和工作區編號算出來 | `api`、`mcp` 函式，一次一個檔案。有 service role key 的人也能要 |
| R2 的存取金鑰 | Supabase 的 Edge Function secrets | 函式，和能管理 Supabase 專案的人 |

**每個工作區的金鑰不同**，但是由同一把主金鑰算出來，不是各存一把。這樣擁有者只要備份一把，新工作區不用另外設定。代價是主金鑰外流時，所有工作區都受影響；各存一把也放在同一個 Vault，並不會比較安全。

| 誰拿到什麼 | 看得到檔案嗎 |
|---|---|
| 只有 R2（帳號、存取金鑰、或整個 bucket 的備份） | 看不到 |
| 只有資料庫備份 | 看不到，裡面沒有檔案 |
| 一個工作區的金鑰和整個 R2 | 只有那個工作區的 |
| Supabase 專案管理權，或 service role key | **看得到** |

### 金鑰出問題時

- **金鑰不見、內容不對，或 R2 的設定少一個：新檔案一律拒收，不會改存沒加密的。** 頁面顯示「現在不能傳檔案，請通知管理這個 Botdle 的人」。文字訊息照常。資料庫也會擋：開始用金鑰之後才出現在 Supabase Storage 的檔案，不能掛上訊息。
- **沒有備份而金鑰真的不見：R2 裡的檔案永遠打不開。** 所以設定步驟先備份才啟用。搬移前就有、原檔還沒從 Supabase Storage 刪掉的檔案可以救回：照「切回 Supabase Storage」做步驟 1 和 2，不需要金鑰，也不需要 R2，只核對原檔的 SHA-256。其他檔案會列成 `problem`。
- **有備份：** 到 Vault 把備份存成新的 secret，執行 `select private.file_key_relink('<key_id>', '<secret 的名稱>');`。不是同一把會回 `false`，什麼都不改。

### 換金鑰

1. `select * from private.file_key_new();`，備份（第 9 節步驟 6）。
2. `select private.file_key_use('<新的 key_id>');` 之後的新檔案用新的，舊檔案照常能開。
3. `select private.files_move('r2');` 把舊檔案換成新金鑰加密，逐一核對後刪掉舊的密文。刪不掉時檔案已經換好、照常能開，但舊的密文會留在 R2，不會再試；`files_report()` 通常會列出來。檔案被刪除時會一起刪，除非舊金鑰已經先刪了，那時它也沒有人打得開。
4. `select * from private.file_key_status();` 舊的那把 `files` 是 0 之後，`select private.file_key_drop('<舊的 key_id>');`。還有檔案要用時會拒絕。

### 之後接上 🔒 頻道

🔒 頻道現在不能傳檔案，這次也沒有改。之後要做時，檔案會先在裝置上加密，伺服器只收到打不開的位元組。這次的做法不會擋到它：

- `api` 不看內容，把裝置加密過的檔案當成 `application/octet-stream` 再包一層就好，流程、清理、搬移都一樣。
- 解密在裝置上，所以裝置那層也要切塊，影片才能拖曳。`seal.ts` 的格式可以直接在瀏覽器用，只是金鑰換成藏在訊息密文裡的檔案金鑰。
- 要另外做：上傳規則允許 🔒 頻道（現在會拒絕）、檔名放進訊息密文，資料庫裡的路徑只留亂數。

## 7. 費用

官方價格，2026-12-25 查：

| | Supabase（[價格](https://supabase.com/pricing)） | R2（[價格](https://developers.cloudflare.com/r2/pricing/)、[調整公告](https://developers.cloudflare.com/changelog/post/2026-12-08-r2-pricing-update/)） |
|---|---|---|
| 每月免費或內含 | Free：1 GB 儲存、5 GB 流量、50 萬次函式。Pro：100 GB、250 GB、200 萬次 | 10 GB 儲存、100 萬次寫入、1000 萬次讀取 |
| 儲存 | 每 GB 0.0213 美元 | 每 GB 0.015 美元，**2027-01-01 起 0.0185**（那天之前訂閱的，2027-03-15 起） |
| 流量 | 每 GB 0.09 美元（快取命中 0.03） | 免費 |
| 次數 | 函式每 100 萬次 2 美元 | 寫入每 100 萬次 4.50 美元、讀取 0.36 美元 |

每月費用，用 Pro 的內含量和 R2 的新價格算，只算超出的部分：

| 檔案總量 | 放 Supabase Storage | 放 R2 | 差別 |
|---|---|---|---|
| **59 MB（現在）** | 0 | 0 | 沒有 |
| 100 GB | 0 | 90 × 0.0185 = 1.67 | R2 貴 1.67 |
| 200 GB | 100 × 0.0213 = 2.13 | 190 × 0.0185 = 3.52 | R2 貴 1.39 |
| 1000 GB | 900 × 0.0213 = 19.17 | 990 × 0.0185 = 18.32 | R2 便宜 0.85 |

- 約 695 GB 以下，放 Supabase 比較便宜，因為 Pro 已經含 100 GB。用 Free 方案時相反：Supabase 只有 1 GB，R2 有 10 GB。
- **流量兩邊一樣**，都算 Supabase 的。改走函式後用不到 CDN 快取那個較低的價格。
- 每次打開檔案、每次拖曳影片，多一次函式呼叫和一到兩次 R2 讀取。一個月 10 萬次還在兩邊的免費額度內。
- 搬完到刪除原檔之前，兩邊都存一份。

## 8. 變差或變複雜的地方

- **多一家服務會出問題。** R2 或函式停擺時，檔案打不開也傳不上去；文字訊息不受影響。
- **多一把要保管的金鑰**，弄丟就是檔案沒了。
- **下載多一段路**：R2 → 函式 → 你。小檔案差不多，大檔案會慢一點。
- **大檔要整個放進函式的記憶體。** 上限 50 MB 的檔案會用掉約 50 到 110 MB，函式上限是 256 MB（[限制](https://supabase.com/docs/guides/functions/limits)）。在 VM 裡同時傳兩個 50 MB 沒問題。
- **網路很慢時，傳大檔會失敗。** 函式要在 150 秒內回應，最多活 150 秒（Free）或 400 秒（Pro）（同一頁）。50 MB 的檔案，上傳要有約每秒 2.8 Mbit 的速度，整個下載要 2.8（Free）或 1 Mbit（Pro）。10 MB 的圖片只要約 0.6。現在直接傳到 Storage，網頁最多會等將近 10 分鐘。影片播放是一段一段拿，比較不受影響。
- **Supabase 沒有寫明函式能收多大的檔案。** 所以設定步驟裡要用 50 MB 的檔案試一次；不行就照第 9 節切回來。
- **圖示不再直接從 Storage 拿**，第一次要多問 `api` 一次；之後留在裝置上，和現在一樣。
- 在 R2 裡被動過手腳的大檔案，下載會中途停住，不會顯示原因。

## 9. 設定步驟

分成兩種。**不碰金鑰**的步驟可以交給你的 Cloudflare 工具做；**碰金鑰**的只能你自己做，不要貼給任何人，也不要貼進對話。
SQL 都在 Supabase Dashboard → SQL Editor 執行。不要把金鑰寫進 SQL，編輯器會留下紀錄。

### 不碰金鑰（可以交給 Cloudflare 工具）

1. Cloudflare Dashboard → **Storage & databases → R2 → Overview**，第一次用要先按訂閱（有免費額度，但要有付款方式）。
2. **Create bucket**：名稱 `botdle-files`，Location 選 **Automatic**，Storage Class 選 **Standard**。
3. 不要打開 Public Access，不要接網域，不用設 CORS。**這個做法用不到 files.botdle.com，也不用加 DNS。**

### 先更新 Botdle（照平常的方式，順序不能換）

4. 資料庫 migration `20261226120000_files_r2` → `api` 和 `mcp` 函式 → 網頁。做完這步，一切和現在一樣。

### 碰金鑰（只能你自己做）

5. **R2 的存取金鑰。** R2 → Overview → Account Details 的 **API Tokens → Manage** → **Create Account API token**：
   - Permissions：**Object Read & Write**（不要選 Admin）
   - Specify bucket(s)：**Apply to specific buckets only** → `botdle-files`
   - 按 Create 後，把這四個值貼到 [Supabase → Edge Functions → Secrets](https://supabase.com/dashboard/project/_/functions/secrets)。Secret Access Key 只會顯示一次。

   | 名稱 | 值 |
   |---|---|
   | `R2_ENDPOINT` | `https://<帳號 ID>.r2.cloudflarestorage.com`（同一頁的 S3 endpoint，後面不要加 bucket 名稱） |
   | `R2_BUCKET` | `botdle-files` |
   | `R2_ACCESS_KEY_ID` | Access Key ID |
   | `R2_SECRET_ACCESS_KEY` | Secret Access Key |

   不用重新部署。到這裡仍然什麼都沒變。
6. **檔案的加密金鑰。** 執行 `select * from private.file_key_new();`，記下 `key_id`、`vault_name`、`fingerprint`。到 Dashboard → **Integrations → Vault**，打開那個名稱的 secret，**複製到你的密碼管理器，和 `fingerprint` 放在一起。沒有備份就不要做下一步。**

### 打開

7. `select private.file_key_use('<key_id>');` 從這一刻起，新檔案加密後放 R2。
8. 試一次：傳一張圖、一個**接近 50 MB** 的影片，拖曳影片，下載，請一個 bot 讀圖。R2 的 bucket 裡會出現檔案，下載下來打不開才是對的。
   有問題就執行 `select private.file_key_stop();`，新檔案馬上回到 Supabase Storage，已經在 R2 的照常能開。

   [隱私權政策](policies/privacy.zh-Hant.md)和 `web/llms.txt` 寫檔案存在 Cloudflare R2。切回 Supabase Storage 的話，兩邊都要改。

### 搬舊檔案

9. `select private.files_move('r2');` 之後每分鐘搬一輪，頁面照常使用。59 MB 大約幾分鐘。每個檔案都會從 R2 讀回來、解密，大小和 SHA-256 都和原檔相同才算搬完。一次只搬一個檔案，一輪超過一分鐘時，下一輪會讓它搬完。一輪中途斷掉的話，7 分鐘後自動繼續，斷掉的那個檔案排到最後再試。有問題的檔案會記下原因，然後繼續搬下一個；連續三輪都在同一個檔案中斷，也算有問題。
10. `select * from private.files_report();` 看進度。做完時 `left to move to R2` 是 0，也沒有 `problem`。有 `problem` 就再執行一次步驟 9，只會重做沒完成的。

### 之後再決定

11. **原檔還在 Supabase Storage，沒有加密。** 工具不會刪。建議用兩週沒問題、步驟 10 都是 0 之後再刪：Storage → `attachments` 和 `bot-icons` → **Empty bucket**（不要刪 bucket）。刪之前再看一次步驟 10。

### 切回 Supabase Storage

1. `select private.file_key_stop();`
2. `select private.files_move('supabase');`，等 `select * from private.files_report();` 的 `read from R2, encrypted` 變成 0。**檔案會以沒加密的樣子回到 Supabase Storage**，和今天一樣。
3. 刪掉四個 `R2_` secrets。**步驟 2 做完之前不要刪，也不要刪 bucket 和加密金鑰。**

R2 裡的密文會留著。確定不再用之後：

1. 先看 `select * from private.files_report();`，`read from R2, encrypted` 和 `only in R2` 都要是 0。
2. 把 bucket 刪掉。
3. 執行 `delete from private.files where read_from = 'supabase' or stored_at is null;`。這些紀錄說的是 R2 裡的副本，已經沒有了。不刪的話，刪除帳號會一直顯示沒完成。**bucket 還在時不要執行**，不然裡面的檔案沒有人會去刪。

## 10. 測過什麼

| 測試 | 內容 |
|---|---|
| [`http_files_r2.py`](../supabase/tests/http_files_r2.py) | 整個流程對 MinIO 跑：上傳、真的連線程式、MCP、圖示、清理、金鑰不見或不對、搬移、換金鑰、切回來 |
| [`files_r2.sql`](../supabase/tests/files_r2.sql) | 沒有金鑰時什麼都不變；誰能碰金鑰和函式；訊息能附什麼 |
| [`seal_test.ts`](../supabase/functions/_shared/seal_test.ts)、[`files_test.ts`](../supabase/functions/_shared/files_test.ts) | 加密格式、網址簽名、Range |
| [`move_test.ts`](../supabase/functions/_shared/move_test.ts) | 搬移時刪哪一份、什麼時候才換下一輪 |
| [`files-r2.mjs`](../web/tests/files-r2.mjs) | 真的瀏覽器：傳圖、文字、影片、圖示、拒收時的訊息。一個人經過 hub，另一個人直接從 R2 拿 |
| [`files.test.mjs`](../web/tests/files.test.mjs) | 網頁的解密和 hub 的加密對得上；被改過、截斷、換過金鑰的都打不開；影片只拿要的那一段 |

**只在 MinIO 驗過、要在真正的 R2 再確認的：** 簽名被接受、`If-None-Match: *` 擋住覆蓋、Range、刪除、最小權限的金鑰夠用。步驟 8 和 9 會全部用到。

## 11. 網頁自己從 R2 下載，在瀏覽器解密

擁有者 2026-12-29 決定。目的是讓網頁的下載不再算 Supabase 的流量。程式在 [`web/files.js`](../web/files.js)，R2 裡的檔案和格式都不用改，舊檔案不用重傳。

### 流程

1. 讀訊息時，`api` 照舊給下載連結（第 4 節），權限照舊在這一步檢查。打開開關後，回答裡多一個 `direct: true`。
2. 要顯示檔案時，網頁在同一個連結後面加 `&direct` 去問。`api` 核對簽名和期限，從 R2 讀那個檔案最前面的 36 bytes（裡面有算金鑰要的亂數），回答：密文在 R2 的簽名網址、**這一個檔案的金鑰**、型別和大小。
3. 網頁直接從 R2 拿密文，一塊一塊解密、核對。

| 檔案 | 怎麼顯示 |
|---|---|
| 圖片 | 快捲到時才下載，解密後顯示。最近看過的留在記憶體，最多 100 MB |
| PDF、Office、文字 | 解密後交給原本的預覽。文字只下載要顯示的開頭 |
| 影片、音訊 | 播放器只認網址，所以由 `sw.js` 在 `opened/<編號>` 回答，內容是網頁解密後交給它的。一樣只拿要播的那一段。`sw.js` 不拿金鑰，也不存東西 |
| 下載 | 網頁先下載解密，再用原檔名存檔。這段時間按鈕寫「下載中…」 |

**任何一步失敗，或 12 秒沒有回應，就改走 hub 的連結**，和以前一樣。影片播到一半才失敗時會從頭載入。同一頁連續三個檔案都失敗，就不再試，直到重新整理。

### 還是經過 Supabase 的

- bot 的連線程式和 MCP 讀檔案，照舊。它們不用更新。
- bot 圖示。每張很小，每台裝置只抓一次就留著，多問一次金鑰反而比較慢。
- iPhone、iPad 主畫面上的 Botdle 按「下載」。那裡沒有自己的下載功能，要靠連結打開。看圖、看影片、預覽不受影響。
- 上傳。收進來的流量不計費，而且大小要由 `api` 把關。
- 直接下載失敗、改走 hub 的；不能用 service worker 的瀏覽器放影片和音訊；用 Ctrl 或 ⌘ 按下載。
- 每個檔案問一次金鑰，不到 1 KB。

### 誰拿到什麼

| 外流的東西 | 能做什麼 |
|---|---|
| hub 的下載連結 | 和以前一樣：最多 1 小時內拿得到那個檔案 |
| R2 的簽名網址 | 到期前（和 hub 的連結同時到期，最多 1 小時）能下載密文，打不開。不能寫入、刪除或讀別的檔案 |
| 一個檔案的金鑰 | 只解得開那一個檔案，而且要先有密文。同時還能寫入 bucket 的人，可以用它假造那一個檔案。算不回工作區金鑰，也算不出別的檔案的 |

- 能拿到金鑰的人，本來就能拿到整個檔案，所以給金鑰沒有多給權限。成員被移出後最多還能用 1 小時，也和以前一樣。
- 金鑰只在網頁的記憶體裡，登出或關掉就沒了。`api` 的回答標了 `no-store`，不會進瀏覽器的快取。
- **Cloudflare 仍然看不到內容**，但會直接看到下載的人的 IP、瀏覽器、從哪個網站來和時間。以前這些只有 Supabase 看得到。隱私權政策已經寫進去。
- CSP 只放行我們自己的那一個 bucket，不是整個 R2：任何人都能開 R2，全部放行的話，萬一頁面被塞了程式，就有地方把資料送出去。
- 🔒 頻道不能傳檔案，這次沒有改。

### 變差的地方

- 每個檔案要先問一次金鑰，小圖片會慢一點點；大檔案少繞一段路。
- 按下載要等整個檔案解密完才出現在瀏覽器的下載清單，最大 50 MB，手機記憶體少時可能失敗，那時會改走 hub。
- 開了通知的人本來就有 `sw.js`，打開開關後，看過影片或音訊的人也會裝上。從發佈網頁那天起，它只回答 `opened/`，其他請求直接放行，但瀏覽器每次開頁都要先問它，可能慢幾十毫秒。
- 在圖片上按右鍵「複製圖片網址」，得到的是只在這一頁有效的網址。

### 打開

**順序不能換。** 每一步做完，檔案都和以前一樣走 hub，直到最後一步。

1. **核對 bucket 的網址。** 已經填在 `web/config.js` 的 `R2_FILES` 和 `web/index.html` 裡 CSP 的 `connect-src` 最後，`web/tests/vendor.test.mjs` 會核對兩邊相同。它要等於 `R2_ENDPOINT` 加上 `/`、`R2_BUCKET` 和最後一個 `/`，也就是 Cloudflare Dashboard → R2 → `botdle-files` → **Settings** → **S3 API** 顯示的網址再加 `/`。對不上時檔案照樣打得開，只是全部走 hub。這個網址不是密碼，每個下載檔案的人都會看到。換 bucket 時，兩個地方一起改。
2. **設 CORS。** 同一個 bucket → **Settings** → **CORS Policy** → **Add CORS policy** → JSON，貼上後按 Save：

   ```json
   [
     {
       "AllowedOrigins": ["https://app.botdle.com"],
       "AllowedMethods": ["GET"],
       "AllowedHeaders": ["range"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

   不要打開 Public Access，也不用改存取金鑰。CORS 只決定哪個網站的頁面讀得到回答，沒有簽名的請求照樣被拒絕。
3. 更新 `api` 函式。沒有資料庫 migration，`mcp` 不用更新。
4. 發佈網頁。
5. **打開：** Supabase → Edge Functions → Secrets，加上 `R2_DIRECT`，值是 `on`。不用重新部署。已經開著的頁面，下一次問連結時才會知道。
6. **試一次：** 重新整理，看一張圖、一個 PDF，播影片並拖曳，下載一個檔案；iPhone 的 Safari 和主畫面各一次。在瀏覽器的開發人員工具 → Network，檔案應該來自 `r2.cloudflarestorage.com`；`/functions/v1/api/files/` 只剩結尾是 `&direct` 的。

### 關掉

刪掉 `R2_DIRECT`，或改成別的值。檔案不會動，網頁下一次問連結時就全部走 hub；已經拿到的 R2 網址和金鑰，最多還能用 1 小時。CORS 可以留著。

### 只在 MinIO 驗過、要在真的環境再確認的

R2 的 CORS、簽名網址被 R2 接受、iPhone 和 Mac 的 Safari 放影片和存檔。
