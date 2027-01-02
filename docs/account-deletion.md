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
| `manager <頻道編號> #頻道` | 他是這個 🔒 頻道唯一的管理者。**要先交給別人或刪掉頻道，帳號才能刪**，見[第 5 節](#5-有--頻道鑰匙的帳號) |
| `rekey <頻道編號> #頻道` | 不會擋。先抄下來，刪除後要提醒剩下的管理者換鑰匙，見[第 5 節](#5-有--頻道鑰匙的帳號) |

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
| `e2e_sole_manager` | 他是某個 🔒 頻道唯一的管理者，這次什麼都沒刪。先照[第 5 節](#5-有--頻道鑰匙的帳號)處理，再跑一次 |
| `no such account` | 帳號已經刪了，改用帳號編號再跑一次，把最後一步做完 |
| 其他 | 先解決畫面上的問題，再跑同一個指令 |

### 取消

**先停掉刪除，再取消。** 刪除指令還在跑時（包括別人的電腦上），先按 `Ctrl+C` 停掉，確定停了再執行：

```bash
python3 scripts/delete-account.py someone@example.com --cancel
```

- 帳號馬上恢復正常，本人不用重新登入。用 OAuth 接的 agent 要重新登入。
- **已經刪掉的不會回來：** 他的工作區和裡面的檔案、在別人工作區的成員資格、他接的 bot。要請工作區的人重新邀請他，bot 也要重新連線。
- 他的 🔒 鑰匙和備份還在。回到工作區後，🔒 頻道要由管理者重新加他；被移出名單後，要有 Pro，或在 🔒 頻道成為 Pro 功能時已經註冊，才加得回來。
- 中途停下來，就再跑一次同一個指令，把剩下的檔案刪完。放在 R2 的由每小時的清理刪。
- 顯示 `account_gone` 表示帳號已經刪了，不能取消，改成把刪除做完。

之後要再刪，從第 2 節重新開始。

**顯示 `Not finished: … files in R2` 時還沒刪完。** 檔案放在 Cloudflare R2 時，由每小時的清理刪，每次最多 500 個；拿了上傳網址但檔案還沒到的，要等 3 小時。過幾小時照畫面上的指令再跑一次，看到 `Done.` 才算完成，再回信。數字一直不變，就是清理沒有在跑或 R2 的設定不見了，見 [files-r2.md](files-r2.md)。

## 4. 刪完之後

1. **把最後一行的編號和時間記在資料庫備份以外的地方。** 不要記 email。
2. 有 `rekey` 的頻道，寫信提醒剩下的管理者換鑰匙，見[第 5 節](#5-有--頻道鑰匙的帳號)。
3. 回信告訴對方已經刪除，並說明：
   - 他在別人工作區說過的話還在，但沒有姓名；和他的私訊也還在，對方只看得到「以前的成員」，不能再傳
   - 已經交給 bot 和 AI 服務的內容，Botdle 刪不到
   - 備份裡的副本會在備份到期時消失

帳號刪掉後，他還開著的網頁馬上不能再讀寫，會回到登入頁。刪除前打開過的檔案連結，檔案還在的話最多還能用 1 小時；拿到的上傳網址，兩小時內還能用。這時才傳上來的檔案沒有人看得到，約一天後由每小時的清理刪掉。

Supabase 後台的 Logs 是資料庫以外的另一份紀錄，指令刪不到。裡面有沒有 email、留多久，還沒確認。

**從備份還原資料庫之後**，刪掉的帳號會回來。照記下的編號，每個再刪一次：

```bash
python3 scripts/delete-account.py <帳號編號> --delete
```

備份裡如果還有他的工作區，要一樣寫出編號。備份如果是他交出 🔒 頻道以前的，指令會再出現 `e2e_sole_manager`。這時本人已經不能交接，先問主人。

## 5. 有 🔒 頻道鑰匙的帳號

設定過 🔒 鑰匙的帳號，照一般步驟刪，另外多兩件事：

- **刪除前：** 他不能是任何 🔒 頻道唯一的管理者。
- **刪除後：** 剩下的管理者要換一把新鑰匙。

他的 🔒 鑰匙和備份（救援碼的、passkey 的）會跟著帳號一起刪掉。在帳號刪掉以前取消的話，它們都還在。

### 刪除前：他是唯一的管理者

列在 `manager` 的頻道，只有他能加人、移除人和換鑰匙。這時指令會拒絕，什麼都不刪。

其他管理者如果已經離開工作區或頻道，或換過自己的鑰匙、還沒重新核對，都不算數，因為他們也換不了頻道的鑰匙。

**收到申請後就先看一次，和確認本人的信一起寄**，不要等到第 7 天。把畫面上的頻道全部列進去：

> 刪除帳號前，有幾個 🔒 頻道要請你先處理。這些頻道只有你能管理：
>
> - 〈工作區〉的 #〈頻道〉
>
> 每個頻道選一種做法：
>
> 1. **交給別人：** 打開頻道設定，點一位成員，按「讓他也能管理」，跟他核對號碼後確認。再請他打開那個頻道，確定他讀得到。
> 2. **刪掉頻道：** 打開頻道設定，按「永久刪除」。裡面所有人的訊息都會消失，不能復原，請先告訴他們。看不到這個按鈕，就請工作區的擁有者或管理員刪。
>
> 頻道裡只有你的話，請用第 2 種。
>
> 全部處理好後，回信告訴我們，我們再繼續刪除帳號。我們不會跟你要救援碼。

> Before we can delete your account, some 🔒 channels need you first. You are the only one who manages these:
>
> - #〈channel〉 in 〈workspace〉
>
> For each one, choose:
>
> 1. **Hand it over:** open the channel's settings, select a member, choose “Let them manage too”, and compare the numbers with them. Then ask them to open the channel and check that they can read it.
> 2. **Delete it:** open the channel's settings and choose “Delete permanently”. Everyone's messages in it will be gone for good, so tell them first. If you don't see that button, ask the workspace's owner or an admin to delete the channel.
>
> If you are the only person in the channel, use the second way.
>
> Reply when all of them are done, and we will go on with deleting your account. We will never ask for your recovery code.

收到回信後再看一次，`manager` 都不見了才執行刪除。

他處理不了時（例如救援碼不見了），也沒有人要刪頻道，**不要繞過檢查，先問主人**。快到 30 天就先寫信說明原因並延長。

### 刪除後：提醒剩下的管理者換鑰匙

**執行刪除前，先抄下 `rekey` 列出的頻道。** 帳號刪掉後就看不到這份清單了。

剩下的管理者打開頻道時會看到提醒，但不一定很快就打開，也可能已經收起來，所以要另外寫信。在 Supabase 的 SQL Editor 找他們的 email，一個頻道查一次：

```sql
select u.email
from public.channel_members m
join auth.users u on u.id = m.user_id
where m.channel_id = '<頻道編號>' and m.permission = 'admin';
```

換過自己的鑰匙、還沒重新核對的管理者也會列出來，他們換不了頻道的鑰匙。可以換的人數寫在 `rekey` 那一行。

信裡不要寫是誰刪了帳號：

> 〈工作區〉的 #〈頻道〉有人離開了，需要換一把新的鑰匙。請打開那個頻道，按提醒上的「換一把新的」。沒看到提醒的話，頻道設定的「成員」裡也有同一個按鈕。
>
> 換之前，大家照常可以讀和發言。離開的人已經收不到新訊息，但手上還有現在這把鑰匙，所以請盡快換。我們不會跟你要救援碼。

> Someone has left #〈channel〉 in 〈workspace〉, so it needs a new key. Please open the channel and choose “Change the key” in the notice there. If you don’t see the notice, the same button is in the channel settings, under Members.
>
> Until then everyone can still read and write as usual. The person who left no longer receives new messages, but still has the current key, so please do this soon. We will never ask for your recovery code.

### 他什麼時候讀不到新內容

| 時間 | 結果 |
|---|---|
| 執行刪除後，馬上 | 伺服器不再給他任何內容。**但新訊息還是用他有的那把鑰匙加密**，如果他從別的地方拿到加密後的內容，仍然解得開 |
| 管理者換鑰匙後 | 新訊息用他沒有的鑰匙加密，拿到了也解不開 |

不會自動換，一定要由管理者按下確認。原因見 [e2e-encryption.md 的「移除」](e2e-encryption.md#移除)。

他以前讀過的內容，和他裝置上的鑰匙，Botdle 收不回來。

### 刪不掉的

🔒 頻道簽過的成員名單裡，還有他的**帳號編號和公開金鑰**；他發過的訊息，外層資料裡還有帳號編號。這些都有簽名，改了就驗不過，所以會留到那個頻道刪除。他問起時要照實說。
