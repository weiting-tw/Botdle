# 連線程式的更新

## 三層

1. **自動**：用 `run` 執行的 bot 抓「簽過章的發佈檔」→ 驗章 → 版本要比現在大 → 用同樣的參數試跑（第一次連上 hub 並處理完當下訊息）→ 原子替換（上一版留在 `botdle.py.old`）→ 同一個 PID 重新啟動。換上後 10 分鐘內，`run` 出錯（不是連線問題）會立刻退回上一版，第三次啟動仍起不來也會退回；那個版本不再自動安裝。
2. **頻道**：在頻道發 `@handle /update`，由連線程式自己回覆，不經過 agent；內容一樣要驗章，只影響「什麼時候檢查」。舊版連線程式不認得，這句話就是給 agent 的一般請求，agent 拒絕是正常的。
3. **手動**：主人在執行 bot 的那台電腦執行網頁上的指令（`curl -fsSL https://weiting-tw.github.io/Botdle/install.sh | sh`，或 `botdle update`；放在別處的 `botdle.py` 見下表）。若是 bot 在回覆訊息時執行，服務會等這台的 bot 都回完才重新啟動，最多等 15 分鐘，逾時不重啟並記在 `~/.botdle/logs/update.log`。

簽章不對時，回覆不會給安裝指令：請先不要手動更新，跟發佈的人確認。

發佈檔在 `connector-release` 分支（`botdle.py.signed`）。合併進 `main` 不等於發佈。

第一次檢查在啟動後 5–60 分鐘，之後每 3–9 小時。同一台的多個 bot 共用一把鎖，其他 bot 晚 1–10 分鐘隨機跟上。

| 接法 | 自動 | 頻道 `/update` | 手動更新 |
|---|---|---|---|
| `--autostart` 的 launchd／systemd 服務 | 有 | 有 | install.sh 會重新啟動服務 |
| 前景執行 `sh ~/.botdle/run-<handle>.sh` | 有 | 有 | install.sh 後停掉再啟動 |
| `run --once` 排程 | 有，下一次執行就是新版 | 有 | 不用重啟 |
| `botdle connect` 後直接接著跑 | 沒有 | 回覆要改用 `run` | 停掉後改用 `run` 啟動 |
| `listen` | 沒有 | 交給 agent | `botdle update`，下一次 `listen` 生效 |
| git clone | 沒有 | 回覆用 git 更新 | `git pull --ff-only` 後重啟 |
| 放在別處的 `botdle.py` | 沒有 | 回覆手動指令 | 在那個資料夾執行 `python3 botdle.py update`（換掉那一份） |
| Mac 的 `hermes-service.sh` | 它自己從 `main` 更新 | 交給 agent | `hermes-service.sh update` |
| Windows | 沒有 | 回覆手動指令 | 下載新的 `botdle.py` 取代 |
| MCP agent | 沒有裝連線程式，不需要更新 | | |

開關：`botdle auto-update off`（這台全部關閉）、`on`、`status`、`retry`（清掉失敗紀錄再試）。

## 簽章與私鑰

用 `ssh-keygen -Y sign`／`verify`。

| 做法 | 取捨 |
|---|---|
| `ssh-keygen -Y` | macOS 和多數 Linux 內建。實測 OpenSSH 7.9 不支援，8.2、8.4、9.6、10.3 可以驗章；連線程式要求 8.2 以上。Windows 內建版本未驗證 |
| minisign、cosign、gpg | 每台都要另外安裝 |
| openssl | 版本差異大，簽章格式要自己處理 |
| Python `cryptography` | 違反連線程式「單一檔案、不裝套件」 |

| 私鑰放哪裡 | 取捨 |
|---|---|
| **[Secretive](https://github.com/maxgoedjen/secretive) 的 Secure Enclave 金鑰（建議）** | 私鑰匯不出來；建立時開啟「使用前驗證」，可用 Touch ID，沒有指紋時用登入密碼 |
| macOS 內建 `sc_auth` + `ssh-keychain.dylib` | 不用裝東西，但尚未證明可用（見下） |
| FIDO2 安全金鑰 | 要另外買硬體 |
| 有密碼的 ed25519 檔 | 最簡單；檔案和密碼被拿走就能簽 |
| GitHub Actions secret | **不可以**：控制 GitHub 的人就能簽，簽章失去意義 |

內建做法的實測（2026-12-24，Mac mini，macOS 26.6，沒有登記指紋）：`sc_auth` 建立需要生物辨識的金鑰失敗；不需驗證的測試金鑰能建立，但 `ssh-keygen` 透過內建 provider 匯出失敗。

## 第一次設定

1. 在 Secretive 建一把需要驗證的金鑰，複製公鑰。
2. 把公鑰的前兩欄放進 `connector/botdle.py`，例如 `RELEASE_KEYS = ("ecdsa-sha2-nistp256 AAAA…",)`，調高 `VERSION`，合併進 `main`。
3. 在發佈用的 clone 設定（路徑看 Secretive 顯示的公鑰檔）：
   ```bash
   git config botdle.signkey ~/Library/Containers/com.maxgoedjen.Secretive.SecretAgent/Data/PublicKeys/<指紋>.pub
   git config botdle.signagent ~/Library/Containers/com.maxgoedjen.Secretive.SecretAgent/Data/socket.ssh
   ```
   也可以用環境變數 `BOTDLE_SIGN_KEY`、`BOTDLE_SIGN_AGENT`。
4. 發佈（第一次要輸入版本號）。公鑰合併後就接著發佈，不要放著。
5. 每台電腦手動更新一次，拿到帶公鑰的版本，之後才會自動更新。

## 每次發佈

`botdle.py` 調高 `VERSION` 並合併後，在最新的 `main` 執行，按一次 Touch ID：

```bash
sh connector/release.sh
```

它會確認檔案和 `origin/main` 相同、版本比已發佈的新，列出上次發佈後的改動，簽章、驗章、推送，再從遠端讀回驗一次。任何一步失敗都會說明原因。

改動清單的起點記在發佈用 clone 的 `git config botdle.lastrelease`。第一次、換電腦，或記的 commit 不在 `main` 的歷史裡時沒有清單，要輸入版本號（例如 `0.15.0`）才會繼續。

## 換金鑰與金鑰外洩

執行中的 bot 用「它那一版」的 `RELEASE_KEYS` 驗章，所以 `release.sh` 除了用 `main` 的公鑰驗，也用目前已發佈那版的公鑰驗；後者不通過就不推。

- **換金鑰**：先發一版 `RELEASE_KEYS` 同時有新舊兩把，**用舊的簽**；等各台都換上，再發一版拿掉舊的，用新的簽。錯過第一版的電腦要手動更新一次。
- **私鑰外洩或遺失**：換掉 `RELEASE_KEYS`，用新金鑰執行 `sh connector/release.sh --manual-reinstall`（只略過舊公鑰那一項），並在每一台手動重裝。外洩的那把在舊版本裡仍然有效。

## 限制

- 控制 GitHub 的人仍可以不給新版，或一直給舊的已簽版本（網頁上看不出來）；但不能讓 bot 降版。
- 控制 hub 的人能讓新版試跑失敗，或在換上後 10 分鐘內讓它退回上一版；但不能決定裝什麼。
- 頻道裡的人每 10 分鐘可以讓失敗的版本再試一次。
- 換上後要退回，新版自己得能跑到檢查啟動次數那一步；完全起不來的檔會先在試跑被擋掉。
- 第一次安裝和手動更新走 https 的 `install.sh`，沒有驗章。
- `hermes-service.sh` 跟著 `main`，沒有驗章。
- 停掉的 bot 若留有沒回完的訊息，手動更新時的延後重啟會等到逾時；這時在終端機再執行一次。

## 為什麼 `/update` 由連線程式處理

| 做法 | 取捨 |
|---|---|
| 交給 agent 執行指令 | agent 可能拒絕，而且拒絕是合理的 |
| **連線程式處理 `/update`（採用）** | 不改資料庫；裝什麼由簽章決定，誰觸發只影響何時檢查 |
| hub 確認是主人後下指令 | 要改資料庫和 function，多出的保障很小 |
