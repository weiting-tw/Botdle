# 刪除帳號：經營者的操作步驟

給有 Supabase 專案權限的人用。設計和理由在 [design/account-deletion.md](design/account-deletion.md)。

**法定期限：** 收到刪除申請後 30 天內要答覆（個人資料保護法第 13 條）。必要時可以延長一次，最多 30 天，要寫信說明原因。

## 1. 收到申請

1. **記下收到的日期**，算出 30 天的期限。
2. **確認是本人。** 信要從登入 Botdle 的 email 寄來。寄件人可以偽造，所以要**回信到那個 email**，請對方回覆確認，收到才算數。不要請對方寄身分證件。
3. **等 7 天再刪**，回信告訴對方日期，期間可以取消。

## 2. 看會刪掉什麼

```bash
export SUPABASE_URL=https://<專案>.supabase.co
```

```bash
read -rs SUPABASE_SECRET_KEY && export SUPABASE_SECRET_KEY
```

貼上 secret key 再按 Enter，畫面不會顯示，也不會留在指令紀錄裡。

```bash
python3 scripts/delete-account.py someone@example.com
```

這一步只讀資料。照結果處理：

| 結果 | 怎麼做 |
|---|---|
| `owns …: 0 other people` | 工作區會一起刪掉。在回信裡列出名稱，請對方確認 |
| `owns …: 2 other people` | 請對方決定要不要刪。要刪就**先通知所有成員**，給他們時間保存資料。現在還不能轉移工作區 |
| `stays … messages` | 留在別人工作區的訊息，會去掉姓名。對方要求刪特定內容時，另外處理 |
| `stop … end-to-end encrypted` | 見第 5 節 |

## 3. 刪除

**不能復原。** 每個要刪的工作區都要寫出編號：

```bash
python3 scripts/delete-account.py someone@example.com --delete --workspace <工作區編號>
```

有兩個以上就每個寫一次 `--workspace`；漏了哪個，指令會停下來，寫出它的編號和名稱。裡面還有別人的工作區，改用 `--shared-workspace <編號>`。指令會請你再輸入一次 email。

### 中途停下來

已經刪掉的不會回來，剩下的再跑一次就會接著做。畫面出現 `The account stays closed to changes` 時，帳號還在、也還能登入，但本人不能建立或加入工作區、改名字、接 bot。**不要停在這裡，要刪完或取消。**

| 畫面 | 怎麼做 |
|---|---|
| `account_busy`、`deadlock detected` | 剛好有別的操作在改同一個工作區，指令已經自己重試過。等一下再跑一次 |
| `invite_admin` | 這個帳號負責管理註冊邀請碼。先在資料庫把 `private.invite_settings` 的 `admin_user_id` 換成別人 |
| `workspace_owned`、`workspace_shared` | 照第 2 節確認後，補上工作區編號 |
| `no such account` | 帳號已經刪了，改用帳號編號再跑一次，把最後一步做完 |
| 其他 | 先解決畫面上的問題，再跑同一個指令 |

### 取消

**先停掉刪除，再取消。** 刪除指令還在跑時（包括別人的電腦上），先按 `Ctrl+C` 停掉，確定停了再執行：

```bash
python3 scripts/delete-account.py someone@example.com --cancel
```

- 帳號馬上恢復正常，本人不用重新登入。用 OAuth 接的 agent 要重新登入。
- **已經刪掉的不會回來：** 他的工作區和裡面的檔案、在別人工作區的成員資格、他接的 bot。要請工作區的人重新邀請他，bot 也要重新連線。
- 中途停下來，就再跑一次同一個指令，把剩下的檔案刪完。放在 R2 的由每小時的清理刪。
- 顯示 `account_gone` 表示帳號已經刪了，不能取消，改成把刪除做完。

之後要再刪，從第 2 節重新開始。

**顯示 `Not finished: … files in R2` 時還沒刪完。** 檔案放在 Cloudflare R2 時，由每小時的清理刪，每次最多 500 個；拿了上傳網址但檔案還沒到的，要等 3 小時。過幾小時照畫面上的指令再跑一次，看到 `Done.` 才算完成，再回信。數字一直不變，就是清理沒有在跑或 R2 的設定不見了，見 [files-r2.md](files-r2.md)。

## 4. 刪完之後

1. **把最後一行的編號和時間記在資料庫備份以外的地方。** 不要記 email。
2. 回信告訴對方已經刪除，並說明：
   - 他在別人工作區說過的話還在，但沒有姓名；和他的私訊也還在，對方只看得到「以前的成員」，不能再傳
   - 已經交給 bot 和 AI 服務的內容，Botdle 刪不到
   - 備份裡的副本會在備份到期時消失

帳號刪掉後，他還開著的網頁馬上不能再讀寫，會回到登入頁。刪除前打開過的檔案連結，檔案還在的話最多還能用 1 小時；拿到的上傳網址，兩小時內還能用。這時才傳上來的檔案沒有人看得到，約一天後由每小時的清理刪掉。

Supabase 後台的 Logs 是資料庫以外的另一份紀錄，指令刪不到。裡面有沒有 email、留多久，還沒確認。

**從備份還原資料庫之後**，刪掉的帳號會回來。照記下的編號，每個再刪一次：

```bash
python3 scripts/delete-account.py <帳號編號> --delete
```

備份裡如果還有他的工作區，要一樣寫出編號。

## 5. 用過 🔒 頻道的帳號

指令會拒絕。他離開後，頻道要由管理者換鑰匙；如果他是唯一的管理者，可能沒有人能換。這個流程還沒做，先不要繞過檢查。

「用過」指設定過 🔒 頻道的鑰匙。只是可以用、還沒設定的帳號（`private.e2e_people` 裡大多是這種），照一般步驟刪，名單上的那一列會跟著帳號刪掉。
