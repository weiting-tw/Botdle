# 端對端加密格式（v1）

這份文件是準則：網頁模組 `web/e2e/e2e.js`、Python 模組 `connector/botdle_e2e.py` 和資料庫都照它做。程式和這裡不同時，以這裡為準，並把程式改對。共用測試資料在 `tests/e2e/vectors.json`。

設計理由見 [e2e-encryption.md](e2e-encryption.md)，給外部審查的人看的說明見 [e2e-review.md](e2e-review.md)。

## 1. 共通規則

### 1.1 演算法

| 用途 | 演算法 |
|---|---|
| 鎖金鑰（HPKE） | RFC 9180 base mode：DHKEM(P-256, HKDF-SHA256) `0x0010`、HKDF-SHA256 `0x0001`、AES-256-GCM `0x0002`。單發（single-shot），`aad` 固定為空，情境放 `info` |
| 內容加密 | AES-256-GCM，12 byte 隨機 nonce，16 byte 標籤接在密文後面 |
| 簽名 | ECDSA P-256、SHA-256。簽名是 `r‖s` 各 32 byte（big endian），共 64 byte，不是 DER |
| 導出金鑰 | HKDF-SHA256。沒寫 salt 就是空的 |
| 雜湊 | SHA-256 |

公鑰一律是未壓縮的 P-256 點：`0x04‖X‖Y`，65 byte。長度或開頭不對 → `malformed`；點不在曲線上 → `bad_key`。名單裡每個人的公鑰都要在檢查格式時驗過。鎖（HPKE）裡的點有問題 → `unwrap_failed`。

一組身分有兩對**不同**的金鑰：`enc` 只用來收 HPKE，`sig` 只用來簽名。兩把公鑰相同 → `bad_key`。

### 1.2 `framed`：簽名和導出金鑰的輸入

```text
framed(label, p1, p2, …) = ASCII(label) ‖ 0x00 ‖ len(p1) ‖ p1 ‖ len(p2) ‖ p2 ‖ …
```

`len` 是 4 byte big endian。字串部分先轉 UTF-8。每種用途的 label 不同，所以某處的簽名或密文不能搬到別處用：

| label | 用在 |
|---|---|
| `botdle-e2e/v1/fingerprint` | 核對碼 |
| `botdle-e2e/v1/key-id` | 頻道金鑰的指紋 |
| `botdle-e2e/v1/grant-sig`、`…/grant-wrap` | 名單的簽名、名單附的鎖 |
| `botdle-e2e/v1/history-sig`、`…/history-wrap` | 補發舊金鑰的簽名、鎖 |
| `botdle-e2e/v1/message-sig`、`…/message-aad` | 訊息的簽名、AES-GCM 的 aad |
| `botdle-e2e/v1/recovery` | 救援碼導出金鑰 |
| `botdle-e2e/v1/passkey` | passkey 的 PRF 結果導出金鑰（2.6） |
| `botdle-e2e/v1/state-sig`、`…/state-seal` | 個人狀態備份的簽名、鎖 |
| `botdle-e2e/v1/channel-code` | 頻道碼的檢查碼 |

### 1.3 文字編碼

- **base64url**：不補 `=`，只接受唯一的標準寫法。解碼再編碼必須得到同一個字串，否則 `malformed`。
- **id**：小寫、有連字號的 UUID（`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`）。
- **時間**：`YYYY-MM-DDTHH:MM:SS.mmmZ`，UTC，剛好 3 位毫秒，年份 2000–2099，必須是真的日期。秒只到 59。
- **正規 JSON**：標為「正規」的物件，位元組只有一種合法寫法：UTF-8、沒有多餘空白、欄位照本文件列的順序、一個不多一個不少、整數不寫小數或指數。裡面的字串只有 UUID、base64url、時間和固定字樣，都不需要跳脫。**解析後照順序重新編碼，必須跟收到的位元組完全相同**，否則 `malformed`。這樣重複的欄位、`1.0`、欄位換順序都不會有兩種解讀。檢查的先後：欄位和順序 → 各欄的值（包括 `too_large`）→ 重新編碼比對。
- 數字一律先當成 double（JavaScript 的數字）再判斷是不是整數：`2.0` 等於 2、`1e30` 是整數、`1e400` 是 `Infinity`。布林不是整數。落單的 surrogate、不合法的 UTF-8、`NaN`、`Infinity` 一律 `malformed`（已知是較新的版本時例外，見 1.4 節）。這條講的是解析收到的 JSON，不是呼叫函式的參數。
- **巢狀深度**最多 16 層（最外層的物件算第 1 層），超過 → `malformed`。這項在解析之前算，所以對任何版本都一樣，以後的版本也不能超過。

### 1.4 版本

每個物件都有整數 `v`，現在是 `1`。

- 先看 `v`，再檢查其他欄位和旁邊的簽名、鎖。簽名、鎖或其他欄位的寫法跟現在不同時，仍然是 `unsupported_version`。為了讓舊程式看得出來，有三樣**以後的版本也不能變**：最外層的欄位名稱（`h`、`s`、`w` 等）、標頭的大小上限、巢狀深度。`v` 是大於 1 的整數 → `unsupported_version`；不是正整數、或沒有 → `malformed`。
- 不認得的版本**不顯示內容、不交給 bot、不猜**。網頁顯示「請更新網頁」，連線程式回報「請更新」。
- 伺服器說有新一期名單，而裝置因為任何原因（包括 `unsupported_version`）無法接受時，**停止在那個頻道發言**，直到接受為止。這條由呼叫模組的程式負責。
- 改變任何欄位、編碼或演算法都要用新的 `v` 和新的 label。例外有兩種。一是第 4.4 節列出的保留欄位和新的訊息類型：舊程式會以特定代碼拒絕。二是第 4.3 節的 `share`，它在 `v` 1 裡加上：不認得它的程式回 `malformed`，整則不顯示、不交給 bot，不會當成一般訊息。所以仍照下面的順序發佈：先讓連線程式和網頁都讀得懂，再讓網頁寫。之後要再加欄位，就要用新的 `v`。
- 裝置不可以因為伺服器說「對方只支援舊版」就改用較舊的版本。
- **換新版的順序**：先發佈看得懂新版的網頁和連線程式，等頻道裡的裝置都更新了，才開始寫新版。寫的版本由程式的發佈決定，不由伺服器決定。

### 1.5 大小上限

先看是不是只有 base64url 的字元（不是 → `malformed`），再看長度，最後才解碼。用字數就能算出解碼後的長度。超過 → `too_large`。

| 項目 | 上限 |
|---|---|
| 名單人數（`roster`） | 256 筆 |
| 名單標頭 `h`（解碼後） | 131,072 byte |
| 訊息標頭 `h`（解碼後） | 8,192 byte |
| 訊息密文 `ct`（解碼後，含標籤） | 262,160 byte |
| `text` | 32,000 個 Unicode 字元（code point） |
| `task.goal`／`task.done_when` | 500／1,000 個字元 |
| `mentions` | 100 筆，不重複 |
| 狀態備份 `sealed`（解碼後） | 1,048,576 byte |
| passkey 備份的 `passkey`（解碼後） | 1,023 byte |
| 期數 `epoch` | 1 到 2,147,483,647 |

名單人數、`mentions`、`epoch` 超過也是 `too_large`；`mentions` 重複、`epoch` 是 0 或負數是 `malformed`。頻道碼裡的 `epoch` 超出範圍是 `bad_channel_code`。

## 2. 身分、核對碼、救援

### 2.1 聯絡資料（contact）

`{"id","kind","device","enc","sig"}`

| 欄位 | 內容 |
|---|---|
| `id` | 人：帳號 id。bot：bot id（`agents.id`） |
| `kind` | `"person"` 或 `"bot"` |
| `device` | 人：`null`。bot：那台電腦自己產生的 UUID |
| `enc`、`sig` | 兩把公鑰，base64url |

欄位要剛好這五個，順序不限，否則 `malformed`。所以名單裡的一筆（多了 `manage`）不能直接拿來算核對碼。

**ref** 是成員的唯一名稱：人是 `id`，bot 是 `id/device`。同一個 bot 在兩台電腦是兩個 ref、兩組金鑰。

### 2.2 核對碼

```text
fingerprint = SHA-256(framed("…/fingerprint", id, kind, device 或空字串, enc 的 65 byte, sig 的 65 byte))
```

給人看的是 30 位數字：把前 30 byte 分成 6 組，每組 5 byte 當成 big endian 整數，除以 100000 取餘數，補零到 5 位。組間用一個空格。約 100 bit。

程式之間比對用完整的 32 byte（base64url），數字只給人念。

### 2.3 救援碼和救援備份

救援碼是 20 byte 隨機值，RFC 4648 base32，32 個字，每 4 字一個 `-`。輸入時先移除 ASCII 空白（空格、tab、CR、LF）和 `-`，再把 a–z 轉大寫；結果不是 32 個 `A–Z2–7` → `bad_recovery_code`。

```text
key = HKDF-SHA256(ikm = 20 byte, salt, info = framed("…/recovery", user), 32)
備份 = {"v":1,"user","salt","n","ct"}
ct  = AES-256-GCM(key, n, 內容)
內容（正規 JSON）= {"v":1,"user","enc":{"d","pub"},"sig":{"d","pub"}}
```

`salt` 16 byte、`n` 12 byte、`d` 是 32 byte 私鑰純量（big endian）、`pub` 65 byte。每次建立備份都用新的救援碼、salt 和 nonce。解不開 → `recovery_failed`。內外的 `user` 和呼叫者預期的 id 要相同，`pub` 要對得上 `d`，否則 `recovery_failed`。建立備份時也要先檢查兩對金鑰（`bad_key`），否則做出來的備份還原不了。備份的外層物件不要求欄位順序，但欄位要剛好。只有人有救援備份，bot 沒有。

### 2.4 個人狀態備份

記住核對過誰、哪些頻道是端對端、看到第幾期。

```text
備份 = {"v":1,"sealed","s"}
sealed = HPKE(自己的 enc 公鑰, info = framed("…/state-seal", user), 內容) = enc(65)‖ct
s = 自己的 sig 簽 framed("…/state-sig", user, sealed 的 byte)
內容（正規 JSON）= {"v":1,"user","version","pins":[{"ref","fingerprint"}…],"channels":[{"channel","epoch","grant"}…]}
```

- `version` 每次存加一，從 1 開始，最大 2⁵³−1。`pins` 依 `ref`、`channels` 依 `channel` 由小到大排（ASCII），不能重複。
- 解不開 → `unwrap_failed`；裡面的 `user` 不是自己 → `malformed`。
- 先驗簽名再解開。伺服器也能用公鑰做出 `sealed`，所以真偽只看簽名。
- 兩台裝置可能各存出同一個 `version`，內容不同。所以打開後要和本機的**合併**，不能整份取代：頻道取期數較新的；核對碼只有一邊有就留下，兩邊不同就請使用者重新核對。伺服器同一個 `version` 只收一份。
- 版本比這台裝置看過的舊 → `rollback`。全新裝置沒有這個記憶，呼叫的程式必須列出頻道請使用者確認才能發言。

### 2.5 頻道碼

由管理者用 Botdle 以外的方式交給新人，告訴裝置「這個頻道是端對端，而且名單就是這一份」。沒有秘密。

```text
資料 = channel 的 16 byte ‖ epoch 4 byte big endian ‖ grant 的 32 byte
檢查碼 = SHA-256(framed("…/channel-code", 資料)) 的前 4 byte
頻道碼 = "bdc1_" ‖ base64url(資料 ‖ 檢查碼)
```

前後的 ASCII 空白可以忽略。`bdc` 加其他數字開頭 → `unsupported_version`；其他不符 → `bad_channel_code`。檢查碼只防抄漏，不防偽造。

頻道停用或自己已被移除時，不能再產生頻道碼（`forked`、`removed`）。

### 2.6 passkey 備份

和 2.3 節一樣的內容，改用 passkey 導出的金鑰鎖住。有了它，新裝置不用輸入救援碼。只有人有，bot 沒有。

瀏覽器用 WebAuthn 的 PRF 擴充功能向 passkey 要一個 32 byte 的值。輸入固定是下面這串 ASCII，每個人都一樣，瀏覽器會先加上自己的前綴再雜湊：

```text
prf.eval.first = "botdle-e2e/v1/passkey-prf"
key  = HKDF-SHA256(ikm = PRF 結果 32 byte, salt, info = framed("…/passkey", user, SHA-256(passkey 的 byte)), 32)
備份 = {"v":1,"user","passkey","salt","n","ct"}
ct   = AES-256-GCM(key, n, 內容)
內容 = 2.3 節的內容，寫法和檢查完全相同
```

- `passkey` 是那支 passkey 的 credential id，base64url，解碼後 1 到 1,023 byte。導出金鑰用它的 SHA-256，因為有些引擎的 `info` 最多 1,024 byte。備份裡存的仍是原本的 id。空的 → `malformed`，超過 → `too_large`。
- `salt` 16 byte、`n` 12 byte，每份備份都用新的。
- PRF 結果不是剛好 32 byte → `malformed`。網頁在 `web/e2e/prf.js` 檢查長度，馬上匯入成不能匯出的 `CryptoKey`，再把原本的 byte 清成 0；`e2e.js` 只收這種金鑰，不收 byte。
- 版本、欄位和各欄的檢查、打開後的檢查、建立前的檢查，都和救援備份相同。解不開，或者 `user`、`passkey` 不是呼叫者預期的 → `recovery_failed`。
- 救援備份不能當成 passkey 備份打開，反過來也不行：欄位不同，導出金鑰的 label 也不同。
- **PRF 結果不能離開裝置**，也不能出現在錯誤、紀錄、網址或儲存空間。
- 同一支 passkey 在兩台裝置可能給出不同的值，所以一支可以有好幾份備份（第 5 節）。打開時逐份試，全部是 `recovery_failed` 就改用救援碼。
- 換過鑰匙後，舊的 passkey 備份不再使用。全新的裝置請用新的救援碼，並把舊的 passkey 刪掉、重新加一支。

打開只代表拿回當初鎖進去的金鑰。它們是不是這個帳號現在用的，由呼叫的程式拿公鑰和伺服器的比對，和用救援碼時一樣。

## 3. 名單（grant）

一份名單就是一期頻道金鑰：誰拿得到，以及鎖給每個人的那把金鑰。

### 3.1 標頭（正規 JSON）

`{"v":1,"channel","epoch","prev","key_id","roster","issuer"}`

| 欄位 | 內容 |
|---|---|
| `channel` | 頻道 id |
| `epoch` | 第幾期，從 1 開始，每次加一 |
| `prev` | 上一期標頭的 SHA-256。第 1 期是 `null`，其他期不能是 `null` |
| `key_id` | `HKDF-SHA256(頻道金鑰, info = framed("…/key-id"), 32)` |
| `roster` | `[{"id","kind","device","enc","sig","manage"}…]`，依 ref 由小到大排（ASCII），ref 不能重複 |
| `issuer` | 簽發的人的 id |

`manage` 是布林，代表能不能換下一期。bot 一定是 `false`。至少要有一位 `manage: true` 的人。違反任何一項 → `malformed`。

`grant`（名單的雜湊）= 標頭 byte 的 SHA-256。

### 3.2 簽名和鎖

```text
s = issuer 的 sig 簽 framed("…/grant-sig", 標頭 byte)
頻道金鑰 = 32 byte 隨機值，每期重新產生，不從舊的推導
wraps[ref] = HPKE(該成員的 enc 公鑰, info = framed("…/grant-wrap", grant 的 32 byte, ref), 頻道金鑰)
           = enc(65)‖ct(48)，共 113 byte
```

上傳時：`{"h","s","wraps":{ref: 鎖…}}`，`wraps` 的 ref 要和名單完全相同。
給成員時：`{"h","s","w"}`，`w` 是他自己那份，沒有就是 `null`。

簽名**沒有**涵蓋鎖，伺服器可以換掉鎖。換掉的鎖若能解開，`key_id` 一定對不上（`key_id_mismatch`）。這項比對不可省略。

### 3.3 接受名單的規則

依序檢查，遇到第一個不符就拒絕：

1. 格式、版本、大小。
2. 頻道已停用 → `forked`；自己已被移除 → `removed`。
3. `channel` 不是這個頻道 → `wrong_channel`。
4. **還沒有任何一期**：要有頻道碼（`no_anchor`），期數和雜湊都要完全相同（`anchor_mismatch`）。相同就跳過第 5–7 步：頻道碼已經替整份標頭擔保，而簽發的人可能在這一期把自己移除或降級了。
5. **已經有了**：
   - 同一期、同一份 → `rollback`（沒有變化）。
   - 期數不比最新的大、不同份：期數不大於頻道碼那一期 → `rollback`，因為頻道碼已經決定了那段歷史。其餘用再前一期的名單照第 6 步檢查，不通過就照那裡的代碼拒絕。通過而且 `issuer` 是**目前**名單裡的管理者 → 停用頻道，`fork`。通過但他現在不是管理者 → `other_roster`，不停用：他可能是已經離開的人來搗亂，也可能是這台收到的名單把另一半人排除了。
   - 跳過一期以上 → `epoch_gap`。
   - 剛好下一期：信任的名單是目前這一期。
6. 簽發者以信任的名單為準：沒有這個 id → `issuer_not_in_roster`；是 bot → `bot_cannot_issue`；`manage` 不是 `true` → `not_allowed`；簽名不對 → `bad_signature`。
7. 下一期的 `prev` 不等於目前的雜湊 → 停用頻道，`prev_mismatch`。
8. 名單裡有自己核對過的人，而核對碼不同 → `fingerprint_mismatch`。
9. 名單裡沒有自己 → 記住已被移除，`removed`。有自己但公鑰不是這台裝置的 → `own_key_mismatch`。
10. 沒有鎖 → `no_wrap`；解不開 → `unwrap_failed`；`key_id` 不符 → `key_id_mismatch`。
11. 全部通過才存下來，成為最新一期。等待期間若別的呼叫已改變最新一期，重新來過。

**停用**（forked）和**已移除**（removed）要存檔，停用時一起記下那份名單的期數和 `issuer`。之後不能發言、不能換期、bot 不處理訊息；讀舊訊息仍可以。

停用代表同一期有兩份有效的名單。可能是一位管理者簽了兩份，也可能是兩位管理者同時換期，伺服器留下落選的那份再拿出來。後者大家都沒做錯，但伺服器可能已經讓兩邊的人各走一邊，所以仍要停。

**`other_roster` 不停用，但不能忽略。** 網頁和 bot 都要暫停在那個頻道發言，寫出是誰簽的，請人在 Botdle 以外比對頻道碼。確認過的那一份不用再問。已移除的管理者可以一直簽出不同的份，反覆觸發；遇到時用較新的頻道碼重新加入，那之前的就只會是 `rollback`。

**恢復的步驟：**

1. 管理者們在 Botdle 以外比對手上的名單，**自己**決定用哪一邊。不能看伺服器存哪一邊，否則移除可能失效。
2. 選定那一邊的一位管理者用 `restartCode()` 取得頻道碼，自己先重新加入。這是唯一在停用後還能產生的頻道碼；已移除的人不行。
3. 他接著簽新名單，直到期數**大於所有管理者看過的最新期數**，並確認該移除的人不在裡面。伺服器要先清掉另一邊佔用的期數。
4. 把那一期的頻道碼經由 Botdle 以外的方式交給所有人，大家重新加入。要帶著處理過的訊息紀錄，也一定要傳入這台看過的最新期數（`atLeast`）；頻道碼比它舊 → `rollback`。

這樣另一邊的名單期數都不大於頻道碼，不會再讓頻道停用。

### 3.4 簽新一期的規則

- 只有目前名單裡的管理者可以（`not_allowed`）。停用或已移除時不行。
- 名單裡每個跟上一期不同的成員（新加入、或公鑰換了），都要**先核對過**，而且核對碼相同，否則 `not_verified`。第 1 期除了自己以外全部都要。沒變的成員若和自己核對過的不同 → `fingerprint_mismatch`；名單裡自己的公鑰不對 → `own_key_mismatch`。
- **同一期只簽一次。** 簽好先存檔再送出，重試時送同一份。已經有一份待送、名單卻不同 → `grant_pending`。伺服器先收了別人的那一份時，接受它，待送的那份作廢，再簽下一期。
- 伺服器確認收下後，才用第 3.3 節在自己這邊接受。
- 伺服器明確拒收（例如名單裡有人剛退出）而且沒有收別人的那一份時，可以用 `dropPending()` 放棄再重簽。那一期就有兩份簽過的名單，惡意的伺服器留著第一份，之後可以讓頻道停用。伺服器也可以事後把它當成已收下送回來，裝置會接受，所以接受後畫面要重新顯示名單。第 1 期不能放棄，要重新建立頻道。
- 「同一期只簽一次」只在同一份存檔裡有保證。同一個人的兩個分頁由 `store.js` 的修訂編號擋住（第 6 節）；手機和筆電擋不住，靠伺服器每期只收一份。登出會刪掉待送的名單，所以登出前要先送完；斷線送不出去時要提醒使用者。

### 3.5 補發舊的各期金鑰（history）

`{"v":1,"grant","to","issuer","w","s"}`

```text
w = HPKE(收件者的 enc 公鑰, info = framed("…/history-wrap", grant 的 32 byte, to), 那一期的頻道金鑰)
s = issuer 的 sig 簽 framed("…/history-sig", grant 的 32 byte, to, issuer, w 的 byte)
```

- 只有目前的管理者可以補發（`not_allowed`），收件者必須在**目前**名單裡（`not_in_roster`），用名單裡的公鑰，不用伺服器當下給的。補發給 bot → `not_allowed`。停用或已移除時，補發和接收都拒絕（`forked`、`removed`）。
- 收的一方從手上最舊的一期往前接，一次一期。舊名單的真偽由鏈保證。
- 有給 `history` 時：`grant`、`to` 不是這一份或不是自己 → `wrong_history`；`issuer` 在目前名單裡要是管理者（`issuer_not_in_roster`、`bot_cannot_issue`、`not_allowed`），簽名要對（`bad_signature`）。沒給 `history` 就用名單原本附給自己的鎖。
- 解開後同樣要比對 `key_id`。
- 一份格式正確的舊名單仍可能是假的：惡意的管理者可以讓 `prev` 指向別的頻道或亂寫期數的名單。所以依序檢查：格式；`channel` 不同 → `wrong_channel`；期數不是「手上最舊的一期減一」→ `epoch_gap`；雜湊不是最舊那一期的 `prev` → `prev_mismatch`；然後才看 `history` 和鎖。已經有的那一期絕不能被蓋掉。
- **這裡不比對核對過誰**，因為換過金鑰的人，舊名單裡本來就是另一把。惡意的管理者可以藉此編出一份更早的名單，假造別人以前說的話給新人看。讀到的訊息要看 `verified`（4.5 節）。

## 4. 訊息

### 4.1 信封

`{"h","n","ct","s"}`，都是 base64url。存進資料庫的 `messages.e2e`，`body` 留空。

```text
n  = 12 byte 隨機
ct = AES-256-GCM(頻道金鑰, n, 補齊(內容), aad = framed("…/message-aad", 標頭 byte))
s  = 寄件者的 sig 簽 framed("…/message-sig", 標頭 byte, n, ct)
```

### 4.2 標頭（正規 JSON，伺服器看得到）

`{"v":1,"channel","epoch","grant","id","sender","device","type","reply_to","mentions","due_at","reassigns","sent_at"}`

| 欄位 | 內容 |
|---|---|
| `channel`、`epoch`、`grant` | 哪個頻道、第幾期、那一期名單的雜湊 |
| `id` | 訊息 id，寄件裝置產生的隨機 UUID（寄件用第 4 版；收件只檢查 1.3 節的寫法）。**資料庫的 `messages.id` 就是它** |
| `sender`、`device` | 寄件者的 `id` 和 `device`（人是 `null`） |
| `type` | `"text"`、`"task_request"`、`"task_result"`。其他小寫英數底線字樣 → `unsupported_type`；其餘 → `malformed` |
| `reply_to` | 回覆的訊息 id，或 `null` |
| `mentions` | 要喚醒的 bot id，照出現順序，不重複。`@all` 由寄件裝置展開 |
| `due_at` | 任務期限，或 `null` |
| `reassigns` | 這是改派時，原任務的訊息 id，或 `null` |
| `sent_at` | 寄件裝置的時間 |

`due_at` 和 `reassigns` 只有 `task_request` 可以不是 `null`，否則 `malformed`。

### 4.3 內容（加密的部分）

`{"text","task","files"}`，UTF-8 JSON。欄位要剛好，但不要求正規寫法，因為文字可以有多種跳脫方式。重複的欄位取最後一個。

- `text`：字串。
- `task`：`task_request` 一定是 `{"goal","done_when"}`，兩個字串都可以是空的；其他類型一定是 `null`。
- `files`：見 4.4。
- `share`：分享紀錄，**沒有分享時整個欄位不寫**，不寫成 `null`。它記的是一個人把哪些訊息送去一般頻道，`text` 是實際送出的全文。`{"channel","name","messages","key"}`：
  - `channel`：送到哪個頻道的 id。`name`：當時的頻道名稱，最多 100 字。
  - `messages`：分享了哪幾則的 id，1 到 20 則，不重複。超過 → `too_large`。
  - `key`：UUID，送到一般頻道那則訊息的重送鍵，用來找到那一則。
  - 只有人能寫（`device` 是 `null`）、只用在 `text`、`mentions` 一定是空的，否則 `malformed`。所以 bot 不能產生，也不會被它喚醒。單看這則訊息，伺服器分不出它是分享紀錄；但網頁會用 `key` 去查一般頻道的那一則，伺服器對得起來。

內容格式不對 → `malformed`。這時簽名和解密都已通過，代表是寄件者的程式有問題。

**補齊**：密文長度會透露內容長度，所以加密前先補到固定級距。

```text
補齊(內容) = 內容 ‖ 0x80 ‖ 0x00 …，補到放得下的最小級距
級距 = 256、512、1024、2048 … 262144 byte（每級兩倍）
```

解密後，長度必須是其中一個級距；從尾端去掉 `0x00`，下一個 byte 必須是 `0x80`，再去掉它；剩下的內容長度必須正好對應這個級距。任何一項不符 → `malformed`。伺服器仍看得到大約是哪一級。

### 4.4 保留給之後的欄位

- `files` 在 v1 一定是 `[]`。不是空陣列 → `unsupported_files`，整則不顯示內容，提示更新。附件加密定案時才決定裡面的格式；檔案 id 是否也放進標頭，那時一起決定。
- 新的 `type` 可以在不改 `v` 的情況下加入。
- `messages.thread_root_id` 在端對端頻道**停用**，一律是 `null`。它沒有簽名，裝置看到伺服器給的值要忽略，討論串只從簽過名的 `reply_to` 推得。以後需要時用新版加進標頭。
- 頻道說明、表情、核准流程的備註還沒有格式。

### 4.5 收到時的檢查

資料庫那一列由呼叫者整理成 `{"channel","id","sender","sender_kind","type","reply_to","mentions","due_at","reassigns"}`，`sender_kind` 是 `"person"` 或 `"bot"`，時間轉成 1.3 節的寫法。

**寄件者的帳號已經刪掉時**，資料庫那一列的寄件者是空的。只有網頁顯示訊息時，而且那一列是人發的，呼叫者才用標頭的 `sender` 補上這一欄。下面的步驟全部照做：第 3、4 步仍會用那一期名單裡的公鑰驗他的簽名，所以補上的一定是真正簽名的人。這幾種不補，照樣是 `row_mismatch`：資料庫寫的是另一個人；bot 的訊息沒有寄件者；bot 要執行的訊息。

依序：

1. 格式、版本、類型、大小。標頭同時有好幾個問題時：版本 → 欄位格式 → `unsupported_type` → `mentions` 和 `ct` 的大小。
2. `channel` 不是這個頻道 → `wrong_channel`。沒有那一期 → `unknown_epoch`。
3. 寄件者（`sender` 加 `device`）不在**那一期**的名單 → `sender_not_in_roster`。
4. 簽名不對 → `bad_signature`。
5. 標頭的 `grant` 跟手上那一期不同 → `grant_mismatch`。簽名已經驗過，所以這真的是某位成員用不同的名單寫的，寫的人以簽過的標頭為準，不是資料庫那一列。**最新一期**的話，網頁和 bot 都要暫停在那個頻道發言，請人比對頻道碼，確認後才繼續；較舊的期只標示，不擋發言。模組**不停用頻道**，否則任何一位成員用一則訊息就能讓所有人停用。
6. 標頭和資料庫那一列任何一欄不同，或 `sender_kind` 和名單的 `kind` 不同 → `row_mismatch`。
7. 解不開 → `decrypt_failed`。
8. 內容格式。先看欄位，再看 `files`，再看其他。

通過後得到內容、寄件者的 `kind`、這則是不是舊的一期（`stale`），以及 `verified`：寄件者在那一期的金鑰是自己核對過的那把是 `true`，不同是 `false`，沒核對過是 `null`。`false` 可能是他換過金鑰，也可能是假造的舊訊息，網頁要標示。網頁在看過新一期之後才第一次收到的舊期訊息，要標「晚到，無法確認」。

**bot 要執行之前再多查**（依序）：

9. 頻道已停用 → `forked`；自己已被移除 → `removed`。這項在第 1 步之前做。
10. 不是最新一期 → `stale_epoch`。
11. 自己的 `id` 不在 `mentions` → `not_addressed`。
12. 只聽人的 bot（`human_only`），寄件者是 bot → `human_only`。
13. `sent_at` 早於現在 7 天以上（含）→ `too_old`；晚於現在 1 天以上（含）→ `from_future`。
14. 這個寄件者（ref，也就是 `sender` 加 `device`）的這個 `id` 處理過 → `replay`。一定要連寄件者一起比：只比 `id` 的話，別的成員可以先用同一個 `id` 發一則，讓真正的任務被擋掉。

全部通過後先把寄件者的 ref、`id` 和 `sent_at` **存檔，再執行**。`sent_at` 超過 7 天的紀錄可以清掉，因為第 13 步會擋住它們。這靠電腦的時鐘：時鐘往前跳超過 7 天、清掉紀錄、又調回來的話，那幾天的任務可以被重送。

### 4.6 寄出時的檢查

- 停用（`forked`）、已移除（`removed`）、還沒有任何一期（`no_epoch`）時不能寄。
- 一律用最新一期。`mentions` 裡的每一個都要是目前名單裡的 bot，否則 `mention_not_in_roster`。
- 寄件前用同一套格式檢查，自己不合格的不送出。
- 重試時送同一個信封；換期後重送要重新加密，`id` 不變。

## 5. 伺服器要做的事

伺服器不能解密，但要擋掉不合規的寫入。這些是可用性和縱深防禦，裝置不依賴它們。

- 訊息 id 現在由資料庫產生，網頁沒有寫入 `messages.id` 的權限。端對端訊息的 id 有簽名，必須由裝置產生，所以資料庫要開放寫入這一欄，並檢查：只限端對端訊息、等於標頭的 `id`、不能跟既有的重複（主鍵已經保證）。bot 走的 `hub_send_message` 也要能收 id；同一個重送鍵再送時，回第一次的那則。
- `thread_root_id` 不是 `null` 的端對端訊息要拒絕。
- 訊息：`h` 解析後，`channel`、`id`、`sender`、`device`、`type`、`reply_to`、`mentions`、`due_at`、`reassigns` 要和要寫入的欄位、登入的身分一致；`epoch` 要是目前最新一期；`grant` 要是那一期的雜湊。套用 1.5 節的大小上限。各欄直接從 `h` 取，不另外收。
- 名單：每個頻道每一期只收一份（唯一鍵 `channel, epoch`），`epoch` 是目前加一，`prev` 相符，`issuer` 是登入的人而且在上一期可以管理，`wraps` 的 ref 和名單相同。名單和成員異動在同一個交易。
- `h`、`s`、`w` 原樣保存，不重新編碼。用 `jsonb` 存標頭會改變位元組，**`h` 只能存成文字**。
- 救援備份只能新增，只有本人讀得到。
- passkey 備份：只有本人讀得到，只能透過函式新增。檢查格式、`user` 是登入的人、`passkey` 是他自己的、個人金鑰是目前這一組。每支 passkey 在同一組個人金鑰下最多 5 份；滿了要指名換掉最舊的那份，否則拒絕。刪掉 passkey、刪掉帳號或換一組個人金鑰，備份就跟著刪掉。伺服器分不出一份備份打不打得開。
- 錯誤訊息和日誌不要帶信封。

## 6. 裝置要存的東西

每個頻道要存：頻道碼、接受過的每一期（`h` 和自己的鎖）、最新一期、待送的名單、停用和移除的狀態、bot 處理過的訊息（寄件者的 ref、id、時間）。兩個模組都提供 `save()` 和 `load()`；`load()` 會重新檢查鏈、鎖和 `key_id`，壞掉就報錯，不會默默從頭開始。

網頁另外有 `web/e2e/store.js`，把身分和這些存檔放進 IndexedDB。每份存檔有修訂編號，另一個分頁已經存過、或已經登出時，`saveChannel()` 丟出 `StaleError`：重新載入再做一次，剛才做出來的名單不要送出。`seal()` 不會存檔，所以**送出每則訊息之前**要先用 `isCurrent()` 確認沒有落後，否則會用換掉的舊金鑰發言。bot 電腦上怎麼存由連線程式決定。

passkey 的 PRF 結果和它的金鑰都不存。每次打開都要再按一次 passkey。

**登出**用 `signOut()`：帶入每個頻道的修訂編號，不是最新就丟出 `StaleError`，要重新載入再登出，以免留下過時的紀錄。已經登出的人再登出一次，原本的紀錄不變。紀錄裡有、但這次還沒加回本機的頻道，會原樣留下；`state` 是呼叫者做的，所以也要把那些頻道原本的期數、雜湊和核對紀錄帶進新的一份。它在同一個交易裡刪掉私鑰和頻道存檔，留下 `{"channels":[{"channel","stopped"}],"state"}`。`channels` 是這個人的端對端頻道，`stopped` 代表停用或已移除；`state` 是 2.4 節的狀態備份，已鎖住並簽名。不需要網路。下次登入時：

- `channels` 裡的頻道，在還原個人金鑰之前不能發言，伺服器說它是一般頻道也一樣。`stopped` 的要重新用頻道碼加入。
- `openState()` 打開留下的和伺服器的兩份，每個頻道取期數較新的那筆，做成頻道碼後 `join()`。同一期但 `grant` 不同，呼叫的程式就把那個頻道標成 `stopped`，要重新用頻道碼加入。
- `state` 打不開（換過個人金鑰）時，名單紀錄照全新裝置處理，但 `channels` **仍然有效**，那些頻道不會因此變成一般頻道。

`forget()` 連這份紀錄一起刪，之後和全新裝置一樣，分不出伺服器給的是不是舊名單。

這份存檔留在自己的裝置，不是交換格式，兩種語言的內容可以不同。存檔沒有頻道金鑰的明文，也沒有簽名。能**改**它的人可以讓裝置忘記停用狀態，也可以換掉整份名單和金鑰，之後就讀得到這台寄出的訊息。所以它要和私鑰一樣保護。只能**讀**它的人看得到名單、核對過誰和處理過的訊息 id。

## 7. 拒絕代碼

`malformed`、`unsupported_version`、`unsupported_type`、`unsupported_files`、`too_large`、`bad_key`、`bad_recovery_code`、`recovery_failed`、`bad_channel_code`、`rollback`、`forked`、`removed`、`wrong_channel`、`no_anchor`、`anchor_mismatch`、`fork`、`other_roster`、`epoch_gap`、`issuer_not_in_roster`、`bot_cannot_issue`、`not_allowed`、`bad_signature`、`prev_mismatch`、`fingerprint_mismatch`、`own_key_mismatch`、`no_wrap`、`unwrap_failed`、`key_id_mismatch`、`not_verified`、`grant_pending`、`not_in_roster`、`wrong_history`、`unknown_epoch`、`no_epoch`、`grant_mismatch`、`sender_not_in_roster`、`row_mismatch`、`decrypt_failed`、`stale_epoch`、`not_addressed`、`human_only`、`too_old`、`from_future`、`replay`、`mention_not_in_roster`。

代碼是介面的一部分：兩種語言對同一份輸入要給同一個代碼。只有這些代碼可以回報給伺服器，不要附上內容。

模組丟出的 `E2EError` 只有代碼，不附上原始錯誤（JavaScript 的 `cause`、Python 的 `__cause__` 和 `__context__`），因為 JSON 解析器的錯誤會引用一小段解密後的文字。

## 8. 接到功能時要做

連線程式已經接上（`connector/botdle.py` 的 `Secret`，測試在 `connector/tests/test_secret.py`）。接的時候要做到這三點：

1. **停止發言由呼叫端做。** 除了頻道已經停用（`forked`）或自己已被移除（`removed`），模組只拒絕收到的那一份，`seal()` 照樣能用。下面三種情況，網頁和 bot 都要自己停止在那個頻道發言，而且**每一種都要寫成測試**：
   - 收到 `other_roster`（3.3 節）。
   - 最新一期的訊息收到 `grant_mismatch`（4.5 節第 5 步）。
   - 伺服器說有新名單，但裝置收不下，不論原因（1.4 節）。
2. **連線程式的錯誤回報不能記錄區域變數。** 錯誤本身沒有內容，但發生錯誤時，函式的變數裡有明文和金鑰。Sentry 這類工具預設會一起送出，所以要關掉這項功能，或不用這類工具。
3. **`cryptography` 由 `botdle join`（或 `botdle key`）安裝**，放在 `~/.botdle/e2e/` 自己的資料夾，版本和雜湊用 `connector/requirements-e2e.txt`。這份清單和 `connector/botdle_e2e.py` 都打包在 `botdle.py` 裡（`connector/pack_e2e.py`），所以發佈的簽章也涵蓋它們。更新後清單變了，或 Python 換了版本，連線程式會在下次啟動時重裝；裝不起來時只有 🔒 頻道不能用。
