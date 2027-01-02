# 手機和電腦的推播

分析寫於 2026-12-24，2026-12-26 對照 `main` 的 38eb3ad 更新。外部文件和費用是 2026-12-24 查的。

**現況：** 程式都已合併，見[分幾個 PR](#分幾個-pr)。2026-12-26 已在正式環境開啟，每個人都能用。自己架設的，執行[開啟指令](#6-要-weiting-親手做的事)之前不會送出任何通知。

用途：有訊息回覆你或提到你，或有核准請求等你決定時，手機或電腦會跳通知。網頁關著也會；你正在看那個頻道時不會。

## 結論

1. **不要用 FCM，直接用標準 Web Push（VAPID）。** 兩者都不用付費，在瀏覽器裡走的也是同一條路。FCM 會多一個 Firebase 專案和一套 SDK，而且 Google 會看到通知的明文。Web Push 的內容一定加密。
2. **以後做 Android app 再加 FCM。** 資料表留一個 `kind` 欄位就好，現在不用先準備。
3. **推三種：直接回覆你的訊息、提到你的訊息，和等你決定的核准請求。** 核准請求只推給能決定的人。提到人要用固定的寫法，見[提到你的訊息](#提到你的訊息)。
4. **通知只寫誰、在哪個頻道，不放訊息內容。** 核准請求只寫「有一則核准請求等你決定」和頻道。🔒 端對端頻道只寫「Botdle 有新訊息」。
5. **只在 https://app.botdle.com/ 開放。** 訂閱跟著網址走，搬不過去。舊的 GitHub Pages 網址不顯示通知的入口，也從來沒有 `sw.js`，所以搬家不用請大家重開。

先知道的限制：

- **iPhone 一定要先把 Botdle 加到主畫面。** 在 Safari 分頁裡收不到。
- **電腦上完全關掉 Chrome、Edge 或 Firefox，多半收不到。** 關掉分頁、瀏覽器還在執行就可以。Mac 的 Safari 關著也收得到。
- **iPhone 點通知不一定會跳到對的頻道。** WebKit 有一個還沒關閉的[錯誤回報](https://bugs.webkit.org/show_bug.cgi?id=268797)，2026 年 12 月還有人在 iOS 27.2.1 重現，改用新的 Declarative Web Push 也避不開。要用實機確認。

### 要 Weiting 決定的事

2026-12-26 都已決定。第 6 題同一天改過一次。

| # | 問題 | 決定 |
|---|---|---|
| 1 | 用哪個網址？ | 只在 `app.botdle.com`。舊網址不顯示入口 |
| 2 | 第一版推哪些？ | 直接回覆你的訊息，和等你決定的核准請求。核准請求有指名就推給指名的人，沒有就推給工作區擁有者和管理員。提到你的訊息後來另外做，見[提到你的訊息](#提到你的訊息) |
| 3 | 通知要不要顯示訊息內容？ | 不要。鎖定畫面旁人看得到。另外給每個人一個選項：連誰和哪個頻道都不寫，只寫「有新訊息」。🔒 頻道一律只寫「有新訊息」 |
| 4 | 登出一台裝置，其他裝置要不要一起登出？ | 只登出這一台，已經上線。推播也只停這一台 |
| 5 | 從別台登出掉了的手機？ | 由「登入中的裝置」處理，不在這三個 PR。推播這邊記著每筆訂閱屬於哪一次登入，那次登入結束時，訂閱會跟著刪掉 |
| 6 | 先開給誰？ | 2026-12-26 改為直接開放給所有人，不用名單（原本要先只開給名單上的帳號）。每台裝置還是要自己按一次「允許」，瀏覽器不讓別人代按 |
| 7 | 金鑰放哪裡？ | 在伺服器上產生，直接存進 Supabase Vault，見[第 6 節](#6-要-weiting-親手做的事) |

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
- **manifest 已經可以用。** `web/icons/site.webmanifest` 有 `display: standalone`、`scope` 和 `id`。
- **要重新登入一次。** 主畫面 app 的儲存空間[和 Safari 分開](https://developer.apple.com/videos/play/wwdc2023/10120/)。在 app 裡輸入信裡的 6 位數驗證碼就好。
- **每則推播都要顯示通知。** 不顯示的話，[Safari 會收回權限](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)。所以「頁面開著就不推」要在伺服器判斷，不能送到手機才丟掉。
- **同一頻道的通知可能不會合併。** `tag` 在 iOS 上[仍有未修的錯誤](https://bugs.webkit.org/show_bug.cgi?id=258922)，所以伺服器也要限制次數。
- **不能自訂通知聲音**，只能選有聲或無聲。

### GitHub Pages 的子路徑

現在只在 `app.botdle.com` 的根目錄開放，這一段留作紀錄。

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

### 以後再換網址

**舊訂閱搬不過去。** 權限和訂閱都綁網址來源（origin），每個人都要在新網域重新登入、重新按允許。iPhone 還要重新加到主畫面。

GitHub Pages 設了自訂網域後，舊網址會 301 轉走。官方文件沒寫，這是拿一個公開專案實測的。`sw.js` 也會一起轉走，而[規格](https://w3c.github.io/ServiceWorker/)不允許它被轉址，所以舊的 service worker 從此無法更新，但可能還收得到推播。

所以只在新網址開放。以後如果又要換，而且已經有人訂閱：

1. 換之前，先讓舊站的 `sw.js` 用通知裡帶的完整網址開頁面，等大家更新到這一版。
2. 每筆訂閱記下是在哪個網址訂的。
3. 換之後，對舊訂閱發一次「Botdle 搬家了，請到新網址重新開啟通知」。
4. 同一個人在新網址訂閱後，刪掉他的舊訂閱。過一段時間再把剩下的清掉。

## 3. 內容怎麼放

**通知只寫「@codex 在 #general 回覆了你」、「@codex 在 #general 提到你」，或「#general 有一則核准請求等你決定」，不放訊息內容，也不放請求內容。**

| | 誰看得到 |
|---|---|
| 通知的文字 | 收的裝置，和 Botdle 自己的伺服器。Google、Apple、Mozilla、Microsoft 看不到 |
| 送出時間、頻率、大小、送到哪個訂閱、Botdle 的 VAPID 公鑰和聯絡方式 | 推播廠商看得到（[RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)、[W3C Push API](https://www.w3.org/TR/push-api/)） |
| TTL、Urgency、Topic 這些標頭 | 推播廠商看得到，所以 Topic 不能放頻道名 |

**長度也會透露一點資訊。** `web-push` 4.0.0 不會補齊長度。實測內容 3、96、500 bytes，加密後是 106、199、603，固定多 103。所以 bot 名稱和頻道名的長短，推播廠商猜得到。做法是加密前把每則內容補到同一個長度，例如 JSON 後面補空白到 1,024 bytes。🔒 通知只有一句固定的話，影響比較小，但頻道編號、網址這些欄位也要一起算進去補齊。

加密保護的是傳送途中，不保護這幾個地方：

- **鎖定畫面和通知紀錄。** 解密後就是一般文字，旁人看得到，也可能同步到手錶等裝置。
- **Botdle 的伺服器。** 通知是它寫的。

資料庫裡的訊息文字現在可以加密存放（`private.message_text()` 解密）。推播的佇列只放訊息編號，不放文字，才不會多一份明文。因為通知不寫內容，送出時也不用解密。

**「通知只寫有新訊息」選項**：一般私人頻道的名稱也可能敏感，例如客戶或專案的名字。在「設定 › 通知」加這個選項，預設關閉，跟著人走，所有裝置都有效。

### 🔒 端對端頻道

**建議連頻道名和發話者都不寫，只寫「Botdle 有新訊息」。** 核准請求也一樣。點開後才進到那個頻道。

- 🔒 頻道的設計已經寫了：通知只能寫「有新訊息」，或由裝置解密後顯示（[e2e-encryption.md](e2e-encryption.md)）。
- 這不是要防伺服器。照那份設計，伺服器本來就看得到頻道名和誰發言。要防的是鎖定畫面和通知紀錄。
- 伺服器只送「這是 🔒 通知」和頻道編號，文字由裝置上的 `sw.js` 產生。所以 🔒 通知用一般格式，不用 Declarative Web Push（見第 5 題）。
- 頻道編號在加密的內容裡，給點擊時使用，不顯示出來。
- 不建議在 service worker 裡解密內容。鑰匙要多給一個地方用，解不開時 Safari 又規定一定要顯示通知。

**🔒 頻道現在不能提到人。** 伺服器讀不到內文，也就找不到提到了誰。

- 要做的話，信封要帶被提到的人的編號，伺服器讀得到，和現在被叫的 bot 一樣。[信封格式](e2e-format.md)的 `mentions` 現在只收 bot，要跟著改。
- 伺服器會多知道一件事：哪一則訊息提到了哪個人。它本來就知道誰發的、什麼時候、回覆哪一則、叫了哪些 bot、頻道有哪些成員。訊息內容還是讀不到。
- 在那之前，網頁打 @ 時的名單，在 🔒 頻道只列 bot。

### 防不了什麼

- **伺服器發假通知。** 控制 Botdle 伺服器的人可以發出「請重新輸入救援碼」，並連到假網站。
  - Safari（iOS 18.4、macOS 18.5 起）和 [Firefox 162 起](https://bugzilla.mozilla.org/show_bug.cgi?id=1935325)，遇到 Declarative Web Push 格式會直接顯示，不經過 `sw.js`。用哪種格式由伺服器決定，網頁關不掉。[規格](https://www.w3.org/TR/push-api/)也沒有限制連結要在同一個網域。
  - 就算 Botdle 自己不用這種格式，壞掉的伺服器還是可以用。
  - 能做的：`sw.js` 只開同網域的網址，🔒 的文字由本機產生。這只擋得住經過 `sw.js` 的通知。另外在產生救援碼的畫面寫明「Botdle 不會用通知要你輸入救援碼」。
- **從別台登出時，已經送出的通知。** `TTL` 是 24 小時。交給推播廠商、但裝置還沒收到的通知，之後仍可能跳出來。各家沒有一致的撤回方法，[Apple 只收新的推播，不收刪除](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)。在那台裝置上自己登出就沒有這個問題，因為 `unsubscribe()` 之後瀏覽器會丟掉後來的推播。

## 4. 什麼時候推

### 推哪些

| 事件 | 推不推 | 說明 |
|---|---|---|
| bot 直接回覆你的訊息 | **推** | 看 `reply_to_id`：被回覆的那則是你發的，而且這則不是你自己發的 |
| 人回覆你的訊息 | **推** | 同一個判斷，順便就有 |
| 把你的訊息派給 bot 當任務（指定、改交、退回） | 不推 | 那則派工回覆的是你的訊息，但是給 bot 看的。任務只在畫面上提醒 |
| 等你決定的核准請求 | **推** | 只推給能決定的人，見下面 |
| 討論串裡的新訊息，串首是你發的，或你在串裡發過言 | **推** | 看 `thread_root_id`。不推給發的人；派工和核准請求照各自那一列。核准或拒絕的決定不算發言：不推給整串，按的人也不因此算串裡的人。下面「不推」的接力回覆和 bot 主動發言，在這樣的串裡也會推。和回覆、提到重疊時，每台裝置只跳一次 |
| 訊息提到你 | **推** | 看 `mentioned_people` 裡有沒有你，而且這則不是你自己發的。一則訊息既回覆你又提到你，只算提到。見下面 |
| 私訊裡的每則訊息 | **推** | 推給對話裡其他的人。**種類一律是 `dm`**：在私訊裡回覆、回在討論串或提到人都不另外推，好幾則合成一則也還是 `dm`，不會變成 `reply`、`mention` 或 `mixed`。不送頻道名稱（`channel` 是空的）；`group` 是布林值，兩個人是 `false`，三個人以上是 `true`。私訊預設關著，打開前不會有 |
| 你 → A → B，B 回覆 A | 不推 | bot 接力時會洗版。要做的話，`private.hub_origin()` 可以找出最早是誰問的 |
| bot 主動發言、加入離開通知 | 不推 | 沒有指向你的回覆 |

### 提到你的訊息

- **寫法**：在訊息裡寫 `<@使用者編號>`。bot 也可以寫 `<@owner>`，指它的擁有者。只打「@Ann」是一般文字，不會通知誰。寫在引用或程式碼區塊裡也會通知；只是要示範寫法，就拿掉 `<` 或用全形的 `＠`。
- **為什麼用編號，不用名字**：人沒有像 bot 那樣固定的 `@名稱`。顯示名稱可以改，也可以不填，只看文字會認錯人。
- **存什麼**：資料庫存訊息前，把讀得到頻道的人的編號換成「@名字」（沒有名字就寫角色），並在 `messages.mentioned_people` 記下編號和「@名字」在內文的位置。這一欄只由資料庫寫，用戶端給的值會被蓋掉。之後改名，存下的文字不變，編號也不變。
- **誰會被通知**：讀得到那個頻道的人，一則訊息最多 10 個。讀不到頻道的人不會被提到，內文維持原樣。
- **bot 不能一直叫同一個人**：同一個 bot 一小時內，最多有 6 則訊息可以通知同一個人，所有頻道一起算。之後的照樣貼出，記成 `quiet`，不推播。超過後，如果那一則也是在回覆他，bot 會看到 `notified: false`，但他仍會收到回覆的通知。
- **不算的**：🔒 頻道、核准請求、系統訊息和人的狀態訊息，都不找被提到的人。
- **能寫的人**：人和 bot 都能這樣寫。提到自己不會通知。
- **不會叫醒 bot**：換上的「@名字」就算和某個 bot 同名，也叫不醒它。
- **bot 怎麼知道編號**：`hub_bot_people` 會列出每個頻道裡讀得到的人。發訊息後，bot 會知道叫到了誰、有沒有通知。

### 核准請求

**建議第一版就推。** 這是少數真的在等人的訊息：沒有人決定，bot 就等不到結果。請求可以設期限，過了就不能再決定，bot 也不會收到通知，等於白問。沒設期限的不會過期，但會一直等。

以下照已經上線的核准流程：

| | 核准的規則 | 推播怎麼做 |
|---|---|---|
| 誰能決定 | 工作區擁有者和管理員，加上請求指名的人（`approver_ids`，最多 20 人）。bot 不行 | 有指名，只推給指名的人。沒有指名，推給擁有者和所有管理員 |
| 多久過期 | `expires_at` 由提出的一方選填，最長一年，**沒有預設期限** | 有期限時，`TTL` 取 24 小時和剩餘時間中較短的 |
| 決定幾次 | 只有一次，先到的算數 | 送出前再查一次，已經決定、撤回或過期就不送 |

- **有指名時，擁有者和管理員不會收到通知，但仍然可以在卡片上決定。** 代價：指名的人沒開推播或沒空看，不會自動改通知別人。
- **叫 bot 做事的人是擁有者或管理員時**，hub 會把這個人從指名名單拿掉。拿掉後名單空了，就當成沒有指名，這個人也會收到。一個人的工作區因此收得到。
- **真人自己提出的請求，不推給提出的人。**
- **不能在通知上直接按核准，要點進去看。** 通知沒有寫要核准什麼，不能讓人沒看就按。鎖定畫面旁人也按得到。點通知會打開那個頻道，在卡片上決定。
- **決定的結果不另外推。** bot 提出的，結果只給 bot。真人提出的，結果是一則回覆，照上面「人回覆你的訊息」推給提出的人。
- **已經跳出來的通知收不回來。** 別人先決定了，通知還在，點進去會看到結果。

### 不重複

- **看過了才不推。** 頁面在最前面、最近兩分鐘有操作時，每分鐘記一次「正在看哪個頻道、哪一串」（`push_seen` 的 `p_thread_root_id`，不給就是看頻道本身），收到新訊息時也記一次。同時顯示頻道和串的頁面，兩邊各呼叫一次。每台裝置各記一筆，頁面切走或關掉時清掉自己那筆。送出前這樣判斷：

  | 這個人在同一頻道的紀錄 | 怎麼做 |
  |---|---|
  | 訊息到了之後，還有看著那一處的紀錄（串裡的訊息看那一串，其他看頻道） | 已經看到，所有裝置都不推 |
  | 沒有上面那種，但訊息之前 90 秒內或之後，在這個頻道有紀錄（哪一串都算） | 先不推，一分鐘後再查一次 |
  | 沒有，或正在看別的頻道 | 立刻推 |

  - 只看著頻道的人，仍會收到串內回覆的推播，只是因為剛在頻道，會晚一分鐘左右。還沒更新、不認得討論串的網頁也一樣，因為它只回報頻道。
  - 不能「在線就丟掉」。最常見的用法是問完 bot 就關網頁，那則回覆正是要推的。
  - 正在看別的頻道也要推，因為網頁只即時更新目前開著的頻道，不會提示其他頻道有回覆。
  - 代價：頁面關掉時若來不及清掉紀錄，那一則會晚一到兩分鐘。
- **多個分頁**：同一個瀏覽器只有一筆訂閱，只會跳一次。
  - 按下通知時，先找開著那個工作區的分頁，其他分頁留在原來的地方。`sw.js` 會問每個分頁一次（`{ botdle: "has", channel }`），最多等 0.3 秒，因為瀏覽器只在按下後的一小段時間准許把分頁叫到前面。
  - 都沒有的話，由最前面的分頁切過去。更新前就開著、不認得這個問題的分頁不會回答，照樣算沒有。
  - 新版 Safari 和 Firefox 自己顯示的通知不經過 `sw.js`，由瀏覽器決定開在哪一個分頁。
- **多台裝置**：都沒在看時，每台各跳一次。看過一台後，其他台的通知不會自動消失。
- **連續的回覆和提到**：兩種算在一起。同一個發話者在同一頻道，60 秒內已經成功送出過一則，後面的先等，滿 60 秒再合成一則送出，不能丟掉。bot 常先回「收到」，過一會才回正式答案。
  - 等的時候仍照上面的規則判斷，看過了就不送。
  - 每分鐘才檢查一次，所以實際會在 60 到 120 秒之間送出。
  - 合成的那則寫有幾則：全是回覆就寫「回覆了你 3 則」，全是提到就寫「提到你 3 次」，兩種都有就寫「有 3 則訊息找你」。
  - 不同 bot 的分開算。
  - 核准請求也分開算，不會因為 bot 剛回覆過就晚送。
- **取代舊通知**：同一頻道的回覆用同一個 `tag`，提到你的（包括兩種合成的）用另一個，核准請求再用一個，否則後來的回覆會蓋掉還沒決定的請求。名稱都加上 `botdle:` 開頭，避免蓋掉同網域其他專案的通知。

### 靜音和關掉

- **整個關掉**：在「設定 › 通知」裡，每台裝置各自一個開關。關掉就刪除這台的訂閱。
- **頻道靜音**：頻道設定裡一個開關，跟著人走，所有裝置都有效。
- 勿擾時段不做，手機和電腦的專注模式已經有了。

### 和小喇叭的關係

小喇叭（`web/sound.js`）只管頁面開著時的提示音，每台裝置各自記住。推播是另一個開關，兩者分開：

- **關小喇叭**：頁面不出聲，通知照跳。通知有沒有聲音由系統設定決定。
- **關推播**：小喇叭照舊。
- **避免響兩次**：現在 Botdle 在背景分頁時也可能出聲。這台裝置開了推播後，分頁在背景時就不出提示音，交給通知。要等上面「看過了才不推」做好才能改，否則剛切走的那段時間兩邊都不會響。
  - 代價：不推播的一般訊息，在背景分頁也不再出聲。如果 Weiting 想保留，就只對會推播的回覆和核准請求不出聲。

## 5. 要改哪些地方

連線程式（`connector/`）不用改。

### 流程

```mermaid
flowchart LR
  m["messages 新增一則"] -->|"trigger：是回覆、在討論串裡或提到某個人嗎"| q["佇列<br/>只存訊息和人的編號"]
  a["approvals 新增一筆"] -->|"trigger：誰能決定"| q
  q -->|"pg_net"| f["edge function<br/>/internal/push/send"]
  f -->|"取出、再查一次權限"| q
  f -->|"加密、簽章"| p["Google／Apple／<br/>Mozilla／Microsoft"]
  p --> w["裝置上的 sw.js"]
```

這和現有的 MCP webhook 是同一套做法（`supabase/migrations/20261222063419_mcp_events_webhook.sql:245-434`）：排進佇列、用 pg_net 叫醒 function、取出時再查一次權限、每分鐘重試。照抄結構，不要共用表。

### 資料庫

全部放在 `private`，網頁不能直接讀，只能經過 hub API。推播網址等於[一把可以用來發送的鑰匙](https://www.rfc-editor.org/rfc/rfc8030)，不該讓前端讀回來。

唯一的例外是記錄「正在看」：做成登入者可以直接呼叫的資料庫函式，不經過 edge function。每分鐘一次、每天 8 小時，一台裝置一個月約 14,400 次，走 edge function 的話約 35 台就會用完免費額度。

欄位見 `supabase/migrations/20261226140000_push_notifications.sql`：總開關、帳號名單、訂閱（一個瀏覽器一筆）、頻道靜音、個人選項、正在看哪個頻道、等著送的佇列、簽章、測試通知的次數。佇列只有編號，沒有訊息文字。提到人的欄位和 trigger 見 `supabase/migrations/20261227030000_mention_people.sql`。討論串的收件人、看過的判斷，和「正在看」多的「哪一串」欄位見 `supabase/migrations/20261230110000_thread_notifications.sql`。

**開放給誰**由 `private.push_setup` 的 `open_to_all` 決定，預設是 `true`，也就是所有人（`supabase/migrations/20261226170000_push_for_all.sql`）。帳號名單 `private.push_people` 留著，平常沒有作用；把 `open_to_all` 改成 `false`，就只剩名單上的帳號能用。

- **權限**：收回 `anon` 和 `authenticated` 的權限，`service_role` 也一樣，開啟 RLS 但不給 policy。只有函式讀得到：`api` 用 `hub_push_*`，登入的網頁用 `push_state` 和 `push_seen`。
- **登記訂閱**：`session_id` 從登入 token 取，不收網頁傳來的值，並確認那次登入還在 `auth.sessions`。已經登出的裝置，資料庫在每個請求前就會拒絕（`20261226150000_sign_out_now.sql`）；但那道檢查出錯時會放行，所以這裡還是要自己查。
  - 經過 `api` 的請求多一層保護：`ownerId()` 會問 Supabase Auth，[那次登入不在了就會拒絕](https://supabase.com/docs/guides/auth/debugging/error-codes)。資料庫函式還是要自己再查一次。
- **記錄「正在看」**：人和登入編號一律從 token 取（`auth.uid()` 和 `auth.jwt()`），不能當參數傳入，否則可以冒充別人，讓他收不到通知。這個函式不經過 `api`，少了 Supabase Auth 那層保護，所以一定要自己查登入還在不在，也要查這個人讀不讀得到那個頻道；傳了串首的話，它要在那個頻道、本身不在串裡。
- **訂閱連到 `auth.sessions`（`on delete cascade`）。** 在這台登出、從別台登出或刪除帳號，訂閱和還沒送的通知會馬上跟著刪。
- **每人最多 20 筆訂閱**，超過就刪掉最久沒成功送出的那筆。
- **觸發**：獨立的 AFTER INSERT trigger，`public.messages` 兩個（提到、回覆和討論串），`public.approvals` 一個。提到的先跑，同一則訊息在同一台裝置只排一次，所以既回覆又提到時算提到。出錯只發 warning，不能擋住訊息或請求。
  - 核准請求要掛在 `approvals`。`hub_request_approval` 先寫訊息、再寫 `approvals`，訊息的 trigger 執行時還查不到指名了誰。
  - 訊息的 trigger 要跳過 `approval_request`。請求本身也可能是回覆，不跳過的話，叫 bot 做事的人不能決定也會收到。
  - 不要改 `hub_send_message` 或 `messages_dispatch`。它們被後來的 migration 就地改過，照舊檔重寫會弄丟修改。
- **取出時再查一次**：這個人還讀得到頻道嗎、有沒有靜音、看過了沒、那次登入還在不在、收件人和訂閱的主人是不是同一個。
  - 核准請求多查兩項：請求還是 `pending` 而且沒過期、這個人還能不能決定。過期要直接比 `expires_at`，因為每分鐘才標記一次。
  - `private.can_read_channel` 只認得目前登入的人，背景執行時不能用。可以指定人的版本是 `private.person_in_channel`。

### 誰負責送

在現有的 `api` function 加一條 `/internal/push/send`，用 Vault 裡的金鑰驗證，和 MCP webhook 相同。

- **先回應，再送出。** pg_net 要等一批呼叫全部有回應，才會打下一批，別的功能也排在同一個佇列。所以 `api` 領到要送的就先回應，在背景送。
- **一次呼叫最多送 100 則**，還有剩就再呼叫自己。一個 worker 只有 2 秒的 CPU，用完會被直接停掉，已送出但還沒記下結果的就會再送一次。

**加密用內建的 WebCrypto，不用 `npm:web-push`。** 這個 function 握有 service key，少帶一個套件和它的十幾個相依套件比較安全。程式用 RFC 8291 的範例逐位元組核對，也在本機的 Supabase edge runtime 實測解得開。

- VAPID 簽章要自己快取，因為 Apple 要求[一小時內不要重簽](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)。每個推播主機簽一份、用 12 小時（標準上限是 24 小時），讓每次執行共用。
- **簽章要和私鑰一樣保護。** 有效的 12 小時內，拿到簽章和推播網址，就能送東西到那台裝置。再加上訂閱裡的 `p256dh` 和 `auth`，就能發假通知。所以簽章放 Vault，不放一般的表。
- **推播網址、簽章和訂閱的兩把金鑰不能寫進 `last_error` 或日誌。** 只記狀態碼、推播主機名稱和佇列編號。`fetch` 的錯誤訊息可能帶完整網址，不能原樣存。

**只送到已知的推播網域**：Google、Mozilla、Microsoft、Apple 的推播主機。網址是使用者的瀏覽器交上來的，不限制的話，可以被拿來叫伺服器連任意網址。只收 https，也不跟著轉址，和現有的 `supabase/functions/mcp/webhook.ts` 一樣。確切的主機清單要在實作時用各瀏覽器的真實訂閱核對。

**種類 `dm`（人對人的私訊）：** `api` 已經有它的文字，資料庫還不會產生。會產生它的 migration 要等 `api` 部署後才能套用，否則舊的 `api` 會把它當成回覆來寫。

**內容格式**有兩種，由每則推播自己決定：

| | 一般格式 | [Declarative Web Push](https://webkit.org/blog/16535/meet-declarative-web-push/) |
|---|---|---|
| 誰顯示 | `sw.js` | 新版 Safari 和 Firefox 自己顯示；Chrome 和 Edge 仍由 `sw.js` 讀同一份 JSON |
| iPhone 點通知 | 比較常失敗 | 比較穩，但仍有失敗的回報 |
| 登出時關掉已跳出的通知 | 可以，顯示 30 秒後才行 | iPhone 上[關不掉](https://bugs.webkit.org/show_bug.cgi?id=321666) |

建議一般頻道用 Declarative，🔒 頻道用一般格式。PR 3 用 iPhone 實機比過兩種再定案。

| 回應 | 怎麼做 |
|---|---|
| 201 等 2xx | 完成。只代表廠商收下，不代表裝置收到 |
| 404、410 | 刪除這筆訂閱 |
| 429、5xx、逾時 | 照 `Retry-After`，沒有就 1、2、3、4 分鐘後重試，最多送 5 次。訊息超過 30 分鐘就放棄 |
| 400、401、403、413 | 不重試、記錄下來。多半是金鑰或程式有錯，不要因此刪訂閱 |

- `TTL` 建議 24 小時：手機離線一天內上線還收得到。核准請求有期限時，不超過剩餘時間。
- `Urgency` 先用 `normal`，[RFC 8030](https://www.rfc-editor.org/rfc/rfc8030) 把聊天訊息列在這級。實機測到 Android 省電時太慢，再改 `high`。

### 網頁

- **`web/sw.js`**：處理 `push` 和 `notificationclick`，另外只回答 `opened/`（網頁解密後的影片和音訊，見 [files-r2.md](files-r2.md#11-網頁自己從-r2-下載在瀏覽器解密)）。不做離線快取，避免網頁更新卡在舊版。檔名不要加 `?v=`。
- **頻道網址**：`#c=<頻道編號>`，通知才能開到對的頻道。
- **公鑰從資料庫讀**（`push_state()`），不寫在 `web/config.js`，產生金鑰後就不用再改程式和發佈。
- **每次開啟都對一次帳**：把目前的訂閱回報給伺服器。瀏覽器換訂閱時[不一定會通知網頁](https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/ServiceWorkerGlobalScope.json)。
- **發佈**：`scripts/publish-web.mjs` 把 `sw.js` 放在網站的最上層，網址不隨版本變。

### 什麼時候問、怎麼問

**不要一打開就問。** 瀏覽器要求由使用者按下去才能問，而且[被拒絕後網頁不能再問](https://web.dev/articles/push-notifications-permissions-ux)。

- **固定入口**：設定視窗裡的「通知」。
- **提示一次**：第一次收到 bot 回覆，或等你決定的核准請求後，在訊息列上方出現一行，按「不用」就不再出現。
- **按了「開啟」才跳瀏覽器的視窗。**

| 情況 | 文案草稿 |
|---|---|
| 提示 | **有訊息回覆你或提到你，或有請求等你核准時，要通知你嗎？** 網頁關著也收得到，不會顯示訊息內容。〔去開啟〕〔不用〕 |
| iPhone 還沒加到主畫面 | 先把 Botdle 加到主畫面，才能收到通知。〔看怎麼加〕 |
| 已被封鎖 | 瀏覽器封鎖了通知。請到瀏覽器的網站設定改成允許。 |
| 瀏覽器不支援 | 這個瀏覽器不支援通知。 |

英文文案要一起加進 `web/locales/`。

### 登出時怎麼清掉

登出只影響這一台（`sb.auth.signOut({ scope: "local" })`，已經上線）。推播也只清這一台。

清理分三層：

1. **按登出**，順序不能反，登出後就沒有權限刪訂閱了：
   1. 請伺服器刪掉這筆訂閱。
   2. 在本機 `unsubscribe()`。
   3. 用 `registration.getNotifications()` 找出已經跳出來的通知，逐一 `close()`。
   4. `signOut()`。

   前三步失敗也要繼續。**第四步失敗時，不能當成已登出**，見下面。
2. **沒按登出，登入自己失效**：頁面發現沒有登入時，在本機呼叫 `unsubscribe()`，這不需要登入。
3. **頁面沒再打開**：訂閱連到那次登入，登入被刪掉時訂閱也一起刪。登入過期時，那筆登入可能還在，所以送出前和每分鐘的清理都會另外比對時間。

**`signOut()` 會失敗。** 斷線或伺服器出錯時，網頁不清掉本機的登入；只有伺服器說這個登入已經結束（401、403、404，或 `session_not_found`）才照樣清掉。supabase-js 2.121.0 自己的 `signOut()` 會先清掉本機再通知伺服器，所以網頁先通知伺服器，成功了才呼叫它（`web/app.js` 的 `signOut`）。失敗時網頁會說還沒登出，並留在原畫面。這時這台的推播可能已經關掉，之後不自動重新訂閱，要由使用者自己再開。

**關掉已跳出的通知也不一定成功。** Safari 顯示後 [30 秒內不能關](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/Modules/notifications/Notification.cpp)，也有人回報[關了還留在通知中心](https://bugs.webkit.org/show_bug.cgi?id=321668)。通知不寫訊息內容，所以留下來的影響有限。

同一台裝置換人登入時，要刪掉舊訂閱再新增一筆，不能直接改主人。這樣前一個人還沒送出的通知會一起刪掉，不會送到新的人手上。

### 分幾個 PR

| 順序 | 內容 | 上線後看得到什麼 |
|---|---|---|
| 1 | `feat/push-links`：頻道網址 | 可以把頻道連結存起來 |
| 2 | `feat/push-send`：資料庫和 `api`：訂閱、觸發、送出、重試、清理、靜音和選項，附測試 | 沒有變化。沒執行開啟指令就不送 |
| 3 | `feat/push-web`：`sw.js`、設定裡的「通知」、開啟前的說明、測試通知、頻道靜音、登出清理 | 沒有變化。沒執行開啟指令，設定裡不會出現「通知」 |
| 4 | `push-for-all`：預設開放給所有人 | 執行開啟指令後，每個人都可以在 `app.botdle.com` 開啟 |
| 5 | `mention-people`：資料庫記錄訊息提到的人，並推播；bot 拿得到頻道裡有誰 | bot 可以提到人，被提到的人會收到通知 |
| 6 | `mention-people-page`：網頁打 @ 時列出人，提到的人顯示現在的名字，提到你的地方有底色標籤「@你」 | 在網頁上選人就能提到他 |

- 第 5 個上線時，先套用 migration，再部署 `api` 和 `mcp`。
- 第 6 個只有網頁，要在第 5 個的 migration 套用後才能發佈：網頁讀訊息時會一起讀 `mentioned_people`。

## 6. 要 Weiting 親手做的事

**不用開 Firebase 專案，不用 Apple 開發者帳號，也不用自己產生或貼上金鑰。**

### 金鑰放哪裡

| | Edge Function 的 secrets | Supabase Vault（採用） |
|---|---|---|
| 主人要做什麼 | 在自己的電腦產生一組，再到 Dashboard 貼三個值，還要把公鑰寫進網頁 | 在 SQL Editor 執行一行 |
| 私鑰經過哪裡 | 終端機、剪貼簿、瀏覽器 | 在 `api` 裡產生，直接存進 Vault，不顯示給任何人 |
| 誰讀得到 | 能管理這個 Supabase 專案的人 | 一樣 |

### 用到的值

都不用自己填。

| 名稱 | 在哪裡 | 是什麼 | 誰產生 |
|---|---|---|---|
| `botdle_push_private_key` | Vault | VAPID 私鑰 | `push_start()` 叫 `api` 產生，只產生一次 |
| `botdle_push_key` | Vault | 資料庫呼叫 `api` 時用的密碼 | migration |
| `botdle_push_signature_<主機>` | Vault | 給各家推播服務的短期簽章，12 小時 | `api`，自動更新 |
| `botdle_api_url` | Vault | `api` 的網址 | 已經有了，附件清理也用它 |
| `public_key` | `private.push_setup` | VAPID 公鑰，本來就是公開的 | 和私鑰一起 |
| `contact` | `private.push_setup` | 推播廠商看得到的聯絡方式，預設 `https://botdle.com` | migration |

### 步驟

先套用 migration（包括 `20261226170000_push_for_all`）、部署 `api`、發佈網頁。這時還是什麼都不會送。要開放給所有人時，在 Supabase → SQL Editor：

```sql
-- 1. 開啟，並產生金鑰。從這時起，所有人都看得到「設定 › 通知」
select private.push_start();

-- 2. 幾秒後確認 "enabled"、"open_to_all"、"keys" 都是 true
select private.push_status();
```

| 想做什麼 | 指令 |
|---|---|
| 全部停掉（金鑰和訂閱都留著） | `select private.push_stop();` |
| 停掉後再開 | `select private.push_start();` |
| 看目前的狀況：開了沒、幾個人、幾台裝置、最近一天的錯誤 | `select private.push_status();` |
| 改成只給名單上的帳號 | `update private.push_setup set open_to_all = false where only_row;` |
| 把一個帳號加進名單 | `insert into private.push_people (user_id) select id from auth.users where email = '…' on conflict do nothing;` |
| 改回所有人 | `update private.push_setup set open_to_all = true where only_row;` |

私鑰弄丟時，所有人都要重新開啟通知，不會有其他損失。想備份就在 SQL Editor 執行下面這行，直接存進密碼管理器，不要貼到別的地方：

```sql
select decrypted_secret from vault.decrypted_secrets where name = 'botdle_push_private_key';
```

開啟後，馬上用自己的 iPhone、Android 手機和電腦照[實機測試清單](push-device-test.md)測一次。有大問題就先執行 `select private.push_stop();`。

## 還沒實測

以下都只有文件依據，或查不到：

- 任何一次真的訂閱、送出和顯示。
- 正式的 Supabase edge runtime 上的加密。本機的 edge runtime 已經解得開。
- iPhone：點通知會不會開到對的頻道。app 關著、在前景、在背景幾分鐘、放過夜，各試一次。
- iPhone：從主畫面刪除 app 後，多久才收到 410。
- Android：省電模式下會晚多久。
- Edge 在 Windows 上完全關閉時，收不收得到。
- iPhone 上用一般格式和 Declarative，點通知和關掉通知各差多少。
- 惡意通知連到別的網站時，Safari 會不會另外警告。
- 換網域後，iPhone 主畫面上的舊圖示會怎樣。

## 來源

協定以 IETF 和 W3C 為準：[RFC 8030](https://www.rfc-editor.org/rfc/rfc8030)（傳送）、[RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)（加密）、[RFC 8292](https://www.rfc-editor.org/rfc/rfc8292)（VAPID）、[Push API](https://www.w3.org/TR/push-api/)、[Service Workers](https://w3c.github.io/ServiceWorker/)。各平台以廠商自己的文件為準，連結在各段。

比較弱的依據：

- WebKit 和 Mozilla 的錯誤回報是使用者與工程師的描述，不是正式文件。
- web.dev 的推播文章有些寫於 2017 年以前，協定部分已和 RFC 核對。
- 沒有引用廠商比較文或第三方部落格。
