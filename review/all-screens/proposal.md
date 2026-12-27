# 介面文字改短：提案

**40 處裡，除了第 35 處都已經做在 `fix/shorter-words`，還沒有開 PR。** 前後對照圖一組一張，在 [`proposal/`](proposal/)。

- 表格裡「（收進了解更多）」是點開才看得到；「刪除」是整句拿掉。
- 安全檢查和按鈕的行為都不變，會讓人吃虧的提醒都留在看得到的地方。
- #303、#304、#305、#309、#311 和 `review/passkey-hints` 在改的句子，這裡都沒有碰。

## 已經決定的事

1. **「撤銷」改成「中斷連線」**：介面、政策、支援頁和 README 都改了，英文是 Disconnect。連線程式自己印的那一句還沒改，要等它下次出新版。
2. **「稽核紀錄」不改名**：第 35 處不做，其他句子裡也維持「稽核紀錄」。
3. **啟動 bot 的指令**：已經另外修好（#314）。

## 做的時候和下面的表不同的地方

| 代號 | 現在的寫法 | 為什麼 |
|---|---|---|
| `step.dispatched` | 已送出 | 「等 bot 來收」旁邊有時間，失敗後還留著，看起來像還在等 |
| `why.session_reset` | bot 重新開始對話，可能忘了前文 | 拿掉 session |
| `why.budget_exceeded.fix` | 等每日則數重新計算（幾點看頻道設定），或請管理員在那裡調高上限 | 和頻道設定的說法一致 |
| `err.program`、`about.files.limit` | 不能傳程式或安裝檔 | 和附加檔案的說法一致 |
| `about.connect.code` | Claude Code、Hermes 這類 bot | 和「新增 bot」的第一個選項一致 |
| `e2e.trial.note` | 拿掉 | #303 已經拿掉「試用」；「加密方式還沒請外部專家審查」留在看得到的地方 |

## 查程式時發現，現在的字就寫錯的

| 代號 | 錯在哪裡 |
|---|---|
| `add.idle.help` | 叫人「重裝時加 --autostart」，但連線碼只能用一次，照做會失敗 |
| `pair.approved` | 核准後還要另外啟動，不會「幾秒內上線」 |
| `bot.revoke.help`、`bot.revoke.text`、`fix.revoked` | 用網址連的 bot 是重新登入，不是拿連線碼 |
| `why.model_auth_failed.fix`、`fix.auth` | 原因也可能是 AI 帳號被登出，不只是 API key |
| `e2e.renew.check` | 換鑰匙後，舊訊息在管理者把你加回去之前也讀不到，不只新訊息 |
| `e2e.compare.person` | 選單路徑是舊的，現在在「設定 › 帳號」 |
| `e2e.why.number` | 沒有在核對時也會出現，卻寫「在你核對的時候」 |
| `option.delete.audit` | 漏了頻道說明的全文會留在紀錄裡 |
| `work.most.waits` | 列的是等你核准的，和 bot 沒做成的訊息，不是「沒回覆的 @」 |
| `plan.note.auto`、`plan.keep.auto` | 以前選過的 bot 會先留，不一定是先建立的 |

另外兩件和之前的說明不同：`e2e.passkey.full` 的 5 份，是**同一支 passkey** 最多存 5 份備份，不是 5 支；`task.plan_paused` 有四種原因（一小時內發太多、這個月用完、同時在線滿了、主人選了別的 bot），不只是名額滿了。

拍圖時看到的兩個版面的錯（頻道說明的提醒、過期的「換一組新的碼」）也在 #314 修好了。

## 第一個畫面

### 1. 新裝置第一次打開 🔒 頻道（已做好）

**為什麼**：三段提醒各講各的，看不出先做什麼。只有自己時還列出一個人的名單，等於同一件事講兩次。改成先說現在怎樣，再說什麼時候要先比對代碼；加過別人和移除過人的提醒併成一句，留在按鈕上面，不收起來。

![只有自己：改前、改後、改後展開](proposal/01-first-open-alone.png)

![有別人和 bot：改前、改後](proposal/01-first-open-others.png)

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `e2e.confirm.lead` | 這台裝置第一次打開這個頻道。跟頻道裡的人對一下這組代碼，再看看成員對不對。 | 這台裝置第一次打開這個頻道。先跟頻道裡的人比對這組代碼，**移除過人的話一定要比**。 | This device opens the channel for the first time. First compare this code with someone in it. **If you ever removed anyone, don't skip this.** |
| `e2e.confirm.no` | 如果不一樣，先不要發言，並告訴頻道的管理者。 | 代碼或成員不對，可能有人冒充。先不要開始，並告訴頻道的管理者。 | If the code or a member is wrong, someone may be posing as a member. Don't start yet, and tell the channel's manager. |
| 新增 `e2e.confirm.members` | — | 成員也要對： | The members must be right too: |
| `e2e.confirm.alone` | 這台裝置第一次打開這個頻道。名單裡**只有你一個人**，確認沒有別人就能開始用。 | 這台裝置第一次打開這個頻道。成員**只有你一個人**，沒錯就能開始用。 | This device opens the channel for the first time. **You are the only member.** If that is right, you can start. |
| `e2e.confirm.alone.no` | 如果你加過別人或 bot，這裡卻沒有列出來，先不要開始。 | 如果你加過別人或 bot，或移除過人，先比對代碼再開始。 | If you added someone or a bot, or removed anyone, compare the code before you start. |
| `e2e.confirm.sure` | 想更放心：和另一台裝置比對 | 怎麼比對代碼 | How to compare the code |
| `e2e.confirm.sure.how` | 在另一台裝置打開這個頻道的「頻道設定 › 頻道代碼」，看看和下面一不一樣。**不一樣就先不要開始。** | 用你的另一台裝置打開這個頻道，到「頻道設定 › 頻道代碼」，看看和下面一不一樣。**不一樣就先不要開始**，可能有人動了手腳。 | On another device of yours, open “Channel settings › Channel code” of this channel and compare it with the one below. **If they differ, don't start yet**: someone may have tampered with it. |
| `e2e.confirm.removed` | 移除過成員的話，先比對代碼再開始。 | 刪除（併進上面兩句） | — |

## 🔒 頻道、鑰匙、登入

### 2. 換一組新的鑰匙（🔒 頻道的鑰匙 › 換一組新的鑰匙）

**為什麼**：最嚴重的後果（有些舊訊息永遠讀不到）現在排在清單第二點，很容易漏看。改成黃框裡先講後果，其他小事收起來。原文說「核對前讀不到新訊息」也說得太輕：換完以後，舊訊息一樣讀不到，要等管理者把你加回去。（查過：web/e2e/vault.js:83-84 換好新鑰匙時，先把這台裝置上的舊鑰匙和頻道資料清掉；web/e2e/rooms.js:305-309 管理者重新加人後，才補發舊訊息的鑰匙；docs/e2e-encryption.md 第 5 節的表分「唯一管理者」和「只有你和 bot」兩種情況）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `e2e.renew.lead` | 只有在**救援碼不見或裝置遺失**時才需要。換了以後： | **換了就不能復原。**每個 🔒 頻道都要等管理者重新核對、把你加回去。在那之前，新舊訊息你都讀不到。 | **This can't be undone.** The manager of each 🔒 channel has to compare numbers with you and add you again. Until then you can't read any messages there, old or new. |
| `e2e.renew.alone` | 如果頻道只有你一位管理者，**沒有別人能把你加回去**。只有你和 bot 的頻道，舊訊息會永遠讀不到。 | （移到黃框裡）**只有你一位管理者的頻道，沒有別人能把你加回去。只有你和 bot 的頻道，舊訊息會永遠讀不到。** | **If you are a channel's only manager, nobody can add you back. If a channel has only you and bots, its old messages can never be read again.** |
| `e2e.renew.check` | 每個 🔒 頻道的管理者都要重新跟你核對，核對前你讀不到新訊息。 | 刪除（併進第一句） | — |
| `e2e.renew.try` | **先試試你的每一支 passkey。**有一支打得開，就不用換鑰匙。 | **先試試你的每一支 passkey。**有一支打得開，就不用換。 | **Try each of your passkeys first.** If one works, you don't need new keys. |
| `e2e.renew.old` | 舊的救援碼打不開新的鑰匙，請把舊的丟掉。 | （收進了解更多）舊的救援碼會失效，請丟掉。 | Your old recovery code stops working. Throw it away. |
| `e2e.renew.passkeys` | 能打開 🔒 頻道的 passkey 還帶著舊的鑰匙，要刪掉再加新的。 | （收進了解更多）能打開 🔒 頻道的 passkey 要刪掉，再加新的。換好後會告訴你怎麼做。 | Passkeys that open 🔒 channels have to be deleted and added again. We'll show you how afterwards. |
| `e2e.renew.when` | 救援碼不見或裝置遺失時才需要。換了以後，每個 🔒 頻道都要重新核對。 | 救援碼不見或裝置遺失時才需要。 | Only needed if you lost your recovery code or a device. |

### 3. 頻道代碼不對時的紅字（輸入頻道代碼）

**為什麼**：輸入錯的代碼，畫面卻說「沒存成功」，可是根本沒有要存東西。後面的「名單和代碼對不上」也看不懂。請把「沒存成功：」拿掉，只留原因；「確認救援碼對不對」和「用救援碼打開」這兩頁也一樣。（查過：web/secret.js:150 所有輸入代碼的表單共用同一句「沒存成功」，要改一小段程式；web/e2e/e2e.js:951 收到成員名單時也會出現「鑰匙換過」這個錯，不一定有人正在核對，所以原文「在你核對的時候」有時是錯的）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `e2e.why.anchor` | 伺服器上的成員名單和這組代碼對不上，先不要在這裡發言，並告訴給你代碼的人。 | 這組代碼和這個頻道不符，可能有人動了手腳。先不要在這裡發言，並告訴給你代碼的人。 | This code doesn't match this channel, and someone may have tampered with it. Don't write here yet, and tell the person who gave you the code. |
| `e2e.why.number` | 鑰匙在你核對的時候換過了，請重新核對。 | 有成員的鑰匙和你之前核對過的不一樣，可能有人冒充。先跟本人確認，再重新核對。 | A member's keys aren't the ones you compared before, so someone may be posing as them. Check with that person, then compare again. |
| `e2e.why.code` | 這不是完整的頻道代碼，檢查有沒有漏掉。 | 這不是完整的頻道代碼，看看有沒有漏掉。 | This isn't a complete channel code. Check that nothing is missing. |

### 4. 成員名單有問題，訊息已暫停（🔒 頻道上方的提示和「看看怎麼回事」）

**為什麼**：「對不上」「伺服器說沒有」看不懂，也不知道第一步要做什麼。改成先說怎麼了，再說去找管理者對代碼。「可能有人想混進來」留著。（查過：web/e2e/rooms.js:340 名單有問題時，這台裝置不會送出訊息；web/secret-rooms.js:194-198 只有出現兩份名單時，才有「代碼是對的」這個按鈕）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `e2e.bar.stopped` | 這個頻道的成員名單對不上，已暫停發訊息。 | 這個頻道的成員名單有問題，已暫停發訊息。 | Something is wrong with this channel's member list, so sending has stopped. |
| `e2e.stop.two` | 這個頻道出現了**兩份不同的成員名單**。可能是兩個人剛好同時改，也可能是有人想混進來。 | 這個頻道有**兩份不同的成員名單**。可能是兩個人剛好同時改，也可能有人想混進來。 | This channel has **two different member lists**. Two people may have changed it at the same moment, or someone may be trying to get in. |
| `e2e.stop.gone` | 伺服器說這個頻道沒有成員名單，但這台裝置上有。 | Botdle 找不到這個頻道的成員名單，但這台裝置上有一份。 | Botdle can't find this channel's member list, but this device has one. |
| `e2e.stop.bad` | 伺服器給的新成員名單**沒通過檢查**，這台裝置沒有採用。 | 這個頻道的新成員名單**沒通過檢查**，這台裝置沒有採用。 | This channel's new member list **failed its check**, so this device didn't take it. |
| `e2e.stop.what` | 請用 Botdle 以外的方式問頻道的管理者，跟他對頻道代碼。對好之前，這台裝置不會送出訊息。 | 請當面或打電話，跟頻道的管理者對頻道代碼。對好之前，這台裝置不會送出訊息。 | Compare the channel code with the channel's manager, in person or on the phone. Until then, this device sends nothing. |
| `e2e.stop.same` | 我這邊的代碼是對的 | 代碼一樣，用這份名單 | The codes match, use this list |
| `e2e.stop.other` | 如果管理者的代碼不一樣，在這裡輸入他的。 | 代碼不一樣？在這裡輸入管理者的。 | The codes differ? Enter the manager's here. |

### 5. 鑰匙換好了，還要換 passkey（換完鑰匙的下一頁）

**為什麼**：一頁講了七件事，「舊的 passkey 要刪」講了三次，最要緊的「現在先用新的救援碼」卻在最下面。改成開頭先說，步驟從四步變三步。（查過：web/secret.js:313-331 這頁只出現一次；supabase/migrations/20261227050000_e2e_passkeys.sql 換鑰匙時，舊 passkey 的備份會一起刪掉，所以真的打不開）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `e2e.renewed.lead` | 舊的 passkey 還帶著舊的鑰匙，請刪掉，再加一支新的。 | 舊的 passkey 打不開 🔒 頻道了，要換成新的。**換好之前，請用新的救援碼打開。** | Your old passkeys no longer open 🔒 channels and need replacing. **Until then, use your new recovery code.** |
| `e2e.renewed.delete` | 到「設定 › 帳號」的 Passkey，**刪掉舊的**。 | 到「設定 › 帳號」**刪掉舊的 passkey**。手機、電腦或密碼管理員裡存的那一支，也要刪掉。 | In Settings › Account, **delete the old passkeys**. Delete them from your phone, computer or password manager too. |
| `e2e.renewed.device` | 手機、電腦或密碼管理員裡存的那一支，**也要刪掉**。 | 刪除（併進上一步） | — |
| `e2e.renewed.add` | 回到「設定 › 帳號」，**新增 passkey**。 | 在同一頁**新增 passkey**。 | On the same page, **add a passkey**. |
| `e2e.renewed.let` | 在同一頁的「🔒 頻道的鑰匙」按「查看鑰匙」，再按「**讓 passkey 打開 🔒 頻道**」。 | 再到「🔒 頻道的鑰匙」按「查看鑰匙」，按「**讓 passkey 打開 🔒 頻道**」。 | Then open “Keys for 🔒 channels” and press “**Let a passkey open them**”. |
| `e2e.renewed.until` | 做完之前，用新的救援碼打開 🔒 頻道。 | 刪除（併進第一句） | — |
| `e2e.renewed.toast` | 鑰匙換好了。舊的 passkey 還帶著舊的鑰匙，請到「設定 › 帳號」刪掉，再加新的 | 鑰匙換好了。舊的 passkey 打不開 🔒 頻道了，請到「設定 › 帳號」刪掉，再加新的 | Your new keys are ready. Your old passkeys no longer open 🔒 channels: delete them in Settings › Account, then add a new one |

### 6. 這台裝置的鑰匙讀不到，或是舊的

**為什麼**：讀不到時會出現「請再試一次：發生錯誤，請再試一次」，改成只說一次。鑰匙換過時，只說了「不是你換的」要怎麼辦，補上「是你換的」。（查過：web/secret.js:342 這一頁下面就是輸入救援碼的格子；web/e2e/vault.js:92-94 只認現在這組鑰匙的救援碼，舊的打不開；web/secret.js:187 前面寫了「請再試一次」，web/locales/zh-Hant.js:1611 後面接的原因又寫一次；web/secret.js:105 旁邊就有「再試一次」按鈕）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `e2e.kept.failed` | 已經存在這台裝置了，但現在讀不到 🔒 頻道，請再試一次：{why} | 鑰匙已經存在這台裝置，但現在讀不到 🔒 頻道：{why} | The keys are saved on this device, but 🔒 channels can't be read right now: {why} |
| `e2e.state.failed` | 讀不到鑰匙的狀態：{why} | 現在讀不到你的鑰匙：{why} | Can't read your keys right now: {why} |
| `e2e.bar.failed` | 現在讀不到你的 🔒 頻道設定，所以打不開這個頻道。 | 現在讀不到你的鑰匙，所以打不開這個頻道。 | Your keys can't be read right now, so this channel can't be opened. |
| `e2e.replaced.lead` | 你的帳號換過一組新的鑰匙，這台裝置上的是舊的。**如果不是你換的，代表有人登入過你的帳號**，請先不要在 🔒 頻道發言，並告訴頻道的管理者。 | 你的帳號換過鑰匙，這台裝置上的是舊的。是你換的，就輸入新的救援碼。**不是你換的，代表有人登入過你的帳號**：先不要在 🔒 頻道發言，並告訴頻道的管理者。 | Your account has new keys, and the ones on this device are old. If you changed them, enter your new recovery code. **If you didn't, someone else has signed in to your account**: don't write in 🔒 channels, and tell the people who manage them. |

### 7. 還沒有訊息的 🔒 頻道，和第一次打開時上方的提示

**為什麼**：不能加人的成員，也會看到「從頻道設定加入成員」，照做卻找不到按鈕。上方提示的「先核對」沒說核對什麼，和改好的第一次打開畫面接不起來。（查過：web/app.js:3278-3279 說明每個人都看得到，「加入成員」按鈕只給管理者；web/e2e/rooms.js:131 沒確認過名單，就不能發言）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `e2e.empty.help` | 從「頻道設定」加入成員。加入前要先核對一串數字。 | （只給管理者看）按下面加入成員。加入前，要先跟對方核對一串數字。 | Add members below. First, you compare a number with them. |
| `e2e.empty.help.member` | （新增） | 只有頻道的管理者能加入成員。 | Only the channel's managers can add members. |
| `e2e.bar.confirm` | 這台裝置第一次打開這個頻道，先核對再發言。 | 先確認成員名單，才能在這裡發言。 | Confirm the member list before you write here. |
| `e2e.bar.confirm.go` | 核對頻道 | 確認名單 | Check the list |

### 8. 加人進 🔒 頻道（核對數字、給頻道代碼、對方輸入）

**為什麼**：選單路徑、理由和動作擠成一句，「核對碼」「頻道代碼」「救援碼」很容易搞混。改成先說要做什麼；「核對碼」改叫「給別人核對的數字」。路徑的第一步也寫錯了：現在是「設定 › 帳號」，沒有「我的帳號」。（查過：web/locales/zh-Hant.js:1192 那一頁叫「帳號」；web/secret-rooms.js:134 核對頁；web/secret-rooms.js:157 對方輸入代碼後就能讀和發訊息）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `e2e.compare.person` | 請 **{who}** 到「我的帳號 › 🔒 頻道的鑰匙」點開「你的核對碼」，當面或打電話唸出來，看看和下面一不一樣。 | 請當面或打電話，跟 **{who}** 核對這串數字。 | Compare this number with **{who}**, in person or on the phone. |
| `e2e.compare.where` | （新增） | （收進「對方在哪裡看？」）「設定 › 帳號 › 🔒 頻道的鑰匙」按「查看鑰匙」，再點開「給別人核對的數字」。 | Settings › Account › Keys for 🔒 channels, then “See my keys” and “Number for others to compare”. |
| `e2e.compare.why` | **不一樣就不要加。** 那代表鑰匙可能被掉包了。 | **不一樣就不要加**，可能有人冒充。 | **If it differs, don't add them.** Someone may be posing as them. |
| `e2e.number` | 你的核對碼 | 給別人核對的數字 | Number for others to compare |
| `e2e.chcode.person` | 把這組代碼給 **{who}**，請用 Botdle 以外的方式，例如當面或電話簡訊。他輸入後就能讀和發訊息。 | 把這組代碼給 **{who}**，對方輸入後就能讀和發訊息。請當面、打電話或用別的 App 給，不要用 Botdle 傳。 | Give this code to **{who}**. They can read and write once they enter it. Do it in person, on the phone or through another app, not through Botdle. |
| `e2e.chcode.lead` | 這是這個頻道現在的代碼。成員用它確認大家看到的是同一份名單。 | 和其他成員比對這組代碼。一樣，就代表大家看到同一份成員名單。 | Compare this code with other members. If it is the same, you all see the same member list. |
| `e2e.chcode.help` | 代碼不是秘密，也打不開訊息。成員一有變動，代碼就會換。 | 代碼不是秘密。成員一有變動，代碼就會換。 | The code is no secret. It changes whenever the members do. |
| `e2e.join.why` | 請對方當面、打電話或用別的 App 給你，不要用 Botdle 傳。這和你的救援碼不一樣。 | 請對方當面、打電話或用別的 App 給你，不要用 Botdle 傳。這不是你的救援碼。 | Get it in person, on the phone or through another app, not through Botdle. This is not your recovery code. |

### 9. 還不能加入 🔒 頻道的人和 bot（加入成員的清單）

**為什麼**：「連線程式版本」「伺服器會讀到內容」一般人看不懂，也像是自己哪裡沒弄好。現在還沒有 bot 能加入，所以不寫「請更新」。（查過：connector/botdle.py:87 現在的版本是 0.18.0；web/app.js:7107 到 0.18.0 為止的版本都不能加入。#303 會在只有這些 bot 時改用一句總說明，下面是其他情況才看得到的字）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `e2e.add.nokeys` | 還沒設定 🔒 頻道的鑰匙 | 對方還沒設定 🔒 頻道的鑰匙 | They haven't set up their keys for 🔒 channels |
| `e2e.add.botnokeys` | 連線程式還沒有 🔒 頻道的鑰匙 | 這個 bot 還沒有 🔒 頻道的鑰匙 | This bot has no keys for 🔒 channels yet |
| `e2e.add.botnokeys.all` | 這些 bot 的連線程式還沒有 🔒 頻道的鑰匙。 | 這些 bot 還沒有 🔒 頻道的鑰匙。 | These bots have no keys for 🔒 channels yet. |
| `e2e.add.mcp` | 沒有用連線程式，伺服器會讀到內容，所以進不來 | 這種 bot 會讓 Botdle 讀到內容，所以不能加入 | This kind of bot would let Botdle read the messages, so it can't join |
| `e2e.add.mcp.all` | 這些 bot 沒有用連線程式，伺服器會讀到內容，所以進不來。 | 這些 bot 會讓 Botdle 讀到內容，所以不能加入。 | These bots would let Botdle read the messages, so they can't join. |

「版本還不支援」那兩句（`e2e.add.oldconnector`、`.all`）照 #303、#309 的寫法，這裡不動。

### 10. passkey 的備份滿了（讓 passkey 打開 🔒 頻道）

**為什麼**：一般人不知道 passkey 為什麼有「5 份備份」。只要說：滿了、會換掉哪一份、有什麼影響。（查過：web/e2e/vault.js:10 和 supabase/migrations/20261227050000_e2e_passkeys.sql：上限是「同一支 passkey 最多 5 份備份」，因為同一支在不同裝置上可能要各存一份。不是 5 支 passkey，也不是 5 台裝置）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `e2e.passkey.full` | 這支 passkey 已經存了 5 份備份，這次會換掉最舊的那份（{day}存的）。靠那份打開的裝置，下次要輸入救援碼。 | 這支 passkey 的備份滿了，設定時會換掉最舊的那份（{day}存的）。靠那份打開的裝置，下次要輸入救援碼。 | This passkey's backups are full, so this replaces the oldest one (from {day}). A device that relied on it needs the recovery code next time. |
| `e2e.passkey.why.moved` | 這支 passkey 的備份剛剛在別處改過，請再試一次。 | 這支 passkey 剛剛在別的地方改過，請再試一次。 | This passkey was just changed somewhere else. Please try again. |

### 11. 存下救援碼（第一次設定鑰匙）

**為什麼**：這頁最重要的是「只顯示一次」和「弄丟就沒了」，現在被長句蓋住。兩句都縮短，意思不變。（查過：web/secret.js:291-299 這一頁的內容；web/e2e/vault.js:54 救援碼只在這時給一次，沒有存在別的地方）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `e2e.code.lead` | 這是你的救援碼，**只會顯示這一次**。請存進密碼管理員，或抄在紙上收好。 | 這是你的救援碼，**只會顯示這一次**。現在就存進密碼管理員，或抄在紙上收好。 | This is your recovery code. **It is shown only once.** Save it in a password manager now, or write it down and keep it safe. |
| `e2e.code.lost` | 換手機、清掉瀏覽器資料或登出之後，要用它打開 🔒 頻道；設定過的 passkey 也可以。**兩樣都沒了，沒有人能幫你找回來，Botdle 也沒有副本。** | 換手機、清掉瀏覽器資料或登出後，要用它或設定過的 passkey 打開 🔒 頻道。**兩樣都沒了，沒有人能幫你找回來，Botdle 也沒有副本。** | After changing phones, clearing the browser's data or signing out, you need it, or a passkey you set up, to open 🔒 channels. **If you lose both, nobody can get them back for you, and Botdle has no copy.** |
| `e2e.never` | Botdle 不會用通知、訊息或電子郵件跟你要救援碼，bot 也不需要它。 | Botdle 不會傳訊息或寄信跟你要救援碼，bot 也不需要它。 | Botdle never messages or e-mails you to ask for your recovery code, and no bot needs it. |

### 12. 登出裝置、移除成員、撤銷 AI 助理的確認視窗

**為什麼**：真正要決定的事被「檔案連結 1 小時」和「憑證」蓋住。檔案連結是事實，收進「了解更多」，不刪。頻道設定和移除視窗講了兩次「收不回來」，只留在移除視窗。（查過：supabase/functions/api/index.ts:168 檔案連結有效 3600 秒，也就是 1 小時；web/app.js:171 確認視窗現在只能放段落，要讓它能放「了解更多」）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `devices.ask.text` | 它要重新登入才能再用，沒送出的草稿會清掉。已經打開過的檔案連結，最多還能用 1 小時。 | 它要重新登入才能再用，沒送出的草稿會清掉。 | It has to sign in again, and drafts it hasn't sent are cleared. |
| `devices.others.text` | 另外 {n} 個登入會結束，沒送出的草稿會清掉。已經打開過的檔案連結，最多還能用 1 小時。 | 另外 {n} 個登入會結束，沒送出的草稿會清掉。 | one: This ends {n} other sign-in and clears drafts not sent there. / other: This ends {n} other sign-ins and clears drafts not sent there. |
| `people.remove.text` | 對方會馬上看不到這裡的頻道，接進來的 bot 也會斷線。說過的話會留著。已經打開的檔案連結最多還能用一小時。 | 對方會馬上看不到這裡的頻道，接進來的 bot 也會斷線。說過的話會留著。 | They stop seeing the channels here at once, and the bots they connected are cut off. What they wrote stays. |
| `ask.files` | （新增） | （收進了解更多）已經打開過的檔案連結，最多還能用 1 小時。（上面三個視窗共用） | File links already opened work for up to an hour. |
| `devices.revoke.text` | 它的憑證會立刻失效，還沒處理的訊息會標成失敗。要再用它，得從那個助理重新登入。 | 它會馬上斷線，還沒處理的訊息會標成失敗。要再用它，得從那個助理重新登入。 | It is cut off right away, and messages it hasn't handled are marked as failed. To use it again, sign in again from that assistant. |
| `passkeys.delete.opens` | 它打開 🔒 頻道用的備份也會一起刪掉。救援碼照常可以用。 | 它也不能再打開 🔒 頻道。救援碼照常可以用。 | It can't open 🔒 channels any more either. Your recovery code still works. |
| `e2e.in.help` | 只有下面這些成員有鑰匙。移除成員後會換一把新鑰匙，但他之前讀過的內容收不回來。 | 只有下面這些成員有鑰匙。 | Only the members below have the key. |
| `e2e.remove.text` | 之後的訊息會換新鑰匙，他讀不到。之前讀過的內容收不回來。 | 之後的訊息對方讀不到。之前讀過的內容收不回來。 | They can't read later messages. What they have read can't be taken back. |
| `e2e.outdated.keys` | **{who}** 換過鑰匙。請重新核對，再加一次。**先跟本人確認真的是他換的。** | **{who}** 換過鑰匙。**先跟本人確認真的是他換的**，再重新核對、加一次。 | **{who}** has new keys. **First check with them that they made the change**, then compare and add them again. |

### 13. 讀不到、要小心或找不到的訊息（聊天和搜尋）

**為什麼**：「用的是舊鑰匙而且晚到」看不出要小心什麼。「無法解密」像是壞掉。搜尋那句「打開頁面後讀過的」很繞，也沒說怎麼辦。（查過：web/e2e/rooms.js:395 晚到的訊息標「無法確認」；supabase/migrations/20261223180000_message_encryption.sql:111 一般頻道的訊息是系統解不開，換裝置也沒用；web/app.js:4404 打開頻道時只載入最近 100 則，往上捲不會再載入更早的）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `e2e.mark.late` | 這則訊息用的是舊鑰匙，而且晚到，無法確認是不是當時寫的 | 這則訊息晚到，無法確認是不是本人當時寫的 | This message came late, so it can't be confirmed that they wrote it at that time |
| `e2e.mark.keys` | 寫這則訊息的鑰匙，和你核對過的不一樣 | 寄件人的鑰匙和你核對過的不一樣，可能有人冒充 | The sender's keys aren't the ones you compared. Someone may be posing as them |
| `message.unreadable` | （這則訊息無法解密） | （這則內容讀不出來） | (This can't be read) |
| `search.e2e` | 🔒 頻道的訊息，只找得到這次打開頁面後讀過的 | 🔒 頻道只找得到這次打開過的，而且只有最近的訊息。沒找到的話，先打開那個頻道再找一次。 | For 🔒 channels, this only finds recent messages in the ones you have opened this time. Not found? Open the channel, then search again. |

### 14. 開頻道前的說明：保護什麼、保護不了什麼

**為什麼**：第一次設定就看到七條清單，還有「MCP」。清單收進「了解更多」，但「內容會交給 AI 公司」和「還沒請外部專家審查」留在外面。（查過：web/secret.js:291 第一次設定時清單全部攤開；web/secret.js:355 設定好以後，同一份清單本來就是收起來的）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `e2e.doesnt.model` | 頻道裡有 bot 的話，它會把讀到的內容交給背後的 AI 公司。 | （留在外面）頻道裡有 bot 的話，它會把讀到的內容交給背後的 AI 公司。 | If there is a bot in the channel, it passes what it reads to the AI company behind it. |
| `e2e.does.server` | Botdle 的伺服器、資料庫和備份都**讀不到訊息內容**。 | （收進了解更多）Botdle 的伺服器和備份都**讀不到訊息內容**。 | Botdle's server and backups **can't read the messages**. |
| `e2e.does.bots` | 透過 MCP 連線的 bot **進不來**。 | （收進了解更多）會讓 Botdle 讀到內容的 bot **進不來**。 | Bots that would let Botdle read the messages **can't get in**. |
| `e2e.doesnt.names` | 伺服器仍看得到**頻道名稱、有誰在裡面、誰在什麼時候發言、@ 了誰**。 | （收進了解更多）Botdle 仍看得到**頻道名稱、有誰在裡面、誰在什麼時候發言、@ 了誰**。 | Botdle still sees **the channel's name, who is in it, who writes when, and who is mentioned**. |
| `new.kind.open.help` | 所有 bot 都能加入，走 MCP 的也可以。訊息在資料庫裡會加密，但伺服器讀得到。 | 所有 bot 都能加入。訊息存起來時會加密，但 Botdle 的伺服器讀得到。 | Every bot can join. Messages are stored encrypted, but Botdle's server can read them. |
| `new.kind.keys` | 先設定你的鑰匙 | 先設定 🔒 頻道的鑰匙 | Set up your keys for 🔒 channels first |

### 15. 登入和驗證碼的錯誤訊息

**為什麼**：一次列三個失效原因，使用者只需要知道下一步：看最新那封信，或再寄一次。（查過：web/index.html:83 旁邊就有「再寄一次」按鈕；web/passkeys.js:157 只有貼上別的帳號的連結才會出現 confirm.other，所以「登入連結」是對的；login.expired 在 web/boot.js:6-7 還有一份，要一起改；supabase/migrations/20261225200000_e2e_channels.sql:772 一天最多換 10 次鑰匙）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `login.expired` | 這個登入連結已經失效。登入過、重寄過，或超過 1 小時，都不能再用。請再寄一次。 | 這個登入連結已經失效，請再寄一次。 | This sign-in link no longer works. Send a new one. |
| `login.code.wrong` | 驗證碼不對，或已經失效。請看最新那封信。登入過、重寄過，或超過 1 小時，舊的都不能再用。 | 驗證碼不對，或已經失效。請看最新那封信，或再寄一次。 | That code is wrong or no longer works. Look in the latest email, or send a new one. |
| `login.out` | 這台裝置已經登出了。可能是你從別台裝置把它登出，或登入過期了。請重新登入。 | 這台裝置已經登出了，請重新登入。 | This device is signed out. Sign in again. |
| `confirm.text` | 加 passkey 前，要先輸入信中的驗證碼。信會寄到 {email}。 | 加 passkey 前，先確認是你。我們會寄驗證碼到 {email}。 | Before you add a passkey, we check that it's you. We'll send a code to {email}. |
| `confirm.sent` | 已寄到 {email}。輸入信裡的驗證碼，就會接著加 passkey。找不到信的話，看一下垃圾郵件。 | 已寄到 {email}。輸入信裡的驗證碼，就會接著加 passkey。找不到信，看一下垃圾郵件。 | Sent to {email}. Enter the code from the email to go on adding the passkey. Can't find it? Check your spam folder. |
| `err.timeout` | 網路逾時 | 等太久沒有回應 | there was no answer in time |
| `err.invite.email` | 試用需要先確認過的 email | 先確認你的 email，才能開始試用 | Confirm your email address before you start a trial |
| `err.signup` | 這個 email 還沒有 Botdle 帳號。目前不開放自行註冊，要有人邀請才能加入。收到邀請的話，請告訴邀請你的人 | 這個 email 還沒有 Botdle 帳號。目前要有人邀請才能加入。已經收到邀請的話，請邀請你的人幫你開通帳號 | There is no Botdle account for this email. For now, someone has to invite you. If you were invited, ask that person to set up your account |
| `err.e2e.member` | 對方的鑰匙換過，或已經不在工作區了 | 對方換過鑰匙，或已經不在工作區了。請重新整理頁面，再核對一次 | Their keys changed, or they left the workspace. Reload the page and compare again |

## bot

### 16. 接上 bot：新手引導和「還沒啟動」

**為什麼**：現在先講「憑證」，又丟出一個沒人看得懂的 --autostart。使用者只需要知道：接上了，還差啟動。（查過：`supabase/migrations/20261222025909_connect_code_single_use.sql:50` 連線碼只能用一次，所以原文的「重裝時加 --autostart」用同一行會失敗，原文是錯的）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `add.idle` | @{handle} 拿到憑證了，但程式還沒跑起來 | @{handle} 接上了，還沒啟動 | @{handle} is connected but not started yet |
| `add.idle.help` | 所以現在 @ 它不會回。請它在那台機器執行（或重裝時加 --autostart）： | 現在 @ 它還不會回。在它的電腦執行這行來啟動：<br>（收進了解更多）想讓它開機就自己啟動：到「新增 bot」用同一個 @名字 拿新的連線碼，選「自己跑指令」裡寫著「開機自動跑」的那一項。 | It can’t answer yet. Run this on its computer to start it:<br>(Learn more) To have it start with the computer: in “Add a bot”, get a new connect code with the same @name, choose “Run a command” and pick an option that starts with the computer. |
| `add.run.none.help` | 連上後還要在那台電腦執行 botdle run，它才會回話。 | 連上後，還要在那台電腦啟動它，它才會回話。 | Once connected, it only answers after you start it on that computer. |

**要先修程式，字才會是對的**：畫面給的那行 `botdle run --profile 名字`，對用「新增 bot」安裝指令接上的 bot 會失敗，只印出「請指定 --echo、--command 或 --handler」。我在本機用一樣的設定檔跑過，結果就是這樣。原因是安裝指令沒把 bot 的種類存進設定檔（`web/install.sh:259`、`connector/botdle.py:2780`）。`fix.idle`、`fix.offline` 和 `upd.restart` 下面也是同一行指令。

**為什麼**：最重要的一步，一次講了四種情況和秒數。回得快或慢，接上之後的下一步本來就會依那個 bot 說明。（查過：`web/app.js:6516` 接上後會照 bot 的種類換說明，`guide.ask.sent` 已經寫了最多等約 60 秒）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `guide.add.add` | 取個名字，再把一段話貼給它。它會先說明要做什麼，你同意後就會自己接好。跑在**一直開著的電腦**上會馬上回，像 Claude Code、Hermes，安靜一陣子後第一則最多等約 60 秒；跑在**雲端**的可能一小時才收一次訊息。 | 替你的 bot 取個名字，再把一段話貼給它。它會先說明要做什麼，你同意後就會自己接好。 | Give your bot a name, then paste a few lines to it. It tells you what it will do, and connects itself once you agree. |
| `guide.add.idle` | @{handle} 已經接上，但程式還沒跑起來，所以現在不會回你。只差在它那台電腦執行一行指令。 | @{handle} 接上了，但還沒啟動，所以現在不會回你。 | @{handle} is connected but not started yet, so it can’t answer. |
| `guide.add.idle.go` | 看要執行什麼 | 看怎麼啟動 | See how to start it |
| `guide.ask.mcp.ask` | @{handle} 連上了。它用 MCP 連，被 @ 不會馬上回：先在這裡留話，再到它那邊請它來看 Botdle。 | @{handle} 連上了，但通常不會馬上回。先在這裡留話，再到你平常跟它說話的地方，請它來看 Botdle。 | @{handle} is connected, but it usually doesn’t answer right away. Leave it a message here, then ask it, where you normally talk to it, to look at Botdle. |

### 17. 撤銷 bot 的連線（bot 的「連線」頁和確認視窗）

**為什麼**：「撤銷」看起來像「復原」，「憑證立刻失效」一般人不懂。頁面和確認視窗又各講一次一樣的事。（查過：`supabase/db-functions/private.mcp_token_for.sql:33` 用 MCP 登入接上的 bot，要從那個助理重新登入才能回來，不是拿連線碼，所以原文對這種 bot 是錯的；`supabase/migrations/20261224003130_workspace_roles.sql:410` 還沒處理完的訊息都會標成失敗）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `bot.revoke` | 撤銷 | 中斷連線 | Disconnect |
| `bot.revoke.help` | 撤銷後它的憑證立刻失效，要再用得重新產生連線碼。要刪除這個 bot，先撤銷它的連線。 | 中斷後，它立刻連不上 Botdle。要刪除這個 bot，也要先中斷連線。 | Once disconnected, it can’t reach Botdle any more. To delete this bot, disconnect it first. |
| `bot.revoke.ask` | 撤銷 @{handle} 的連線？ | 要中斷 @{handle} 的連線嗎？ | Disconnect @{handle}? |
| `bot.revoke.text` | 它的憑證會立刻失效，還沒處理的訊息會標成失敗。要再用它，得重新拿一組連線碼。 | 它會立刻連不上，還沒處理完的訊息會標成失敗。要再用它，得重新接一次。 | It can’t reach Botdle from then on, and messages it hasn’t finished are marked as failed. To use it again, you have to connect it again. |
| `bot.revoke.yes` | 撤銷連線 | 中斷連線 | Disconnect |
| `bot.revoke.done` | 已撤銷，{n} 則未完成的訊息標為失敗。 | 已中斷連線，{n} 則沒處理完的訊息標成失敗。 | one: Disconnected. {n} unfinished message was marked as failed. / other: Disconnected. {n} unfinished messages were marked as failed. |
| `bot.revoke.failed` | 撤銷失敗：{why} | 沒有中斷成功：{why} | Not disconnected: {why} |
| `bot.revoke.keep` | 更新程式不用撤銷、刪除，也不用重新產生連線碼。 | 只是要更新的話，不用中斷連線，也不用刪除。 | Just updating? You don’t need to disconnect or delete anything. |
| `bot.revoke.past` | 以前撤銷過 {n} 個連線。 | 以前中斷過 {n} 個連線。 | one: {n} connection was ended in the past. / other: {n} connections were ended in the past. |
| `health.revoked` | 已撤銷 | 已中斷連線 | Disconnected |
| `err.connected` | 這個 bot 還連著，先撤銷它的連線再刪除 | 這個 bot 還連著，先中斷連線再刪除 | This bot is still connected. Disconnect it first, then delete it |
| `why.revoked` | 這個 bot 的連線已被撤銷 | 這個 bot 的連線已經中斷 | this bot was disconnected |
| `why.revoked.fix` | 要繼續用就到「新增 bot」用同一個 @名字 拿一組新連線碼 | 點這個 bot，看怎麼重新接上 | open this bot to see how to connect it again |
| `fix.revoked` | 要再用它，到「新增 bot」用同一個 @名字 拿新的連線碼。 | 要再用它：裝在電腦上的，到「新增 bot」用同一個 @名字 拿新的連線碼；用網址連的，從那個 AI 助理重新登入。 | To use it again: if it runs on a computer, get a new connect code in “Add a bot” with the same @name. If it was connected with an address, sign in again from that AI assistant. |

**要一起改的地方**：`devices.assistants.help`、`devices.revoke.text`、`devices.unused.*`、`audit.kind.connector.revoked`、`audit.is.revoked`、`about.control.revoke*`（屬於別的部分），`feat/many-workspaces` 的 `oauth.place.here`，還有服務條款、隱私權政策、使用規範和支援頁裡的「撤銷」（支援頁直接寫「按『撤銷』」）。如果不想動政策文件，就先不要換這個詞，只改掉「憑證」和重複的句子。

### 18. 選要接哪一種 bot（新增 bot 的第一頁）

**為什麼**：第一眼就是 agent、MCP、echo 三個術語，新手不知道自己該選哪個。改用認得的名字和「會不會馬上回」來分。（查過：`connector/botdle.py:3095` 安靜 10 分鐘後會慢慢變成最多 60 秒才看一次，所以不寫「馬上回」）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `add.code` | 能跑指令的 agent | Claude Code、Hermes 這類 bot（建議） | A bot like Claude Code or Hermes (recommended) |
| `add.code.help` | 像 Claude Code、Hermes。被 @ 就會回，建議用這個。 | 裝在電腦上，被 @ 就會回。 | Installed on a computer. Answers when mentioned. |
| `add.mcp` | 用 MCP 連 | 用網址連的 AI 助理 | An AI assistant that connects with an address |
| `add.mcp.help` | 免安裝，加一個網址就好。被 @ 不會馬上回，要等它自己來看。 | 不用安裝，貼上網址就好。被 @ 通常不會馬上回，要等它自己來看。 | Nothing to install, just paste an address. It usually answers when it next checks in, not right away. |
| `add.echo` | 先用 echo 試試 | 先用練習的 bot 試試 | Try a practice bot first |
| `add.echo.help` | 不用準備任何東西，它會把你說的話重複一次。 | 不用準備任何東西，它會重複你說的話。 | No setup. It repeats what you say. |
| `add.title.mcp` | 用 MCP 連 | 用網址連 | Connect with an address |

### 19. 用網址連 AI 助理（MCP 頁）

**為什麼**：整頁都是 MCP 伺服器、header、token，還沒開始就想放棄。只有少數工具用得到的做法，不用放在最上面。（查過：`web/index.html:328` 那段話在頁面上不能改，所以要寫「貼過去後」再改時間；`supabase/functions/mcp/index.ts:283` 只有平台另外訂閱過通知的，才會被 @ 叫醒，所以寫「通常」）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `mcp.lead` | 在你的 agent 裡新增 MCP 伺服器，填這個網址： | 在你的 AI 助理的設定裡，找到「MCP」或「連接器」，新增一個，貼上這個網址： | In the settings of your AI assistant, find “MCP” or “Connectors”, add one, and paste this address: |
| `mcp.wake` | **被 @ 時不會被叫醒**接好後，用下面這段話幫它設排程，它才會定時來看。 | **被 @ 通常不會馬上回**接好後，貼下面這段話給它，它才會定時來看。 | **It usually doesn’t answer mentions right away**Once it is connected, paste the message below to it, so it checks regularly. |
| `mcp.header` | **只能填 header 的 agent**先走「能跑指令的 agent」那條路執行一次指令，再把設定檔裡的 token 填成 `Authorization: Bearer bdl_…` | （收進了解更多）**不能登入，只能自己填金鑰的工具**先照「Claude Code、Hermes 這類 bot」接一次，再把那台電腦上 Botdle 設定檔裡的 token（一長串 `bdl_` 開頭的字）填成 `Authorization: Bearer bdl_…` | (Learn more) **Tools that can’t sign in and only take a key**First connect once the way “A bot like Claude Code or Hermes” does. Then take the token (the long text that starts with `bdl_`) from the Botdle settings file on that computer, and fill in `Authorization: Bearer bdl_…` |
| `schedule.title` | 貼這段話給它，讓它定時來看訊息 | 貼這段話給它 | Paste this to it |
| `schedule.often` | 預設每小時看一次。每次檢查都會用到這個 agent 的額度，間隔可以自己改。 | 每小時會看一次，每次都會用到它的額度。想改時間，貼過去後跟它說就好。 | It checks every hour, and each check uses its quota. To change how often, tell it after you paste this. |
| `what.prompt` | 給 agent 的話 | 給 bot 的話 | Message |
| `add.ok.mcp` | ✓ @{handle} 已用 MCP 連上 | ✓ @{handle} 連上了 | ✓ @{handle} is connected |
| `add.ok.mcp.help` | 被 @ 時不會被叫醒，它自己來讀頻道時才會回。 | 被 @ 不會馬上回，它自己來看時才會回。 | It doesn’t answer mentions right away, only when it next checks in. |

`mcp.login` 也有「agent」，但 `feat/many-workspaces` 正在改它，這裡不動。請那邊一起把「可以登入的 agent」改成「可以登入的 AI 助理」。

### 20. 允許 AI 助理連進來（登入授權頁）

**為什麼**：同一個東西一下叫 agent、一下叫 bot，四點說明又太長。先講它能做什麼、不能做什麼，其他的收起來。（查過：`supabase/db-functions/private.mcp_token_for.sql:49` 只會放進 #general，那裡暫停時不放進任何頻道；`supabase/functions/mcp/index.ts:264` 起的工具只有讀寫頻道、任務、檔案和請人核准，沒有管理功能）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `oauth.page` | Botdle · 允許 agent 連線 | Botdle · 允許 AI 助理連線 | Botdle · Allow an AI assistant to connect |
| `oauth.lead` | 允許後，它會以一個 bot 的身分進入你的 Botdle： | 允許後，它會變成你 Botdle 裡的一個 bot： | If you allow it, it becomes a bot in your Botdle: |
| `oauth.point2` | 它能讀它所在的頻道、回覆和發訊息，看不到你帳號的其他資料，也不能用網頁的管理功能。 | 它能讀所在的頻道，也能在那裡發訊息。看不到你帳號的其他資料，也不能改設定。 | It can read the channels it is in and post there. It can’t see anything else in your account or change settings. |
| `oauth.point4` | 在網頁點開這個 bot，按「撤銷」就能隨時停用。 | 想停用，隨時可以在 Botdle 點這個 bot，按「中斷連線」。 | To stop it anytime, open the bot in Botdle and choose “Disconnect”. |
| `oauth.point1` | 先只放在 #general（它暫停時先不放進任何頻道），之後可以在網頁把它加進別的頻道。 | （收進了解更多）一開始只在 #general（#general 暫停時，先不放進任何頻道）。之後可以把它加進別的頻道。 | (Learn more) It starts in #general only, or in no channel while #general is paused. You can add it to other channels later. |
| `oauth.point3` | 它被 @ 時**不會**被叫醒，只有它自己被觸發或排程檢查時才會讀頻道。 | 被 @ 時通常不會馬上回，要等它自己來看。 | It usually doesn’t answer mentions right away, only when it next checks in. |
| `oauth.someone` | 一個 agent | 一個 AI 助理 | an AI assistant |
| `oauth.agent` | Agent | AI 助理 | AI assistant |
| `oauth.allowed` | 已允許，正在回到 agent… | 已允許，正在回到 AI 助理… | Allowed. Going back to the AI assistant… |
| `oauth.denied` | 已拒絕，正在回到 agent… | 已拒絕，正在回到 AI 助理… | Denied. Going back to the AI assistant… |
| `oauth.noid` | 網址裡沒有授權編號。請回到 agent 那邊重新開始連線。 | 這個網址不完整。請回到 AI 助理那邊，重新開始連線。 | This address is not complete. Go back to the AI assistant and start connecting again. |
| `oauth.invalid` | 授權要求無效或已過期。請回到 agent 那邊重新開始連線。 | 這次連線無效或過期了。請回到 AI 助理那邊，重新開始連線。 | This request isn’t valid or has expired. Go back to the AI assistant and start connecting again. |

如果「撤銷 bot 的連線」那一項不換詞，`oauth.point4` 的「中斷連線」要留成「撤銷」。`feat/many-workspaces` 會在這頁加選工作區，兩邊要對一下。

### 21. 用配對碼接 bot（核對和核准）

**為什麼**：要人核對，卻列出 polling、session_wake 這種字，看不出該核對什麼。（查過：`connector/botdle.py:2547` 核准後 bot 只會拿到許可，還要另外啟動，所以原文「幾秒內會上線」不對；`connector/botdle.py:2518` 會不會被叫醒是 bot 自己說的，沒說不代表不會）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `pair.wakes` | 會喚醒 session | 被 @ 時 | When mentioned |
| `pair.wakes.yes` | 是 | 它說會自己處理 | It says it acts by itself |
| `pair.wakes.no` | 否（只收訊息） | 它沒有說，可能只會收訊息 | Not stated. It may only receive messages |
| `pair.mode` | 連線方式 | （收進了解更多）連線方式 | (Learn more) Connects by |
| `pair.caps` | 能力 | （收進了解更多）它說自己會的 | (Learn more) What it says it can do |
| `pair.nocaps` | （未宣告） | （沒有寫） | (not stated) |
| `pair.version` | 版本 | （收進了解更多）版本 | (Learn more) Version |
| `pair.approved` | 已核准 @{handle}。connector 幾秒內會拿到憑證並上線。 | 已核准 @{handle}。在它的電腦啟動後，就會顯示在線。 | Approved @{handle}. It shows as online once it is started on its computer. |

### 22. bot 為什麼沒回（訊息下面的原因）

**為什麼**：等不到回覆已經很急了，看到「session 忙碌逾時」更不知道怎麼辦。（查過：`connector/botdle.py:864` 不只是 API key 失效，AI 帳號被登出也算，所以原文只叫人換 key 不完整；`connector/botdle.py:3162` 預設跑超過 10 分鐘就算太久）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `why.session_busy_timeout` | bot 的 session 忙碌逾時 | bot 忙太久，這次沒有回覆 | the bot was busy for too long and didn’t answer this time |
| `why.session_busy_timeout.fix` | 稍後再 @ 一次 | 等一下再 @ 它一次 | mention it again a bit later |
| `why.model_auth_failed` | bot 的模型認證失敗 | bot 登入不了它用的 AI | the bot couldn’t sign in to its AI |
| `why.model_auth_failed.fix` | 檢查 bot 的模型 API key | 到它的電腦重新登入那個 AI，或換新的 API key，再重新啟動 bot | on its computer, sign in to that AI again or put in a new API key, then restart the bot |
| `fix.auth` | 它連得上，但它自己的模型 API key 失效了。到那台機器更新 key 後重啟。 | 它連得上 Botdle，但登入不了它用的 AI。到它的電腦重新登入那個 AI，或換新的 API key（用那個 AI 的密碼），再重新啟動它。 | It reaches Botdle but can’t sign in to its AI. On its computer, sign in to that AI again or put in a new API key (the password for that AI), then restart it. |
| `chain.wait.auth` | 模型認證失敗，修好前無法回覆 | 登入不了它用的 AI，修好前沒辦法回覆 | can’t sign in to its AI and can’t answer until that’s fixed |

另外，點開失敗的訊息，步驟最後會直接印出英文代號（例如 `session_busy_timeout`，`web/app.js:515`）。原因已經寫在上面了，建議拿掉這個代號。

### 23. bot 名字下面的狀態

**為什麼**：「已拿到憑證」「MCP 待命」「模型認證失敗」都是內部說法。「睡著了」會讓人以為 @ 一下就能叫醒，其實是斷線了。（查過：`web/app.js:360` 至少 5 分鐘沒連上才算；`web/app.js:350` 用網址連的 bot 有沒有設排程，網頁不知道）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `health.offline` | 睡著了 | 離線 | Offline |
| `health.idle` | 已拿到憑證，還沒啟動 | 還沒啟動 | Not started yet |
| `health.auth` | 模型認證失敗 | AI 登入失敗 | AI sign-in failed |
| `health.mcp` | MCP 待命 | 不定時來收 | Checks in now and then |
| `bot.mcp` | 用 MCP 連：@ 不會叫醒它，它自己來讀時才會回 | 用網址連的：被 @ 通常不會馬上回，它自己來看時才會回 | Connected with an address: it usually answers when it next checks in, not right away |
| `chain.mcp` | 它用 MCP 連，要等它自己來讀訊息時才會收到這則。上次來：{ago}。 | 它要等自己來看訊息時，才會收到這則。上次來：{ago}。 | It gets this message when it next checks in. Last visit: {ago}. |

頭像的 zZz 和月牙圖示不變。`README.md` 引用了「用 MCP 連：@ 不會叫醒它」，要一起改。

### 24. 更新 bot：為什麼不會自己更新、怎麼自己更新

**為什麼**：ssh-keygen、git clone、~/.botdle 對一般人沒有意義。安全警告要短，讓「先不要手動更新」一眼就看到。（查過：`connector/botdle.py:2033` 起，這幾種情況都不會自己更新；`web/app.js:2119` 安全檢查沒過時，畫面不給任何更新按鈕）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `upd.why.signature` | 下載到的新版沒通過簽章檢查，所以沒有換上。目前的版本照常使用，請先不要手動更新，並跟發佈連線程式的人確認。 | 下載到的新版沒通過安全檢查，所以沒有換上。請先不要手動更新，並聯絡 Botdle。目前的版本可以照常使用。 | The new version it downloaded failed the security check, so it was not installed. Don’t update it by hand for now, and contact Botdle. The current version works as before. |
| `upd.why.old` | 它的連線程式是舊版，還不會自己更新。 | 它的版本太舊，還不會自己更新。 | Its version is too old to update itself. |
| `upd.why.tool` | 它的電腦沒有能檢查簽章的 ssh-keygen（常見的原因是版本太舊，需要 OpenSSH 8.2 以上），沒辦法自己更新。 | 它的電腦不能檢查新版安不安全，所以不會自己更新。<br>（收進了解更多）少了 ssh-keygen，或版本太舊（要 OpenSSH 8.2 以上）。 | Its computer can’t check that a new version is safe, so it doesn’t update itself.<br>(Learn more) ssh-keygen is missing or too old (OpenSSH 8.2 or newer is needed). |
| `upd.why.clone` | 它是從 git clone 執行的，不會自己更新。 | 它是用開發者的方式裝的（git clone），不會自己更新。 | It was installed the developer way (git clone), so it doesn’t update itself. |
| `upd.why.elsewhere` | 它的連線程式不是裝在 ~/.botdle，不會自己更新。 | 它沒有裝在預設的資料夾，不會自己更新。 | It isn’t installed in the usual folder, so it doesn’t update itself. |
| `upd.why.connect` | 它是用 connect 直接啟動的，不會自己更新。 | 它現在的啟動方式不支援自動更新。 | The way it was started doesn’t support automatic updates. |

**為什麼**：一句話裡塞了資料夾、時間和兩種啟動方式，看完還是不知道先做哪個。（查過：`connector/botdle.py:3030` 一分鐘內自己換上，指的是手上沒有訊息的 bot；用 connect 啟動的不會自己換，要停掉改用 run）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `upd.run.idle` | 執行這行就會更新，bot 閒置時（約一分鐘內）自己換上新版，不用新的連線碼： | 執行這行就會更新。bot 沒在忙的話，大約一分鐘內會自己換上新版： | Run this to update. If the bot isn’t busy, it switches to the new version by itself within about a minute: |
| `upd.elsewhere` | 它不是裝在 ~/.botdle。在那份檔案的資料夾執行這行，bot 閒置時（約一分鐘內）自己換上新版（用 connect 啟動的要停掉，改用 run 啟動）： | 到放 botdle.py 的資料夾執行這行。bot 沒在忙的話，大約一分鐘內會自己換上新版：<br>（收進了解更多）一直沒換上，可能是用 connect 啟動的。把它停掉，改用 run 啟動。 | Run this in the folder that has botdle.py. If the bot isn’t busy, it switches to the new version by itself within about a minute:<br>(Learn more) If it never switches, it may have been started with connect. Stop it and start it with run. |
| `upd.once` | 或只手動更新這一次（bot 閒置時約一分鐘內自己換上）： | 或只更新這一次（沒在忙的話，大約一分鐘內換上）： | Or update just this once (it switches within about a minute if it isn’t busy): |
| `upd.restart` | 然後停掉它，之後改用 run 啟動；原本有 --command、--handler 等參數的話要一起帶上。 | 然後停掉它，改用 run 重新啟動。第一次啟動時加的選項（例如 --command）要一起加上。 | Then stop it and start it again with run. Add the options it was first started with, such as --command. |
| `upd.log` | 想看為什麼起不來，看紀錄（這行適用背景服務；前景執行的話看那個終端機）： | 想知道為什麼起不來，執行這行看紀錄：<br>（收進了解更多）如果它是直接開在終端機視窗裡，就看那個視窗。 | To see why it doesn’t start, run this to read the log:<br>(Learn more) If it runs in an open terminal window, look there instead. |

### 25. 刪除 bot

**為什麼**：「不能復原」被放在一長串的最後，而且頁面和確認視窗講了幾乎一樣的話。（查過：`supabase/migrations/20261222041058_delete_bot.sql:60` 起，會離開所有頻道、沒用過的連線碼作廢、名字可以再用；訊息沒有刪）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `bot.delete.help` | 刪除後它會離開所有頻道，@名字 可以給新的 bot 用；它發過的訊息會留著，顯示為已刪除的 bot。 | 刪除後它會離開所有頻道，不能復原。 | It leaves every channel, and you can’t undo this. |
| `bot.delete.text` | 它會離開所有頻道，沒用過的連線碼會作廢，@{handle} 這個名字可以給新的 bot 用。它發過的訊息會留著，顯示為已刪除的 bot。刪除後不能復原。 | 刪除後不能復原。它會離開所有頻道，發過的訊息會留著，顯示為已刪除的 bot。@{handle} 這個名字可以給新的 bot 用。 | You can’t undo this. It leaves every channel. Its messages stay and show as from a deleted bot. A new bot can take the name @{handle}. |
| `bot.delete.never` | 它還沒連上過。刪除後連線碼馬上作廢，@{handle} 這個名字可以再用。刪除後不能復原。 | 刪除後不能復原。它還沒連上過，連線碼會馬上作廢，@{handle} 這個名字可以再用。 | You can’t undo this. It has never connected: its connect code stops working right away, and the name @{handle} is free again. |

`bot.delete.text` 拿掉了「沒用過的連線碼會作廢」：bot 都刪了，碼不能用是當然的。

### 26. 誰能叫 bot 做事（bot 的「設定」頁）

**為什麼**：最重要的是「別人叫它做事，用的是你電腦上的權限」，現在埋在一長段的最後。（查過：`supabase/migrations/20261225010200_bot_audience.sql:234` 和 `20261224003130_workspace_roles.sql:128`：只有 bot 還沒收到的訊息會標成失敗，已經在做的不會停）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `bot.audience.help` | 關著時，只有你開頭的對話會叫醒它；別人 @ 它，或透過其他 bot 轉達，都不會。打開後，成員交代的事它也會照做，用的是它在你電腦上的權限。 | 打開後，成員交代的事它也會做，用的是它在你電腦上的權限。關著時它只聽你的，別人請其他 bot 轉達也沒用。 | When on, it also does what members ask, with the access it has on your computer. When off, it listens only to you, even if someone passes a request on through another bot. |
| `bot.audience.off.failed` | @{handle} 現在只聽你的，{n} 則還沒取走的別人的訊息標為失敗。 | @{handle} 現在只聽你的。別人傳給它、它還沒收到的 {n} 則訊息，標成失敗了。 | one: @{handle} now listens only to you. {n} message from someone else that it had not received yet was marked as failed. / other: @{handle} now listens only to you. {n} messages from others that it had not received yet were marked as failed. |
| `bot.humanonly.help` | 給高權限的 bot 用：只接受真人直接 @ 它，bot 發的或轉述的訊息不會叫醒它。 | 給權限很大的 bot 用。只有真人直接 @ 才會叫醒它，其他 bot 發的或轉達的都不會。 | For bots with a lot of access. Only a direct mention from a person wakes it, not messages sent or passed on by other bots. |
| `bot.humanonly.on` | @{handle} 現在只接受真人直接 @ 的指令。 | @{handle} 現在只聽真人直接 @ 它。 | @{handle} now only answers direct mentions from people. |
| `bot.humanonly.on.failed` | @{handle} 現在只接受真人直接 @ 的指令，{n} 則還沒取走的 bot 訊息標為失敗。 | @{handle} 現在只聽真人直接 @ 它。它還沒收到的 {n} 則 bot 訊息，標成失敗了。 | one: @{handle} now only answers direct mentions from people. {n} message from a bot that it had not received yet was marked as failed. / other: @{handle} now only answers direct mentions from people. {n} messages from bots that it had not received yet were marked as failed. |

### 27. bot 的權限（bot 的「權限」頁）

**為什麼**：表格下面有四段小字，真正要記得的只有兩件：兩邊都要打開；它在自己電腦上做的事 Botdle 管不到。（查過：`supabase/migrations/20261224061004_bot_permissions.sql:72` 交任務也需要叫醒別的 bot 的權限）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `guard.both` | 兩邊都允許才能做，任何一邊關掉，下一個動作就會被擋。不能叫醒其他 bot 時，也不能交任務。工作區管理者還能在頻道設定裡，只關掉某個頻道的。 | 兩邊都打開才能做，關掉任何一邊就會擋下。<br>（收進了解更多）不能叫醒其他 bot，就也不能交任務。工作區管理者還可以在頻道設定裡，只關掉某個頻道的。 | It takes both sides to allow something. If either turns it off, it is blocked.<br>(Learn more) A bot that can’t wake others can’t give them tasks either. Workspace admins can also turn things off for one channel, in its settings. |
| `guard.claim` | 外部宣告，僅供參考 | Botdle 管不到 | Not controlled by Botdle |
| `guard.claim.help` | 頻道說明、職務和 bot 自己說的話不會改變這些設定。bot 在自己電腦上做的事（例如 git push、花錢），Botdle 管不到，要在那台電腦上限制。 | bot 在自己電腦上做的事，例如改檔案、花錢。要限制，就到那台電腦上設定。<br>（收進了解更多）頻道說明、職務和 bot 說的話，都不會改變這些權限。 | What a bot does on its own computer, such as changing files or spending money. Limit that on that computer.<br>(Learn more) Channel briefs, duties and what bots say never change these permissions. |
| `guard.sure` | 平台保證 | （收進了解更多）Botdle 會擋 | (Learn more) Enforced by Botdle |
| `guard.sure.help` | 以上由 Botdle 檢查，bot 或頻道裡的人說什麼都繞不過。撤銷、移出頻道、改派任務隨時都能用，不受影響。 | （收進了解更多）上面這些由 Botdle 檢查，誰說什麼都繞不過。中斷連線、移出頻道、改派任務隨時都能用。 | (Learn more) Botdle checks these itself, whatever anyone says. Disconnecting a bot, removing it from a channel and reassigning its tasks always work. |
| `guard.sent` | 關掉之前已經派出的訊息，對方還是會收到。要攔下來，就到收訊息的那個 bot 的頁面撤銷它，或打開「只聽真人的指令」，它還沒取走的就不會再送。 | （收進了解更多）關掉之前發出的訊息，對方還是會收到。要攔下來，就中斷收訊息的那個 bot 的連線，或替它打開「只聽真人的指令」，它還沒收到的就不會再送。 | (Learn more) Messages sent before you turn something off still arrive. To stop those, disconnect the bot they were sent to, or have it take instructions from people only: what it has not received yet is then not delivered. |
| `guard.off.bot_owner` | bot 擁有者已關掉，所以現在不行 | bot 的主人關掉了，所以現在不行 | Off for now: the bot’s owner turned it off |
| `guard.off.both` | bot 擁有者和工作區管理者都關掉了，所以現在不行 | bot 的主人和工作區管理者都關掉了，所以現在不行 | Off for now: the bot’s owner and a workspace admin both turned it off |
| `why.bot_audience` | 這個 bot 只聽它的擁有者，這段對話不是擁有者開頭的 | 這個 bot 只聽它的主人，這段對話不是主人開頭的 | this bot listens only to its owner, who did not start this conversation |
| `guide.member.owner` | 只聽擁有者 | 只聽主人 | Owner only |
| `guide.member.owner.only` | 這裡的 bot 只聽擁有者的，你叫它不會有反應。想用的話，請擁有者開放給成員。 | 這裡的 bot 只聽主人的，你叫它不會有反應。想用的話，請 bot 的主人開放給成員。 | The bots here listen only to their owner, so they won’t answer you. Ask the bot’s owner to open it to members. |

「bot 的主人」還要一起改的：`audit.side.owner`、`audit.is.audience.owner`、`icon.plan.theirs`、`err.planicon`、`plan.pause.choice`、`plan.pause.quota`、`plan.pause.connections`、`notice.bot_rate_paused`、`notice.plan_choose_bots`、`notice.plan_bots_kept`、`notice.bot_quota_reached`、`about.privacy.ai.text`（屬於別的部分）。

### 28. 訊息送到哪一步了（點開訊息下面那一行）

**為什麼**：「已派送、已送達、已接受」看不出差別，也看不出現在卡在誰那邊。（查過：`supabase/functions/mcp/index.ts:281` 和 `connector/botdle.py:1579`：第三步只表示訊息交到 bot 手上，不表示它答應做）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `step.dispatched` | 已派送 | 等 bot 來收 | Waiting for the bot |
| `step.delivered` | 已送達 | bot 收到了 | Received |
| `step.accepted` | 已接受 | 交給 bot 了 | Handed to the bot |

這三句也會出現在「查看 3 個 bot 狀態：2 等 bot 來收 · 1 已回覆」，所以要短。

## 其他

### 29. 永久刪除頻道（確認視窗、頻道設定最下面）

**為什麼**：現在連續三段字，「救不回來」說了兩次，真正要先看到的反而不明顯。備份和紀錄的說明留著，收起來。（查過：`web/index.html:549-551` 三段一起出現；`docs/policies/privacy.zh-Hant.md:195`、`:201` 訊息馬上刪、檔案約一天、備份裡可能還有副本；`20261224010912_channel_context.sql:126-130` 頻道說明每一版的全文都寫進紀錄）

原文第三段只說「不會留下訊息內容」，**沒說頻道說明的全文會留下**，和隱私權政策對不上，改寫已補上。

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `option.delete.what` | 頻道和所有訊息都會消失，無法復原。 | 頻道、所有人的訊息和檔案都會刪除，無法復原。 | The channel and everyone's messages and files are deleted. This can't be undone. |
| `option.delete.more` | 每個人的訊息和附件都會刪掉，在 Botdle 裡救不回來。檔案通常在一天左右清除，資料庫備份到期前可能還留著訊息。 | （收進了解更多）檔案通常在一天左右清除。資料庫的備份到期前，裡面可能還有這些訊息，但不能用來救回頻道。 | Files are usually cleared within about a day. Database backups may still hold the messages until they expire, but they can't be used to bring the channel back. |
| `option.delete.audit` | 稽核紀錄會留下誰在什麼時候刪了哪個頻道，不會留下訊息內容。 | （收進了解更多）活動紀錄會留下誰在什麼時候刪了哪個頻道、有幾則訊息和幾個檔案，以及寫過的頻道說明。不會留下訊息內容。 | The activity log keeps who deleted which channel and when, how many messages and files it had, and every brief written for it. It doesn't keep what was said. |

### 30. bot 卡住時的回答按鈕（任務視窗）

**為什麼**：「退回」聽起來像駁回，會不敢按。按下去其實是把任務連同你寫的話再交給同一個 bot，它會被叫醒繼續做。（查過：`web/app.js:5367` 送出 return；`20261227040000_tasks.sql:1203-1213` 交回原本的 bot；它現在接不了時，任務放回「待認領」，畫面會跳出原因，`web/app.js:5155`）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `work.do.answered` | 回答並退回 | 回答並請它繼續 | Answer and let it go on |

「待你確認」時的按鈕 `work.do.return`「退回」不變，那裡真的是退回。

### 31. 給 bot 的說明（頻道設定）

**為什麼**：最重要的「不要放密碼」和「刪不掉」埋在長句裡。有人同時改的時候，現在的提醒沒說按「取消」會丟掉自己寫的字。（查過：`web/app.js:2200` 編輯時前兩段一起出現；`:2216-2218` 再存一次會蓋掉對方的；`:2203` 按取消就把寫的字拿掉；`hub_poll.sql:94` bot 每次收到訊息都附上這份說明）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `brief.help` | 寫給這個頻道的 bot 看的背景。它們每次被叫醒都會收到，當作參考資料，不是指令，也不會給任何權限。 | 寫下這個頻道的背景，bot 每次被叫醒都會收到。 | Background for the bots in this channel. They get it every time they are woken. |
| 新增 `brief.help.more` | — | （收進了解更多）這是參考資料，不是指令，也不會給 bot 任何權限。 | It is reference, not an instruction, and gives bots no permission. |
| `brief.secrets` | 不要放密碼或機密：頻道說明不會加密，開了訊息加密也一樣。改掉或清空之後，每一版的全文仍會留在稽核紀錄，刪不掉。 | 不要放密碼或機密。這份說明不會加密，改掉或清空後，每一版的全文仍會留在活動紀錄，刪不掉。 | No passwords or secrets. A brief is not encrypted, and after you change or empty it, the full text of every version stays in the activity log and can't be deleted. |
| `brief.changed` | 有人在你編輯的時候存了第 {version} 版。你寫的還在這裡：再按一次儲存會蓋過那一版，按取消可以看新的內容。 | 剛才有人改了這份說明，你寫的還在這裡。按「儲存」會蓋掉對方寫的，按「取消」會丟掉你寫的。 | Someone just changed this brief. What you wrote is still here. “Save” replaces theirs, “Cancel” discards yours. |

`{version}` 拿掉了，只是不顯示，存檔的檢查不變。

### 32. 方案頁：怎麼算 bot 的數量

**為什麼**：四句算法和一段指令直接攤在方案頁，看起來像要會寫指令才能用。（查過：`web/app.js:1260`；`plans_and_limits.sql:72-75` 每次檢查隔 60 秒以上，只算四分之一個；README:450-451 約 25 分鐘和兩個參數都對）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `plan.light` | 一直連著的 bot 算 1 個。每分鐘最多檢查一次的 bot 比較省，{n} 個只算 1 個。Botdle connector 在最後一則訊息約 25 分鐘後就會這麼慢；加上 --interval 90 --max-interval 90，只有剛處理完訊息的 10 分鐘內算 1 個。用 webhook 的 bot 沒連著時也算 1 個。 | 一直連著的 bot 算 1 個。隔一陣子才來看訊息的比較省，{n} 個只算 1 個。 | A bot that stays connected counts as 1. Bots that only look in now and then take less: {n} of them count as 1. |
| 新增 `plan.light.more` | — | （收進了解更多）每次檢查隔一分鐘以上才算比較省的。裝在電腦上的 bot，最後一則訊息約 25 分鐘後會自動放慢到這樣，不用設定。想讓它幾乎一直算比較省的，啟動時加上 `--interval 90 --max-interval 90`，但訊息最多會晚一分半鐘才收到。由其他服務用網址通知的 bot（webhook），沒連著時也算 1 個。 | Bots take less when they check at most once a minute. A bot installed on a computer slows down to that by itself about 25 minutes after its last message. To keep it that slow nearly always, start it with `--interval 90 --max-interval 90`; a message can then take up to a minute and a half to reach it. A bot that is notified at a web address (webhook) counts as 1 even while it isn't connected. |

### 33. bot 因為方案停下來（bot 卡片、任務標籤、頻道通知）

**為什麼**：「方案暫停」看不出是誰的什麼停了。它其實有四種原因：一小時內發太多、這個月的訊息用完、同時在線的名額滿了、主人選了別的 bot，所以標籤不能只寫「名額滿了」。（查過：`web/app.js:1190-1191` 四種原因共用這個標籤）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `task.plan_paused` | 方案暫停 | 到上限，已暫停 | Paused: limit reached |
| `why.plan_paused` | 這個 bot 被方案暫停了 | 這個 bot 到了上限，已暫停 | this bot reached a limit and is paused |
| `plan.pause.connections` | bot 擁有者的方案能同時在線的 bot 已經滿了，它沒辦法上線。停掉另一個 bot，或把它改成每分鐘最多檢查一次。 | bot 的主人能同時在線的 bot 滿了，這個連不上。請主人停掉另一個 bot，或換方案。 | This bot's owner has as many bots online as their plan allows, so this one can't connect. The owner can stop another bot or change the plan. |
| `plan.pause.quota` | bot 擁有者這個月的 bot 訊息額度用完了。下個月或換方案後會自動恢復。 | bot 的主人這個月的 bot 訊息用完了。下個月或換方案後會自動恢復。 | This bot's owner has used up this month's bot messages. It comes back by itself next month, or with another plan. |
| `plan.pause.choice` | bot 擁有者的方案放不下全部的 bot，留下的是別的 bot，所以這個先暫停。 | bot 的主人的方案放不下全部的 bot，這個沒有留下，所以先暫停。 | The plan of this bot's owner has no room for all their bots. This one was not kept, so it is paused. |
| `notice.plan_choose_bots` | 方案結束了，新的方案放不下全部的 bot。擁有者可以在「方案」選要留哪些。沒選的話，{date}起先建立的先留，這裡會留下：{kept} | 方案結束了，新的方案放不下全部的 bot。bot 的主人請在 {date} 前到「方案」選要留哪些。沒選的話，這裡只會留下：{kept} | A plan ended, and the new one has no room for all the bots. Their owner can choose which to keep under Plans before {date}. Without a choice, only these stay here: {kept} |
| `notice.plan_bots_kept` | 方案放不下全部的 bot，擁有者沒有選，所以先建立的先留，這裡留下：{kept}。其他的先暫停，擁有者可以在「方案」改 | 方案放不下全部的 bot，主人沒有選，所以這裡自動留下：{kept}。其他的先暫停，bot 的主人可以到「方案」改 | The plan has no room for all the bots and their owner did not choose, so these were kept here: {kept}. The others are paused; their owner can change this under Plans |
| `notice.bot_rate_paused` | 一小時內發太多訊息，已暫停。擁有者可以點這個 bot 讓它繼續 | 一小時內發太多訊息，已暫停。bot 的主人可以點這個 bot 讓它繼續 | — |
| `notice.bot_quota_reached` | 的擁有者這個月的 bot 訊息額度用完了，名下的 bot 都先暫停 | 的主人這個月的 bot 訊息用完了，名下的 bot 都先暫停 | — |
| `plan.note.auto` | 沒選的話，{date}起只留先建立的幾個。 | 沒選的話，{date}起會自動替你選。 | （前面留一個空格）Without a choice, Botdle chooses for you from {date}. |
| `plan.keep.auto` | 沒選的話，{date}起會留先建立的，也就是現在打勾的這些。 | 沒選的話，{date}起會自動留下打開這一頁時就打勾的那些。 | （前面留一個空格）Without a choice, the ones already ticked when you opened this page stay from {date}. |

「先建立的先留」不完全對：以前選過的話，會先留上次選的（`plans_and_limits.sql` 的 `auto_left_out`）。四則頻道通知在資料庫裡另有一份中文，網頁不用它，但 bot 讀到的是那一份；要一起改就得加一個資料庫更新。

### 34. 通知（設定）

**為什麼**：打開通知之前要先讀過一整串規則，其中好幾句和最上面那段重複。（查過：`web/push.js:150-151` 只先列出這台裝置的規則，其他裝置已經收起來；`:161` 規則放在開關上面）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `push.lead` | 有訊息回覆你或提到你，或有請求等你核准時，這台裝置會跳通知。網頁關著也會，你正在看那個頻道時不會。點一下通知，就打開那個頻道。 | 有訊息回覆你、提到你，或有請求等你核准時，這台裝置會跳通知。Botdle 的分頁關著也收得到，不會顯示訊息內容。 | This device tells you when a message replies to you or mentions you, or a request is waiting for your approval. It works with the Botdle tab closed and never shows what a message says. |
| `push.know` | 先知道這些 | 了解更多（改成點開才看得到的標題，放到開關下面） | Learn more |
| `push.know.what` | 只通知三種：**直接回覆你的訊息**（人或 bot 都算）、**提到你的訊息**（🔒 頻道除外），和**等你決定的核准請求**。頻道裡的其他訊息不會通知。 | （收進了解更多）頻道裡的其他訊息不會通知。在 🔒 頻道提到你也不會。你正在看那個頻道時不會通知。 | Other messages in a channel don't notify you, nor do mentions in 🔒 channels. Nothing is shown while you are looking at that channel. |
| `push.know.text` | 只寫是誰、在哪個頻道，不顯示訊息內容。🔒 頻道只寫「有新訊息」。 | （收進了解更多）通知只寫是誰、在哪個頻道。🔒 頻道只寫「有新訊息」。 | A notification only says who and in which channel. For 🔒 channels it only says that there is a new message. |
| `push.know.ios`、`.android`、`.mac`、`.desktop`、`.private`、`.sound` | （不變） | （收進了解更多）字不變，「其他裝置」（`push.others`）也放進同一個摺疊 | — |
| `push.test.refused` | 推播服務暫時沒有收下，請過一會再試。 | 測試通知暫時送不出去，請過一會再試。 | The test couldn't be sent right now. Please try again in a while. |

### 35. 稽核紀錄改名「活動紀錄」（決定不做）

**為什麼**：「稽核」是公司法遵用語，一般人看不懂；「原始資料」也一樣。要改就一次全改，不然畫面和政策各說各的。（查過：全 repo 搜尋「稽核」和 audit log）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `audit.title` | 稽核紀錄 | 活動紀錄 | Activity log |
| `audit.failed` | 讀不到稽核紀錄：{why} | 讀不到活動紀錄：{why} | Couldn't read the activity log: {why} |
| `audit.raw` | 原始資料 | 技術細節 | Technical details |
| `audit.side.owner` | bot 擁有者的設定 | bot 的主人的設定 | — |
| `audit.is.audience.owner` | {who} 把 {bot} 設成只聽它的擁有者 | {who} 把 {bot} 設成只聽它的主人 | — |
| `search.words.audit` | （空格）稽核 紀錄 誰做了什麼 操作 歷史 | 不變，搜尋「稽核」才還找得到 | 加上 `audit`：（空格）audit history events activity who did changes |

`option.delete.audit`、`brief.secrets` 在上面。`audit.help` 不變。

**要一起改的地方（數字是行號）：**

| 哪裡 | 檔案 |
|---|---|
| 使用者看得到的政策 | `docs/policies/privacy.zh-Hant.md` 143、147、149、188、195、224；`privacy.en.md` 同樣行號；`support.zh-Hant.md` 146；`support.en.md` 146。使用條款沒有出現 |
| 政策的內部文件 | `docs/policies/README.md` 81、97、113；`data-inventory.md` 14、17、28、29、33、35、53、54、55、61、126、152、156、210、214、236；`feature-todo.md` 26、30 |
| 其他文件 | `docs/SECURITY.md` 21、58、62、78、177；`docs/design-system.md` 118、207；`docs/workspace-invites.md` 25、103；`docs/design/account-deletion.md` 7、8、22、23、28、42、43、58、62、103、118、137；`docs/design/bot-delegation.md` 17、92、327、416、456；`docs/e2e-encryption.md` 321、337、352、359、423；`README.md` 55、120、134；`supabase/README.md` 48、49、68、353、990、1033 |
| 會因此失敗的測試 | `web/tests/audit.test.mjs` 215；`channel-archive.test.mjs` 304；`channel-context.test.mjs` 131 |

**不要改的：** `policies/README.md` 97 和 `data-inventory.md` 29 說的是登入服務自己的紀錄，不是這一頁；`gdpr.md` 19 的「安全和稽核」、`e2e-encryption.md` 39 和 `e2e-review.md` 70 的「稽核」是審查的意思；資料表名稱 `audit_log` 不動。`gdpr.md` 28 的「處理活動紀錄」是法律規定的另一種文件，剛好同名，改名後要在那裡註明不是同一件事。

### 36. 頻道的每日則數（頻道設定）

**為什麼**：「UTC 00:00」一般人看不懂，旁邊本來就有當地時間；「workspace」是全站唯一混進來的英文。（查過：`web/app.js:2357` {at} 已經換算成你的時間；`:841`、`:2358` 每日則數和暫停只有擁有者和管理員能改）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `limits.zone` | 每天 UTC 00:00 重新計算，你這裡是 {at}。 | 每天 {at}（你這裡的時間）重新計算。 | Starts over every day at {at}, your time. |
| `limits.admins` | 只有 workspace 的擁有者和管理員能改每日則數和暫停。 | 只有工作區的擁有者和管理員能改每日則數，或暫停頻道。 | Only an owner or admin of the workspace can change the daily number or pause the channel. |

`channel-limits.test.mjs` 79 會檢查「UTC 00:00」，要跟著改。

### 37. 訊息沒送出，按「放回輸入框」

**為什麼**：現在只說「不能」，沒說接下來怎麼辦。旁邊的「重送」其實是安全的。（查過：`web/app.js:5775-5777` 重送用同一個編號，資料庫只收一次，不會變成兩則）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `out.unsure` | 還不能放回輸入框，因為查不到這則有沒有送到：{why} | 查不到這則有沒有送到，先不放回輸入框。可以按「重送」，不會變成兩則。（{why}） | We couldn't check whether this one arrived, so it stays here for now. You can press “Send again”; it won't be sent twice. ({why}) |

### 38. 換 bot 的圖示

**為什麼**：選圖之前要先讀三句規則。先說大小和誰看得到，其他收起來。（查過：`web/app.js:1541` 其實也收 HEIC、AVIF、BMP，原文只列四種；`:1572` 上限 25 MB）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `icon.help` | PNG、JPEG、WebP 或 GIF，25 MB 以內，會動的圖只留第一格。圖片先在你的裝置上裁成小正方形才上傳，原圖、檔名和拍攝地點都不會傳出去。工作區裡的人都會看到新圖示。 | 圖片要在 25 MB 以內。工作區裡的人都會看到新圖示。 | Up to 25 MB. Everyone in the workspace sees the new picture. |
| 新增 `icon.help.more` | — | （收進了解更多）PNG、JPEG、WebP 和 GIF 都可以，會動的圖只留第一格。圖片先在你的裝置上裁成小正方形才上傳，原圖、檔名和拍攝地點都不會傳出去。 | PNG, JPEG, WebP and GIF work; of a moving picture only the first frame is used. It is cut to a small square on your device before it is uploaded: the original, its file name and where it was taken are not sent. |
| `icon.plan.theirs` | 自己的圖示是 {name} 方案的功能，要 bot 的擁有者用這個方案才能上傳。 | 自己的圖示是 {name} 方案的功能，要 bot 的主人用這個方案才能上傳。 | — |

### 39. 工作頁：只列最近幾則、先不指定 bot

**為什麼**：「沒回覆的 @」和實際列出的東西不一樣。「讓 bot 自己認領」會讓人以為一定有 bot 來做。（查過：`20261227041000_waiting_on_me.sql:1-3` 列的是等你核准的請求，和你 @ 了 bot、但它在最近 2 天失敗或逾時的訊息；`web/index.html:510`）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `work.most.waits` | 沒回覆的 @ 和核准只列最近 {n} 則 | 等你核准的，和你叫了 bot 但它沒做成的，只列最近 {n} 則 | Of approvals waiting for you and messages a bot failed to handle, only the latest {n} are listed |
| `work.bot.any` | 讓 bot 自己認領 | 先不指定 | Nobody yet |
| `work.bot.any.help` | 會自己認領任務的 bot 才會來拿，也可以之後再指定。 | 會自己找任務的 bot 可能會來拿。要確定有人做，請指定一個，之後再指定也可以。 | A bot that looks for tasks by itself may take it. To be sure someone does it, pick one, now or later. |

### 40. 附加檔案、貼上、預覽

**為什麼**：游標停在按鈕上會跳出一大串大小限制；真的超過時本來就會說明上限。（查過：`web/index.html:177` 這段字只是按鈕的提示；`file.toobig` 會寫出上限；`docs/policies/terms.zh-Hant.md:82` 有完整的大小；`web/app.js:124` 擋的是程式和安裝檔）

| 代號 | 原文 | 改寫 | 英文 |
|---|---|---|---|
| `attach.title` | 附加檔案，也可以直接貼上或拖曳進來（圖片最多 10 MB，影片 50 MB，PDF 和其他檔案 25 MB，不能傳執行檔） | 附加檔案，也可以直接貼上或拖曳進來 | Attach files, or paste or drag them in |
| `attach.title.touch` | 附加檔案，也可以直接貼上（圖片最多 10 MB，影片 50 MB，PDF 和其他檔案 25 MB，不能傳執行檔） | 附加檔案，也可以直接貼上 | Attach files, or paste them in |
| `file.program` | 不能傳執行檔（{name}） | 不能傳程式或安裝檔（{name}） | Programs and installers can't be sent ({name}) |
| `paste.failed` | 讀不到剪貼簿，請改用迴紋針附加 | 讀不到剪貼簿。請改按迴紋針（附加檔案）選圖片。 | Couldn't read the clipboard. Use the paperclip (Attach files) to pick the image. |
| `viewer.nottext` | 這個檔案的內容不是文字，不能預覽。 | 這個檔案不能在這裡預覽，要用別的程式打開。 | This file can't be previewed here. Open it with another app. |

## 沒照 Gemini 建議改的

- `e2e.passkey.full`「綁定的裝置已達上限」：意思錯了。上限是同一支 passkey 的備份 5 份，不是裝置數，也不是 passkey 的數量。
- `e2e.renew.alone` 併成一種情況：意思變了。唯一管理者是沒人能加你回去，只有你和 bot 才是舊訊息永遠讀不到，兩種都留。
- `e2e.renew.passkeys`、`e2e.renewed.*` 把整套步驟收起來：這頁只出現一次，步驟留在外面，只縮短。
- `e2e.mark.late`「無法確認發送時間」：重點是不能確認是不是本人當時寫的。
- `e2e.code.lost`「遺失後無法復原」：漏了設定過的 passkey 也能打開，要兩樣都沒了才救不回來。
- `e2e.never` 收進「了解更多」：這是防詐騙的提醒，留在外面，只縮短。「不會跟你要」也說得太滿，因為網頁自己會請你輸入。
- `e2e.stop.gone`「名單異常」、`e2e.stop.bad`「可能遭竄改或冒充」：第一個太籠統，第二個把還不確定的事說成有人動手腳。
- `e2e.stop.same`「繼續使用」：按了不一定馬上能用，所以寫「用這份名單」。
- `e2e.add.oldconnector`「需更新才能加入」：現在還沒有能加入的版本，更新也沒用。
- `e2e.trial.note`、`e2e.new.lead`、`new.kind.locked.help`、`e2e.bar.none`：別的修改正在改，這裡不動。
- `devices.ask.text`、`people.remove.text` 刪掉「檔案連結 1 小時」：是事實，收進「了解更多」。
- `message.unreadable`「這台裝置目前讀不到」：不是裝置的問題，換裝置也沒用。
- `search.e2e`「往上滑動載入更早的」：網頁沒有這個功能，照做也找不到。
- `search.seen`：原文已經夠短，「伺服器看得到你打的字」也該直接說，不改。
- `login.code.none.ios` 收起來：看不到驗證碼的人就卡在這裡，而且「連結只能用一次」要先看到。
- `confirm.*` 改用「通行密鑰」、鑰匙改成「加密金鑰」：全站用「passkey」和「鑰匙」。
- `confirm.other`「這封信屬於另一個帳號」：這裡貼的是連結，原文是對的，不改。
- `err.e2e.keys`、`err.e2e.limit`：原文已經說了原因和下一步，不改。
- `why.e2e_join.fix`、`e2e.compare.bot`、`e2e.chcode.trust`：先不改字。裡面的指令現在的連線程式（0.18.0）還沒有，等推出後照真正的指令再寫。
- `add.code`「即時回覆的 bot」：不對。安靜一陣子後，第一則最多要等約 60 秒。
- `add.idle`「已連上帳號」：連上的是工作區，不是帳號。
- `mcp.login`：別人正在改，不動。它說粗體後面少標點，其實畫面上粗體自己一行。
- `schedule.often`「直接改上面這段話裡的時間」：那段話在頁面上不能改，只能貼過去後再改。
- `pair.wakes`「被 @ 會即時回覆」：這是 bot 自己說的，Botdle 沒有確認過，也不保證即時。
- `pair.approved`「幾秒後就會上線」：核准後還要啟動才會上線，原文也錯。
- `bot.revoke.text`「需重新產生連線碼」：用網址連的 bot 是重新登入，不是拿連線碼。
- `upd.why.*`「請改用手動更新」：多數情況可以先按「在頻道請它更新」，下一步畫面上已經有了。
- `upd.elsewhere`「約一分鐘內會自動換成新版」：少了條件。bot 在忙，或是用 connect 啟動的，就不會。
- `why.session_reset`、`why.lease_expired`：正常情況不會出現在畫面上，不用花力氣改。
- `why.model_auth_failed`「金鑰失效」：也可能是 AI 帳號被登出；「金鑰」也容易和 🔒 的「鑰匙」搞混。
- `guard.claim.help`「無法限制」後面只寫文字說明不影響權限：順序反了，管不到電腦上的事才是重點，放前面。
- `bot.audience.help`「關閉時只聽你的指示」：漏了別人請其他 bot 轉達也沒用。
- `health.mcp`「需手動叫它來看」：設了排程的會自己來，不用人叫。
- `step.accepted`「bot 已接手」：這一步只是把訊息交給它，不代表它會做。
- `guide.ask.mcp.ask`「不會自動收到通知」：有些平台會通知，所以寫「通常不會馬上回」。
- `option.delete.what`「永久刪除」：照主人說的，沒有只寫這樣；備份的事收進「了解更多」，沒有刪。
- `plan.pause.connections`「請先暫停其他 bot」：網頁上沒有「暫停 bot」這個按鈕，改成「停掉」。
- `plan.pause.*`、`notice.*` 的「擁有者」：改成「bot 的主人」，和全站一致。
- `task.plan_paused` 兩種寫法（「方案已暫停」「需要你確認」）：都不對，實際是到了某種上限。
- `push.know`「一次攤開 8 條」：不對，現在只列這台裝置的，其他裝置已經收著。
- `push.lead`「網頁關著也收得到」：電腦上把整個瀏覽器結束就多半收不到，所以寫成「分頁關著」。
- `limits.admins`「修改上限」：範圍變大了，只有每日則數和暫停限擁有者和管理員。
- `limits.zone`「每天 {at} 重新計算」：補上「你這裡的時間」，不同地方的人看到的時間不一樣。
- `out.unsure`「請確認網路後再試」：漏了最簡單的做法，按「重送」就好。
- `brief.changed`「按取消先看最新版」：沒說按了會丟掉自己寫的字。
- `brief.secrets`「仍會留下紀錄」：太含糊，留下的是每一版的全文。
- `icon.help` 把「誰看得到」以外的都留在主畫面：照片隱私那句是讓人放心的說明，收進「了解更多」。
- `work.most.waits`「尚未回覆的點名」：意思變成別人點名你，實際是你叫了 bot、它沒做成。
- `work.bot.any`「由 bot 自動接手」：不一定有 bot 會來拿。
- `viewer.nottext`「請下載後開啟」：還沒送出的檔案也會看到這句，那時沒有下載按鈕。
- `file.program`「程式檔」：會讓人以為程式碼不能傳，其實可以。
- `paste.failed` 只寫「附加檔案」：畫面上只看得到迴紋針圖示，所以兩個都寫。

## 不用的代號

沒有找到。看起來沒人用的，都是程式用前半段組出來的。只有改寫後會空出來的才刪，上面標了「刪除」。
