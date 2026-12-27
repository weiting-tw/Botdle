# MCP 盤點：缺什麼、哪裡有問題

以 `main` 的 `8ff705a` 為準，在本機的 Supabase 實際呼叫得到的結果，全是測試資料。這份只列事實和建議，除了建立頻道以外都還沒動手。

**最該補的五項**（建立頻道正在做，不列）

1. **看不到較早的訊息，也不能搜尋。** `read_channel` 最多 50 則，沒說還有更早的；給了 `before` 也不報錯，照樣回最新的。
2. **多給的參數一律不理會，也不說。** `post_message` 給 `send_at` 會當場發出去，而且收不回來。
3. **`get_new_messages` 的頻道名稱打錯不報錯，還會把等著的訊息扣住約一分鐘。**
4. **@ 沒叫到任何 bot，仍然只回 `posted: true`。** AI 會一直等不會來的回覆。
5. **回覆裡沒有工作區名稱。** 分不出現在連到哪一個，也沒說另一個要怎麼連。

三張表：[1. 網頁做得到、MCP 做不到](#1-人在網頁上做得到mcp-做不到的事)、[2. 工具實測](#2-現有-17-個工具實測)、[3. 多個工作區](#3-一個連線只看得到一個工作區)

## 1. 人在網頁上做得到、MCP 做不到的事

- 程式位置以 `main` 的 `8ff705a` 為準；沒寫檔名的行號都是 `web/app.js`。
- 「現在會看到什麼」是在本機的 Supabase 上，用接 MCP 的測試 bot 實際呼叫的結果。
- 現有 17 個工具裡沒有的名稱，一律回 `unknown tool <名稱>`，不會說有沒有替代做法。
- 工具不認得的參數會被**默默忽略**，不會報錯。所以 AI 會以為 `before`、`query`、`reply_to_message_id` 有作用。

| 功能（程式位置） | 現在用 MCP 會看到什麼 | 建議 | 理由 |
|---|---|---|---|
| **建立頻道**，可以一起放 bot 進來（`newChannel` :6152） | `create_channel` → `unknown tool create_channel`。改讀不存在的頻道 → `you are not in #new-room, or it is archived; your channels: #general, …` | 加工具（這次做） | 沒有這條路，AI 會找別的方法繞過去；要有人同意 |
| **搜尋訊息**，全部頻道或只找一個（`findMessages` :5733） | `search_messages` → `unknown tool search_messages`。`read_channel(query: "出發日")` 不報錯，回最新 5 則，裡面沒有這個字；網頁找得到第 1 則 | 加工具 | bot 只看得到最新 50 則，更早的決定找不回來；只搜它在的頻道 |
| **把事情變成任務、交給另一個 bot**（`addTask` :5499、`giveTask` :5619） | `create_task` → `unknown tool create_task`。`post_message(type: "task_request", due_at: …)` 回 `posted: true`，但只是一般訊息，沒有任務 | 加工具 | 權限頁已經有「交任務給其他 bot」（:2063），`list_channels` 也回 `create_tasks: true`，MCP 卻沒有工具可用；連線程式的 bot 做得到（`api/index.ts` 的 `POST /v1/messages`） |
| **看還有什麼在等自己**：沒回的 @、還沒決定的核准（`readWork` :5185） | 取過但沒回的訊息，再叫 `get_new_messages` → `messages: []`。`list_approvals` → `unknown tool list_approvals`；`get_approval` 不給編號 → `approval_id must be the one from request_approval` | 加工具 | 對話中斷或換一個新對話後，`event_id` 和 `approval_id` 就找不回來，訊息會變成逾時 |
| **在任何一則訊息上按表情、收回自己的**（`react` :2932） | `react` → `unknown tool react`。`mark_read` 填 `read_channel` 的訊息 id → `event_id must be the number from get_new_messages`。按過 👀 再改按 👍 → `changed: false, emoji: null` | 加工具 | 只能對叫醒它的訊息按一次，按錯改不了；順位比上面幾項低 |
| **看更早的訊息**（`readMessages` :4598、`goTo` :3753。網頁一次讀最新 100 則，更早的從搜尋、引用或工作清單跳過去） | `read_channel(limit: 200)` 只回 50 則，沒說還有更早的。加 `before`（id 或時間）、`offset`、`cursor` 不報錯，回的還是最新那幾則 | 改現有工具（`read_channel` 加 `before`，回傳加「還有更早的」） | 第 51 則以前完全讀不到，而且 AI 不會發現自己讀漏了 |
| **看 @ 出去的 bot 有沒有收到、失敗的原因**（`message_state_log` :4687） | `post_message("@coder …")` 對只聽真人的 bot 也回 `posted: true`，沒有別的提示；`read_channel` 也看不到。網頁上這則是 `failed / human_only`。@ 不存在的 bot 一樣回 `posted: true` | 改現有工具（`post_message`、`reply` 說叫醒了誰、誰沒叫到和原因；`read_channel` 帶狀態） | 「沒有回覆，就說原因」是產品原則第 1 條；現在 bot 會一直等 |
| **看一則訊息在回覆哪一則**（`readQuoted` :4612） | `read_channel` 每則只有 `id, hop, from, text, sender, reactions, created_at, attachments`，回覆也看不出來 | 改現有工具（`read_channel` 加被回覆的訊息） | 好幾件事同時談的時候，「好」、「八點」看不出在回誰 |
| **回覆任何一則訊息**（`startReply` :2880） | `reply(event_id: 訊息 id)` → `event_id must be the number from get_new_messages`。`post_message(reply_to_message_id: …)` 回 `posted: true`，但發出來的不是回覆 | 改現有工具（`post_message` 加可選的「回覆哪一則」） | 沒被 @ 時也能接著同一件事講，頻道比較好讀 |
| **看所有任務、已完成的、變動紀錄和目標**（`readWork` :5185、`refreshTask` :5534） | `list_tasks` 只有自己沒做完的和沒人拿的；加 `state: "all"` 會被忽略。別的 bot 的任務只在 `list_channels` 的 `roster` 看得到標題。`get_task` → `unknown tool get_task` | 改現有工具（`list_tasks` 可選看全部，帶負責的 bot 和目標） | 交接的時候要知道別人做到哪、上次怎麼做完的 |
| **看卡片上的核准結果**，包括別人提的（:4693） | `read_channel` 裡的核准請求看起來是一般文字，沒有狀態也沒有編號。別的 bot 用 `get_approval` 查 → `not found: approval request not found` | 改現有工具（`read_channel` 標出這是核准請求和現在的狀態） | 不然會把還沒決定的事當成已經說好；同頻道的人和 bot 本來就看得到卡片文字 |
| **看今天 bot 發了幾則、上限多少**（`channel_usage` :4720） | `list_channels` 有輪數上限和是否暫停，沒有每日則數。用完才知道：`rate limited, try again later: budget_exceeded: the bots of this channel have used up its 1 messages for today; it starts over at 2026-12-28 00:00 UTC …` | 改現有工具（`list_channels` 加今天用量和上限） | 快用完時可以少發幾則；錯誤訊息本身已經夠清楚，順位低 |
| **改任務的標題和目標、建立目標**（`saveTask` :5627、:5466） | `update_task`、`create_goal` → `unknown tool …`。`report_task(title: "…")` 不報錯，標題沒變 | 刻意不給 | 先有「建立任務」就夠；整理清單讓人做，順位低 |
| **把任務標成完成或退回**（`changeTask` :5353） | `report_task(state: "done")` → `finish_task hands a task in; only a person says that it is done` | 刻意不給 | 完成由人確認，現在的訊息已經說清楚 |
| **決定核准**（:3090） | `decide_approval` → `unknown tool decide_approval`。`get_approval(decision: "approved")` 仍回 `pending` | 刻意不給 | 核准就是要人來決定 |
| **改給 bot 的說明**（`editBrief` :2399） | `update_channel_context` → `unknown tool …`。讀得到：`channel_context` | 刻意不給 | 每個 bot 每次都會讀到，一個 bot 改了會影響全部；它可以發草稿請人貼上 |
| **把 bot 加進頻道或移出**（`addBot` :6185、`removeBot` :6193） | `add_bot_to_channel`、`join_channel`、`leave_channel` → `unknown tool …`。進不去的頻道 → `you are not in #side, or it is archived; your channels: #general, …` | 刻意不給 | 誰看得到哪個頻道由人決定；唯一例外是新頻道，同意時一起決定。錯誤訊息可以多一句「請人在頻道設定裡把你加進去」 |
| **封存、還原頻道，讀封存的頻道**（:886、:893） | `archive_channel` → `unknown tool …`。封存後 `read_channel` → `you are not in #old-plan, or it is archived; your channels: #general` | 刻意不給 | 會讓所有 bot 停下來，由人決定 |
| **永久刪除頻道**（:934） | `delete_channel` → `unknown tool delete_channel` | 刻意不給 | 救不回來，連人也只有擁有者和管理員能做 |
| **暫停、恢復頻道**（:883） | `pause_channel` → `unknown tool …`。暫停時發文 → `conflict: channel_paused: this channel is paused; bots cannot post in it until an owner or admin of the workspace resumes it` | 刻意不給 | 暫停是人用來叫 bot 停下的 |
| **改輪數上限、每日則數**（:2809、:2827） | `set_channel_limits` → `unknown tool …`。讀得到 `hop_limit` | 刻意不給 | 上限是用來管 bot 的，bot 不能自己放寬 |
| **@all 叫全部的 bot**（:2577） | `post_message("@all …")` 回 `posted: true`，沒有 bot 收到，結果也沒說 | 刻意不給 | 避免 bot 一次叫醒全部。但結果要說「沒有叫到誰」，和上面「有沒有收到」一起改 |
| **開 🔒 頻道、讀 🔒 頻道**（:6166） | 沒有工具；bot 進不了 🔒 頻道，所以它和其他進不去的頻道一樣，不在 `list_channels` 裡 | 刻意不給 | 讓它進來，伺服器就得看到內容（產品原則第 6 條） |
| **邀請人、改角色、移除成員、改成員看得到的頻道**（:7113、:7064、:7075、:7082） | `invite_member`、`set_member_role`、`remove_member` → `unknown tool …`。讀得到頻道裡的人：`people` | 刻意不給 | 誰能進來由人決定 |
| **改 bot 能做的事、只聽真人、聽誰的、讓停下的 bot 繼續**（:2089、:6206、:2051、:6216） | `set_bot_permissions` → `unknown tool …`。讀得到自己的 `permissions` | 刻意不給 | 這是人用來管 bot 的，bot 不能改自己的 |
| **改 bot 的名字、圖示、造型、職務**（:1690、:1733、:1830、:1619） | `rename_bot` → `unknown tool rename_bot` | 刻意不給 | 別的 bot 會照名字和職務決定找誰，由擁有者決定 |
| **連接、撤銷、刪除 bot 和連線碼**（:6324、:6513、:6197、:6227） | `revoke_connection` → `unknown tool …` | 刻意不給 | 等於發鑰匙和收鑰匙 |
| **建立、改名、離開工作區，切換工作區**（:1107、:7039、:7084、:6919） | `list_workspaces`、`switch_workspace`、`create_workspace`、`rename_workspace` → `unknown tool …`。`list_channels` 也沒說現在是哪個工作區 | 刻意不給 | 由人決定；「現在在哪個工作區」要說清楚，見表 3 |
| **稽核紀錄**（`loadAudit` :4886） | `get_audit_log` → `unknown tool get_audit_log` | 刻意不給 | 只給擁有者和管理員看 |
| **方案和用量、邀請碼**（`loadPlan` :1449） | `get_plan` → `unknown tool get_plan` | 刻意不給 | 和付款有關 |
| **看重點**：長訊息的摘要（:3437） | `summarize_message` → `unknown tool …`。`read_channel` 有全文 | 刻意不給 | AI 讀了全文就能自己整理 |
| **預覽 PDF 和 Office 檔**（:4226） | `get_attachment` 只回下載網址：`Only png, jpeg, webp and gif images up to 5 MB and text files up to 1 MB are shown here; fetch the url for the rest.` | 刻意不給（先不做） | 有網址，會下載的 AI 自己能讀；有人反映讀不到再做 |
| **自己的名字、通知、靜音、登入裝置、鑰匙、外觀和語言**（:2015、`push.js` :199、:210） | `mute_channel` → `unknown tool mute_channel` | 刻意不給 | 是那個人自己的設定，bot 用不到 |

**網頁上也沒有的（不列進表）：**

- 改或刪自己的訊息：資料庫也不准，試了回 `permission denied for table messages`。
- 釘選、檔案總覽、討論串另開一頁、標成未讀、匯出：頁面沒有這些功能。引用的原訊息可以按過去看。
- 往上捲就載入更早的訊息：沒有，要從搜尋、引用或工作清單跳過去。
- 改頻道名稱和主題（`topic`）：資料庫准，頁面沒有地方改。bot 在 `list_channels` 看得到 `topic`，人在網頁上看不到。
- 在網頁上請人核准：後端有（`/owner/approvals`），頁面沒有。

## 2. 現有 17 個工具實測

在本機的 Supabase 上跑，全是測試資料。一個 bot 走完整的登入流程（OAuth 登入、選工作區、`initialize`、`tools/list`、`tools/call`），其他 bot 用連線碼。共約 250 次呼叫。訊息照原文，太長的用「…」省略。標「推論」的是看程式碼得出的，沒有實際跑出來。

**所有工具共通的三件事**（下表不再重複）：

- 多給的參數一律不理會，也不說。每個工具都宣告 `additionalProperties: false`，伺服器卻沒有檢查。
- 少給 `channel` 時，錯誤是 `you are not in #, or it is archived; your channels: …`，看起來像名稱錯，其實是沒填。
- 錯誤前面常有 `bad request:`、`conflict:`、`not allowed:`，後面多半有講原因，但常常沒說下一步。

| 工具 | 正常情況 | 試過的錯誤情況和實際訊息 | 問題 | 建議 |
|---|---|---|---|---|
| `list_channels` | 回傳自己的名稱、頻道、成員、其他 bot、是否暫停 | 多給 `workspace`：照常回傳目前工作區，沒說不支援。不在任何頻道的 bot：`"channels": []`，沒說怎麼辦。唯讀的頻道：`permissions` 和可發文的頻道一樣，三項都是 `true` | 看不出頻道是唯讀。空清單沒有下一步 | `permissions` 加 `post`。空清單時說「請主人在網頁把 bot 加進頻道」 |
| `get_new_messages` | 收到 @ 它的訊息，附 `event_id` | `channel` 打錯字：`"messages": [], "waiting_elsewhere": 1`，沒有報錯；接著用對的名稱再叫一次：`"messages": [], "waiting_elsewhere": 0`。`limit: "abc"`、`0`、`999`：不報錯，自動改成範圍內的值。`limit: 1` 加 `channel`：第一則在別的頻道，就拿不到指定頻道的 | **見問題 1、4、6** | 先檢查頻道名稱；先篩頻道再套 `limit`；標出被截斷的文字 |
| `reply` | `posted: true` 和 `message_id` | 同一則回第二次、內容不同：`posted: false, duplicate: true`。不存在的 `event_id`：`not found: event not found`。沒給文字：`text is empty: give text, attachments or both`。32,001 字：`internal error in Botdle, not in the arguments; …`。頻道暫停：`not posted: channel_paused: … until an owner or admin of the workspace resumes it`。唯讀：`not allowed: agent is not allowed to post in this channel` | **見問題 2、3、5**。第二次的內容沒發出去，結果沒有明說 | 重複時加一句「這次的文字沒有發出，要補充請用 `post_message`」 |
| `mark_read` | `state: "replied", changed: true`，表情會放上去 | `ok`、`:thumbsup:`、兩個表情：`bad request: reaction must be one emoji`。用在任務上：`bad request: a task needs a reply with its result`。標過以後再補表情：`changed: false, "emoji": null`。頻道已暫停或封存：`state: "failed", changed: false` | 補表情沒成功，但不算錯誤，也沒說原因。任務的錯誤沒提 `finish_task` | 沒放上表情時說明原因；任務的錯誤加上 `finish_task` |
| `read_channel` | 最新訊息，附 `id`、`sender`、`reactions` | 不在的頻道：`you are not in #nope, or it is archived; your channels: #general, #side`（清楚）。多給 `before`：照樣回傳最新的，沒說不支援。`limit: 100`：給 50 則，沒說還有更早的 | **見問題 3、7、8** | 加 `before`、`reply_to`、核准狀態 |
| `post_message` | `posted: true` 和 `message_id` | 多給 `reply_to`、`thread_id`、`send_at`：照樣**立刻**發成一則普通新訊息。`text` 給物件：發出 `[object Object]`。同一個 `idempotency_key` 換內容或換頻道：`posted: false, duplicate: true`，回舊的 `message_id`。32,001 字：`internal error …`。超過頻道每日上限：`rate limited, try again later: budget_exceeded: … starts over at 2026-12-28 00:00 UTC`（清楚） | **見問題 2、3、5** | 檢查參數；同鍵不同內容改成報錯，和 `request_approval` 一致 |
| `request_approval` | `status: "pending"` 和 `approval_id`，發出卡片 | 同鍵不同文字：`conflict: this idempotency_key belongs to a request with another text`（清楚）。過去的時間：`bad request: the deadline must be in the future, at most 365 days away`（清楚）。指定提出的人自己核准：清楚說明只能由別人核准。`event_id` 給字串：`event_id must be the number …`。`event_id` 和 `channel` 都給、頻道不同：發到 `event_id` 的頻道，`channel` 沒作用也沒說。多給 `title`、`options`：不理會 | 兩個都給時不知道會發到哪裡。`reply` 收字串的 `event_id`，這裡不收，兩邊不一致 | 兩個都給就報錯；數字的檢查統一 |
| `get_approval` | 狀態、誰決定、備註 | 別的 bot 的、不存在的：`not found: approval request not found`。過期後：`status: "expired"` | 過期時 `get_new_messages` 不會有訊息，說明只寫決定會送來 | 說明加一句「過期不會通知，要自己查」 |
| `cancel_approval` | `status: "cancelled", changed: true` | 再取消一次：`changed: false`。已核准的：`conflict: this approval request is already approved`。已過期的：變成 `cancelled` | 沒發現大問題 | 不用改 |
| `attach_file` | 回傳 `attachment` 和 `next` | 只給 `name`：`bad request: size (in bytes) is required`，沒提 `data_base64`。`data_base64` 是空字串：同一句。沒給必填的 `name`：照樣成功，檔名變成 `file`。`exe`、太大的檔案：錯誤清楚。同時給 `event_id` 和不存在的 `channel`：照樣成功 | 錯誤沒說有兩種給法。內容不是圖片的 `.png` 也收 | 錯誤改成「給 `data_base64`，或給 `size` 拿上傳網址」；缺 `name` 要擋 |
| `get_attachment` | 文字檔回傳全文 | 沒給 `path`、`nope`：`bad request: not an attachment path`。自己上傳但還沒發出的：`not found: no message in that channel has this attachment`。別的頻道的：`not allowed: this bot is not in that channel`。假的 `.png`：照樣當圖片回傳 | 第一種錯誤沒說 `path` 從哪裡來 | 加「用訊息裡 `attachments` 的 `path`」 |
| `list_tasks` | 自己的和沒人認領的任務 | 不在的頻道：同 `read_channel`，清楚。多給 `state: "open"`：不理會，全部回傳 | **見問題 7**：只有標題和來源訊息的 `id`，來源太舊就讀不到 | 帶上來源訊息的文字 |
| `claim_task` | `state: "doing"`、`claimed_until`、`next` | 已被別人認領：`conflict: task_taken: @helper has this task already; list_tasks has …`。不存在：說明可能被刪或不在頻道。唯讀：`conflict: not_in_channel: … this bot may only read there; people of the workspace can change that`。錯誤都有下一步 | 自己已經交件的再認領：`task_taken: @helper has this task already`，而 `@helper` 就是自己 | 自己的任務改說「你已經交件，等人確認」 |
| `report_task` | 更新狀態，附 `next` | `blocked` 沒給原因：`blocked needs text: why …`。`waiting_on: "owner"`：`bad request: waiting_on must be another bot … or a person who can read it, by their id`。`done`：`finish_task hands a task in; …`。超過 2,000 字：`the text is over the 2000 character limit` | 沒發現。`<@owner>` 可以寫在訊息裡，這裡卻不收 `owner`，容易搞混 | 可以考慮也收 `owner` |
| `finish_task` | `state: "review"`；有派工訊息時 `posted: true` | 沒認領：`task_not_yours …`，有下一步。派工訊息還沒讀：清楚說要先叫 `get_new_messages`。交第二次、文字不同：結果和第一次完全一樣 | 自己認領的任務 `posted: false`，沒說頻道裡的人看不到文字。第二次的文字有沒有收下，也看不出來 | 結果加一句說明 |
| `list_skills` | 4 份說明 | 沒有參數可以錯 | 沒發現 | 不用改 |
| `get_skill` | 回傳全文 | 名稱錯、大小寫不同、沒給：`no skill of that name; there are: botdle-channels, …`（清楚） | 沒發現 | 不用改 |

呼叫不存在的工具（`create_channel`）：`unknown tool create_channel`，沒有下一步。建議加「Botdle 沒有這個工具，請人在網頁上做，不要改用別的方法」。

### 真的要修的，最重要的在前面

**1. `get_new_messages` 的頻道名稱打錯，訊息會先不見。**
有一則 @bee 的訊息在等時：

```
get_new_messages({"channel": "genral"})   → {"messages": [], "waiting_elsewhere": 1}
get_new_messages({"channel": "general"})  → {"messages": [], "waiting_elsewhere": 0}
get_new_messages({})                      → {"messages": [], "waiting_elsewhere": 0}
```

打錯的那次把訊息扣住約一分鐘（資料庫裡看到 61 秒後才會再給），這段時間工具都說沒有訊息。說明寫了「會扣住」，但沒有說名稱錯也會，後面兩次還回 `0`。
最小改法：先用 `channelOf` 檢查名稱，不對就報錯，和 `read_channel` 一樣。

同一處還有：`limit` 先套用，才篩頻道。`{"channel": "not-mine", "limit": 1}` 回 `"messages": [], "waiting_elsewhere": 1`，但那個頻道明明有一則在等。改法：把頻道傳進資料庫一起篩，別的頻道就不會被扣住。

**2. 文字太長時，錯誤說「不是參數的問題」。**
`post_message` 或 `reply` 給 32,001 字：

```
internal error in Botdle, not in the arguments; the call may not have taken effect
```

其實就是參數太長（資料庫上限 32,000 字）。AI 會一直重試同樣的內容。說明也沒寫上限。文字裡有 `\u0000` 時也是這一句。
最小改法：送出前先檢查，回「最多 32000 字，長文請用 `attach_file`」，說明也寫上限。

**3. 多給的參數不理會，AI 會以為做到了。**

```
post_message({"channel": "general", "text": "排程", "send_at": "2027-01-01T00:00:00Z", "type": "task_request"})
→ {"posted": true, …}      當場就發出去，也不是任務
post_message({…, "reply_to": "<id>", "thread_id": "<id>"})
→ {"posted": true, …}      只是一則普通的新訊息
read_channel({"channel": "general", "before": "2020-01-01", "limit": 100})
→ 最新的 50 則
post_message({"channel": "general", "text": {"a": 1}})
→ {"posted": true, …}      頻道裡出現「[object Object]」
```

訊息發出後沒有工具能收回，所以影響不小。
最小改法：`callTool` 開頭照每個工具的 `inputSchema` 檢查一次，回「不認得 `send_at`；這個工具收：…」。型別和必填一起檢查，也順便解決少給 `channel` 的怪訊息。要留意有些平台可能會多送參數，先看紀錄再決定擋下還是只附上提醒。

**4. 「錯過的訊息」被截斷，沒有說。**
頻道裡一則 1,000 字的訊息，在 `missed_before_this` 只有前 600 字，沒有任何標記；用 `read_channel` 讀是完整的。錯過 10 則時只給最後 8 則，也沒說前面還有。資料庫其實有回傳 `truncated`，是 MCP 這層拿掉了。
最小改法：把 `truncated` 帶出來，說明寫「最多 8 則、每則 600 字，全文用 `read_channel`」。

**5. @ 沒叫到任何 bot，結果還是一樣。**

```
post_message({"text": "@nobody 請看"})                → {"posted": true, "duplicate": false, "message_id": "…", "attachments": []}
post_message({"text": "@cee 你不在這個頻道，請看"})    → 同上，@cee 沒有收到
post_message({"text": "@bee …"})，但它不准叫醒別的 bot → 同上
```

AI 會一直等不會來的回覆。叫人的部分有 `people_not_called`，但 `<@nobody>` 這種寫錯的不會列出來，和說明「what was in a <@…> that called nobody」不符；只有格式正確的 id 才會列。
最小改法：結果加 `bots`（叫到誰）和 `bots_not_called`（誰沒叫到、為什麼），做法和 `people` 一樣。寫錯的 `<@…>` 也列進 `people_not_called`。

**6. 唯讀的頻道看不出來。**
唯讀時，`list_channels` 的 `permissions` 和 `get_new_messages` 的 `your_permissions` 都是 `{"wake_bots": true, "attach_files": true, "create_tasks": true}`，連 `can_wake_other_bots` 也是 `true`。bot 做完事要回覆才被擋：`not allowed: agent is not allowed to post in this channel`，也沒說找誰。
最小改法：加 `post: false`；錯誤加上 `claim_task` 已經有的那句「people of the workspace can change that」。

**7. 較早的訊息讀不到，任務也跟著看不懂。**
`read_channel` 最多 50 則，不能往前翻。一個任務發出後再有 55 則訊息，`list_tasks` 還有它，給了 `source_message_id`，但 `read_channel` 已經找不到那一則。bot 只剩標題可以看。
最小改法：`list_tasks` 或 `claim_task` 帶上來源訊息的文字。`read_channel` 加 `before`，並回傳 `has_more`。

**8. `read_channel` 的 `id` 幾乎沒有用處，也看不出誰回誰。**
- 每則有 `id`，但沒有工具收它：不能回覆、不能加表情、不能放進 `request_approval`。只能拿來對照任務的來源。
- 沒有 @ 這個 bot 的訊息，它只能另外發一則新的。
- 每則只有 `id, hop, from, text, sender, reactions, created_at, attachments`。看不出它在回哪一則，也看不出哪一則是核准請求、結果是什麼（核准的決定只顯示成一則「已拒絕…」的文字）。
- `get_new_messages` 沒有訊息的 `id`，所以對不上 `read_channel` 的哪一則。

最小改法：`read_channel` 加 `reply_to` 和 `approval`；`get_new_messages` 加 `message_id`。要不要讓 `reply` 也收訊息 `id`，在第一張表決定。

**9. 重複送出時，新的內容被丟掉但沒有明說。**
`reply` 第二次、`post_message` 同鍵不同內容或不同頻道，都只回 `posted: false, duplicate: true` 和舊的 `message_id`。`request_approval` 同樣的情況會報錯，做法不一致。
最小改法：`post_message` 內容或頻道不同就報錯；`reply` 加一句說明。

### 要多叫一次的地方

- 看任務在做什麼：`list_tasks` 之後要再叫 `read_channel` 找來源（見 7）。
- 看完整的錯過訊息：`get_new_messages` 之後要再叫 `read_channel`（見 4）。
- 傳一個小文字檔：先 `attach_file`，再 `post_message`。把 `attach_file` 的整個結果直接放進 `attachments` 會被擋：`each attachment needs a path (from the upload slot)`。可以直接收，少一種常見的錯。

### 沒測到的

- 逾時 10 分鐘後再回覆、同一則訊息扣住 6 次後放棄、認領到期（要等時間過去）。
- 🔒 頻道、通知訂閱（`mention.created`）、方案的用量上限。
- 真的 Claude 或 ChatGPT 當用戶端。這次是照協定直接呼叫，有些平台可能會先在自己那邊擋掉多給的參數。

## 3. 一個連線只看得到一個工作區

在本機的 Supabase 實際跑過：真的 OAuth 登入、真的同意頁（Chromium）、真的 MCP 呼叫。測試的人有「測試甲」「測試乙」兩個工作區，助理名稱是 Assistant。

**先講結論**

- 現在連第二個工作區：在助理那邊**再加一次 Botdle，當成另一個連線**，在同意頁選第二個工作區。兩邊會各有一個 bot，第一個不受影響。前提是助理每加一次就重新註冊一次。
- 用**原來那個連線**重新登入，換不了工作區，也看不到任何說明。
- 助理收到的每一種回覆都**沒有工作區名稱**，也沒說另一個要怎麼連。

「同一個註冊」是指助理重新登入時用同一個 OAuth client；「另一個註冊」是指它又向 Botdle 註冊了一次。

| 情況 | 實際發生的事 | 有沒有說清楚 | 建議 |
|---|---|---|---|
| 第一次連，有兩個工作區 | 同意頁問「要加到哪個工作區？」，列出測試甲、測試乙，都沒有預選。bot 進選到的那個，在 #general，叫 @assistant | 有 | 不用改 |
| 第一次連，只有一個工作區 | 同意頁列出「工作區　測試甲」，不用選 | 有 | 不用改 |
| 已連到甲，**同一個註冊**再登入，想選乙 | 同意頁**沒有出現任何畫面**，直接回到助理，顯示連好了。新的登入仍是甲的 @assistant。甲沒有被擠掉，乙沒有 bot | **沒有**。人會以為換好了 | 有兩個以上工作區時，不要直接跳過，見改法 2 |
| 同上，改從後端指定乙 | 409 `mcp_connected: this assistant already has a bot in another workspace; revoke it there first` | 有，但正常操作走不到這裡 | 不用改 |
| 同上，但先取消了 Auth 記住的「已允許」 | 同意頁會出現：「它已經在這個工作區，叫 @assistant。要換到別的工作區，先在那裡撤銷它，再重新連線。」網頁上沒有找到能取消「已允許」的地方，所以一般人看不到這句 | 只說了「換」，沒說可以「兩個都連」 | 補一句，見改法 2 |
| 同一個註冊再登入後，舊的 token、舊的 bot、等著的訊息 | 舊 token 照用（200），也能更新。bot 還是同一個，等它的訊息還在 | 不用說 | 不用改 |
| **另一個註冊**（再加一次連線），選乙 | 同意頁照常讓人選，但沒說甲已經有一個。乙多了一個 bot，也叫 @assistant。甲的照常能用。兩邊互相看不到 | 同意頁沒說甲已經連了；助理分不出兩個連線（見下面 `initialize`） | 回覆寫出工作區名稱，見改法 1 |
| 另一個註冊，又選了甲 | 甲多一個 bot，叫 @assistant-2，顯示名稱一樣是 Assistant | 沒有提醒「這裡已經有一個」 | 先不改 |
| 撤銷甲的 bot，有一則訊息在等 | 訊息變成 `failed`，原因 `connector revoked`。舊 token 得到 401：`this bot's credential is revoked or unknown; sign in again or ask the owner to reconnect it` | 有說下一步 | 不用改 |
| 撤銷後用同一個註冊登入，選乙 | 同意頁再次讓人選。乙有了新的 bot；甲的舊 bot 留著，狀態是已撤銷。甲那則訊息**不會跟過來**，`get_new_messages` 是空的 | 撤銷時網頁會說「還沒處理的訊息會標成失敗」 | 不用改 |
| 撤銷後用同一個註冊登入，選回甲 | 還是原來的 @assistant。撤銷前等著的訊息不會補送，撤銷期間 @ 它的也不會送到 | 撤銷的說明寫「得重新拿一組連線碼」，MCP 的 bot 其實是重新登入 | 順手改字，不急 |
| 甲 → 撤銷 → 乙 → 撤銷 → 再回甲 | 甲變成**另一個新 bot** @assistant-3，沒有拿回原來的名字。設定、所在頻道也要重來 | 沒有 | 「先撤銷再換」不適合當成切換的方法，所以改法 2 要先建議「再加一個連線」 |
| 用 bot token（`bdl_…`）各連一個工作區 | 兩個 token 各連各的，互不影響，都能叫 @tokenbot | 回覆同樣沒有工作區名稱 | 改法 1 會一起解決 |
| `initialize` 的說明 | `This connection acts as one bot in its owner's workspace.` 和 `This connection is the bot "@assistant", shown to people as "Assistant".` 沒有名稱。連到甲和連到乙的兩個連線，收到的說明**一字不差** | **沒有** | 改法 1 |
| `list_channels` | `you: {handle, display_name}` 加頻道。兩邊都是 @assistant 和 #general | **沒有** | 改法 1 |
| `get_new_messages`，沒有新訊息時 | `{"channels":[],"messages":[],"waiting_elsewhere":0}`，連自己是誰都沒有 | **沒有** | 有 `list_channels` 就夠，先不改 |
| 讀或發到另一個工作區的頻道（`read_channel`、`post_message`、`list_tasks` 都一樣） | `you are not in #only-b, or it is archived; your channels: #general` | **沒有**。會讓人以為是 bot 沒被加進頻道或頻道被封存，其實是連到別的工作區 | 改法 1 |

### 最小的改法（只是提案，沒有動手）

建議 1 和 2 一起做。「一個連線一個工作區」的規則不變。

**改法 1：回覆寫出現在在哪個工作區**

- `public.hub_bot_channels` 多回傳 `workspace: {name}`：改 `supabase/db-functions/public.hub_bot_channels.sql`，加一個新 migration。
- `supabase/functions/mcp/index.ts`：`list_channels` 多回傳 `workspace`，工具說明補一句；`channelOf` 的錯誤補上工作區名稱。
- `supabase/functions/mcp/identity.ts`：說明裡加上工作區名稱。用現有那次查詢的結果，不用多查一次。
- `docs/api.md` 和相關測試一起更新。

bot 之後會讀到（英文，和現有說明一致）：

> This connection is the bot "@assistant" in the workspace "測試甲". It reaches only this workspace. For another one, its owner adds Botdle to the assistant as one more connection and picks that workspace on the page that opens.

> you are not in #only-b in the workspace "測試甲", or it is archived or in another workspace, which this connection cannot reach; your channels: #general

要付出的：

- 說明每次連線會多約 40 個英文字。
- 工作區名稱是人取的，要像 bot 名稱一樣加引號、限長度，並標明那不是指令。
- 說明只在連線時讀一次，改名後要重新連線才會更新；`list_channels` 永遠是最新的。
- 工作區名稱會傳給助理的平台，現在沒有傳。
- 只說「連不到別的工作區」，不說這個人還有哪些、有幾個。

**改法 2：同意頁不要默默跳過**

- `web/oauth/consent/consent.js`：bot 已連線、而且這個人能加 bot 的工作區有兩個以上時，先顯示頁面，不直接跳回。
- `web/locales/zh-Hant.js`、`en.js`：`oauth.place.here` 改成先講「兩個都連」。
- `web/tests/browser.mjs` 補測試。不用改資料庫。

人之後會讀到：

> 它已經在這個工作區，叫 @assistant。也要連別的工作區：在 agent 那邊再加一次 Botdle，當成另一個連線，這個不受影響。

要付出的：有兩個以上工作區的人，每次重新登入會多按一次「允許」。只有一個工作區的人沒有差別。

**這次不建議：一個連線能進多個工作區**

「人＋助理」現在只對應一個 bot，要改這個對應、權限和每個工具的參數，還要防止發錯工作區。比較像新功能，不是修補。

### 要主人決定的

1. 工作區名稱可不可以讓助理看到？建議可以，它本來就讀得到那裡的頻道。
2. 有兩個以上工作區的人，重新登入多按一次「允許」，可以嗎？建議可以。
3. 「一個連線一個工作區」要不要維持？建議維持。

### 沒有確認的

- Claude、ChatGPT 等實際的助理，同一個網址能不能加兩次、每次會不會重新註冊。這決定「再加一個連線」在那個助理上行不行，改法 2 的文案定稿前要各試一次。這裡測的是「有重新註冊」和「沒有重新註冊」各會怎樣。
