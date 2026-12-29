# 登入的真人檢查（Cloudflare Turnstile）

用來擋機器人大量註冊、狂寄登入信。開關在 Supabase。關著時網頁照樣能登入，所以網頁先上線，之後才打開。

兩邊的後台都是英文，下面照後台的英文寫，括號是說明。最後核對：2026-12-26。

**Secret 只能貼到 Supabase。** 不要放進 repo、issue、PR、聊天或別的地方。

## 打開之前

1. 先發佈 `botdle.com`，再發佈 `app.botdle.com`（指令見 [README](../README.md#things-only-you-can-set-up) 的「Hosting the page」）。
2. 舊網址 `weiting-tw.github.io/Botdle` 也換成新版。**三個網址都上線後**，才往下做。
3. 打開 `app.botdle.com` 的登入頁，確認能登入。
4. 等幾天，讓還開著舊網頁的人換到新版。
5. 確認沒有人正在跑 `scripts/reviewer-workspace.py`。
6. 在 Cloudflare 的 **Turnstile** 選 `botdle-login`，看它的 **Hostname**（網域）只有 `botdle.com`。還有別的，就拿掉。
7. 同一頁，確認 **Pre-clearance** 是關的。

## 打開

1. 登入 [Cloudflare](https://dash.cloudflare.com/?to=/:account/turnstile)，到 **Turnstile**。
2. 選 `botdle-login`。
3. 進 **Settings**，複製 **Secret Key**（不是 Sitekey）。
4. 另開一頁，登入 [Supabase](https://supabase.com/dashboard/project/_/auth/protection)，選 Botdle 的專案。
5. 左邊選 **Authentication**，在 **Configuration** 下面選 **Attack Protection**（防護）。
6. 找到 **Bot and Abuse Protection**，打開 **Enable Captcha protection**。
7. **Choose Captcha Provider** 選 **Turnstile by Cloudflare**。
8. 把 Secret Key 貼到 **Captcha secret**。
9. 按 **Save changes**。

## 馬上確認

自己原本的登入先不要登出。開一個無痕視窗，逐項試：

1. 打開 `https://app.botdle.com/`，填自己的 email，按「寄登入信給我」。
2. 收到信，輸入驗證碼，登入成功。
3. 登出，用 passkey 登入一次（無痕視窗用不了的話，換一般視窗）。
4. 打開 `https://app.botdle.com/?signin=password`，用[審查帳號](reviewer-account.md)登入一次。

有一項不行，就先照下一節關掉，再找原因。全部都不行，多半是 Secret 貼錯。

## 有問題時關掉

1. 回到 Supabase 的 **Authentication** → **Attack Protection**。
2. 關掉 **Enable Captcha protection**。
3. 按 **Save changes**。
4. 再登入一次確認。

網頁不用重新發佈。

## 打開後，舊網頁會看到什麼

還開著舊網頁的人登入會失敗。舊網頁改不了，**重新整理就好**。已經登入的人照常使用，只有表格最後兩項會失敗。

| 他做什麼 | 看到什麼 |
|---|---|
| 寄登入信 | 「沒寄出去：發生錯誤，請再試一次」 |
| 用 passkey 登入 | 「發生錯誤，請再試一次」 |
| 用密碼登入 | 「Email 或密碼不對。」 |
| 新增 passkey 前寄信確認 | 「沒寄出去：發生錯誤，請再試一次」 |
| 用 passkey 打開 🔒 頻道 | 「發生錯誤，請再試一次」 |

## 要跑審查帳號的腳本時

`scripts/reviewer-workspace.py` 用密碼登入，但不會做真人檢查。先關掉開關，跑完再打開。

## Secret 外流時

1. 在 Cloudflare 的 `botdle-login` → **Settings** 按 **Rotate Secret Key**（換一把）。
2. 把新的貼到 Supabase 的 **Captcha secret**，按 **Save changes**。兩小時內新舊都能用，之後舊的失效。

## 怎麼運作（給維護的人）

1. 登入頁（`web/human.js`）用 iframe 嵌入 `https://botdle.com/human-check/`。Turnstile 只在那一頁執行，主程式的 `script-src` 維持 `'self'`。
2. 檢查頁拿到 token，用 `postMessage` 交給登入頁。兩邊都核對來源網址和視窗。
3. 登入頁把 token 交給 Supabase Auth，Supabase 再向 Cloudflare 核對。token 只能用一次，5 分鐘過期。
4. 要帶 token：寄登入信、重寄、密碼登入、註冊、passkey 登入的第一步。已登入的人有兩種情形也算登入，所以也要帶：新增 passkey 前寄信確認本人，以及在 🔒 視窗用 passkey。不用帶：輸入驗證碼、更新登入、AI 助理的授權頁。
5. 要不要檢查由 Supabase 決定。手上有 token 就帶著送，沒有就直接送，不等檢查。Supabase 說需要時，網頁才等檢查，再自動送一次；檢查要人點一下或沒過，才會顯示。
6. 登入頁一打開就在背景檢查，開關關著也一樣，但不會擋人。已登入的人，只有在做第 4 點那兩件事、而且 Supabase 說需要時才載入，做完就移除。
