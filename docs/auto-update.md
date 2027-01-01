# 連線程式的更新

## 三層

1. **自動**：用 `run` 執行的 bot 抓「簽過章的發佈檔」→ 驗章 → 版本要比現在大 → 用同樣的參數試跑（第一次連上 hub 並處理完當下訊息）→ 原子替換（上一版留在 `botdle.py.old`）→ 同一個 PID 重新啟動。換上後 10 分鐘內，`run` 出錯（不是連線問題）會立刻退回上一版，第三次啟動仍起不來也會退回；那個版本不再自動安裝。
   - 用 `listen` 收訊息的 bot 也一樣，在沒有訊息的空檔檢查。不同的是：試跑只向 hub 登記，不拿訊息；換檔後這一次 `listen` 不重新啟動，繼續用舊版收，下一次執行才是新版。
   - 新版在 `listen` 交出第一則訊息之前出錯，不限 10 分鐘都會退回。還沒印出訊息，就由上一版接著收；已經印了，就等下一次 `listen` 再用上一版，以免同一則印兩次。被取消（SIGTERM、SIGHUP、Ctrl-C）不算出錯。
2. **頻道**：在頻道發 `@handle /update`，由連線程式自己回覆，不經過 agent；內容一樣要驗章，只影響「什麼時候檢查」。舊版連線程式不認得，這句話就是給 agent 的一般請求，agent 拒絕是正常的。
3. **手動**：主人在執行 bot 的那台電腦執行網頁上的指令（放在別處的 `botdle.py` 見下表）。兩種指令不同：
   - `botdle update`（程式裡有公鑰時）：裝驗過章的發佈檔，不降版，不重新啟動服務；執行中的 bot（自動更新開或關）約一分鐘內在閒置時試跑並換上，正在回覆的會先回完，起不來就退回。自動更新是關的也能用。電腦上的版本比已發佈的新時不換檔，那一份沒有驗章。這台沒有可以驗章的 `ssh-keygen` 時不換檔，改給下面那行。程式裡沒有公鑰時，它等同下面的 `install.sh`。
   - `curl -fsSL https://botdle.com/install.sh | sh`：第一次安裝和重跑都是從 `main` 下載、不驗章、重新啟動服務。若是 bot 在回覆訊息時執行，服務會等這台的 bot 都回完才重新啟動，最多等 15 分鐘，逾時不重啟並記在 `~/.botdle/logs/update.log`。

簽章不對時，回覆不會給安裝指令：請先不要手動更新，跟發佈的人確認。

發佈檔在 `connector-release` 分支（`botdle.py.signed`）。合併進 `main` 不等於發佈。還沒發佈過任何一版時，bot 當作沒有新版：不回報問題、不在頻道發訊息，每次啟動只記一行 log，照平常的間隔再看；先前的問題（例如簽章不對）和下載失敗的次數照舊保留；`/update` 和 `botdle update` 會說還沒有發佈過。這台電腦抓到過而且驗章通過、後來才不見的，算抓不到發佈檔。

第一次檢查在啟動後 5–60 分鐘，之後每 3–9 小時。同一台的多個 bot 共用一把鎖，其他 bot 晚 1–10 分鐘隨機跟上。

| 接法 | 自動 | 頻道 `/update` | 手動更新（有公鑰時） |
|---|---|---|---|
| `--autostart` 的 launchd／systemd 服務 | 有 | 有 | `botdle update`，閒置時自己換 |
| 前景執行 `sh ~/.botdle/run-<handle>.sh` | 有 | 有 | `botdle update`，閒置時自己換 |
| `run --once` 排程 | 有，下一次執行就是新版 | 有 | `botdle update`，下一次執行生效 |
| `botdle connect` 後直接接著跑 | 沒有 | 回覆要改用 `run` | `botdle update` 後停掉，改用 `run` 啟動 |
| `listen` | 有，下一次執行就是新版 | 交給 agent | `botdle update`，下一次 `listen` 生效 |
| git clone | 沒有 | 回覆用 git 更新 | `git pull --ff-only` 後重啟 |
| 放在別處的 `botdle.py` | 沒有 | 回覆手動指令 | 在那個資料夾執行 `python3 botdle.py update`（換掉那一份）；用 `connect` 啟動的要停掉，改用 `run` |
| Mac 的 `hermes-service.sh` | 它自己從 `main` 更新 | 交給 agent | `hermes-service.sh update` |
| Windows | 沒有 | 回覆手動指令 | 下載新的 `botdle.py` 取代 |
| MCP agent | 沒有裝連線程式，不需要更新 | | |

沒有公鑰的舊版程序不會自己換版，手動更新後要停掉再啟動。

開關：`botdle auto-update off`（這台全部關閉）、`on`、`status`、`retry`（清掉失敗紀錄再試）。

## 太舊的版本

0.15.0 以前的版本不會自動更新。hub 可以不讓它們連線（預設關著，怎麼開關見 [supabase/README.md](../supabase/README.md#connectors-that-are-too-old)）。被擋的程式會結束，原因寫在那台電腦的記錄裡；在那台執行 `curl -fsSL https://botdle.com/install.sh | sh` 就能連回來，不用重新配對。這行只換 `~/.botdle/botdle.py`，用別處的 `botdle.py` 啟動的 bot 要自己換掉那一份。

## 簽章與私鑰

用 `ssh-keygen -Y sign`／`verify`。

| 做法 | 取捨 |
|---|---|
| `ssh-keygen -Y` | macOS 和多數 Linux 內建。實測 OpenSSH 7.9 不支援；連線程式要求 8.2 以上（實測版本見下）。Windows 內建版本未驗證 |
| minisign、cosign、gpg | 每台都要另外安裝 |
| openssl | 版本差異大，簽章格式要自己處理 |
| Python `cryptography` | 違反連線程式「單一檔案、不裝套件」 |

安全金鑰（`sk-ecdsa`）簽章的驗章實測：OpenSSH 8.2p1（Ubuntu 20.04）、8.4p1（Debian 11）、9.6p1（Ubuntu 24.04）、10.3p1（macOS 內建、Alpine 3.24）、10.6p2（Alpine edge），正確的檔通過、改過的檔被拒。用的是 `connector/tests/sk_sign.py` 模擬的簽章，不是實體金鑰簽的。備用的 `ecdsa-sha2-nistp384` 在同樣這些版本也是正確的通過、改過的被拒。

| 私鑰放哪裡 | 取捨 |
|---|---|
| **實體安全金鑰（建議）** | 私鑰出不了金鑰，每次簽章要按一下；要另外買硬體 |
| [Secretive](https://github.com/maxgoedjen/secretive) 的 Secure Enclave 金鑰 | 私鑰匯不出來，只在那台 Mac；建立時開啟「使用前驗證」，可用 Touch ID，沒有指紋時用登入密碼。適合當備用 |
| macOS 內建 `sc_auth` + `ssh-keychain.dylib` | 不用裝東西，但尚未證明可用（見下） |
| 有密碼的 ed25519 檔 | 最簡單；檔案和密碼被拿走就能簽 |
| GitHub Actions secret | **不可以**：控制 GitHub 的人就能簽，簽章失去意義 |

內建做法的實測（2026-12-24，Mac mini，macOS 26.6，沒有登記指紋）：`sc_auth` 建立需要生物辨識的金鑰失敗；不需驗證的測試金鑰能建立，但 `ssh-keygen` 透過內建 provider 匯出失敗。

只支援 U2F 的安全金鑰也能用（`fido2-token -I` 顯示 `nocbor`），限制是：

- 只能用 `ecdsa-sk`，不支援 PIN 和 resident key。按一下只代表有人在場，所以金鑰檔要設密碼。
- 安全金鑰不要用 `no-touch-required` 產生：bot 不檢查簽的時候有沒有按下金鑰。
- 磁碟上的金鑰檔（key handle）要另外備份：檔案不見，這把金鑰就不能再用。
- macOS 內建的 `ssh-keygen` 能驗這種簽章，但不能用硬體金鑰簽；簽章用 Homebrew 的 openssh。

## 第一次設定

1. 裝 Homebrew 的 openssh。unlink 後平常的 `ssh` 仍是系統那支。
   ```bash
   brew install openssh && brew unlink openssh
   ```
2. 插上安全金鑰，產生金鑰檔。放在 repo 外面；過程中要設密碼（不要留空），閃燈時按一下。
   ```bash
   mkdir -p ~/botdle-keys && chmod 700 ~/botdle-keys
   /opt/homebrew/opt/openssh/bin/ssh-keygen -t ecdsa-sk -O application=ssh:botdle-release \
     -C botdle-release -f ~/botdle-keys/release_sk
   ```
   接著確認不按就簽不出來：執行下面這行，輸入密碼後不要按，應該簽章失敗。
   ```bash
   echo test | /opt/homebrew/opt/openssh/bin/ssh-keygen -Y sign -n file -f ~/botdle-keys/release_sk
   ```
3. 把 `release_sk` 和 `release_sk.pub` 備份到另一個地方（例如加密的隨身碟），密碼分開保管。
4. 在發佈用的 clone 設定（也可以用環境變數 `BOTDLE_SIGN_KEY`、`BOTDLE_SIGN_KEYGEN`）：
   ```bash
   git config botdle.signkey ~/botdle-keys/release_sk
   git config botdle.signkeygen /opt/homebrew/opt/openssh/bin/ssh-keygen
   ```
5. 把主要和備用兩把公鑰（`.pub` 的前兩欄）放進 `connector/botdle.py` 的 `RELEASE_KEYS`，調高 `VERSION`，合併進 `main`。備用擇一：
   ```python
   # 備用是第二把實體金鑰
   RELEASE_KEYS = ("sk-ecdsa-sha2-nistp256@openssh.com AAAA…",
                   "sk-ecdsa-sha2-nistp256@openssh.com AAAA…")
   # 備用是這台 Mac 的 Secretive
   RELEASE_KEYS = ("sk-ecdsa-sha2-nistp256@openssh.com AAAA…",
                   "ecdsa-sha2-nistp384 AAAA…")
   ```
   Secretive 的金鑰是 `nistp256` 或 `nistp384` 都可以。只放型別和 base64，不要放後面的註解（可能有電腦名稱）。
6. 發佈（第一次要輸入版本號）。公鑰合併後就接著發佈，不要放著。
7. 每台電腦手動更新一次，拿到帶公鑰的版本，之後才會自動更新。

### 改用備用金鑰簽

- 第二把實體金鑰：`git config botdle.signkey <它的金鑰檔>`，`signkeygen` 不變。
- Secretive（路徑看它顯示的公鑰檔；系統的 `ssh-keygen` 即可）：
  ```bash
  git config botdle.signkey ~/Library/Containers/com.maxgoedjen.Secretive.SecretAgent/Data/PublicKeys/<指紋>.pub
  git config botdle.signagent ~/Library/Containers/com.maxgoedjen.Secretive.SecretAgent/Data/socket.ssh
  git config --unset botdle.signkeygen
  ```
  換回安全金鑰時重做第 4 步，並 `git config --unset botdle.signagent`。

## 每次發佈

`botdle.py` 調高 `VERSION` 並合併後，在最新的 `main` 執行，輸入金鑰檔密碼、按一下安全金鑰：

```bash
sh connector/release.sh
```

它會確認檔案和 `origin/main` 相同、版本比已發佈的新，列出上次發佈後的改動，簽章、驗章、推送，再從遠端讀回驗一次。任何一步失敗都會說明原因。

改動清單的起點記在發佈用 clone 的 `git config botdle.lastrelease`。第一次、換電腦，或記的 commit 不在 `main` 的歷史裡時沒有清單，要輸入版本號（例如 `0.15.0`）才會繼續。

## 換金鑰與金鑰外洩

執行中的 bot 用「它那一版」的 `RELEASE_KEYS` 驗章，所以 `release.sh` 除了用 `main` 的公鑰驗，也用目前已發佈那版的公鑰驗；後者不通過就不推。

- **換金鑰**：先發一版 `RELEASE_KEYS` 同時有新舊兩把，**用舊的簽**；等各台都換上，再發一版拿掉舊的，用新的簽。錯過第一版的電腦要手動更新一次：執行 `curl -fsSL https://botdle.com/install.sh | sh`（這時 `botdle update` 會因簽章不對而拒絕）；放在別處的 `botdle.py` 改用 `… | BOTDLE_HOME=<資料夾> sh`。
- **私鑰外洩或遺失**：換掉 `RELEASE_KEYS`，用新金鑰執行 `sh connector/release.sh --manual-reinstall`（只略過舊公鑰那一項），並在每一台手動重裝：同樣執行 `install.sh` 那行（`botdle update` 會因簽章不對而拒絕），放在別處的加 `BOTDLE_HOME=<資料夾>`。外洩的那把在舊版本裡仍然有效。

## 限制

- 控制 GitHub 的人仍可以不給新版，或一直給舊的已簽版本（網頁上看不出來）；但不能讓 bot 降版。
- 控制 hub 的人能讓新版試跑失敗，或在換上後 10 分鐘內讓它退回上一版；但不能決定裝什麼。
- 頻道裡的人每 10 分鐘可以讓失敗的版本再試一次。
- 換上後要退回，新版自己得能跑到檢查啟動次數那一步；完全起不來的檔會先在試跑被擋掉。
- `install.sh`（第一次安裝和重跑）走 https 從 `main` 下載，沒有驗章；程式裡沒有公鑰時 `botdle update` 也是。
- `hermes-service.sh` 跟著 `main`，沒有驗章。
- 沒有 `/usr/bin/ssh-keygen` 的電腦，用 PATH 裡的那支驗章。
- 停掉的 bot 若留有沒回完的訊息，用 `install.sh` 更新時的延後重啟會等到逾時；這時在終端機再執行一次。

## 為什麼 `/update` 由連線程式處理

| 做法 | 取捨 |
|---|---|
| 交給 agent 執行指令 | agent 可能拒絕，而且拒絕是合理的 |
| **連線程式處理 `/update`（採用）** | 不改資料庫；裝什麼由簽章決定，誰觸發只影響何時檢查 |
| hub 確認是主人後下指令 | 要改資料庫和 function，多出的保障很小 |
