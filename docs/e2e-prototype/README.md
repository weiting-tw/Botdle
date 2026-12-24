# 端對端加密可行性原型

**正式的格式以 [`docs/e2e-format.md`](../e2e-format.md) 為準，和這裡有幾處不同**（電腦 id、補齊長度、名單人數上限等）。這份原型保留當時的做法，只修正檢查上的漏洞。

**這是用來回答「做不做得到」的原型，不可直接用於正式環境。** 沒有經過資安審查，狀態只放在記憶體，也沒有接上 Botdle 的任何程式。

## 證明了什麼

瀏覽器的 WebCrypto（JS）與 Python 連接器能用同一份協定：

- 互相加解密頻道訊息與附件，兩個方向都可以（含中文與 emoji）
- 讓兩個人和一個機器人共用頻道金鑰；移除其中一個並換金鑰後，被移除的讀不到新訊息，其他人不受影響
- 新成員預設讀不到加入前的訊息，另外給舊金鑰後才讀得到
- 擋下竄改、冒名、重放、退回舊金鑰、伺服器換掉公鑰或頻道金鑰、把機器人說成人
- 只有管理者能改名單；第一次加入只接受事先指定的那一份通知
- 看到互相矛盾的名單（分岔）時停用頻道
- 換掉某人的公鑰、補發舊金鑰
- 用復原碼在全新環境取回身分，再從加密的個人狀態備份接回頻道並讀舊訊息
- 對同一份格式錯誤的輸入，兩種語言給出相同的結果
- 伺服器手上的資料找不到明文、頻道金鑰、私鑰、附件金鑰或復原碼

只使用標準演算法：P-256 的 HPKE（RFC 9180，HKDF-SHA256、AES-256-GCM）、ECDSA P-256/SHA-256、AES-256-GCM、HKDF-SHA256。

## 怎麼跑

在 repo 根目錄：

```sh
bash docs/e2e-prototype/run.sh
```

它會在本目錄建立 `.venv` 與 `node_modules`（不進版控）、安裝鎖定版本的套件，再跑全部測試。用 `PYTHON=/usr/bin/python3` 可指定 Python；參數會轉給測試，例如 `-v` 或 `IssuerJsOthersPython.test_recovery_code`。

選用（先跑過 `run.sh`）：

```sh
docs/e2e-prototype/.venv/bin/python docs/e2e-prototype/browser_proof.py chrome webkit   # 真實瀏覽器，限 macOS；webkit 需要 swiftc
node docs/e2e-prototype/bench.mjs
docs/e2e-prototype/.venv/bin/python docs/e2e-prototype/bench.py
```

## 檔案

| 檔案 | 用途 |
|---|---|
| `e2e.mjs`、`e2e.py` | 同一份協定的兩個實作 |
| `test_e2e.py` | 測試；每個人是一個獨立程序，由 `worker.mjs` 或 `worker.py` 扮演 |
| `rfc9180-vectors.json` | 官方測試向量 |
| `malformed-vectors.json` | 283 筆格式測試，兩種語言共用；其中 4 筆是應該看得懂的對照組 |
| `browser.html`、`browser.mjs`、`browser_proof.py`、`webkit_runner.swift` | 瀏覽器實測 |
| `bench.mjs`、`bench.py` | 效能與大小 |

## 協定規則

### 金鑰通知（grant）

- 發行者必須是前一代名單裡的人，而且 `manage` 為 true。一般成員不能發任何通知，連移除自己也不行。
- 第一次加入用 `new Channel(identity, channel, { pins, anchor })`。`anchor = { epoch, hash }` 是那份通知的代數與標頭雜湊，必須從伺服器以外的管道取得；建立頻道的人用自己剛做好的那份。只核對過某人的指紋並不夠。
- 之後每一代都要接在手上那一代後面。`pins`（id → 指紋）裡有的成員，每份通知都會比對公鑰；某人換金鑰後，其他人要重新核對並更新 `pins` 才能接受。
- 以下情況算分岔，頻道停用：管理者簽了同一代的另一份通知；管理者簽的下一代接在別的雜湊後面；目前成員簽的訊息帶著不同的通知雜湊。簽章不成立時只拒絕、不停用，伺服器或外人不能藉此癱瘓頻道。
- 重新核對後，機器人要帶著原本處理過的 id 清單（`seen`），否則做過的任務可以被重送。
- 停用後不能送出、接受通知、交出舊金鑰、存狀態，機器人也不再處理訊息；已收到的仍可閱讀。重新核對後，用新的 `anchor` 建一個新的 `Channel` 才能恢復。
- 重複收到同一份通知回 `rollback`，同時收到兩份時也一樣，只有一份會成功。

### 訊息

- 標頭帶有該代通知的雜湊（`grant`）。
- 機器人用 `open(row, { once: true })` 處理訊息：自己的 id 必須在簽過的 `mentions` 裡，同一個寄件者的同一個 id 只處理一次。

### 舊金鑰（history）

- 只有管理者能給，而且收件者必須與目前名單裡的那一筆完全相同。給的人自己要直接收過那一代的金鑰。
- 只能從手上最舊的一代往前接一代：頻道要相同、代數剛好少一，而且雜湊等於下一代標頭的 `prev`。
- 舊通知裡原本就有給自己的金鑰時，不需要別人補發，例如換新裝置後往回讀。

### 個人狀態備份

`sealState` 把版本號與各頻道的錨點、指紋用 HPKE 封給自己的公鑰，再用自己的簽章金鑰簽整份密文。伺服器也能封資料給這把公鑰，所以真偽只看簽章。版本比這台裝置看過的舊就回 `rollback`。

### 位元組格式

- `framed(標籤, 各段…)` = 標籤（ASCII）+ `0x00` + 每段前面加 4 位元組長度（big endian）。簽章、指紋、HPKE info、HKDF info 都用它，每種用途各有標籤。唯一例外是訊息 AAD：標籤 + `0x00` + 標頭位元組，不加長度。
- 指紋涵蓋 id、kind 與兩把公鑰。
- 包裹好的金鑰是 `enc（65 位元組）|| ct`，共 113 位元組。
- base64url 不補 `=`，且只接受唯一的標準寫法。
- JSON 物件的欄位必須剛好齊全，不多不少（伺服器的訊息列可以有額外欄位）；不接受 NaN、無限大、落單的 surrogate、超過 32 層的巢狀。數字依 JS 規則解讀，所以 `1.0` 等於 `1`。欄位重複時以最後一個為準。不符合一律回 `malformed`。

## 量測結果

2026-12-24，Apple M4、macOS 26.6.2、Node 26.8.1、cryptography 51.0.1、hpke 1.1.10。量測時機器有其他負載，每項跑三次。

| 驗證簽章並解密（每則 500 位元組） | 650 則 | 20,000 則 |
|---|---|---|
| Node，逐則 | 123–130 ms | 4.02–4.04 秒 |
| Node，每批 100 則同時 | 95–96 ms | 2.96–3.03 秒 |
| Python 3.15.2 | 45–47 ms | 1.41–1.47 秒 |
| Python 3.9.6 | 56–59 ms | 1.73–1.79 秒 |

- 500 位元組訊息的信封（JSON）是 1,189 位元組，多 689；不含伺服器自己那幾個明文欄位。
- 17 個收件者的金鑰通知是 9,631 位元組。
- 這些是 Node 與 Python 的數字，沒有量瀏覽器或手機。

### 測試環境

- 測試在 Python 3.9.6 與 3.15.2 全數通過；Python 3.15.2 另以 cryptography 48.0.1（Intel Mac 能用的最後一版）跑過。
- `requirements.txt` 已確認在 Python 3.9–3.15 × macOS arm64/x86_64、Linux x86_64/aarch64（glibc）都能找到雜湊相符的 wheel。這只代表裝得起來，沒有在 Linux 或 Intel Mac 上實際執行。
- 瀏覽器：Chrome 159（headless）與系統內建 WebKit（macOS 26.6.2 的 WKWebView）都通過：產生身分、把不可匯出的私鑰存進 IndexedDB、重新載入、整個關掉再開、讀回、與 Python 互通。

### 官方測試向量

RFC 9180 內文的 P-256 + HKDF-SHA256 範例沒有搭配 AES-256-GCM 的，所以用了兩筆：AES-128-GCM（內文 A.3），以及 RFC 所引用的官方 `test-vectors.json` 裡完全相同組合的 AES-256-GCM。來源固定在 [`cfrg/draft-irtf-cfrg-hpke@5f503c5`](https://github.com/cfrg/draft-irtf-cfrg-hpke/blob/5f503c564da00b0687b3de75f1dfbdfc4079ad31/test-vectors.json)。

官方向量都帶 aad，而 Python 套件的公開 API 不支援，因此 Python 端只在這個測試呼叫套件內部的 `_decrypt_with_aad`。`e2e.py` 沒有用到它。

## 沒有證明什麼

- iPhone、iPad 實機，以及 Safari 應用程式本身。WKWebView 用同一套系統 WebKit，但不等於 Safari；IndexedDB 被系統清掉、無痕模式等情況也沒測。WebKit 實測還用了非公開回呼提供臨時主金鑰，以免動到使用者的鑰匙圈，所以沒測到正常的鑰匙圈流程。
- 網頁本身可信。伺服器若送出惡意的 JS，這個設計擋不住。
- 狀態保存。`latest`、`seen`、`forked` 只在記憶體，正式版要存下來，否則重開後擋不住倒退與重放，也會忘記已經停用。
- 多裝置、同時換金鑰、大量頻道、私鑰外洩後的處理。

### 已知限制

- 被移除的人仍能讀移除前的訊息，已拿到的金鑰收不回來。
- 被移除的人若能把資料寫進伺服器，可用舊的一代造出「像是移除前」的訊息，收件端會接受（`test_removed_member_can_backdate_into_old_epoch`）。正式版的伺服器必須拒絕寫入舊的一代，收件端也應標示晚到的舊一代訊息。
- 被移除的**管理者**若與伺服器聯手，仍能讓還沒看過真通知的人接受他的假通知；要等到看見真的通知，或看見目前成員帶著不同雜湊的訊息，才會停用（`test_removed_manager_fork_is_accepted_until_real_grant_or_message_seen`）。如果伺服器一直扣住這兩者，就不會發現；若假名單把對方踢掉，對方的訊息只會被拒絕，也不會觸發停用。成員之間要能用別的管道核對目前這一代的雜湊。
- 任何目前成員（包括機器人）都能簽一則雜湊不符的訊息讓頻道停用；當過管理者的人也能對他任內的下一代另簽一份，達到同樣效果。這只會造成停擺，不會洩漏內容。
- 兩位管理者同時換金鑰也會造成分岔，而且落選的那份一直是有效簽名，惡意的伺服器可以日後拿來用。誠實的伺服器要保證每一代只收一份；管理者的裝置對同一代只能簽一次，重試時送同一份。原型沒有實作這項。
- 伺服器可以扣住通知或訊息不送，收件端不會知道。
- 錨點等於完全信任給你錨點的人。
- 全新裝置沒有「看過的最新版本」，伺服器給一份舊的狀態備份時無法發現。
- 錯過中間某一代、或被移除後又加回來的人，要重新取得錨點。
- 伺服器看得到誰、何時、在哪個頻道、提及誰、回覆哪則、每一代的名單，以及訊息與附件的大小。

## 更新相依套件

`requirements.txt` 由下列輸入產生（`uv pip compile --universal --python-version 3.9.2 --only-binary :all: --generate-hashes`）：

```
cryptography>=48.0.1,<49 ; sys_platform == "darwin" and platform_machine == "x86_64"
cryptography>=51.0.1 ; sys_platform != "darwin" or platform_machine != "x86_64"
```
