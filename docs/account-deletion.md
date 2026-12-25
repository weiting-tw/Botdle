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

裡面還有別人的工作區，改用 `--shared-workspace <編號>`。指令會請你再輸入一次 email。

中途停下來時，解決畫面上的問題，再跑同一個指令。如果顯示 `no such account`，表示帳號已經刪了，改用帳號編號跑一次。

**顯示 `Not finished: … files in R2` 時還沒刪完。** 檔案放在 Cloudflare R2 時，由每小時的清理刪，每次最多 500 個；拿了上傳網址但檔案還沒到的，要等 3 小時。過幾小時照畫面上的指令再跑一次，看到 `Done.` 才算完成，再回信。數字一直不變，就是清理沒有在跑或 R2 的設定不見了，見 [files-r2.md](files-r2.md)。

## 4. 刪完之後

1. **把最後一行的編號和時間記在資料庫備份以外的地方。** 不要記 email。
2. 回信告訴對方已經刪除，並說明：
   - 他在別人工作區說過的話還在，但沒有姓名
   - 已經交給 bot 和 AI 服務的內容，Botdle 刪不到
   - 備份裡的副本會在備份到期時消失

Supabase 後台的 Logs 是資料庫以外的另一份紀錄，指令刪不到。裡面有沒有 email、留多久，還沒確認。

**從備份還原資料庫之後**，刪掉的帳號會回來。照記下的編號，每個再刪一次：

```bash
python3 scripts/delete-account.py <帳號編號> --delete
```

備份裡如果還有他的工作區，要一樣寫出編號。

## 5. 用過 🔒 頻道的帳號

指令會拒絕。他離開後，頻道要由管理者換鑰匙；如果他是唯一的管理者，可能沒有人能換。這個流程還沒做，先不要繞過檢查。🔒 頻道目前只開給試用名單上的帳號。
