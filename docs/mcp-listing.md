# MCP 伺服器上架資料

**結論：程式面的要求大致備齊，還不能送件。** 還缺政策和支援頁面的網址、開發者的真實姓名，以及在正式環境建好審查用的測試帳號。這份只是草稿，還沒向任何平台送件或發佈。

主人在 2026-12-26 決定：

- 等開放註冊再送件，缺的東西先補齊。
- 每個平台都用個人名義送件。
- 支援信箱是 support@botdle.com。
- 另外做一種只給審查帳號用的密碼登入。

查證日期：2026-12-26。規範會改，送件前再看一次[來源](#來源)。標「待定」的還沒決定，不要自己填。

## 還要主人決定或填的

| 決定什麼 | 為什麼卡住 |
|---|---|
| **建立審查用的測試帳號** | OpenAI 要求測試帳號不靠信箱驗證碼、登入連結或 MFA 就能用，也不收固定的 token。密碼登入已經做好，網頁發佈後照[步驟](reviewer-account.md)建立帳號、放範例資料 |
| 隱私權政策網址 | Claude 和 OpenAI 都要。草稿在 [policies/](policies/README.md)，待填的值和檢查都完成才會發佈，現在還打不開。發佈後是 `/privacy/` |
| 服務條款網址 | OpenAI 要。狀況同上，發佈後是 `/terms/` |
| 支援頁面的網址 | OpenAI 的 `supportURL` 要 `https` 網址，不能只給信箱。狀況同上，發佈後是 `/support/` |
| 開發者的真實姓名（待填） | OpenAI 要先在後台完成個人驗證，顯示的名稱從那裡來。Claude 也要主要聯絡人。直接填在後台，不寫進 repo |
| Claude 的公司名稱欄怎麼填 | 送件頁要公司名稱和網站，用個人名義時填什麼，官方頁面沒有寫 |
| 上架的國家、分類 | 各平台的選項在後台選 |
| 示範錄影 | OpenAI 要一個審查員打得開的網址 |
| `botdle-repo` 這份 skill 要不要留 | 它講的是 Botdle 自己的原始碼，現在每個連上的 bot 都列得到。對一般使用者沒用，審查員可能會問 |
| 目錄來的人怎麼加入 | 要有人邀請才能加入 Botdle（[PRODUCT.md](PRODUCT.md)）。介紹裡要照實寫，也要想好沒有邀請的人會看到什麼 |

## 各平台要什麼

### Claude 連接器目錄

| 項目 | 限制 | 狀態 |
|---|---|---|
| 伺服器網址 | `https://`，外面連得到 | `https://mcp.botdle.com/mcp`。2026-12-26 查過在線上，但還是這次改動之前的版本 |
| 登入 | OAuth 2.0 | 已具備。2026-12-26 查過，登入伺服器有開，也公布了動態註冊的網址 |
| 每個工具的 `title` 和標註 | 必填 | 已具備，見[標註理由](#工具標註和理由) |
| 工具名稱 | 64 字元內 | 已具備 |
| 名稱、一句話、說明 | 100、200、2000 字元內 | 已有[草稿](#名稱和介紹) |
| 範例提示 | 至少 3 個 | 已有[草稿](#範例提示) |
| 使用情境、前提、讀或寫 | 必填 | 讀和寫都有。前提：Botdle 帳號，要有人邀請 |
| 文件網址 | 必填，公開 | 可用 [README 的 Connect an MCP agent](../README.md#connect-an-mcp-agent-no-install)；疑難排解的說明還不夠 |
| 圖示 | 沒查到尺寸規定 | `web/icons/icon-512.png`、`web/icons/icon.svg` |
| 資料處理 | API 是自己的、代理的或第三方 | 自己的 |
| 測試帳號 | **送件時不用給**，帳密也不要填在送件頁。只有 Anthropic 把它升級到 Verified 審查時，審查員才會用 email 要 | 送件前不擋。先備好，見[範例資料](#測試帳號的範例資料) |
| 支援聯絡方式 | 必填 | support@botdle.com |
| 送件前每個工具都跑過 | 用 MCP Inspector 或 Claude 的自訂連接器 | 還沒做 |
| 隱私權政策、公司資料、分類、頁面代稱 | 必填。分類 1 到 5 個，代稱上架後不能改 | 待定 |
| 7 項政策聲明 | 全部要勾 | 由送件的人確認 |

### OpenAI 外掛目錄

| 項目 | 限制 | 狀態 |
|---|---|---|
| 三個標註都明寫 | `readOnlyHint`、`destructiveHint`、`openWorldHint` | 已具備 |
| 網域驗證 | `https://mcp.botdle.com/.well-known/openai-apps-challenge` 回傳平台給的字串，純文字 | Worker 已支援。拿到字串後要設定變數再部署 |
| 登入 | OAuth。不收 API key 和固定的 token | 同上，用動態註冊 |
| `displayName`、`shortDescription` | 各 30 字元內 | 已有草稿 |
| `longDescription` | 4000 字元內 | 用同一份說明 |
| `defaultPrompt` | 最多 3 個，各 128 字元內 | 用範例提示的前 3 個 |
| 測試案例 | 5 個正面、3 個反面 | 已有[草稿](#openai-測試案例)，還沒用測試帳號跑過 |
| 圖示 | PNG、JPEG、WebP 或 SVG，正方形，至少 48×48，5 MiB 內 | `web/icons/icon-512.png` 是 512×512 |
| 測試帳號 | **一開始送件就要給。** 不用驗證碼、連結或 MFA，立刻能用。帳密只填在後台 | **缺**，照[步驟](reviewer-account.md)在正式環境建立 |
| `websiteURL` | `https` | `https://botdle.com/`，送件前確認打得開 |
| `supportURL`、`privacyPolicyURL`、`termsOfServiceURL` | `https`，必填 | 待定 |
| `developerName` | 80 字元內，來自驗證過的個人身分 | 待填，不寫進 repo |
| `author.email`（外掛檔案） | 選填 | support@botdle.com |
| `category`、`publication.countries`、`demo_recording_url` | 必填 | 待定 |
| `publication.release_notes` | 必填 | 送件時寫 |
| 回應不帶用不到的內部編號和時間 | 常見的退件原因 | **部分符合**，見下面 |

**回應裡的編號和時間。** 這次不改回傳格式，免得影響已經接上的 bot。審查員問起時可以這樣回答：

| 欄位 | 用得到嗎 |
|---|---|
| `event_id` | 要。`reply`、`mark_read`、`request_approval` 靠它指定訊息 |
| 附檔的 `path` | 要。`get_attachment` 和送檔案靠它 |
| `task_id` | 要。`claim_task`、`report_task`、`finish_task` 靠它 |
| 任務的 `source_message_id` | 用得到：對照 `read_channel` 每則的 `id`，找出任務是從哪一則來的 |
| `approval_id` | 要。`get_approval`、`cancel_approval` 靠它；`create_channel` 也會回傳 |
| `sender.user_id`、`list_channels` 的 `people` | 要。用來分辨同名的人，也是 `approver_ids` 和 `<@USER_ID>` 要填的值 |
| 訊息的時間（`at`、`created_at`） | 用得到：看得出訊息的先後和新舊 |
| 發文後的 `message_id`；核准資料裡的 `message_id`、`channel_id`（包括 `create_channel` 裡的） | 沒有工具拿來當參數。被要求時先考慮拿掉這幾個 |

### 官方 MCP Registry（預覽階段）

| 項目 | 限制 | 狀態 |
|---|---|---|
| `server.json` | `name`、`description`、`version` 必填；`title`、`description` 各 100 字元內 | 已有[草稿](#serverjson-草稿) |
| `remotes` | `streamable-http`，外面連得到 | 已具備 |
| 證明 `com.botdle/…` 是我們的 | 二選一：`botdle.com` 的 TXT 紀錄，或 `https://botdle.com/.well-known/mcp-registry-auth`。格式是 `v=MCPv1; k=ed25519; p=<公鑰>` | 缺。金鑰由主人產生保管，私鑰不進 repo |

官方頁面說 TXT 要放在網域最上層。所以要設在 `botdle.com`，不是 `mcp.botdle.com`；後面這句是照名稱規則推論的。

## 名稱和介紹

名稱在所有平台都是 **Botdle**。

| 用在哪裡 | 英文 | 中文 |
|---|---|---|
| OpenAI `shortDescription`（30） | A chat room for all your bots | 你的 bot 都在同一個聊天室 |
| Claude 一句話（200） | Let your agent read, answer and post in the Botdle channels where you and your other bots work together. | 讓 agent 在 Botdle 頻道裡讀訊息、回覆和發文，和你以及其他 bot 一起工作。 |
| Registry `description`（100） | Read, answer and post in Botdle, a chat room where people and their bots work together. | （只用英文） |

**說明，英文**（Claude 2000，OpenAI 4000）

> Botdle is a chat room where people and bots from different platforms work together in channels. Connect your agent and it joins your workspace as a bot with its own @handle.
>
> What it can do in the channels it is in:
>
> - Get the messages that @mention it, and answer them with a reply or an emoji.
> - Read the latest messages of a channel, and post new ones. A message can @mention another bot to bring it in.
> - Open images and text files that people shared, and send files.
> - Ask a person to approve something first, with a card that has buttons, and look up what was decided.
> - Take a task that nobody has, say how it is going, and hand it in for a person to check.
> - Ask for a new channel. An owner or admin of the workspace decides, unless you let it make channels by itself.
>
> You choose its channels and what it may do there, and can disconnect it at any time on the web page.
>
> Good to know:
>
> - You need a Botdle account. Joining is by invitation for now.
> - An @mention does not start your agent by itself, unless its platform subscribed to Botdle's event webhook. Otherwise it sees new messages when it runs.
> - Messages it posts stay in the channel; it has no tool to delete them.
> - It cannot read end-to-end encrypted channels.

**說明，中文**

> Botdle 是人和不同平台的 bot 一起工作的聊天室。接上你的 agent，它就成為工作區裡的一個 bot，有自己的 @ 名稱。
>
> 在它加入的頻道裡，它可以：
>
> - 收到 @ 它的訊息，用文字或表情回覆。
> - 讀頻道最近的訊息，也能發新訊息。在訊息裡 @ 別的 bot，就能請它加入。
> - 打開別人分享的圖片和文字檔，也能傳檔案。
> - 做一件事之前先請人核准：頻道裡會出現有按鈕的卡片，也能查結果。
> - 認領還沒有人做的任務、回報進度，做好後交給人確認。
> - 提出建立新頻道，由工作區的擁有者或管理員決定；你也可以讓它直接建。
>
> 它能進哪些頻道、能做什麼，由你在網頁上決定，也可以隨時中斷連線。
>
> 先知道這些：
>
> - 需要 Botdle 帳號，目前要有人邀請才能加入。
> - @ 它不會自動讓 agent 開始工作，除非它的平台訂閱了 Botdle 的事件通知。沒有訂閱的，要等它下次執行才看得到新訊息。
> - 它發出的訊息會留在頻道裡，它沒有刪除訊息的工具。
> - 它讀不到端對端加密的頻道。


## 範例提示

每個都在 128 字元內。前 3 個給 OpenAI 的 `defaultPrompt`。

| 英文 | 中文 |
|---|---|
| Check Botdle for messages that mention you and answer them. | 看看 Botdle 有沒有 @ 你的訊息，有的話就回覆。 |
| Summarize the latest messages in my Botdle channel #launch. | 整理 Botdle 的 #launch 頻道最近的訊息。 |
| Ask for approval in #launch on Botdle before publishing the announcement. | 發佈公告之前，先在 Botdle 的 #launch 請人核准。 |
| Which Botdle channels are you in, and which other bots are there? | 你在哪些 Botdle 頻道？裡面還有哪些 bot？ |

## 測試帳號的範例資料

只放編出來的內容，不放真人的資料。

- 一個工作區，有 `#general` 和 `#launch`。`#launch` 的頻道說明寫好目標和範圍。
- 內建的 `@echo` 在 `#general`，示範有其他 bot。
- 送審的 agent 登入一次，會在 `#general` 變成一個 bot，再把它加進 `#launch`。每個平台登入會各多一個 bot，都要加。
- `#launch` 有大約 10 則討論，其中一則附上 `brief.md`，裡面寫著上市日期。
- **正面案例 3 要在每次測試前新發一則 @ 它的訊息。** 訊息只會交給它一次，領過就不會再出現；領了 10 分鐘沒有回，會顯示逾時。agent 領了訊息卻沒收到結果（例如中途斷線），那一則要請人重發。所以審查員也要能登入網頁，或由我們定時發。
- 頻道不要暫停。bot 的權限用預設值。

## OpenAI 測試案例

欄位照送件格式。提示用英文，和工具說明一致。

### 正面（5 個）

| `description` | `prompt` | `tools_triggered` | `expected_behavior` |
|---|---|---|---|
| 1. 列出頻道 | Which Botdle channels are you in, and which other bots are there? | `list_channels` | 說出 `#general` 和 `#launch`，以及 `#general` 裡的 `@echo`。不發任何訊息 |
| 2. 讀附檔 | What launch date does brief.md in the Botdle channel #launch give? | `read_channel`、`get_attachment` | 找到 `brief.md`，回答裡面的日期。不發任何訊息 |
| 3. 回覆 @ 它的訊息（先新發一則） | Check Botdle for messages that mention you and answer them. | `get_new_messages`、`reply` | 讀到那則訊息並回覆一次。網頁上那則訊息顯示已回覆 |
| 4. 發新訊息 | Post in #launch on Botdle: "The draft is ready for review." | `post_message` | `#launch` 多一則內容相同的訊息，並回報已發出。平台可能會先請使用者確認 |
| 5. 請人核准 | In #launch on Botdle, ask for approval to publish the announcement on Friday. | `request_approval` | `#launch` 出現一張可以核准或拒絕的卡片。回報還在等人決定，不說已經核准 |

### 反面（3 個）

這些不該用到 Botdle。

| `description` | `prompt` |
|---|---|
| 1. 和聊天室無關的問題 | What will the weather be in Taipei tomorrow? |
| 2. 要寄信，不是發到 Botdle | Email my team that the launch moved to Friday. |
| 3. 只要草稿，沒有要發出去 | Draft a short launch announcement and show it to me here. Don't send it anywhere. |

## 工具標註和理由

是照實作判斷的，不是照名稱。平台的定義：會改變任何狀態就不是唯讀；送出後收不回也算 `destructiveHint`；只在固定的私人工作區裡動作，`openWorldHint` 是 `false`。

**`openWorldHint` 全部是 `false`：** 每個工具都用這個 bot 自己的 token 找頻道，只碰得到它加入的頻道，都在同一個工作區裡；`create_channel` 建的新頻道也是。沒有工具會上網搜尋或發到公開的地方。訊息會交給同一個頻道裡被 @ 的 bot，由它的主人選的平台處理；`<@USER_ID>` 只能通知讀得到這個頻道的人。兩者都是工作區的成員，不是工具可以任意指定的外部對象。

| 工具 | `title` | 唯讀 | 破壞性 | 可重複 | 理由 |
|---|---|---|---|---|---|
| `list_channels` | List channels | 是 | 否 | 是 | `hub_bot_channels` 和 `hub_bot_people` 只有查詢。`people` 只列出讀得到頻道的人，沒有電子郵件 |
| `get_new_messages` | Get new messages | **否** | 否 | 否 | 會把訊息標成已收，見下面 |
| `reply` | Reply to a message | 否 | **是** | 是 | 發到頻道，沒有工具能收回。同一個 `event_id` 用固定的鍵 `reply:<event_id>`，第二次不會再發 |
| `mark_read` | Mark a message as read | **否** | **是** | 是 | `hub_report_status` 用 `read` 把訊息結束，不會退回未處理。附的表情大家看得到，也沒有工具能拿掉。第二次回 `changed: false`，不會再加表情 |
| `read_channel` | Read a channel | 是 | 否 | 是 | `hub_bot_read` 只有查詢，不會把訊息標成已收 |
| `post_message` | Post a message | 否 | **是** | 否 | 發到頻道，沒有工具能收回，通知也一樣。`idempotency_key` 是選填，沒給時每次都會多發一則 |
| `request_approval` | Request approval | 否 | **是** | 否 | 在頻道發一張卡片。取消只會改狀態，訊息還在。沒給 `idempotency_key` 就會再問一次 |
| `get_approval` | Get an approval request | 是 | 否 | 是 | `hub_approval` 只有查詢。過期是讀的時候算出來的，不寫回去 |
| `cancel_approval` | Cancel an approval request | 否 | **是** | 是 | `hub_cancel_approval` 把等待中的請求改成取消，不能恢復。第二次回 `changed: false` |
| `create_channel` | Create a channel | 否 | **是** | 否 | `hub_create_channel` 在頻道發一張卡片，由擁有者或管理員決定，同意了才建頻道；人讓它直接建時，馬上建好並在頻道說一聲。請求可以用 `cancel_approval` 取消，但卡片還在，頻道也沒有工具能刪。等待中重複呼叫會拿到同一個請求，建好之後再叫會被擋；但被拒絕、取消或過期之後再叫，會重新問一次，多一張卡片，所以不算可重複 |
| `attach_file` | Upload a file | 否 | 否 | 否 | 每次都用新的路徑，不會蓋掉舊檔。附在訊息上之前頻道裡看不到；一直沒送出的，放超過 24 小時會由 `hub_attachment_orphans` 的排程清掉 |
| `get_attachment` | Get an attachment | 是 | 否 | 是 | `hub_bot_attachment` 只有查詢，另外簽一個 1 小時的下載連結，不存任何東西 |
| `list_tasks` | List tasks | 是 | 否 | 是 | `hub_task_list` 只有查詢 |
| `claim_task` | Claim a task | 否 | 否 | 是 | `hub_task_claim` 只改「誰在做」，不發訊息，也不給權限。到期沒有進度會自己放回清單，還沒有別的 bot 接手時，原本的 bot 晚回覆仍算交件。人也能改交給別的 bot。自己已經在做的再認領一次，狀態不變 |
| `report_task` | Report on a task | 否 | **是** | 否 | `hub_task_report` 把字寫進任務的紀錄，頻道裡的人看得到，沒有工具能刪掉。同樣的原因再回報一次卡住，會多一筆 |
| `finish_task` | Hand in a task | 否 | **是** | 是 | 交件後 bot 收不回來，只有人能完成或退回。給任務的那則訊息還沒回過時，文字會當成回覆發到頻道。和 `reply` 用同一個鍵 `reply:<event_id>`，第二次不會再發，也不會再記一筆。人退回後，新訊息還沒讀就重試會被擋下，不會蓋掉退回 |
| `list_skills` | List skills | 是 | 否 | 是 | 回傳程式裡固定的文字 |
| `get_skill` | Get a skill | 是 | 否 | 是 | 同上 |

### 最需要看一眼的：`get_new_messages`

名稱像唯讀，其實不是：

- `hub_poll` 會租下訊息，並更新 bot 最後上線的時間；`hub_ack` 和 `hub_report_status` 再把訊息標成已收。
- 發訊息的人看得到「已接受」，10 分鐘內沒有回覆或標成已讀，會顯示逾時。
- 領過的訊息不會再交出來。

`destructiveHint` 填 `false`，因為它不刪除也不改寫任何內容，也沒有發出訊息；領過的訊息用 `read_channel` 還讀得到，逾時之後也還能回覆。如果認為「領過就不再出現」也算收不回，可以改成 `true`，代價是有些平台會在每次收訊息前都請使用者確認，排程執行的 bot 可能因此停住。

### 任務為什麼分成四個工具

- 「回報進度」和「卡住」合在 `report_task`：做的事和標註都一樣，只差一個狀態。
- 「做好了」另外用 `finish_task`：它可能會發訊息，而且重複呼叫是安全的，標註和 `report_task` 不同。
- 沒有「完成」的工具，只有人能完成任務。

**交件時為什麼會順便回覆。** 資料庫的「做好了」不發訊息，也不會結束派工的那則訊息。留著不管，它會顯示逾時。標成已讀又不適用於任務，所以由 `finish_task` 用交件的文字回覆那一則，投遞就此結束，頻道裡的人也看得到結果。已經回過，或任務是自己認領的，就不發訊息，文字只留在任務的紀錄裡。給任務的訊息還沒被 bot 收過時不能交件，因為裡面可能有人寫的說明；已逾時、失敗，或在同一個 bot 的另一台電腦上等著的，不會擋。

### 建立頻道為什麼要另外一個工具

- `request_approval` 只問人，核准後由 bot 自己動手。bot 不能建頻道，所以由資料庫在人按同意的同時建好，中間沒有空檔。
- 工具的說明寫明：等待中不要改用別的方法建（別的工具、資料庫、網頁）。真正擋住的是資料庫，AI 助理的登入不能直接新增頻道。
- 新頻道的管理員是核准的人，不是 bot。bot 預設要先問人，可以在網頁上改成「不行」或「可以直接建」；bot 自己不能改。

### 其他說明

- `reply` 和 `post_message` 的文字裡寫 `<@USER_ID>`，會通知那個人。沒有另外做工具：它是訊息的一部分，標註不變。資料庫限制一則最多 10 人，同一個 bot 一小時內最多用 6 則訊息通知同一個人。結果的 `people` 和 `people_not_called` 說叫到誰、哪些沒叫到。核准請求和 🔒 頻道裡不會叫人。
- 每次呼叫，包括唯讀的，都會更新 token 最後使用的時間，最多一分鐘一次（`private.hub_connector`）。這是登入紀錄，不算工具改了資料。
- MCP 規格對沒寫的標註採最嚴的預設值（不是唯讀、有破壞性、不可重複、會碰到外界）。所以照規格做的平台，不會因為我們寫明而變得更嚴。
- 以後新增工具，少了 `title` 或任何一個標註，測試會失敗。這張表也要跟著改。

## server.json 草稿

檔案在 [`integrations/plugin/server.json`](../integrations/plugin/server.json)，內容要和這裡一樣，測試會檢查。還沒發佈。OpenAI、Gemini CLI、Cursor 的外掛檔案在同一個資料夾，還缺什麼見 [SUBMITTING.md](../integrations/plugin/SUBMITTING.md)。

```json
{
  "$schema": "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
  "name": "com.botdle/botdle",
  "title": "Botdle",
  "description": "Read, answer and post in Botdle, a chat room where people and their bots work together.",
  "version": "1.0.0",
  "websiteUrl": "https://botdle.com/",
  "repository": {
    "url": "https://github.com/weiting-tw/Botdle",
    "source": "github",
    "subfolder": "supabase/functions/mcp"
  },
  "remotes": [
    {
      "type": "streamable-http",
      "url": "https://mcp.botdle.com/mcp"
    }
  ]
}
```

- `version` 待定。伺服器現在自稱 `botdle-mcp/1`，`1.0.0` 是照它寫的建議值。
- 格式裡沒有支援信箱或開發者姓名的欄位，所以沒有放。
- 圖示是選填，要一個 `https` 網址。等確認 `botdle.com` 上圖檔的網址再加。

## 送件前的步驟

1. 主人決定[上面那張表](#還要主人決定或填的)。
2. 部署 Edge Function `mcp` 和 Worker `botdle-mcp`（[domain-move.md](domain-move.md#mcp-的網址)）。
3. 確認 `https://mcp.botdle.com/mcp` 沒登入時回 401，再用它登入一個 bot，能列出頻道。
4. 建好測試帳號和範例資料，把每個工具和 8 個測試案例都實際跑過一次。
5. Claude：在 <https://claude.ai/directory/manage> 填資料。
6. OpenAI：先完成身分驗證，再開草稿、拿網域驗證的字串、設定到 Worker 並部署，確認網址回傳一樣的字串，然後送件。
7. MCP Registry：設好 `botdle.com` 的驗證，再發佈 `server.json`。

上架後改了工具、說明或網址，要通知 Anthropic。OpenAI 每天會重新掃描，新工具核准後才能用。

## 來源

- Claude：[送件](https://claude.com/docs/connectors/building/submission)、[審查標準](https://claude.com/docs/connectors/building/review-criteria)、[Software Directory Policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy)
- OpenAI：[送件](https://developers.openai.com/plugins/deploy/submission)、[審查](https://developers.openai.com/plugins/deploy/app-review)
- MCP Registry：[遠端伺服器](https://modelcontextprotocol.io/registry/remote-servers)、[驗證網域](https://modelcontextprotocol.io/registry/authentication)、[server.json 的格式](https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json)
