# Botdle 政策草稿

2026-12-26 依 `main`（`38eb3ad`）整理；檔案存放、「看重點」和信件的現況由經營者在 2026-12-27 提供。**全部是草稿，還沒生效，也不是法律意見。** 發佈前要填完 [values.json](values.json)，並請律師確認。

| 文件 | 繁體中文 | English | 網頁 |
|---|---|---|---|
| 隱私權政策 | [privacy.zh-Hant.md](privacy.zh-Hant.md) | [privacy.en.md](privacy.en.md) | `/privacy/` |
| 服務條款 | [terms.zh-Hant.md](terms.zh-Hant.md) | [terms.en.md](terms.en.md) | `/terms/` |
| 使用規範 | [acceptable-use.zh-Hant.md](acceptable-use.zh-Hant.md) | [acceptable-use.en.md](acceptable-use.en.md) | `/acceptable-use/` |
| 支援 | [support.zh-Hant.md](support.zh-Hant.md) | [support.en.md](support.en.md) | `/support/` |

不做成網頁的：

- [資料清單](data-inventory.md)：收集什麼、存在哪、誰看得到、留多久，附程式位置
- [功能待辦](feature-todo.md)：政策需要、但還沒有的功能
- [GDPR 補充](gdpr.md)：以後要開放給歐盟使用者時，還要補什麼

## 發佈前最重要的三件事

1. **提前 30 天用 email 通知，現在沒有群發功能。** 要先有做得到的人工步驟：怎麼取得名單、用什麼寄、怎麼留紀錄（T17）。
2. **信件還有幾項要核對。** 登入信已改由 SMTP2GO 寄出，支援信箱收得到信（經營者提供，2026-12-27）。支援回信是不是也由它寄出、追蹤和保存的設定還沒確認（T4）。
3. **刪除帳號要由經營者人工處理。** 工具和[操作步驟](../account-deletion.md)都有了，但要有人看信箱、守住 30 天的期限。是某個 🔒 頻道唯一管理者的人，要先交給別人或刪掉頻道才能刪；他處理不了時怎麼辦，還沒決定（T1）。

## 邀請制測試期間的短版

`short/` 有隱私權政策和服務條款的短版，中英文各一份，從完整草稿濃縮，照 2027-01-01 的 `main`（`e20a9256`）核對過。完整草稿保留，發佈條件不變。

- 網址：`botdle.com/privacy/`、`/terms/`（英文），`/zh-Hant/privacy/`、`/zh-Hant/terms/`（中文）。由 `scripts/short-policies.mjs` 用使用指南的版型產生。
- 發佈條件只有 [values.json](values.json) 裡 `short` 的三個值：`operatorName`、`contactEmail`、`effectiveDate`。**少一個就沒有頁面，也沒有連結。** 還缺什麼用 `node scripts/short-policies.mjs` 看。
- 三個都填好了：經營者只寫專案名稱和「由個人經營」，聯絡信箱是 support@botdle.com，生效日期是 2027-01-02。要先收起來，就把 `effectiveDate` 改回 `null` 再發佈。
- **填了 `effectiveDate`，下一次發佈就會上線，填未來的日期也一樣。** 程式不會等到那一天；不想提早上線，就到那時再填。
- 完整版準備好時會取代短版，兩個版本不會同時出現。到時 `/zh-Hant/privacy/` 和 `/zh-Hant/terms/` 會消失，要先決定要不要轉址。
- 連結在登入頁、「設定」的「教學與條款」、介紹頁的頁尾。App 的連結指到 `botdle.com`，所以要先發佈 `botdle.com`，再發佈 `app.botdle.com`。
- 兩份都寫「重大變更人工寄 email 通知」「人工處理刪除」，發佈前要確定有人做得到。
- 改到政策寫的功能時，短版也要一起改，並更新 `effectiveDate`。

## 怎麼做成網頁

- 文字只寫在這個資料夾的 md，值只寫在 [values.json](values.json)。發佈時由 `scripts/policies.mjs` 產生網頁，不要另外維護一份 HTML。
- **只要還有一個值是 `null`、一個值標了 `pending`，或一項檢查的 `done` 是 `false`，四個頁面和所有連結都不會發佈。** 現在的網站不受影響。
- 看還缺什麼：

```bash
node scripts/policies.mjs
```

### 格式約定

| 寫法 | 用途 |
|---|---|
| `# 標題` | 只有第一行，也是網頁的標題 |
| `<!-- draft -->` 到 `<!-- /draft -->` | 只給審稿的人看，產生網頁時整段拿掉。blockquote 只能放在這裡 |
| `{{key}}` | 填入 values.json 的值。只能用那裡有的 key |
| `【需律師確認 L3：…】`、`[Lawyer to confirm L3: …]` | 給律師看的標記，產生網頁時拿掉。編號對照下面的表 |
| `## 標題 <!-- #id -->` | 固定的錨點，中英文用同一個 id |

- 只用 `##`、`###` 標題、段落、`-` 和 `1.` 清單（最多一層巢狀）、表格、**粗體**、`code`、連結和 HTML 註解。
- 清單前後空一行。同一段不要手動換行。
- 文件互連用同語言的檔名，例如 `privacy.zh-Hant.md#assistants`。不要從那四份文件連到 README 或 gdpr.md，它們不會變成網頁（草稿說明區塊除外）。
- 中英文的章節、清單和表格要一一對應。不一致時以繁體中文為準。
- 草稿說明以外，不要出現「草稿」「待填」「TBD」。

## 已經決定的

| 項目 | 決定 | values.json |
|---|---|---|
| 經營者 | 個人，不是公司，所以不寫「本公司」 | |
| 聯絡、隱私、檢舉信箱 | 共用 support@botdle.com | `contactEmail` |
| 最低年齡 | 13 歲以上，未成年人要有法定代理人同意（L6） | `minAge` |
| 重大變更和停止服務 | 提前 30 天用 email 通知 | `noticeDays` |
| 代寄登入信和支援回信 | SMTP2GO | `mailService` |
| 收支援信件 | Cloudflare Email Routing 收下，再轉到經營者的 Gmail 和自己管理的郵件伺服器 | |
| 檢舉回覆 | 3 個工作天內 | `reportDays` |
| 申訴 | 14 天內 | `appealDays` |
| 資料庫備份 | 最多 7 天。Supabase Pro 每天備份，檔案不在裡面 | `backupDays` |
| 語言 | 以繁體中文為準 | |
| 歐盟和英國 | 不主動開放，見 [gdpr.md](gdpr.md) | |
| 經營者地址 | 目前打算不公開，用聯絡信箱代替，所以沒有這個欄位。要律師確認（L17、L18） | |

## 還沒決定的

填進 [values.json](values.json)。

| values.json | 要決定什麼 | 用在哪裡 | 提醒 |
|---|---|---|---|
| `operatorName` | 經營者名稱 | 隱私、條款 | 個資法第 8 條要告知名稱。填真實姓名，填了就會公開，也會留在 git 紀錄 |
| `effectiveDate` | 生效日期 | 隱私、條款、使用規範 | [功能待辦](feature-todo.md)的 T1 到 T8 處理完再定 |
| `court` | 第一審管轄法院 | 條款 | 請律師一起確認（L8） |
| `liabilityCap` | 責任上限 | 條款 | 免費服務寫零元可能無效，請律師建議（L7） |
| `sourceLicense` | 原始碼的授權 | 條款 | repo 是公開的，但沒有 LICENSE |
| `lawyer`（在 `checks`） | 律師看完下面的表 | 全部 | 看完並改好後，把 `done` 改成 `true` |
| `production`（在 `checks`） | 查完下一節的正式環境 | 全部 | 和政策寫的一致，才把 `done` 改成 `true`。例如條款寫額度還沒啟用、不開放自行註冊 |

訊息、檔案和稽核紀錄現在沒有保存期限，政策照實寫。要訂期限，得先做 T10。

## 要在正式環境查的

2026-12-26 查過一次，4、5、6 的結果由經營者在 2026-12-27 更新。4 和 6 還沒查完，11、13、14 還沒查，所以 `production` 還是 `false`。查完要核對隱私權政策和[資料清單](data-inventory.md)的寫法。之後打開表裡任何一項功能前，也要先改政策。

| # | 項目 | 結果（2026-12-26） | 還沒查 | 去哪裡查 |
|---|---|---|---|---|
| 1 | 備份和紀錄 | Supabase Pro，[每天備份、保留 7 天](https://supabase.com/docs/guides/platform/backups)。沒有開 PITR 的紀錄可查，照 7 天寫。檔案不在備份裡 | 各種紀錄保留幾天，裡面有沒有 email | Supabase 的 Logs |
| 2 | 伺服器端訊息加密 | 已開啟 | 開啟前的舊訊息有沒有補跑加密 | [supabase/README.md](../../supabase/README.md#message-encryption) |
| 3 | 額度和註冊邀請碼 | 額度沒有啟用，沒有開始收費的日期。新帳號建立工作區時需要註冊邀請碼，成員不能發碼。「邀請朋友」（成員發邀請、對方自己開帳號）做好了但預設關閉，打開時政策草稿裡「功能開放後」的字要拿掉 | | [supabase/README.md](../../supabase/README.md#plans-and-invite-codes) |
| 4 | **信件的收發** | 登入信由 SMTP2GO 寄出，支援信箱收得到信（經營者提供，2026-12-27） | 支援回信是不是也由 SMTP2GO 寄出；SMTP2GO 後台頁尾寫的資料地點；開信和點擊追蹤、信件封存都關閉；方案的紀錄保留幾天；要不要申請關閉千分之一的留存（L4） | Supabase 的 Authentication → Emails；SMTP2GO 和 Cloudflare 後台 |
| 5 | 「看重點」 | 已開啟。按了才會把那則長訊息的文字交給 Cloudflare Workers AI（經營者提供，2026-12-27） | | [supabase/README.md](../../supabase/README.md#main-points-of-long-messages) |
| 6 | 檔案放 Cloudflare R2 | 已改放。新檔案由後端加密後存到 R2，舊檔案也已經加密搬過去。鑰匙在 Supabase Vault，Cloudflare 沒有。搬移前的原檔還暫時留在 Supabase Storage（經營者提供，2026-12-27） | bucket 在哪個地區、有沒有關閉公開存取；舊的 bot 圖示有沒有搬完；原檔什麼時候刪，刪完要改隱私權政策和 `web/llms.txt` | [files-r2.md](../files-r2.md) |
| 7 | MCP 的 Cloudflare Worker | 已部署，`https://mcp.botdle.com/mcp` 有回應 | | [domain-move.md](../domain-move.md) |
| 8 | 註冊 | 關閉（Auth 公開設定 `disable_signup: true`） | 登入和註冊的頻率限制（T7） | Supabase 的 Authentication |
| 9 | 登入的 IP 和瀏覽器資訊 | `auth.sessions` 在登入期間保留，登入結束就刪掉那一列。資料庫裡的 Auth 稽核紀錄是空的 | Supabase 自己的紀錄保留幾天 | Supabase 的 Auth 設定和 Logs |
| 10 | 地區 | 資料庫在 ap-northeast-1（東京） | Edge Functions、紀錄和備份的處理地區（L4） | Supabase |
| 11 | AI 平台能不能從登入授權拿到使用者的 email | | 用測試帳號連一次，看 token 的內容 | 隱私權政策的 AI 助理一節 |
| 12 | 測試 bot 的自動喚醒 | 有一個測試 bot 開著。會通知 Anthropic，不含訊息內容。隱私權政策的服務商清單寫了 | | [supabase/README.md](../../supabase/README.md#waking-a-test-bots-routine) |
| 13 | 網址什麼時候切到 botdle.com | | 切換日。影響提供網頁的是 GitHub 還是 Cloudflare，和送件要填的網址 | [domain-move.md](../domain-move.md) |
| 14 | 登入的真人檢查（Turnstile） | | Supabase 的 CAPTCHA 保護有沒有打開；widget 的 Pre-clearance 有沒有關著（開著會多一個 `cf_clearance` cookie） | [human-check.md](../human-check.md) |

介紹頁寫「訊息和檔案存放時都會加密」。訊息和 R2 裡的檔案由 Botdle 加密；還留在 Supabase Storage 的原檔靠 Supabase，[它的說明](https://supabase.com/security)是所有客戶資料存放時都有加密，但沒有特別提到檔案。隱私權政策把兩層分開寫。

## 需律師確認

| # | 條文 | 要確認什麼 |
|---|---|---|
| L1 | 隱私：蒐集什麼、為什麼 | 法律依據（個資法第 19 條）、特定目的和個資類別的寫法 |
| L2 | 隱私：我們看得到什麼 | 經營者在哪些情況可以看內容；這個承諾要做得到。介紹頁的常見問題也寫了，改的時候兩邊一起改 |
| L3 | 隱私：誰在蒐集 | 經營者、工作區擁有者、bot 擁有者各自的責任，和委託關係 |
| L4 | 隱私：地區和對象 | 國際傳輸（個資法第 21 條） |
| L5 | 隱私：保留和刪除 | 刪除帳號後，程式會留下別人工作區裡的訊息、檔案和稽核紀錄，但拿掉名字。這樣夠不夠；試用過的 email 標記能不能留。🔒 頻道簽過的成員名單裡有帳號編號和公開金鑰，訊息標頭裡有帳號編號，改了就驗不過簽名，所以刪不掉，會留到頻道刪除：這樣能不能留，告知得夠不夠 |
| L6 | 隱私：未成年人；條款：你的帳號 | 13 歲以上、未成年人要有法定代理人同意。原稿建議 18 歲，但 [OpenAI 的規範](https://developers.openai.com/apps-sdk/app-submission-guidelines)要求適合 13 到 17 歲的使用者，所以改了。同意怎麼取得、怎麼證明；程式現在不檢查年齡 |
| L7 | 條款：責任限制 | 消保法第 12 條、民法 |
| L8 | 條款：準據法和管轄 | 對消費者的保障 |
| L9 | 隱私和條款：修改 | 哪些變更要重新同意 |
| L10 | 條款：這份條款 | 定型化契約的審閱期間（消保法第 11 條之 1） |
| L11 | 條款：暫停和終止 | 事由、通知、申訴 |
| L12 | 隱私和條款：語言 | 以繁體中文為準 |
| L13 | 隱私：安全和事故 | 事故通知和通報（個資法第 12 條）。這一條在 2025-11-11 修正 |
| L14 | [gdpr.md](gdpr.md) | 全部，以及「不主動開放」夠不夠 |
| L15 | 使用規範：誰負責、檢舉 | bot 行為的責任分配；著作權法的侵權通知程序 |
| L16 | 條款：方案和額度 | 收費、七日解除權和例外、退款（消保法第 19 條）。收費前才需要 |
| L17 | 條款：經營者資訊 | 消保法第 18 條第 1 項第 1 款要求，通訊交易要提供「企業經營者之名稱、代表人、事務所或營業所及電話或電子郵件等消費者得迅速有效聯絡之通訊資料」。免費服務、個人經營適不適用；適用的話，只給名稱和 email 夠不夠 |
| L18 | 隱私：誰在蒐集 | 不公開經營者地址可不可以。個資法第 8 條第 1 項第 1 款要告知的是「公務機關或非公務機關名稱」，沒有寫地址。第 2 條第 8 款的非公務機關包括自然人，所以個人經營也要告知名稱 |

**法律版本：** 2026-12-26 查全國法規資料庫的[個人資料保護法](https://law.moj.gov.tw/LawClass/LawAll.aspx?PCode=I0050021)第 2、8 條和[消費者保護法](https://law.moj.gov.tw/LawClass/LawAll.aspx?PCode=J0170001)第 18 條，其他條文是 2026-12-25 查的。個資法 2025-11-11 修正的條文（包括第 12 條的通報和第 21 條）標示為施行日期由行政院定，查的時候尚未生效。發佈前要再查一次。

## 放在網站哪裡

四個頁面都不用登入就能看，有中英文。連結放在三個地方，填完才會出現：登入頁、介紹頁的頁尾、「設定」的「教學與條款」。

登入頁一按就把 email 送出去，所以告知要放在登入頁，不能等登入後才出現。

## 之後另外做：使用者的同意

這次只有頁面和連結，**沒有同意勾選，也沒有紀錄**（T2）。要新的畫面、一張紀錄表和 hub 端的檢查。設計先留著：

1. **登入頁只告知，不當成同意。** 這時還不知道對方是新使用者還是舊使用者。
2. **第一次登入後，建立或加入工作區之前**，顯示重點和連結，由使用者自己勾選，預設不勾。從邀請連結來的人也一樣。不同意就登出。
   - ☐ 我已閱讀並同意服務條款和使用規範
   - ☐ 我已閱讀隱私權政策，知道內容會交給頻道裡的 bot 和它們的 AI 服務，而且一般頻道沒有端對端加密
3. **「已閱讀」和「同意」分開寫**，因為隱私權政策是告知，不是每一項都以同意為依據（L1）。
4. **記下**使用者編號、各文件的版本、時間和語言。
5. **舊使用者和重大修改：** 生效後第一次打開時顯示同一頁，並列出改了什麼。
6. **開始收費時：** 付款前另外取得同意。

加入工作區、新增 bot 和 AI 助理的授權頁，也可以加上提醒：內容會交給 bot 的 AI 服務，接上的人要為 bot 負責。
