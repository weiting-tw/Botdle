# 編輯已送出的訊息：設計

狀態：設計稿，還沒寫任何產品程式。以 `main` 的 `2a51b847` 為準；行號也是那一版的。路徑簡寫：`M/` 是 `supabase/migrations/`，`F/` 是 `supabase/db-functions/`。

## 1. 結論

**做得到，第一版約 7 個 PR，先關著上線，全部到位後才打開。**

| 問題 | 第一版的做法 |
|---|---|
| 誰能改 | 只有寫的人自己。擁有者和管理員都不行，bot 也不行 |
| 能改什麼 | 自己送的一般文字訊息。附件、@ 到誰、回覆哪一則都不變 |
| 多久內 | **24 小時**（[第 1 題](#2-要產品主人決定的事)） |
| 看得到改之前的嗎 | 訊息標「已編輯」，按下去看得到每一版，**頻道裡的人都看得到**（第 2 題） |
| bot 還沒拿走 | 拿到的是新內容 |
| bot 已經拿走 | 不再通知它，它手上的還是舊內容。訊息下面寫「scout 看到的是改之前的內容」 |
| 新加的 @ | 不通知任何人，也不標成 @ 的顏色 |
| 已經是任務、核准用到的 | **不能改**。要改就再發一則 |
| 🔒 頻道 | 第一版不能改，選單寫出原因 |
| 刪除單一訊息 | 現在不行，任何人都不行。建議見[第 11 節](#11-刪除單一訊息還沒有的功能) |

## 2. 要產品主人決定的事

**第 1 題：送出後多久內可以改？**（[圖](q1-time-limit.png)）

- **A. 24 小時內（建議）**：隔天早上才發現打錯也來得及，又不會有人回頭改幾個月前說過的話。
- B. 15 分鐘內：只救剛送出就發現的錯字。
- C. 不限時間：最方便，但舊對話隨時可能變。

**第 2 題：誰看得到改之前的內容？**（[圖](q2-earlier-versions.png)）

- **A. 頻道裡的人都看得到（建議）**：bot 可能已經照舊的內容做了，大家要能看出它為什麼那樣回。代價是貼錯的密碼改掉之後，還是看得到舊的那份；這要靠刪除訊息解決。
- B. 只有寫的人自己看得到：別人只知道改過，不知道改了什麼。
- C. 不留：改了就沒有了。之後誰也說不清 bot 當時看到什麼。

**第 3 題：bot 已經拿到舊內容時，要不要給一個「請它看新內容」的按鈕？**（[圖](q3-tell-bot.png)）

- **A. 要（建議）**：按下去只是幫你在輸入框寫好一則回覆，你自己按送出才會通知 bot。改錯的指示時少打一次字，也不會不小心叫醒它。
- B. 不要，只寫出它看到的是舊內容：畫面更少東西，要通知就自己回覆。

三題都選別的也不會改到資料的存法：時間是一個設定值；誰看得到只改讀取的權限；按鈕是最後一個獨立的 PR。例外是第 2 題選 C：資料庫仍要留著 bot 拿走的那一版到它做完，才不會重送時給錯內容。

## 3. 其他已經選好的預設

| 事情 | 預設 | 為什麼 |
|---|---|---|
| 在哪裡改 | 借用下面的輸入框，上面多一條「正在編輯訊息」 | 手機鍵盤、@ 名單、中文輸入法都已經做好；訊息列每次更新會整列換掉（`web/app.js:4088`），把輸入框放進去容易掉字 |
| 手機怎麼叫出來 | 只用「⋯」，**不做長按** | 長按是手機選字，設計規範寫明長按不能開東西（`docs/design-system.md:224`） |
| 按 ↑ | 輸入框完全空白（沒有字、檔案、回覆對象）時，改自己在這裡的上一則 | 那一則不能改時不往前找，直接說原因，免得改到別則 |
| 清成空白 | 沒有附件就不能儲存 | 那是刪除，不是編輯 |
| 沒改任何字就儲存 | 直接關掉，不標「已編輯」 | |
| 改的次數 | 一則最多 20 次、每人每分鐘最多 20 次 | 每次都留一版，要有上限 |
| 兩個分頁同時改 | 後存的那個不會蓋掉前一個，會說「這則剛剛在別的地方改過」，字留在框裡 | |
| 頻道封存、失去發言權 | 不能改 | 和不能按表情一樣（`M/20261225090000_channel_archive.sql:196`） |
| 頻道暫停 | 可以改 | 暫停時人還能說話 |
| 寫的人刪了帳號 | 留在別人工作區的訊息，誰都不能再改 | `sender_user_id` 變成空的 |

### bot 的訊息為什麼不能改

1. **別人已經照它做了。** bot 的話會叫醒別的 bot、成為任務的結果和核准的依據，改掉就對不上。
2. **bot 可能被別人的內容騙。** 它若能改自己說過的話，就能把出錯的痕跡蓋掉，人也不會再收到通知。
3. **沒有必要。** 它發一則更正就好，現在給 bot 的說明也是這樣寫（`supabase/functions/mcp/skills/botdle-channels/SKILL.md:59`）。
4. 每個事件只收一次回覆（鍵是 `reply:<event_id>`，`connector/botdle.py:2601`），開放編輯還要另外改重送的規則。

之後若要「邊想邊更新同一則」，那是另一個功能（進度顯示），不要用編輯來做。

## 4. 現況

### 資料庫

- **訊息誰都不能改或刪。** 登入的人對 `messages` 只有讀和新增（`M/20261220165705_p0_rls.sql:167-189`、`342-356`），也有測試守著（`supabase/tests/rls_smoke.sql:247`）。網頁是直接新增一列，不經過 api（`web/app.js:6973` 起）。
- **沒有「改過」的欄位，也不能從別的欄位看出來。** 表情會動到 `messages.reacted_at`（`M/20261224151908_message_reactions.sql:87-103`），換金鑰會重寫 `body_enc`，兩者看起來都像更新。
- **加密只在新增時做。** `messages_zz_seal_body` 是 BEFORE INSERT（`M/20261223180000_message_encryption.sql:182-186`）。直接 `update body` 不是被檢查擋下（`:44-48`），就是存成明文。編輯要自己加密。
- **新增時的其他檢查，更新時都不會跑**：@ 解析、@ 人的位置、附件、方案上限、封存、推播、叫醒 bot。「不再叫醒、不再通知」因此是天生的，但權限和封存要自己再查。
- `mentioned_people` 存的是**第幾個字**（`M/20261227030000_mention_people.sql:73-77`）。內文變了，位置要重算，不然顏色會標在錯的字上。

### bot 怎麼拿到內容

- **內容是交出去那一刻現讀的，沒有留底。** `hub_poll` 每次都從訊息表讀（`F/public.hub_poll.sql:112-121`），`recent`（`:78-106`）、`reply_to`（`private.replied_to`，`M/20261225200000_e2e_channels.sql:520`）、`hub_bot_read`（`F/public.hub_bot_read.sql:22-27`）也是。
- **「dispatched」不等於還沒拿到。** 交出去只加 `attempt` 和 `handed_at`，狀態不變（`F/public.hub_poll.sql:46-57`）；收到確認才變 `delivered`。沒確認的會再交一次，同一個 `event_id` 可能第二次就變成新內容。
- **連線程式收到就整包存在自己電腦上**（`connector/botdle.py:3048-3064`），之後不再重讀，當機重跑也用那一份。所以「已收到但還沒開始做」的 bot，看到的也是舊內容。
- MCP 的 `get_new_messages` 一拿就確認（`supabase/functions/mcp/index.ts:783-826`）。webhook 會先送前 280 個字，**而且不改送達狀態**（`F/public.hub_mcp_webhook_claim.sql:48-52`）。
- bot 的對話會接續，舊內容留在它的記憶裡，收不回來。

### 任務、核准

- 任務的標題是加入時抄下來的第一行（`private.task_title`，`M/20261227040000_tasks.sql:563`），改了訊息，標題不會跟。之後派工時，bot 會另外拿到原訊息的現況。
- **每則 @bot 的普通訊息都有一列 `task_assignments`**（`private.messages_task_open`，同檔 `:1507`），那不代表它是任務清單上的任務。要看 `tasks.source_message_id`、`tasks.message_id` 或 `task_assignments.task_id`。
- 核准只記編號，請求的文字和它回覆的那則都是現讀的（`M/20261224151828_approval_flow.sql:8-11`）。決定的備註就放在 `status` 訊息的內文裡（同檔 `:91`）。
- `docs/design/bot-delegation.md:286` 的設計寫明靠「沒有編輯功能」來保證核准和訊息一致。

### 網頁

- 收到 `messages` 的 UPDATE，會在 150 毫秒後重讀頻道（`web/app.js:5656-5665`）。**所以舊網頁也會看到新內容，只是沒有「已編輯」。**
- 引用顯示的是原訊息的現況；但不在畫面上的舊訊息，讀過一次就不再重讀（`readQuoted`，`:5190-5198`），改了會一直顯示舊的。
- @bot 的顏色是看名字標的（`namesFor`，`:3596`），不看當時有沒有真的 @ 到，要改。
- 在討論串的輸入框按 Esc 會關掉整個討論串（`:9393-9400`），編輯時要先攔下來。
- 輸入框空白時按 ↑ 現在沒有作用，可以用（`:9209-9213`）。

## 5. 畫面

圖都用產品現有的頁面和樣式，加上假資料做的。

| 畫面 | 電腦 | 手機 |
|---|---|---|
| 從「⋯」選「編輯訊息」 | [01](01-desktop-menu.png) | [04](04-phone-menu.png) |
| 正在編輯 | [02](02-desktop-editing.png) | [05](05-phone-editing.png) |
| 改過之後 | [03](03-desktop-edited.png)、[深色](03-desktop-edited-dark.png) | [06](06-phone-edited.png)、[深色](06-phone-edited-dark.png) |
| 不能改的原因 | [07](07-locked.png) | |

### 操作

1. **開始**：「⋯」選單的「編輯訊息」（排在「複製連結」後面，因為規範要「開討論串」第一），或在空白的輸入框按 ↑。輸入框原本有草稿就先收起來，結束後放回；編輯中的字不進草稿，也不進待送清單，不會變成一則新訊息。
2. **編輯中**：輸入框上方一條「正在編輯訊息」，原訊息加主色外框。送出鈕換成「儲存」。附件和貼上鈕收起來（附件不能改，手機也多出位置打字）。提示的字要能換行，不能像回覆那條一樣截掉。bot 已經拿走時，這裡就先說。
3. **儲存**：Enter 或「儲存」。Shift+Enter 換行。中文輸入法選字時的 Enter、↑、Esc 都不算。@ 名單開著時，這些鍵先給名單用。
4. **取消**：Esc 或 ✕。有改字也直接取消，不問；同一個分頁內再按「編輯訊息」，會帶回剛才改到一半的字。
5. **失敗**：字留在框裡，寫出原因。編輯中變成不能改（例如剛好被加入任務、超過時間），也一樣，還可以複製出來另外發。
6. 換頻道、登出、自動更新頁面時，視為取消。頁面自動更新要等編輯結束（現有的守門在 `web/app.js:8427-8438`）。

### 別人正在看

- 內容原地換掉，不響提示音、不算未讀、不跳到最下面。
- **捲動不跳**：沿用現有做法，固定畫面上第一則的位置；改的剛好是最上面露出一半的那則，就固定它的下緣（「看重點」已經這樣做，`web/app.js:3663-3674`）。停在最底部的人留在底部。
- 正在選字或按到那則的選單時，等放開再換。

### 每一版的小視窗

開在整則訊息下面，不蓋住「請它看新內容」；太長就在裡面捲。時間是那一版寫好的時候。手機上「已編輯」的字很小，可以按的範圍要加到 44px，做的時候要量有沒有蓋到上下的按鈕。

### 鍵盤和報讀

- 「編輯訊息」是選單裡的一般項目，方向鍵、Home、End、Esc 照舊。不能改時還是選得到，讀得到原因（沿用 `web/app.js:6533-6537`）。
- 開始時焦點進輸入框，游標在最後，輸入框的名稱念成「編輯訊息」。儲存或取消後：從選單來的回到那則的「⋯」，按 ↑ 來的留在輸入框。
- 儲存後用現有的 `role=status` 念「已儲存」。別人改訊息不主動念，免得一直打斷；讀到那則時會念「已編輯」。
- 「已編輯」是按鈕（`aria-haspopup="dialog"`），開出來的視窗焦點在標題，Esc 關閉並回到按鈕。

### 「已編輯」放哪裡

放在時間旁邊。別人連續發的訊息，第二則起不顯示名字和時間（`web/style.css:607`），所以那一行要在改過時單獨露出「已編輯」，不然看不到。

### 文字（中英文）

| 鍵 | 中文 | 英文 |
|---|---|---|
| `edit.menu` | 編輯訊息 | Edit message |
| `edit.menu.key` | 輸入框空白時按 ↑ 也可以 | Or press ↑ in an empty box |
| `edit.now` | 正在編輯訊息 | Editing message |
| `edit.save` | 儲存 | Save |
| `edit.cancel` | 取消 | Cancel |
| `edit.keys` | Enter 儲存，Esc 取消 | Enter to save, Esc to cancel |
| `edit.bot.has` | {bot} 已經收到原本的內容，改了不會再通知它 | {bot} already has the original. Editing won't notify it again |
| `edit.kept` | 改之前的內容，頻道裡的人還是看得到 | People in this channel can still see the original |
| `edit.at.new` | 新加的 @ 不會通知 | New @mentions don't notify anyone |
| `edit.saved` | 已儲存 | Saved |
| `edit.mark` | 已編輯 | Edited |
| `edit.versions` | 改之前的內容 | Earlier versions |
| `edit.versions.first` | 最早送出的 | First sent |
| `edit.bot.old` | {bot} 看到的是改之前的內容 | {bot} saw the version before the edit |
| `edit.bot.tell` | 請它看新內容 | Ask it to read the new version |
| `edit.bot.tell.text` | @{bot} 我改了這則，請照新的內容做。 | @{bot} I edited this message. Please go by the new version. |
| `edit.quote` | 之後改過 | Edited since |
| `err.edit.task` | 已經是任務，不能改 | It's a task now, so it can't be edited |
| `err.edit.approval` | 核准用到這則，不能改 | An approval relies on it, so it can't be edited |
| `err.edit.late` | 超過 24 小時，不能改了 | It's been over 24 hours, so it can't be edited |
| `err.edit.e2e` | 🔒 頻道還不能編輯訊息 | Messages in 🔒 channels can't be edited yet |
| `err.edit.conflict` | 這則剛剛在別的地方改過，請重新編輯 | It was just edited somewhere else. Start again |
| `err.edit.often` | 改太多次了，不能再改 | Edited too many times |
| `err.edit.empty` | 沒有內容，不能儲存 | Nothing to save |

兩個以上的 bot 看到舊內容時合成一句：「scout、coder 看到的是改之前的內容」，第 3 題的按鈕一次寫給這幾個。`{bot}` 用顯示名稱，寫進輸入框的 @ 用代號。「24 小時」用設定值代入。

## 6. bot 看到哪個版本

每則訊息有版本號，從 1 開始，每改一次加 1。**第一次交給 bot 時，把當時的版本記在那次送達上，之後重送也給同一版。**

| 改的時候，bot 在哪一步 | bot 拿到什麼 | 畫面 |
|---|---|---|
| 還沒拿走（電腦關著、還在等） | 新內容，只拿到一次 | 只有「已編輯」 |
| 交出去了，還沒確認 | 舊內容；重送也是舊的 | 看到的是改之前的內容 |
| 已收到，排隊中或正在做 | 舊內容，不打斷 | 同上 |
| 已回覆、失敗、逾時 | 舊內容。不重做，也不多收一次回覆 | 同上；它回覆裡的引用標「之後改過」 |
| 送出後才改派給別的 bot（`F/public.hub_reassign_task.sql:107`） | 新的 bot 拿到當下的版本 | 各自標示 |
| webhook 已經送出前 280 個字 | 版本從那時就固定，接著讀全文也是舊的 | 看到的是改之前的內容 |
| 之後讀頻道、被回覆帶到、當成前文 | 新內容，附上 `edited_at` | 不另外寫 |
| 沒被 @ 到 | 沒有通知；之後讀頻道看到新內容 | 只有「已編輯」 |

**為什麼重送要給同一版：** 確認可能只是在路上掉了，bot 其實已經照舊的在做。第二次若給新內容，就沒有人說得出它做的是哪一版。

**做不到的：**

- bot 自己去讀頻道時，伺服器沒有記錄它讀到哪一版。所以畫面只說「看到的是改之前的內容」，**不說「bot 沒看過舊的」**。
- 已經送到別人電腦和 AI 服務的舊內容收不回來。

**新加和拿掉的 @：** 誰被 @ 到，以送出那時為準，`mentioned_agent_ids` 不變。編輯時打新的 @，輸入框旁寫「新加的 @ 不會通知」，存下來是普通文字的顏色。拿掉 @ 也不會取消已經排好的送達。要叫別的 bot，就發新訊息。「頻道裡人說話就叫醒全部」的頻道也一樣，只看第一次送出。

## 7. 和其他功能的關係

| 這則訊息 | 能改嗎 | 改了之後 |
|---|---|---|
| 已經在任務清單上，或是派工、`task_request` | 不能 | 任務刪掉後可以再改（在時間內）。先改、再加入任務也可以，標題用新的 |
| `approval_request`、核准的決定（`status`） | 不能 | |
| 核准的依據 | 不能，**等待中和決定後都鎖住** | 算法見下面 |
| 被 @ 但不是任務的普通訊息 | 可以 | 靠版本記錄說明 bot 看到什麼 |
| 被引用 | 可以 | 引用顯示新內容。那則回覆是在改之前寫的，或回覆的 bot 拿到的是舊版，就加「之後改過」，按下去跳到原訊息看每一版 |
| 討論串的開頭 | 可以 | 串裡也看到新內容和「已編輯」。不讓串變成未讀 |
| 推播 | 可以 | **不用改**。推播本來就不帶訊息內容（`supabase/functions/api/push.ts:129-176`），也不會再發一次 |
| 「看重點」 | 可以 | 舊的重點自動丟掉（`messages_summaries_drop`，`M/20261226110000_message_summaries.sql:41-57`），要看再按一次。舊版不能看重點 |
| 搜尋 | 可以 | 馬上搜得到新內容，搜不到舊內容。沒有索引，每次現讀（`M/20261230110000_thread_notifications.sql:201`） |
| 伺服器端加密 | 可以 | 新舊版都用訊息的金鑰加密，見第 8 節 |
| 有附件 | 可以改字 | 附件不變。第一版不能增減 |
| 表情 | 可以 | 留著，不通知 |
| 🔒 頻道 | 不能 | 見第 9 節 |
| 從 🔒 分享出去的那份 | 可以 | 🔒 裡的紀錄保存當時送出的全文，不變；查對應訊息時多讀 `edited_at`（`web/secret-share.js:192`），改過就在紀錄上寫「之後改過」 |

### 「核准的依據」怎麼算

從核准請求往回找：它回覆的那則，再往上一則一則找到頭，路上遇到的人寫的訊息都鎖住（最多 20 層，和接話上限一樣）。bot 提出請求時沒說是哪一則的，就算它當時在這個頻道拿到、還沒回覆的那些。沿用 `hub_request_approval` 裡 `counted` 的算法（`M/20270101160000_reassign_rules.sql:111-133`），但在請求建立時就把結果存下來，不要事後重算，因為送達狀態會變。

改了之後才有人請求核准，是允許的：核准的人看得到「之後改過」和「看到的是改之前的內容」，知道 bot 是照哪一版提出的。

`docs/design/bot-delegation.md` 之後要做的「綁定那一則訊息的核准」，要改成也綁定版本號，並用同一個鎖。那一行（`:286`）在第 1 個 PR 更新。

**限制：** 核准以外、只用文字說「好，照做」的對話，沒有鎖。能靠的是每一版都看得到。這也是第 2 題建議選 A 的原因。

## 8. 要改什麼

### 資料表

```sql
alter table public.messages
  add column version smallint not null default 1,   -- 有固定預設值，不會重寫整張表
  add column edited_at timestamptz;

alter table public.delivery_events
  add column handed_version smallint;               -- 空的：還沒交出去，或是上線前的舊資料

create table private.message_versions (             -- 改之前的每一版
  message_id uuid not null references public.messages (id) on delete cascade,
  version smallint not null,
  body text not null default '', body_enc bytea,
  body_key uuid references private.message_keys (id) on delete restrict,
  mentioned_people jsonb not null default '[]',
  written_at timestamptz not null,                  -- 這一版是何時寫的
  primary key (message_id, version),
  check ((body_enc is null) = (body_key is null) and (body_enc is null or body = ''))
);

create table private.message_locks (                -- 核准用到的訊息
  message_id uuid not null references public.messages (id) on delete cascade,
  approval_id uuid not null references public.approvals (id) on delete cascade,
  primary key (message_id, approval_id)
);

create table private.edit_settings (                -- 只有一列
  one boolean primary key default true check (one),
  enabled boolean not null default false,
  within interval not null default '24 hours'
);
```

- 上線前已經交出去的送達（`attempt > 0` 而 `handed_version` 是空的）當成版本 1，不用補資料。
- 舊版不記「誰改的」：只有寫的人能改，帳號刪除時也就不用另外清。
- `message_locks` 要用現有的 `approvals` 補一次，只補 24 小時內的訊息；時間改成不限時，要先全部補完。
- 兩張新的 `private` 表都開 RLS、收回所有人的權限，比照 `private.message_summaries`。`body_key` 要有索引。

### 函式

| 函式 | 做什麼 |
|---|---|
| `public.hub_edit_message(p_user_id, p_message_id, p_text, p_version)`（新） | 唯一能改的路。給 `service_role`，由 api 呼叫 |
| `private.edit_block(m, p_user_id)`（新） | 回傳不能改的原因代碼，或空的。寫入用它；網頁也用同一個答案 |
| `public.message_edits(p_message_ids uuid[])`（新） | 網頁用：每則能不能改、原因、哪些 bot 拿到的是舊版。先查 `private.signed_in_now()` 和讀取權 |
| `public.message_versions(p_message_id)`（新） | 網頁用：每一版的內容和時間。第 2 題的答案就是這裡的一個條件 |
| `private.message_as_of(m, p_version)`（新） | 把內文換成某一版，給重送用 |
| `hub_poll`、`hub_mcp_webhook_claim` | 交出去時記 `handed_version = coalesce(handed_version, m.version)`，內文用 `message_as_of` |
| `hub_poll`、`hub_bot_read`、`replied_to` | 改過的多一個 `edited_at` |
| `hub_request_approval`（最新在 `M/20270101160000_reassign_rules.sql:32`） | 存 `message_locks` |
| `hub_task_add`、`hub_request_approval` | 先 `for share` 鎖住訊息再讀內文 |
| `messages_seal`、`messages_unseal`、`message_key_drop`、`message_encryption_status` | 加上 `message_versions`。**漏了 `message_key_drop`，外鍵會擋住，金鑰刪不掉；漏了 `messages_seal`，換金鑰時舊版還留在舊金鑰** |

`hub_edit_message` 的順序，照現有的上鎖順序（`M/20261227040000_tasks.sql:42-52`）：

1. 讀訊息，鎖頻道（`for share`）。查 `person_in_channel(…, true)` 和 `channel_not_archived`。看不到的訊息一律回「找不到」。
2. 鎖這則的 `delivery_events`（依編號），再鎖訊息（`for update`）。鎖好之後**重新**查 `edit_block`，因為等的時候可能剛好變成任務或被請求核准。
3. 版本不是 `p_version` 就回 `edit_conflict`。字一樣就直接回傳，什麼都不寫。
4. 舊內文原樣搬進 `message_versions`（已加密的直接搬密文，不解開）。
5. 新內文：把 `<@編號>` 換成名字、重算位置，只留原本就 @ 到的人；長度上限 32,000 和送出時一樣；用現在的金鑰加密。啟用加密但拿不到金鑰時拒絕，不存明文。
6. 更新內文、`mentioned_people`、`version`、`edited_at`。**不動** `created_at`、`mentioned_agent_ids`、`attachments`、`idempotency_key`。
7. `audit_log` 只記「改過、第幾版」，不記內容，因為那張表刪不掉。

`hub_poll` 用 `for update skip locked`，遇到正在改的會跳過，下一次再拿。它的內文和版本號來自同一個查詢、同一個時間點，所以兩邊不會對不上。這個要有並行測試。

### 權限

- 不給登入的人 `UPDATE`，`rls_smoke.sql:247` 的測試留著。
- `edited_at`、`version`、`handed_version` 是看得到頻道的人就能讀的欄位，不含內容。
- 擁有者、管理員、OAuth 登入的 agent、連線程式的 token 都走不到 `hub_edit_message`：api 只用登入的人自己的編號呼叫，函式再比對 `sender_user_id`。

### api

`POST /owner/messages/:id/edit`，內容 `{text, version}`，回 `{version, edited_at}`。錯誤代碼對應上面的 `err.edit.*`。沿用 `/owner/messages/:id/summary` 那一段的登入檢查（`supabase/functions/api/index.ts:1014`）。log 不寫內文。

### 網頁

- `MESSAGE` 多讀 `version,edited_at`。資料庫還沒更新時退回舊欄位，做法同 `task_listed`（`web/app.js:5169-5174`）。
- 「⋯」現在只在能加任務或開討論串時才有（`web/app.js:6444`），要加上「能編輯」；討論串裡的選單也要有「編輯訊息」。
- `message_edits` 不存在或功能沒開，就沒有「編輯訊息」和 ↑；但有 `edited_at` 的訊息還是要標「已編輯」。
- `readQuoted` 在收到 UPDATE 時，丟掉那一則的暫存再讀。
- 改過的訊息只替 `mentioned_agent_ids` 裡的 bot 上色。
- 草稿、自動更新、換頻道、登出、Esc 照第 5 節。
- 新的鉛筆圖示照 `docs/design-system.md` 第 4 節畫；「編輯訊息」和「已編輯」寫進規範。

### 連線程式和 MCP

- 舊版連線程式遇到不認得的欄位會略過（`Event.__init__`，`connector/botdle.py:590-633`），**不用更新也能用**，也不用提高最低版本。
- 新版把前文和被回覆那則的 `edited_at` 寫給 agent：`（改過）`。要提高 `VERSION`。
- MCP 的 `read_channel` 會自動帶出新欄位；`get_new_messages` 是一個一個對的，要加（`supabase/functions/mcp/index.ts:797-826`），工具說明補一句「有 `edited_at` 表示送出後改過」。

### 通知

不用改。編輯不寫入推播佇列、不叫醒 bot、不響提示音、不算未讀。等著送的推播照送，因為它不帶內容。

### 文件

打開功能的那個 PR 一起改，不能先改，否則會寫得像已經有：

- `docs/policies/privacy.*.md:13`、`terms.*.md:52`、`support.*.md:73-75`、`data-inventory.md`（訊息那幾列、保存期限）、`feature-todo.md:27`（T11），中英文都要。要寫明**改掉不等於刪掉**：舊版會留到頻道或工作區刪除。
- `docs/SECURITY.md` 加一列：只有寫的人能改、每一版都留、任務和核准用到的改不了。
- `docs/api.md`、`docs/mcp-listing.md`、`docs/account-deletion.md`（處理指定內容的要求時，舊版也要一起處理）。

## 9. 🔒 頻道

**第一版不能改，選單寫「🔒 頻道還不能編輯訊息」。** 按 ↑ 也顯示同一句。伺服器也會擋（`messages.e2e` 不是空的就拒絕），不只靠畫面。

不是把密文換掉就好：

- 簽名裡有訊息編號，但沒有版本（`docs/e2e-format.md` 4.2）。直接換掉，讀的人看不出改過。
- 伺服器也可以把新的換回舊的，沒有人會發現。這樣就違反 🔒「不用相信伺服器」的承諾。
- 同一個編號出現第二次，連線程式會當成重播而拒收（`docs/e2e-format.md` 4.5）。

**之後的做法：** 編輯是一則新的、有簽名的訊息，寫明改哪一則、第幾版、前一版的雜湊。讀的人自己套上去，少了一版就看得出來。要改格式、網頁和連線程式，而且要先讓所有人讀得懂，再開放寫。大小是另一個專案，建議和外部專家審查一起排。

## 10. 分批上線

每一批上線後，舊網頁和舊連線程式都照常。**順序一律是資料庫、函式、網頁**，功能開關最後才打開。

| PR | 內容 | 上線後看得到什麼 |
|---|---|---|
| 1 | 欄位、三張表、交出去時記版本並固定內容、核准的鎖、金鑰維護。更新 `bot-delegation.md` | 沒有變化。開始累積版本紀錄 |
| 2 | `hub_edit_message`、`message_edits`、`message_versions`、api 路徑。開關關著，一律回「還沒開放」 | 沒有變化 |
| 3 | 網頁的讀：「已編輯」、每一版、bot 看到舊內容、引用的「之後改過」、捲動 | 沒有變化（還沒有改過的訊息） |
| 4 | 網頁的改：選單、↑、輸入框、不能改的原因 | 沒有變化（開關關著就不出現） |
| 5 | MCP 和連線程式帶 `edited_at` | bot 多一個欄位，都是空的 |
| 6 | 政策、說明文件。合併並發佈後，由主人執行 `update private.edit_settings set enabled = true` | **開放編輯** |
| 7 | 「請它看新內容」（第 3 題選 A 才做） | 多一個按鈕 |

1 要先上線一段時間再開放，讓 24 小時內的訊息都有版本紀錄；隔一天就夠。3 一定要在 6 之前，否則改過的訊息沒有標示。4 和 5 可以同時做。

開著的舊分頁在開放後會看到新內容，但沒有「已編輯」，重新整理就有。現有的自動更新會處理大部分。

### 怎麼退回

- **先關開關**：`set enabled = false`。馬上不能再改；已經改的保持新內容，標示和每一版都看得到。多數情況這樣就夠。
- 網頁、api、MCP 各自退回上一版都可以，資料庫多的欄位不影響它們。
- 資料庫要退：先關開關，還原 PR 1 改過的函式。**欄位和 `message_versions` 先留著**，刪掉就找不回改之前的內容，也說不出 bot 看到哪一版。

## 11. 刪除單一訊息（還沒有的功能）

**現在任何人都不能刪單一訊息。** 沒有權限、沒有函式、也沒有按鈕；只有擁有者和管理員能刪整個頻道（`docs/PRODUCT.md:40`、`M/20261227040000_tasks.sql:1903`）。

**建議：清空內容，留下一列「這則訊息已刪除」。** 不能真的刪掉那一列，因為外鍵會跟著刪：整個討論串、從它來的任務、核准和送達紀錄。

- **會清掉**：內文、每一個舊版、附件檔案、重點、表情、@ 到誰。還沒被 bot 拿走的就不送了。
- **誰能刪**：寫的人，不限時間；擁有者和管理員也能刪別人和 bot 的，用來移除違規內容，會留紀錄（不含內容）。
- **任務和核准用到的**：也能刪，因為貼錯密碼時一定要刪得掉。任務標題和核准的決定留著，寫明依據已刪除。
- **要先說清楚**：bot 和 AI 服務已經拿到的副本收不回來，備份最多再留 7 天。不能復原，要先確認一次。
- **🔒 頻道**：可以清掉密文，但伺服器也能假裝有人刪了，畫面要分得出來。另外設計。

**大小：中，約 3 個 PR**（資料庫、檔案和 api／網頁／政策文件），和編輯共用版本表、選單和鎖的判斷。建議接在編輯之後馬上做，因為留著舊版之後，「貼錯密碼怎麼辦」只有刪除能解決。

## 12. 和「私訊」設計互相影響的地方

另一份設計在做私訊，這裡不設計它，只列要對齊的事：

1. **私訊若也是一種頻道，編輯可以直接用。** 條件是「能不能讀、能不能說話」仍由 `private.person_in_channel` 回答。另外做一張訊息表的話，編輯、版本、送達都要再做一次，不建議。
2. **「頻道裡的人都看得到改之前的內容」在私訊就是對方看得到。** 文案裡的「頻道」要換個說法。
3. **對方離開或封鎖之後**，還能不能改自己說過的話，要由私訊那邊決定；這裡的預設是不能再說話就不能改。
4. 私訊若做成端對端加密，適用第 9 節，第一版不能改。
5. 兩邊都會改 `hub_poll`、`web/app.js` 的訊息選單和 `MESSAGE` 欄位。**後合併的要重新產生 `supabase/db-functions/` 的檔**，migration 檔名要排在最後。
6. 兩邊都要改隱私權政策和資料清單的同幾行，建議由後上線的一起整理。

## 13. 要寫的測試

| 在哪裡 | 測什麼 |
|---|---|
| `supabase/tests/edit_message.sql`（新） | 寫的人可以；擁有者、管理員、別的成員、被移除的人、OAuth 身分不行。bot 的、系統的、別種類型的不行。封存、🔒、超過時間、任務、核准（等待中和決定後、隔幾層的、沒指明哪一則的）不行。開關關著不行 |
| 同上 | 新的 @bot、@人 不產生送達、推播和任務。@人 的位置正確，包括 emoji 和中文。`created_at`、附件、@ 名單不變 |
| 同上 | 沒改字不加版本；版本不對回衝突；次數上限；清空時有沒有附件 |
| `supabase/tests/message_encryption.sql` | 改過的內文和每一版都不是明文；沒有金鑰時拒絕；換金鑰、停用、刪金鑰都包含舊版 |
| `supabase/tests/edit_race.py`（新） | 改和 `hub_poll` 同時：內文和記下的版本一定對得上。改和加入任務、請求核准同時：不會兩個都成功而內容不同 |
| `supabase/tests/http_edit.py`（新） | 沒拿走的給新的；拿走沒確認的重送給舊的；改派的給新的；webhook 之後讀全文是同一版；兩台電腦各自記錄；舊資料當版本 1 |
| `supabase/tests/message_summaries.sql`、`rls_smoke.sql` | 改了重點會丟掉；登入的人仍不能直接 `UPDATE`，也讀不到 `private.message_versions` |
| `supabase/functions/` | api 的錯誤代碼；MCP 帶 `edited_at`；log 沒有內文 |
| `connector/tests/` | 多了欄位不影響；有「（改過）」；同一個事件重送，日誌檔裡的內容不變 |
| `web/tests/edit.test.mjs`（新） | 選單和原因；↑ 只在完全空白時；輸入法和 @ 名單的鍵；Esc 不關討論串；草稿收起再放回；失敗時字還在；資料庫還沒更新時照常 |
| `web/tests/scroll.test.mjs`、`reply-search.test.mjs` | 改上面、中間、最上面露一半的那則，捲動不跳；引用會更新 |
| `web/tests/browser.mjs` | 電腦和手機、深淺色、文字放大；按鈕大小；焦點回到哪裡；中英文 |
| `web/tests/flows.mjs` | 兩個瀏覽器：一個改，另一個即時看到，bot 沒有再被叫醒 |

`verify` 的本機走一遍也加一步：改一則已回覆的訊息，確認沒有第二次回覆。

## 14. 沒有檢查的

- 這份是讀程式寫的，SQL 沒有執行過，鎖的順序要在 PR 1 用並行測試確認。
- 沒有看正式資料庫的設定和資料量，也沒有量編輯多出來的讀取次數（每改一次，正在看的每個人各重讀一次頻道，和現在按表情一樣）。
- 示意圖只畫了繁體中文和一個 bot。沒有畫英文、比 390 更窄的手機、多個 bot、很長的名字；深色的對比只用眼睛看過，沒有量。
- 沒有在真的 iPhone、Android 或讀屏軟體上試過。
