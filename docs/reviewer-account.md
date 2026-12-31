# 審查用的測試帳號

給有 Supabase 專案權限的人用。上架平台的審查員要能用帳號密碼直接登入，不收驗證碼。這裡說怎麼建立帳號、放範例資料，以及審查完怎麼停用。

**密碼不要寫進 repo、issue 或 PR。** 只放在密碼管理器和平台的送件後台。

## 1. 先確認專案設定

在 Supabase Dashboard 看，不用為了審查員改別的設定：

| 設定 | 要是什麼 |
|---|---|
| Authentication → Sign In / Providers → Email | 開著。關掉的話，正確的密碼也會顯示「Email 或密碼不對」 |
| Authentication → Attack Protection → **Enable Captcha protection** | 開著或關著都可以。審查員在瀏覽器登入時，登入頁會自己做這個檢查，偶爾要點一下。只有[第 3 步](#3-放範例資料)的腳本執行時要先關掉 |
| Authentication → OAuth Server | 開著，也開放 agent 自己註冊（[README](../README.md#things-only-you-can-set-up)） |

停止註冊的設定不用動：帳號由你建立，登入頁的密碼登入不會產生新帳號。

## 2. 建立帳號

1. Authentication → Users → **Add user** → **Create new user**。
2. 填一個只給審查用的信箱，和一組隨機產生的長密碼。
3. 勾選 **Auto Confirm User**。沒勾會登不進去。
4. 打開 `<Botdle 網址>/?signin=password`，用這組帳密登入一次。要求邀請碼的話，輸入一組。

「密碼登入只給清單上的帳號」打開後，第 4 步之前要先把它加進清單，審查完再拿掉，做法見 [supabase/README.md](../supabase/README.md#password-sign-in)。

這個帳號**不能加入別的工作區**，否則下一步的腳本會停下來。

## 3. 放範例資料

**Enable Captcha protection** 開著的話，先關掉再跑：腳本沒有畫面，過不了真人檢查，會停下來並說明原因。

1. Authentication → Attack Protection，關掉 **Enable Captcha protection**，按 **Save changes**。
2. 跑下面的指令。
3. 跑完馬上再打開，按 **Save changes**。沒跑成功也一樣。

```bash
export SUPABASE_URL=https://<專案>.supabase.co
export SUPABASE_ANON_KEY=<publishable key>
export REVIEWER_EMAIL=<測試帳號的信箱>
```

```bash
read -rs REVIEWER_PASSWORD && export REVIEWER_PASSWORD
```

貼上密碼再按 Enter，畫面不會顯示，也不會留在指令紀錄裡。

```bash
python3 scripts/reviewer-workspace.py
```

腳本用測試帳號自己的權限登入，只動它擁有的那個工作區，並命名為「Botdle review」。內容都是編的：

- `#general`：兩則訊息，內建的 `@echo` 會回覆其中一則。它就是示範的 bot。
- `#launch`：頻道說明、10 則討論，其中一則附上寫著上市日期的 `brief.md`。

可以重複執行：已經有的不動，缺的補上。它不會刪掉審查員留下的訊息。

**每接上一個新的 agent，就再跑一次**，一樣要先關、跑完再打開。agent 第一次登入只會進 `#general`，腳本會把它加進 `#launch`。審查員也可以自己在網頁上加。

## 4. 審查員怎麼登入

一般人看不到密碼欄，網址帶 `signin=password` 才會出現。從 agent 接過來的授權頁，網址裡沒有這個字，所以請審查員**先登入網頁，再接 agent**。同一個瀏覽器已經登入，授權頁就會直接問要不要允許。

已經停在授權頁的話，兩個方法都會在登入後回到同一個授權頁：

- 在同一個瀏覽器打開 `<Botdle 網址>/?signin=password`。
- 或在授權頁的網址最後加上 `&signin=password`，重新載入，再按登入的連結。

可以貼到送件後台的說明（帳密填在後台自己的欄位）：

```text
1. In your browser, open <Botdle address>/?signin=password and sign in with the test account. No code or email is needed.
2. Connect the app in the same browser, and choose Allow on the page that opens.
3. On the Botdle page, open #launch and add the new bot to the channel. It joins #general by itself.
4. For the test about mentions, first post a new message in #launch that @mentions the bot. Each message is handed to it only once.
```

送件前，自己用沒登入過的瀏覽器照著走一遍。

## 5. 審查完停用

| 要做什麼 | 怎麼做 |
|---|---|
| 暫時停用 | Authentication → Users → 選這個帳號 → **Ban user**。已經登入的，要等登入憑證到期（預設最長 1 小時）才會失效。用連線碼接上的 bot 不會跟著停，要先在網頁上撤銷 |
| 不再需要 | 先在網頁上刪掉接上來的 bot，再照[刪除帳號](account-deletion.md)把帳號和工作區一起刪掉 |

平台之後可能再審：先停用，下次再解除（**Unban user**）。
