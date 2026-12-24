# 手機和電腦的推播：要不要用 FCM

這份只有分析，沒有改任何功能。查詢日期：2026-12-24。程式行號以 `main` 的 7368985 為準。

假設的用途：網頁關著時，bot 回覆了你，或有人 @ 你，手機或電腦會跳通知。

## 結論

1. **不要用 FCM，直接用標準 Web Push（VAPID）。** 兩者都不用付費，在瀏覽器裡走的也是同一條路。FCM 會多一個 Firebase 專案和一套 SDK，而且 Google 會看到通知的明文。Web Push 的內容一定加密。
2. **以後做 Android app 再加 FCM。** 資料表留一個 `kind` 欄位就好，現在不用先準備。
3. **第一版只推「bot 直接回覆了你的訊息」。** 「有人 @ 你」目前做不到：資料庫只認得 @bot，沒有 @人的資料。
4. **通知只寫誰、在哪個頻道，不放訊息內容。** 🔒 端對端頻道只寫「Botdle 有新訊息」。
5. **先決定要不要換網域，再開放推播。** 換網域後，每個人都要重新開啟通知，舊的訂閱搬不過去。

先知道的限制：

- **iPhone 一定要先把 Botdle 加到主畫面。** 在 Safari 分頁裡收不到。
- **電腦上完全關掉 Chrome、Edge 或 Firefox，多半收不到。** 關掉分頁、瀏覽器還在執行就可以。Mac 的 Safari 關著也收得到。
- **iPhone 點通知不一定會跳到對的頻道。** WebKit 有一個還沒關閉的[錯誤回報](https://bugs.webkit.org/show_bug.cgi?id=268797)，2026 年 12 月還有人在 iOS 27.2.1 重現，改用新的 Declarative Web Push 也避不開。要用實機確認。

### 要 Weiting 決定的事

| # | 問題 | 建議 |
|---|---|---|
| 1 | 要不要先換到專用網域？ | **要，在開放推播之前換。** 資料庫的部分可以先做 |
| 2 | 第一版推哪些？ | **只推 bot 直接回覆你的。** @ 人另外做一個 PR |
| 3 | 通知要不要顯示訊息內容？ | **不要。** 鎖定畫面旁人看得到 |
| 4 | 登出一台裝置，其他裝置要不要一起登出？ | **不要，改成只登出這一台。** 現在按登出會讓所有裝置的登入失效，推播也會跟著全停（見第 5 題） |

## 1. FCM 和標準 Web Push 比

FCM 的網頁版是包在 Web Push 外面的一層：[架構說明](https://firebase.google.com/docs/cloud-messaging/fcm-architecture)寫網頁走 Web push protocol。不管選哪個，最後都由瀏覽器廠商的伺服器送達：Chrome 走 Google，Firefox 走 Mozilla，Safari 走 Apple，Windows 的 Edge 走 Microsoft。

| | 標準 Web Push（建議） | FCM |
|---|---|---|
| 費用 | 不用付費，見下面 | [免費，不用綁信用卡](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans) |
| 要開的帳號 | 不用 | 一個 Firebase 專案 |
| 祕密 | 一把 VAPID 私鑰 | 一份 service account 私鑰，再[換短期 token](https://firebase.google.com/docs/cloud-messaging/send/v1-api) |
| 誰看得到內容 | 只有收的瀏覽器解得開（[RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)） | Google 收到明文。[官方說](https://firebase.google.com/docs/cloud-messaging/encryption)沒有內建端對端加密，並建議聊天訊息自己加密 |
| 綁定 Google 的程度 | 只有 Chrome 使用者會經過 Google，內容已加密 | 所有瀏覽器的通知都先經過 Google |
| 網頁要多載入的東西 | 沒有，瀏覽器內建 | Firebase JS SDK |
| 換掉的代價 | 沒有廠商可換 | 要換送出的程式，用戶端也要改 |
| 穩定程度 | IETF／W3C 標準 | 正在改版：[`getToken()` 等 token API 已棄用](https://firebase.google.com/docs/cloud-messaging/migrate/tokens-to-fids)，改用 Firebase Installation ID |
| Supabase 官方範例 | 沒找到 | [有](https://supabase.com/docs/guides/functions/examples/push-notifications) |

FCM 的好處是有 Supabase 現成範例，還有一個 API 同時送 Android、iOS 和網頁。Botdle 現在只有網頁，用不到第二項。

### 費用依據（2026-12-24 查）

- **FCM**：[Firebase 定價方案](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans)把 Cloud Messaging 列在免費產品，Spark 方案不需要付款資料。
- **Chrome**：[web.dev FAQ](https://web.dev/articles/push-notifications-faq) 說用 VAPID 不需要任何 Google 或 Firebase 專案。沒有直接寫「免費」。
- **Safari**：[Apple 文件](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)說不用加入 Apple Developer Program。沒有直接寫「免費」。
- **Firefox、Edge**：查不到官方的費用聲明，也沒看到要付費或開帳號的要求。
- **Supabase**：每批推播用掉一次 edge function 呼叫，重試另計。[免費方案每月 50 萬次，Pro 200 萬次](https://supabase.com/docs/guides/functions/pricing)，現有的 bot 也共用這個額度。

### 以後做 app

- **Android 原生 app**：[Android 文件](https://developer.android.com/training/monitoring-device-state/doze-standby)強烈建議用 FCM。到時候再開 Firebase 專案。
- **iOS 原生 app**：可以直接走 Apple 的 APNs，不需要 FCM。上架要 Apple Developer Program，[每年 99 美元](https://developer.apple.com/programs/whats-included/)。
- **把網頁包成 app**：在 app 內嵌的網頁（iOS WKWebView、Android WebView）裡，[MDN 相容表](https://github.com/mdn/browser-compat-data/blob/main/api/PushManager.json)標示不支援 Web Push，要改用原生推播。

第 5 題的觸發、佇列、權限檢查和清理都能沿用，只要多一種送法。

## 2. 各平台能不能用

| 平台 | 能不能用 | 瀏覽器關著時 |
|---|---|---|
| Android Chrome | 可以 | [可以，系統會叫醒瀏覽器](https://web.dev/articles/push-notifications-faq) |
| 電腦 Chrome | 可以 | 完全結束就收不到。Windows／Linux 可以開背景執行，[預設關閉](https://raw.githubusercontent.com/chromium/chromium/main/components/policy/resources/templates/policy_definitions/Miscellaneous/BackgroundModeEnabled.yaml) |
| 電腦 Edge | 可以 | Windows 可以開背景執行，[預設關閉](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-policies/BackgroundModeEnabled) |
| 電腦 Firefox | 可以 | 多半收不到。Windows 版[正在對部分使用者實驗](https://bugzilla.mozilla.org/show_bug.cgi?id=2069171) |
| Mac Safari | macOS 13 以上，不用安裝 | [可以](https://support.apple.com/guide/safari/customize-website-notifications-sfri40734/mac) |
| iPhone／iPad | [iOS 16.4 以上，要先加到主畫面](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) | 可以 |

無痕視窗：Chrome 不顯示通知，其他瀏覽器還沒實測。

### iPhone 要注意的事

- **還是要加到主畫面。** 查過到 iOS 27.3 的 Safari 發行說明和 2026 年的 WebKit 公告，沒有放寬的消息。
- **manifest 已經可以用。** `web/icons/site.webmanifest` 有 `display: standalone`、`scope` 和 `id`，不用改。
- **要重新登入一次。** 主畫面 app 的儲存空間[和 Safari 分開](https://developer.apple.com/videos/play/wwdc2023/10120/)。Botdle 已有在 app 裡貼登入連結的做法（`web/phone.js`），可以沿用。
- **每則推播都要顯示通知。** 不顯示的話，[Safari 會收回權限](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)。所以「頁面開著就不推」要在伺服器判斷，不能送到手機才丟掉。
- **同一頻道的通知可能不會合併。** `tag` 在 iOS 上[仍有未修的錯誤](https://bugs.webkit.org/show_bug.cgi?id=258922)，所以伺服器也要限制次數。
- **不能自訂通知聲音**，只能選有聲或無聲。

### GitHub Pages 的子路徑

**可以用。** `sw.js` 放在 `web/` 根目錄，用 `navigator.serviceWorker.register("sw.js")` 註冊，範圍就是 `/Botdle/`，不用另外設定。

本機實驗（2026-12-24）：模擬 GitHub Pages 的子路徑，回應沒有 `Service-Worker-Allowed`。瀏覽器是 Playwright 的 Chromium 153、Firefox 162、WebKit 26.6，三個結果相同：

| 測試 | 結果 |
|---|---|
| 在 `/Botdle/` 註冊 `sw.js` | 成功，範圍是 `/Botdle/` |
| 要求範圍 `/` | 被拒絕（SecurityError） |
| `/Botdle/about/` | 受這個 service worker 控制 |
| `/`、`/Other/` | 不受控制，但看得到這筆註冊 |
| 整站改成 301 轉走後更新 `sw.js` | 失敗，舊的註冊還留著 |

這個實驗沒有真的訂閱或送出推播，也不是在 GitHub Pages 正式網址上做的。

另外兩件事：

- **通知權限是整個 `weiting-tw.github.io` 共用。** 有人在你的另一個 Pages 專案按了封鎖，Botdle 也會被封鎖。
- **要用 `registration.pushManager` 訂閱，不要用 `window.pushManager`。** Safari 的後者[綁在網域根目錄](https://webkit.org/blog/16535/meet-declarative-web-push/)，會和同網域的其他專案混在一起。

### 以後換網域

**舊訂閱搬不過去。** 權限和訂閱都綁網址來源（origin），每個人都要在新網域重新登入、重新按允許。iPhone 還要重新加到主畫面。

GitHub Pages 設了自訂網域後，舊網址會 301 轉走。官方文件沒寫，這是拿一個公開專案實測的。`sw.js` 也會一起轉走，而[規格](https://w3c.github.io/ServiceWorker/)不允許它被轉址，所以舊的 service worker 從此無法更新，但可能還收得到推播。

所以建議先換網域。如果已經有人訂閱才換：

1. 換之前，先讓舊站的 `sw.js` 用通知裡帶的完整網址開頁面，等大家更新到這一版。
2. 每筆訂閱記下是在哪個網址訂的。
3. 換之後，對舊訂閱發一次「Botdle 搬家了，請到新網址重新開啟通知」。
4. 同一個人在新網址訂閱後，刪掉他的舊訂閱。過一段時間再把剩下的清掉。

另外提醒：[GitHub Pages 的使用限制](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)寫明不能拿來當線上生意或 SaaS 的免費主機。Botdle 已有付費方案的設計，選網域時可以一起考慮主機。

## 3. 內容怎麼放

**建議：通知只寫「@codex 在 #general 回覆了你」，不放訊息內容。**

| | 誰看得到 |
|---|---|
| 通知的文字 | 收的裝置，和 Botdle 自己的伺服器。Google、Apple、Mozilla、Microsoft 看不到 |
| 送出時間、頻率、大小、送到哪個訂閱、Botdle 的 VAPID 公鑰和聯絡方式 | 推播廠商看得到（[RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)、[W3C Push API](https://www.w3.org/TR/push-api/)） |
| TTL、Urgency、Topic 這些標頭 | 推播廠商看得到，所以 Topic 不能放頻道名 |

加密保護的是傳送途中，不保護這幾個地方：

- **鎖定畫面和通知紀錄。** 解密後就是一般文字，旁人看得到，也可能同步到手錶等裝置。
- **Botdle 的伺服器。** 通知是它寫的。

資料庫裡的訊息文字現在可以加密存放（`private.message_text()` 解密）。推播的佇列只放訊息編號，不放文字，才不會多一份明文。因為通知不寫內容，送出時也不用解密。

### 🔒 端對端頻道

**建議連頻道名和發話者都不寫，只寫「Botdle 有新訊息」。** 點開後才進到那個頻道。

- PR #108 的設計已經寫了：端對端頻道的通知只能寫「有新訊息」，或由裝置解密後顯示（[`docs/e2e-encryption.md`](https://github.com/weiting-tw/Botdle/blob/e2e-design/docs/e2e-encryption.md)）。
- 這不是要防伺服器。照那份設計，伺服器本來就看得到頻道名和誰發言。要防的是鎖定畫面和通知紀錄。
- 頻道編號放在加密的內容裡，給點擊時使用，不顯示出來。
- 不建議在 service worker 裡解密內容。鑰匙要多給一個地方用，解不開時 Safari 又規定一定要顯示通知。

## 4. 什麼時候推

### 推哪些

| 事件 | 第一版 | 說明 |
|---|---|---|
| bot 直接回覆你的訊息 | **推** | 看 `reply_to_id`：被回覆的那則是你發的，而且這則不是你自己發的 |
| 人回覆你的訊息 | **推** | 同一個判斷，順便就有 |
| 有人 @ 你 | 下一版 | 要先做 @人，見第 5 題 |
| 你 → A → B，B 回覆 A | 不推 | bot 接力時會洗版。要做的話，`private.hub_origin()` 可以找出最早是誰問的 |
| bot 主動發言、加入離開通知 | 不推 | 沒有指向你的回覆 |

### 不重複

- **看過了才不推。** 頁面在最前面、最近兩分鐘有操作時，每分鐘記一次「正在看哪個頻道」，收到新訊息時也記一次。每台裝置各記一筆，頁面切走或關掉時清掉自己那筆。送出前這樣判斷：

  | 這個人在同一頻道的紀錄 | 怎麼做 |
  |---|---|
  | 訊息到了之後還有紀錄 | 已經看到，所有裝置都不推 |
  | 只有訊息之前 90 秒內的紀錄 | 先不推，一分鐘後再查一次 |
  | 沒有，或正在看別的頻道 | 立刻推 |

  - 不能「在線就丟掉」。最常見的用法是問完 bot 就關網頁，那則回覆正是要推的。
  - 正在看別的頻道也要推，因為網頁只即時更新目前開著的頻道，不會提示其他頻道有回覆。
  - 代價：頁面關掉時若來不及清掉紀錄，那一則會晚一到兩分鐘。
- **多個分頁**：同一個瀏覽器只有一筆訂閱，只會跳一次。
- **多台裝置**：都沒在看時，每台各跳一次。看過一台後，其他台的通知不會自動消失。
- **連續回覆**：同一個發話者在同一頻道，60 秒內已經成功送出過一則，就不再送。以送成功的那則計算，前一則失敗時下一則照送。不同 bot 的回覆分開算。
- **取代舊通知**：同一頻道用同一個 `tag`，名稱加上 `botdle:` 開頭，避免蓋掉同網域其他專案的通知。

### 靜音和關掉

- **整個關掉**：在「我的設定」裡，每台裝置各自一個開關。關掉就刪除這台的訂閱。
- **頻道靜音**：頻道設定裡一個開關，跟著人走，所有裝置都有效。
- 勿擾時段不做，手機和電腦的專注模式已經有了。

### 和小喇叭的關係

小喇叭（`web/sound.js`）只管頁面開著時的提示音，每台裝置各自記住。推播是另一個開關，兩者分開：

- **關小喇叭**：頁面不出聲，通知照跳。通知有沒有聲音由系統設定決定。
- **關推播**：小喇叭照舊。
- **避免響兩次**：現在 Botdle 在背景分頁時也可能出聲（`web/app.js:1599`）。這台裝置開了推播後，分頁在背景時就不出提示音，交給通知。要等上面「看過了才不推」做好才能改，否則剛切走的那段時間兩邊都不會響。
  - 代價：不推播的一般訊息，在背景分頁也不再出聲。如果 Weiting 想保留，就只對會推播的回覆不出聲。

## 5. 要改哪些地方

連線程式（`connector/`）不用改。

### 流程

```mermaid
flowchart LR
  m["messages 新增一則"] -->|"trigger：是回覆某個人嗎"| q["佇列<br/>只存訊息和人的編號"]
  q -->|"pg_net"| f["edge function<br/>/internal/push/send"]
  f -->|"取出、再查一次權限"| q
  f -->|"加密、簽章"| p["Google／Apple／<br/>Mozilla／Microsoft"]
  p --> w["裝置上的 sw.js"]
```

這和現有的 MCP webhook 是同一套做法（`supabase/migrations/20261222063419_mcp_events_webhook.sql:245-434`）：排進佇列、用 pg_net 叫醒 function、取出時再查一次權限、每分鐘重試。照抄結構，不要共用表。

### 資料庫

全部放在 `private`，網頁不能直接讀，只能經過 hub API。推播網址等於[一把可以用來發送的鑰匙](https://www.rfc-editor.org/rfc/rfc8030)，不該讓前端讀回來。

唯一的例外是記錄「正在看」：做成登入者可以直接呼叫的資料庫函式，不經過 edge function。每分鐘一次、每天 8 小時，一台裝置一個月約 14,400 次，走 edge function 的話約 35 台就會用完免費額度。

以下是欄位草稿，還沒執行過：

```sql
-- 一台裝置（一個瀏覽器）一筆
private.push_subscriptions (
  id uuid primary key,
  user_id uuid not null references auth.users on delete cascade,
  session_id uuid not null,        -- 哪一次登入，登出後用來判斷失效
  kind text not null,              -- 現在只有 'webpush'，以後可加 'fcm'、'apns'
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  vapid_key text not null,         -- 用哪把公鑰訂的，換金鑰時要用
  origin text not null,            -- 在哪個網址訂的，換網域時要用
  lang text not null,              -- 通知用哪種語言
  created_at timestamptz, last_ok_at timestamptz
)
-- 某人把某頻道靜音
private.push_mutes (user_id, channel_id, primary key (user_id, channel_id))
-- 某次登入正在看哪個頻道
private.push_presence (session_id primary key, user_id, channel_id, seen_at)
-- 等著送的，一台裝置一筆。訂閱刪掉時一起刪
private.push_deliveries (id, subscription_id, user_id, message_id, state, attempt,
                         next_attempt_at, last_error, sent_at, created_at,
                         unique (subscription_id, message_id))
```

- **權限**：收回 `anon` 和 `authenticated` 的權限，開啟 RLS 但不給 policy，只 grant 給 `service_role`。現有的 `private` 表都有收回權限，但只有一部分開了 RLS，新表兩樣都做。
- **觸發**：在 `public.messages` 新增一個獨立的 AFTER INSERT trigger。出錯只發 warning，不能擋住訊息。
  - 不要改 `hub_send_message` 或 `messages_dispatch`。它們被後來的 migration 就地改過，照舊檔重寫會弄丟修改。
- **取出時再查一次**：這個人還讀得到頻道嗎、有沒有靜音、看過了沒、那次登入還在不在、收件人和訂閱的主人是不是同一個。
  - `private.can_read_channel` 只認得目前登入的人，背景執行時不能用，要另寫一個可以指定人的版本。

### 誰負責送

在現有的 `api` function 加一條 `/internal/push/send`，用 Vault 裡的金鑰驗證，和 MCP webhook 相同。

**函式庫**建議用 [`npm:web-push`](https://github.com/web-push-libs/web-push) 並鎖定版本，2026 年 11 月才出 4.0.0，還在維護。只用它加密內容，再自己用 `fetch` 送。

- VAPID 簽章要自己快取。這個函式庫每送一則就重簽一次，但 Apple 要求[一小時內不要重簽](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)。每個推播主機簽一份、用 12 小時（標準上限是 24 小時），存在資料庫讓每次執行共用。
- 它是寫給 Node 的，在 Deno 曾有「送出成功、裝置解不開」的[錯誤，已修](https://github.com/denoland/deno/issues/23693)。在 Supabase 上還沒實測。驗收要看手機真的跳出通知，不能只看回應碼。
- 備案是 [`jsr:@negrel/webpush`](https://jsr.io/@negrel/webpush)，專為 Deno 等環境寫，但約兩年沒出新版，作者也註明沒有經過密碼學專家審查。

**只送到已知的推播網域**：Google、Mozilla、Microsoft、Apple 的推播主機。網址是使用者的瀏覽器交上來的，不限制的話，可以被拿來叫伺服器連任意網址。只收 https，也不跟著轉址，和現有的 `supabase/functions/mcp/webhook.ts` 一樣。確切的主機清單要在實作時用各瀏覽器的真實訂閱核對。

**內容格式**用 Safari 的 [Declarative Web Push](https://webkit.org/blog/16535/meet-declarative-web-push/) JSON。新版 Safari 會自己顯示，其他瀏覽器由 `sw.js` 讀同一份 JSON 顯示。

| 回應 | 怎麼做 |
|---|---|
| 201 等 2xx | 完成。只代表廠商收下，不代表裝置收到 |
| 404、410 | 刪除這筆訂閱 |
| 429、5xx、逾時 | 依 `Retry-After` 或 1、2、3、4 分鐘後重試，最多送 5 次。訊息超過 30 分鐘就放棄 |
| 400、401、403、413 | 不重試、記錄下來。多半是金鑰或程式有錯，不要因此刪訂閱 |

- `TTL` 建議 24 小時：手機離線一天內上線還收得到。
- `Urgency` 先用 `normal`，[RFC 8030](https://www.rfc-editor.org/rfc/rfc8030) 把聊天訊息列在這級。實機測到 Android 省電時太慢，再改 `high`。

### 網頁

- **`web/sw.js`**：只處理 `push` 和 `notificationclick`，不做離線快取，避免網頁更新卡在舊版。檔名不要加 `?v=`。
- **頻道網址**：現在沒有，每次打開都進 `general`。要先加上，例如 `#c=<頻道編號>`，通知才能開到對的頻道。
- **`web/config.js`**：放 VAPID 公鑰。公鑰本來就是公開的。
- **每次開啟都對一次帳**：把目前的訂閱回報給伺服器。瀏覽器換訂閱時[不一定會通知網頁](https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/ServiceWorkerGlobalScope.json)。
- **發佈**：README 的 gh-pages 複製清單要加上 `sw.js`。

### 什麼時候問、怎麼問

**不要一打開就問。** 瀏覽器要求由使用者按下去才能問，而且[被拒絕後網頁不能再問](https://web.dev/articles/push-notifications-permissions-ux)。

- **固定入口**：側欄底部「我的設定」裡的「通知」。
- **提示一次**：第一次收到 bot 回覆後，在訊息列上方出現一行，按「不用」就不再出現。
- **按了「開啟」才跳瀏覽器的視窗。**

| 情況 | 文案草稿 |
|---|---|
| 提示 | **bot 回覆時通知你？** 關掉網頁也收得到。通知不會顯示訊息內容。〔開啟通知〕〔不用〕 |
| iPhone 還沒加到主畫面 | 先把 Botdle 加到主畫面，才能收到通知。〔看怎麼加〕 |
| 已被封鎖 | 瀏覽器封鎖了通知。請到瀏覽器的網站設定改成允許。 |
| 瀏覽器不支援 | 這個瀏覽器不支援通知。 |

英文文案要一起加進 `web/locales/`。

### 登出時怎麼清掉

**現在的登出會影響所有裝置。** `web/app.js:3606` 呼叫 `sb.auth.signOut()`，沒有指定範圍。[Supabase 的預設](https://supabase.com/docs/guides/auth/signout)是 `global`，會終止這個人在所有裝置的登入。建議做推播時改成 `{ scope: "local" }`，只登出這一台。這會改變現有行為，所以列在決定 4。

清理分三層：

1. **按登出**：先請伺服器刪掉這筆訂閱，再呼叫 `unsubscribe()`，最後才 `signOut()`。順序不能反，登出後就沒有權限刪了。前兩步失敗也要繼續登出。
2. **沒按登出，登入自己失效**：頁面發現沒有登入時，在本機呼叫 `unsubscribe()`，這不需要登入。
3. **頁面沒再打開**：每筆訂閱記著 `session_id`（[登入 token 裡就有](https://supabase.com/docs/guides/auth/sessions)）。送出前查 `auth.sessions`，那次登入不在了就刪掉，不送。這只抓得到登出；以後若在 Supabase 設了登入時限，過期的紀錄可能還在，要另外比對時間。資料庫函式讀不讀得到這張表，還沒實測。

同一台裝置換人登入時，要刪掉舊訂閱再新增一筆，不能直接改主人。這樣前一個人還沒送出的通知會一起刪掉，不會送到新的人手上。

### 分幾個 PR

| 順序 | 內容 | 上線後看得到什麼 |
|---|---|---|
| 0 | 換網域。PR #108 計畫的第一步也包含這件事，做一次就好 | 新網址 |
| 1 | 網頁：頻道網址、登出只登出這一台 | 可以把頻道連結存起來 |
| 2 | 資料庫和 `api`：表、trigger、送出、重試、清理，附測試 | 沒有變化。沒設金鑰就不送 |
| 3 | 網頁：`sw.js`、設定開關、提示、記錄正在看、登出清理。先只開給 Weiting 實機試 | 可以開啟通知 |
| 4 | 頻道靜音、和小喇叭的配合，再開放給所有人 | 全部的人可用 |
| 5 | @人：輸入框可選人，資料庫記錄被 @ 的人，並推播 | 可以 @ 人 |

- 1 和 2 可以同時做，也不用等 0。3 要等 0、1、2。
- 5 是獨立功能。人沒有像 bot 那樣固定的 `@名稱`，顯示名稱又可以改，所以要存人的編號，不能只從文字找。網頁目前也沒有加入成員的入口，多數工作區只有一個人，可以晚點做。
- 🔒 端對端頻道做好時，要在同一批 PR 加上「只寫有新訊息」的規則和測試。

## 6. 要 Weiting 親手做的事

照上面的建議，**不用開 Firebase 專案，也不用 Apple 開發者帳號**。

現在：

1. 回覆最上面的四個決定。
2. 要換網域的話，買網域並設定 DNS。

PR 2 上線前：

3. **產生一組 VAPID 金鑰。** 在自己的電腦跑 `npx web-push generate-vapid-keys`。不要貼到聊天、issue 或 repo。
4. **把金鑰放進 Supabase。** Dashboard → Edge Functions → Secrets，放公鑰、私鑰，和一個聯絡方式（`mailto:` 或網址，推播廠商看得到，建議不要用私人信箱）。實際名稱由 PR 2 訂。
5. **私鑰另外備份一份**，例如密碼管理器。弄丟或換掉，所有人都要重新開啟通知。
6. 同意套用 migration 和部署 `api`。

PR 3 上線後：

7. 用自己的 iPhone、Android 手機和電腦各試一次，照下面的清單。

以後做 Android app 才需要開 Firebase 專案。

## 還沒實測

這次只實測了子路徑的 service worker 範圍，和 GitHub Pages 換網域後的 301。以下都只有文件依據，或查不到：

- 任何一次真的訂閱、送出和顯示。
- `npm:web-push` 在 Supabase Edge Functions 上能不能正確加密。
- iPhone：點通知會不會開到對的頻道。app 關著、在前景、在背景幾分鐘、放過夜，各試一次。
- iPhone：從主畫面刪除 app 後，多久才收到 410。
- Android：省電模式下會晚多久。
- Edge 在 Windows 上完全關閉時，收不收得到。
- 資料庫函式讀取 `auth.sessions` 的權限。
- 換網域後，iPhone 主畫面上的舊圖示會怎樣。

## 來源

協定以 IETF 和 W3C 為準：[RFC 8030](https://www.rfc-editor.org/rfc/rfc8030)（傳送）、[RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)（加密）、[RFC 8292](https://www.rfc-editor.org/rfc/rfc8292)（VAPID）、[Push API](https://www.w3.org/TR/push-api/)、[Service Workers](https://w3c.github.io/ServiceWorker/)。各平台以廠商自己的文件為準，連結在各段。

比較弱的依據：

- WebKit 和 Mozilla 的錯誤回報是使用者與工程師的描述，不是正式文件。
- web.dev 的推播文章有些寫於 2017 年以前，協定部分已和 RFC 核對。
- 沒有引用廠商比較文或第三方部落格。
