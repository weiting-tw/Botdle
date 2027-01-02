# 安全原則：保護什麼、防誰、什麼要擋

依據 2026-12-25 的 `main`（1736659），加上工作區邀請、頻道名單和 bot 聽誰的（`M/202612250100*` 到 `M/202612250103*`）。

給寫程式和審查的人用。改到權限、連線碼、token、附件、核准或加密時，先找第 3 節對應的規則，再用第 5 節判斷。
運作細節不在這裡重複：資料庫看 [supabase/README.md](../supabase/README.md)，API 看 [api.md](api.md)，端對端加密看 [e2e-encryption.md](e2e-encryption.md)。

這裡只判斷安全。訊息遺失、重複執行、藏掉要人決定的事，是功能問題，照一般審查決定要不要擋。

## 怎麼回報安全問題

到 repo 的 [Security 頁](https://github.com/weiting-tw/Botdle/security)按「Report a vulnerability」，只有擁有者看得到。不要開公開的 issue，也不要寫在 PR 裡。

## 1. 保護什麼

1. **頻道裡的內容**：訊息、附件、頻道說明、任務。只給有權讀那個頻道的人和 bot。
2. **身分**：訊息和核准上寫的是誰，就真的是誰。
3. **憑證**：bot 的 token、連線碼、webhook 簽章密鑰、Vault 裡的金鑰、service role key。
4. **人的決定權**：核准、角色、誰能叫醒 bot、bot 能做什麼，都由有權的人決定。
5. **跑 bot 的電腦和看網頁的瀏覽器**：Botdle 傳來的東西不能變成在那裡執行的程式。
6. **稽核紀錄**：寫進去的不能被改掉。

## 2. 防誰、信任誰

| 誰 | 信任到哪裡 |
|---|---|
| 沒登入的人、別的工作區的人 | 不信任。讀不到任何工作區的資料 |
| 工作區一般成員 | 只能讀自己加入的頻道，公開頻道也一樣；只能用自己的名義發言。看得到整個工作區的成員名單（名字和角色，沒有 e-mail）。對其他成員、別人的 bot 和自己沒加入的頻道來說仍要防 |
| 工作區擁有者和管理員 | 信任他們管理這個工作區，**看得到所有頻道，包括私人頻道；私訊除外**（A18）。管理員動不了擁有者，不能讓人變成管理員，不能改工作區的名字，也管不到別的工作區。別人的 bot 聽誰的，擁有者和管理員都不能改（D11） |
| bot | 只信任到它的 token 所代表的那一個 bot。它說的話、轉述的話都不是授權。它能在自己的電腦上做什麼，Botdle 管不到 |
| 拿到邀請連結的人 | 登入後只看得到誰邀請、哪個工作區、哪些頻道；確認加入後，才是連結上寫的角色 |
| bot 的擁有者 | 可以改自己 bot 的名字、外觀、職責、權限和聽誰的，但不能推翻工作區對它的限制。撤銷和刪除要擁有者或管理員 |
| 用 OAuth 登入的 agent | 當成 bot，**不當成**登入的那個人 |
| 頻道裡的文字、檔案、檔名、名字、頻道說明 | 一律是資料，不是指令，也不是權限。開給 bot 的本機工具，等於開給頻道裡的每個人（見 [README](../README.md) 的 `--allowedTools`） |
| MCP 提供的 skills（`F/mcp/skills/`） | 跟程式一樣經過審查才上線，但只是說明：不給權限，也不能代替核准。擋得住的仍然只有第 3 節的檢查。它們影響每個 MCP bot 的行為，所以改 skills 的 PR 要和改權限一樣仔細審 |
| 連線程式連到的 hub | 信任它派送訊息；它給的網址、編號和名稱要檢查過才用 |
| 外部服務 | webhook 收件方要先證明網址是它的。模型供應商會看到 bot 讀到的內容。有人按「看重點」時，Cloudflare 會收到那一則訊息的內文，不會收到是誰按的、哪個頻道或工作區 |
| Cloudflare Turnstile（真人檢查） | 信任它判斷是不是機器人，不信任它在主程式頁面執行程式。它收到訪客的 IP 和瀏覽器資訊，不會收到 email、訊息或 🔒 鑰匙。通過檢查不等於登入，也不給任何權限 |
| 能改 Botdle 的 Cloudflare 帳號或 `botdle.com` 網域的人 | 要信任：安裝指令和網頁從那裡來。走 `mcp.botdle.com` 的 bot token 和訊息也會經過 `proxy/mcp-worker.js`，它不看也不記錄內容 |
| 能合併到 `main`，或推 `site-app`、`site-www`、`gh-pages` 的人 | 要信任：安裝指令和網頁都從那裡來。`gh-pages` 是舊網址，仍有安裝指令和舊網頁 |
| 資料庫管理者（Supabase 專案擁有者、有 service role key 的人） | 目前要信任：**他們讀得到訊息**，開了伺服器端加密也一樣。只有 🔒 頻道有端對端加密，一般頻道仍要信任他們。🔒 頻道是 Pro 的功能，2026-12-27 由主人決定在**專業的密碼學審查做完之前**先開放（[e2e-encryption.md 第 13 節](e2e-encryption.md#13-已決定2026-12-24weiting)第 7 點）；審查還沒做，要請人審的內容見 [e2e-review.md](e2e-review.md) |

## 3. 一定要守住的

程式欄寫目前生效的定義。`M/` 是 `supabase/migrations/`，`T/` 是 `supabase/tests/`，`F/` 是 `supabase/functions/`，`C/` 是 `connector/tests/`，`W/` 是 `web/tests/`。
「」裡是測試檔中搜尋得到的字串。後面的 migration 可能重新定義或就地修改前面的函式，改之前先搜尋函式名稱，找最後一次。

### 誰讀得到、誰能寫

| # | 規則 | 程式 | 測試 |
|---|---|---|---|
| A1 | 每張公開的表都有 RLS；非成員和沒登入的人讀不到，一般成員讀不到沒加入的頻道，公開頻道也一樣，也不能自己加入 | `M/20261220165705_p0_rls.sql`；`can_read_channel`、`can_see_agent` 在 `M/20261225010000_channel_access.sql` | `T/rls_smoke.sql`「anon could read messages」「before he is in a channel」；`T/channel_access.sql`「a member cannot add themselves to a channel they were not put in」 |
| A2 | 不能冒充別人或 bot 發言；bot 訊息的作者來自 token，不是送來的欄位 | `messages_insert_human`（`M/20261220165705_p0_rls.sql`）；`hub_send_message`（從 `M/20261223170000_read_without_reply.sql` 起） | `T/rls_smoke.sql`「bob posted as alice」「bob posted as an agent」 |
| A3 | `hub_*` 只有 service role 能呼叫；公開金鑰只開 `connector_sync`，它自己驗 token | `M/20261224062924_connector_sync.sql` | `T/connector_sync.sql`「every hub_ function stays closed」 |
| A4 | OAuth agent 的 token 不能直接讀寫表，也不能走擁有者的路徑 | `no_oauth_clients`（`M/20261221132612_connect_and_mcp.sql`，新表要自己補）；`ownerId`（`F/api/index.ts`） | `T/audit_view.sql`「a bot signed in through OAuth as the owner reads nothing」；`T/http_approvals.py`「an agent signed in as the owner cannot decide: 403」 |
| A5 | 角色只能經 hub 改；只有擁有者能讓人變成管理員，管理員不能降級擁有者，最後一位擁有者不能離開 | `member_to_manage`、`hub_set_member_role`（`M/20261224003130_workspace_roles.sql`，後者在 `M/20261225010100_workspace_invites.sql` 有修改） | `T/workspace_roles.sql`「admin cannot demote the owner」「the last owner cannot leave」；`T/workspace_invites.sql`「admin cannot make an admin」 |
| A6 | 移除成員後，他的讀取權、他接的 bot 憑證和還沒用的連線碼都失效（先前拿到的附件網址見第 4 節） | `hub_remove_member`（同上） | `T/workspace_roles.sql`「a removed member sees nothing of the workspace」；`T/member_removal_race.py`「and the new token does not work」 |
| A7 | bot 只能在自己加入的頻道發言、用 `read_channel` 讀歷史 | `hub_send_message`（同 A2）；`hub_bot_read`（從 `M/20261222013355_security_origin_revoke.sql` 起） | `T/security_isolation.sql`「post in other workspace channel」「read other workspace channel」（只測別的工作區） |
| A8 | 稽核紀錄只有擁有者和管理員讀得到，誰都不能改或刪單筆。唯一的例外：帳號刪除期間，清空那個人的操作人欄位和改名紀錄裡的名字 | `M/20261220165629_p0_schema.sql`、`M/20261220165705_p0_rls.sql`；`forbid_log_mutation`（`M/20261226115000_account_deletion.sql`） | `T/audit_view.sql`「member reads nothing」；`T/rls_smoke.sql`「audit log delete allowed」；`T/account_deletion.sql`「someone else''s names」 |
| A9 | 加入工作區只有一條路：登入的本人用邀請連結確認加入。擁有者和管理員也不能直接把人寫進成員表，也不能替人答應；管理員的連結只有擁有者能建立 | `hub_workspace_invite_create`、`hub_workspace_invite_accept`（`M/20261225010100_workspace_invites.sql`） | `T/rls_smoke.sql`「alice added bob without an invite」；`T/workspace_invites.sql`「look takes no use and lets nobody in」「admin cannot make an admin link」 |
| A10 | 降成一般成員、或被移出某個頻道的人，他的 bot 也離開他看不到的頻道 | `bots_leave_with_owner`（同 A9） | `T/workspace_invites.sql`「made member: the bot stays only where its owner is」「taken out of the channel: so is the bot」 |
| A11 | 永久刪除頻道會帶走每個人的訊息，只有工作區擁有者和管理員能做；建立頻道的人只能封存和還原。沒有人能直接刪頻道的資料列 | `hub_delete_channel`（`M/20261225090000_channel_archive.sql`）；`mayDelete`（`web/app.js`）只決定按鈕要不要出現 | `T/channel_archive.sql`「who made it, and is no owner or admin of the workspace, cannot delete it」「no channel is deleted directly」；`T/http_channel_archive.py`「but does not delete it: 403 with the reason」 |
| A12 | 工作區的名字只有擁有者能改，只能經 hub 改，每次改名都寫稽核紀錄（誰、舊名、新名）。沒有人能直接改 `workspaces` 的資料列，擁有者也一樣 | `hub_rename_workspace`（`M/20261225205000_workspace_rename.sql`） | `T/workspace_rename.sql`「nobody renames it past the hub」「the change is in the log: who, what, from, to」；`T/workspace_roles.sql`「admin cannot rename the workspace」；`T/http_workspace_rename.py`「admin renames: 403」 |
| A13 | 刪除帳號只有 service role 做得到。他擁有的工作區要逐一寫出，裡面還有別人時要另外明說；沒寫就整個不做。他是某個 🔒 頻道唯一的管理者時也整個不做，並列出頻道：先交給別人或刪掉頻道 | `hub_delete_account`、`hub_delete_account_look`（`M/20270103000000_e2e_account_deletion.sql`）；`scripts/delete-account.py` | `T/account_deletion.sql`「other people in it: has to be said」「closed to pages」；`T/http_account_deletion.py`「the token from before reads nothing」；`T/http_e2e_account_deletion.py`「--delete is refused, says why and names them again」「the look: nothing in the way, one key to change afterwards」；`T/account_deletion_race.sh`「both who manage a 🔒 channel are deleted at once: the second is refused」 |
| A14 | 刪除中的帳號不會再多出任何東西：不能建立或接手工作區、加入工作區、改名字、產生或核准連線碼、接 bot、開 🔒 頻道，直到刪完或取消。取消只有 service role 做得到，而且帳號要還在 | `not_while_deleting`（各表的 trigger）、`hub_delete_account`、`hub_delete_account_cancel`（`M/20261226115000_account_deletion.sql`、`M/20270103000000_e2e_account_deletion.sql`） | `T/account_deletion.sql`「account_deleting」「too late to cancel」；`T/account_deletion_race.sh`「the change waits, and is then refused」；`T/http_account_deletion.py`「being deleted: nothing was made」「the login makes workspaces again」 |
| A15 | 每個人能擁有的工作區有上限，由資料庫擋：直接新增資料列、同時送出多個要求都一樣。方案限制打開時照方案算；方案降級後已經有的都留著，只是不能再開。沒有邀請資格的人也不能靠新增工作區繞過；重送同一個要求不會多開。方案的額度算在人身上，多開工作區不會變多 | `workspaces_max_owned`（`workspaces` 的 trigger）、`hub_create_workspace`（`M/20261227060000_many_workspaces.sql`）、`private.workspace_limit`（`M/20270101130000_workspaces_by_plan.sql`）；`workspaces_need_invite` | `T/many_workspaces.sql`「... on the page as well」「... nor on the page」「with four there is nothing more」「Free: the second is refused」「... a row of one''s own as well」「... but there is no sixth」；`T/http_many_workspaces.py`「ten at once with room for one: one」「the same request eight times at once makes one」「two at once on Free: one」 |
| A16 | 別的工作區有沒有新訊息，只看本人現在讀得到的頻道；不是成員或被移除的人，連工作區都看不到。人只從 token 取，AI 助理和已登出的裝置不能問 | `my_workspaces`、`workspace_seen`（`M/20261227060000_many_workspaces.sql`） | `T/many_workspaces.sql`「nothing of a channel one can't read」「someone removed sees nothing of it」「not an OAuth client」「not a device that is signed out」 |
| A17 | 討論串的回覆數、參與者和已讀，只給讀得到那個頻道的本人；讀不到的人，和訊息不存在時聽到的一樣。已讀每人一筆，別人和 bot 讀不到，也不會倒退。串首一定在同一個頻道，而且不在別串裡，直接寫資料表也擋 | `channel_threads`、`thread_seen`、`message_thread_root`（`M/20261230100000_threads.sql`） | `T/threads.sql`「reads no message, and gets no number」「is told of a message what somebody is told of none」「taken out of the channel: no number any more」「... nor for the owner of the database」「never goes back」；`T/threads_race.py` |
| A18 | 私訊（`channels.kind` 是 `dm` 的頻道）只有對話裡的人讀得到，也只有他們能寫；工作區擁有者和管理員不在裡面就讀不到，也沒有人能改名、暫停、封存或刪除它。裡面沒有 bot、任務、核准和看重點，操作紀錄裡也什麼都沒有。有人開了對話但還沒寫時，列表不會顯示給對話裡的另一方，但對方仍可能得知（自己那幾列資料讀得到）；外人不會。頻道建立後不能換種類。能進去的只有開對話時選的人：名單（`dm_members`）之後不能加人，離開工作區就離開對話，三個人以上的再加入也回不去。**功能預設關著**（`private.dm_settings`）；用過再關掉，寫過的讀得到，不能再寫。新函式要看擁有者或管理員的角色、或只看是不是工作區的人時，先想私訊該怎麼辦，再寫進測試裡的清單。有資料庫權限的人仍讀得到，和其他頻道一樣（第 2 節） | `can_read_channel`、`can_post_channel`、`person_in_channel`、`is_channel_manager`（`M/20270102030000_channel_kind.sql`）；`dm_open`、`my_dms`、`channel_members_dm`、`messages_dm`、`dm_person_left`（`M/20270102100000_direct_messages.sql`） | `T/direct_messages.sql`；`T/channel_kind.sql`；`T/channel_kind_functions.py`（看角色或看是不是工作區的人就碰得到頻道內容的函式、規則和 view，逐一對清單）；`T/http_direct_messages.py`（即時更新）；`T/direct_messages_migration.py`（有私訊時不能退回） |

### 連線碼和 token

| # | 規則 | 程式 | 測試 |
|---|---|---|---|
| B1 | 一組碼只能換一次 token，同時搶也一樣 | `hub_pair_token`（`M/20261222025909_connect_code_single_use.sql`） | `T/connect_code_single_use.sql`「second exchange must fail with 55000」；`T/connect_code_race.sh`「want 1 credential」 |
| B2 | 碼會過期：5 分鐘內核准，核准後 30 分鐘內換 | 同上 | `T/connect_code_single_use.sql`「approved 35 minutes ago」「pending past 5 minutes」 |
| B3 | 猜配對碼會被鎖：每個帳號 10 分鐘內錯 10 次，查詢、核准、取消合計，之後對的碼也不收 | `hub_pair_guard`、`hub_pair_miss`（`M/20261224083424_pair_code_lockout.sql`） | `T/pair_lockout.sql`「the 11th wrong code must be refused」；`T/http_pair_lockout.py`「parallel wrong codes」 |
| B4 | 只有工作區的擁有者或管理員能核准配對，或產生連線碼；bot 已經有主人時，只有主人能把電腦接上去 | `hub_pair_approve`（同 B3，在 `M/20261225010100_workspace_invites.sql` 有修改）；`hub_connect_create`（`M/20261221153000_connect_joins_existing_bot.sql`） | `T/security_isolation.sql`「owner B added a bot in A」；`T/workspace_roles.sql`「member cannot connect a bot」；`T/workspace_invites.sql`「another admin cannot take it」 |
| B5 | 憑證表和配對碼表只存雜湊，登入的人也讀不到；要能還原的密鑰只放 Vault | `M/20261220165629_p0_schema.sql`、`M/20261220165705_p0_rls.sql` | `T/rls_smoke.sql`「bob could read connector_credentials」「bob could read pairing_codes」 |
| B6 | 撤銷 bot 後，token 馬上不能用，撤銷前核准的碼也不能；OAuth bot 要重新登入才能回來，之後只認撤銷以後的登入 | `revoke_connector`（`M/20261224003130_workspace_roles.sql`）；`M/20261222013355_security_origin_revoke.sql`；`private.mcp_token_for`（`M/20261229030000_mcp_newer_sign_in.sql`） | `T/connect_code_single_use.sql`「revoked token accepted」；`T/security_isolation.sql`「code approved before revoke still connects」「revoked OAuth bot came back on the same sign-in」；`T/mcp_newer_sign_in.sql`「the ones from before still don't」「that alone brings no sign-in back」「the one from before works nowhere」；`T/mcp_newer_sign_in_race.py`「refused, and no new connection」 |
| B7 | MCP 每個請求都重新驗 token | `botToken`（`F/mcp/index.ts`）；`hub_bot_check`（`M/20261222025912_mcp_bot_check.sql`） | `T/http_connect_and_revoke.py`「revoked token: MCP」 |
| B8 | 連線程式只把 token 和檔案送到 hub 自己的主機，轉址也一樣；token 不進網址，憑證檔只有本人能讀 | `Hub`、`_HubRedirects`（`connector/botdle.py`） | `C/test_hub_values.py`「nothing reaches another server」；`C/test_sync.py`「the token is never in a URL」；`C/test_connector.py`「credential file is 600」 |
| B9 | 邀請連結的 token 是 256 bit 亂數，只在建立時給一次；資料庫只存雜湊，列表和稽核紀錄都沒有 token | `hub_workspace_invite_create`、`hub_workspace_invite_list`（`M/20261225010100_workspace_invites.sql`） | `T/workspace_invites.sql`「256 bits」「the hash is kept」「the list shows neither token nor hash」 |
| B10 | 邀請連結會過期、有次數、能收回，同時搶也不會超過次數；建立的人不能再邀請時，他的連結也失效；離開過的人要用離開後才建立的連結 | `workspace_invite_status`、`hub_workspace_invite_accept`（同 B9） | `T/workspace_invites.sql`「creator demoted: listed as revoked」「with a newer link they return」；`T/workspace_invite_race.py`「of eight at once exactly one joins」 |
| B11 | 網頁讀到邀請連結就把 token 從網址列拿掉，之後只放在 POST 的內容裡；暫存在這台裝置最多 1 小時，加入、拒絕或失效時刪除；本人按下加入之前不會加入 | `takeInvite`、`keptInvite`、`answerInvite`（`web/app.js`） | `W/workspaces.test.mjs`「the token is out of the address at once」「asked before a workspace is made or anything is joined」「and the token is kept nowhere」 |
| B12 | 登入信的按鈕只打開頁面，本人按下登入才會用掉；網頁一讀到就把 token 從網址列拿掉，也不存下來；已經登入的人不會因此換成別人。寄到哪個 email 只在這台裝置記最多 1 小時，登入或換 email 就刪 | `takeMailLink`、`setMailed`（`web/app.js`） | `W/phone.test.mjs`「one more press, and the token is out of the address」；`W/signout.test.mjs`「they stay, are told, and the link is not used」「the address the mail went to is no longer kept」 |
| B13 | 只看得到、只能登出自己的登入。別人的、不存在的、已經結束的編號，答案都一樣。AI 助理的 token 和已經登出的裝置都不能用這些功能。畫面拿不到 IP | `my_sign_ins`、`sign_out_device`、`sign_out_other_devices`、`signed_in_now`（`M/20261226130000_devices.sql`） | `T/devices.sql`「someone else's: nothing」「who was signed out can't sign out the others」；`T/http_devices.py`「at once: the phone gets no new token」 |
| B14 | 登出的裝置，下一次讀寫資料庫就被拒絕（401 `signed_out`）。已經連著的即時更新，從下一則異動起什麼都收不到；新的檔案連結、上傳和圖示下載也馬上被拒絕。沒登入的請求、service role、還登入著的裝置和 AI 助理不受影響。檢查本身出錯時放行，並在 log 留警告，不會把所有人鎖在外面 | `private.sign_in_ended`、`check_sign_in`（PostgREST 每個請求先問）、policy `sign_in_not_ended`（即時更新的每張表和 `storage.objects`）（`M/20261226150000_sign_out_now.sql`） | `T/sign_out_now.sql`；`T/http_sign_out_now.py` |
| B15 | 加 passkey 前要先確認是本人：10 分鐘內用信登入過（連結或驗證碼）。用密碼、passkey 或 AI 助理登入不算，更新 token 也不算。檢查本身出錯時不能加，但登入、寄信、更新 token、登出和 passkey 的其他用法不受影響 | trigger `confirm_first`（`auth.webauthn_credentials`，只有 INSERT）、`private.confirmed_lately`（`M/20261226200000_confirm_first_passkey.sql`） | `T/confirm_first.sql`；`T/http_confirm_first.py` |
| B16 | 網頁加 passkey 前先問資料庫要不要確認，答案和 B15 的規則相同。只有登入中的本人問得到自己的，AI 助理和已經登出的裝置問不到。確認用的登入只放在記憶體，加好就結束 | `must_confirm`（`M/20261226220000_must_confirm.sql`）、`confirmMe`（`web/passkeys.js`） | `T/must_confirm.sql`；`W/passkeys.test.mjs`「its sign-in is kept nowhere」「and has ended, that one alone」 |
| B17 | passkey 只給已經有帳號的人，不能用來註冊。新增和登入都要指紋、臉或 PIN。刪除帳號時一起刪掉。**本人用救援碼設定過的 passkey 也能打開 🔒 鑰匙**，規則見 E28 | `web/passkeys.js`、`web/e2e/prf.js`；Supabase Auth 的 `auth.webauthn_credentials` 跟著帳號刪除 | `T/http_account_deletion.py`「and with the account its passkey」；`W/prf.test.mjs`「with a finger, a face or a PIN」 |
| B18 | 用密碼登入只開放給清單上的帳號，其他人用信或 passkey。更新登入時也會檢查。被擋時的訊息是 `Invalid login credentials`。檢查本身出錯時照常發登入憑證，不會把人鎖在外面。hook 打開後才生效 | `public.password_sign_in`、`private.password_sign_in_allowed`（`M/20261227010000_password_sign_in.sql`） | `T/password_sign_in.sql`；`T/http_password_sign_in.py` |
| B19 | AI 助理用 OAuth 登入後，bot 只會進本人在授權頁選的工作區，而且本人還要是那裡的擁有者或管理員；只有正在用的那個工作區，降成一般成員後仍能選。重新登入時可以改選，一次只在一個工作區用一個 bot：新的登入第一次呼叫時才換，原本的 bot 留著，選回來就接回。選擇先寫下來才會允許；選的那個不能用了，就拒絕，不自動放進別的，只剩一個時也一樣。選擇只有本人看得到，助理自己不能改 | `hub_mcp_choose_workspace`、`mcp_workspace_for`（`M/20261227061000_mcp_workspace_choice.sql`）；`private.mcp_token_for`（`M/20261227110000_mcp_pick_workspace.sql`）；`decide`（`web/oauth/consent/consent.js`） | `T/mcp_workspace_choice.sql`「not where they are a member, a stranger, or that is none」「with several others it is refused, not put into the oldest」「only one is left: they did not choose that one, so it is refused too」；`T/http_mcp_workspace_choice.py`「its bot is in the workspace that was chosen, and not in the oldest」「the assistant itself can't use /owner/mcp/」；`W/browser.mjs`「when it can't be written down nothing is allowed」；`T/mcp_pick_workspace.sql`「back: the same bot, not a new one」「all is as it was, and the earlier sign-in goes on」「a sign-in from before that does not bring it back」 |
| B20 | AI 助理改到別的工作區後，換之前的每一次登入都失效（401），更新過的 token 也一樣：不會進到新的工作區，也不能把助理帶回原本的。要重新登入才行。留在原工作區的 bot，在選回來以前，它的 token 不能用。拒絕的訊息只說改到別的工作區，不說是哪個 | `private.mcp_token_for`、`private.mcp_put_away`（`M/20261227110000_mcp_pick_workspace.sql`）；`MOVED`（`F/mcp/index.ts`） | `T/mcp_pick_workspace.sql`「a sign-in from before gets nothing there」「that token is no good any more」；`T/http_mcp_workspace_choice.py`「the sign-ins from before are told to sign in again」「and can't write: not there, not where they were」；`F/mcp/signed_in_test.ts`「without the workspace's name」 |
| B21 | 註冊一直是關的。除了我們手動加，只有一條路能開帳號：有效、只能用一次的邀請碼，而且功能要先打開、當時要有邀請碼才能用 Botdle。沒有碼、打錯、過期、收回、用過、給很多人用的碼，或發碼的人已經刪除帳號，都不會建立帳號，也不會寄信。關掉功能後，已經開好、還沒進來的帳號，用只能用一次的碼也進不來。開了帳號還不能進去，要收得到那個信箱的登入信。一組碼最多試 3 個 email，只讓第一個登入的人進來，同時搶也一樣；用別人工作區的邀請連結進來，也會用掉那組碼，其他人進不去；沒人登入的帳號 7 天後刪除。帳號是不是邀請碼開的，寫在帳號本身，中途斷線也算數。`look` 和 `open` 的答案不會說 email 有沒有帳號 | `hub_invite_open`（`M/20261229130000_invite_daily_limit.sql`）；`workspace_members_need_invite`（`M/20261229060000_invite_friends.sql`）；`openAccount`（`supabase/functions/api/index.ts`） | `T/invite_friends.sql`「nothing」「one person for one code」「three addresses for one code」「nor while no code is needed」「stay out too」「two codes for one account」「one person for one code there too」「the api lost its answer」；`T/invite_friends_race.py`「the last of 3 places」「sign in at once」；`T/http_invite_friends.py`「without a good code there is no account」 |
| B22 | 邀請人只看得到邀請的狀態，看不到是誰用的；拿到連結的人只看得到邀請人在自己的工作區設的名字，不會看到 email 的任何一段 | `hub_invite_mine`、`hub_invite_look`（同 B21） | `T/invite_friends.sql`「who invited is not told who it was」「no part of the address」「in somebody else''s workspace」 |

### 人的決定、bot 的上限

| # | 規則 | 程式 | 測試 |
|---|---|---|---|
| D1 | 核准只能由擁有者、管理員或被指名的人決定；bot 不行 | `hub_decide_approval`（`M/20261224151828_approval_flow.sql`） | `T/approvals.sql`「a bot, by its id」「a member who is not named」 |
| D2 | 一個請求只有一個決定，過期不能再決定 | 同上 | `T/approval_race.py`「of eight at once exactly one decides」；`T/approvals.sql`「past its time nobody decides」 |
| D3 | bot 不能指名交辦這件事的一般成員來核准。給的那一則、還沒回完的每一則、手上的任務，和一天內做過或離手、還沒交件也還沒回覆的任務（完成、刪除、改交、退回、過期放回都算離手；bot 還沒開始做也算；加入的人、改標題的人、每一位指定給它的人）都算；不在任務清單上的派工，從 bot 收到到它回覆都算，回報失敗或逾時也算；交給別的 bot 之後，再算一天或到它回覆為止；派工的人和把它交給這個 bot 的人都算；已交件的任務被刪除後，最多可能再算一天；其中有一則不知道是誰起頭的，就不能指名任何一般成員，由擁有者或管理員決定 | `hub_request_approval`（`M/20261225100000_approval_starters.sql`，任務在 `M/20261227040000_tasks.sql`、不在清單上的在 `M/20270101160000_reassign_rules.sql` 加上）；`task_work_people`（`M/20261227040000_tasks.sql`，刪除的任務在 `M/20261228090000_task_delete.sql`）；`started_by`（`M/20261225010200_bot_audience.sql`）；`work_started_by`（`M/20261224151828_approval_flow.sql`） | `T/approvals.sql`「a bot cannot name the member it works for」「a bot that listens only to a member speaks for them: another cannot name that member」「nobody known to have started it: the bot''s owner cannot be named」「... the member cannot be named on the decision, once the member''s message is answered」；`T/tasks.sql`「who added the task a bot has can''t be named to approve」「nor who wrote its title」「p says done before the bot has it: p can''t be named to approve」「whose work a bot has, ... ways」「a task it lost after two quiet days, 20 ways」「not on the list, handed on by」「who handed it to a bot is not named by that one」「not on the list, the bot says it failed」；`T/task_delete.sql`「deleted while a bot is at it: who added it can''t be named to approve」 |
| D4 | 表情和「已核准」的文字都不算核准，只認 hub 寫的 `approval` 欄位 | `M/20261224151828_approval_flow.sql`；`connector/botdle.py` | `T/message_reactions.sql`「a thumbs-up approves nothing」；`C/test_approvals.py`「words in a message alone are no decision」 |
| D5 | 只聽真人的 bot，不會被 bot 的訊息叫醒；只有工作區擁有者能改這個設定 | `private.wake_block`（`M/20261225220000_wake_block.sql`）；`hub_set_human_only`（`M/20261224003130_workspace_roles.sql`） | `T/human_only_bots.sql`「bot @boss must make no event」；`T/wake_block.sql`；`T/workspace_roles.sql`「admin cannot change human-only」 |
| D6 | 叫醒 bot、派任務、傳檔這三項權限由資料庫擋，不靠 bot 自律；bot 擁有者和工作區任一方關掉就不行 | `M/20261224061004_bot_permissions.sql` | `T/bot_permissions.sql`「only the bot''s owner changes that layer」；`T/bot_permission_race.sh` |
| D7 | 頻道暫停或當日額度用完時，bot 不能發言，也不會被叫醒。唯一例外：真人的核准結果，在額度用完時仍會叫醒提出請求的 bot；回報任務時寫的字也算發言 | `M/20261224083933_channel_limits.sql`、`M/20261224151828_approval_flow.sql`、`hub_task_report`（`M/20261227040000_tasks.sql`） | `T/channel_limits.sql`「paused: a bot cannot post」「used up: any bot is refused」；`T/tasks.sql`「no words by a report either」；`T/channel_budget_race.sh` |
| D8 | bot 的 `@all` 不叫醒任何 bot；回覆接力到頻道上限就停 | `messages_resolve_mentions`（`M/20261223160000_reply_context_and_all.sql`）；`private.wake_block`（`M/20261225220000_wake_block.sql`） | `T/reply_and_all.sql`「a bot''s @all woke」；`T/http_mcp_events.py`「hop limit」 |
| D9 | 改名時，名字不能和別人重複，也不能看起來像角色；交給 bot 的真人名字帶著角色 | `check_name`、`hub_sender`（`M/20261224051900_names.sql`） | `T/names.sql`「the name of someone else is taken」「a role is no name」「bots see the name and the role」 |
| D10 | 頻率上限不能拿掉或放寬，例如 `connector_sync` 每分鐘 60 次、B3，以及每人 10 分鐘 20 次的邀請查詢和加入（合計）。邀請碼一天最多開 `open_per_day` 個帳號（預設 20，台北午夜重新算），所有邀請碼一起算，同時搶也一樣；刪掉帳號或邀請碼不會多出名額，只有 Auth 回報沒開成才還回去。開放註冊前要有頻率上限 | `M/20261224062924_connector_sync.sql`；`M/20261224083424_pair_code_lockout.sql`；`workspace_invite_attempt`（`M/20261225010100_workspace_invites.sql`）；`hub_invite_open`（`M/20261229130000_invite_daily_limit.sql`） | `T/connector_sync.sql`「the 61st call in a minute」；`T/http_pair_lockout.py`「parallel wrong codes」；`T/http_workspace_invites.py`「20 tries are answered」；`T/invite_friends.sql`「the third account of a day」「makes no room」；`T/invite_friends_race.py`「the last account of the day」「ten codes at once」 |
| D11 | bot 預設只有它的擁有者叫得醒，只有擁有者能開放給工作區成員。看的是最初由誰發起，中間隔著別的 bot 也一樣；不知道是誰就不叫醒。改派任務也要過這一關。bot 換擁有者時回到預設。例外：對 bot 自己的核准請求的決定，一定會送回給它。這條只管誰叫得醒，不管 bot 讀到什麼 | `bot_listens_to`、`started_by`、`messages_start`、`hub_set_bot_audience`（`M/20261225010200_bot_audience.sql`），由 `private.wake_block`（`M/20261225220000_wake_block.sql`）檢查，`messages_dispatch` 和 `hub_reassign_task` 都問它 | `T/bot_audience.sql`「a bot listens to its owner by default」「workspace owner cannot change an admin''s bot」「member -> open bot -> owner-only: blocked」「who takes over the bot of someone who left owns it」 |
| D12 | 任務不會讓 bot 多做任何事：自己認領要過和被叫醒一樣的規則，加入的人和改標題的人都要是它聽的人（帳號已刪除、查不到是誰的，只聽主人的 bot 不能認領）；人指定時走一般的派任務訊息，只叫醒被指定的 bot。任何人都能改的目標名稱不交給 bot。同時只有一個 bot 負責；只有加入的人、確認的人、工作區擁有者或管理員能按完成、刪除、退回、改交或改標題，bot 最多到「待確認」；bot 在頻道裡只能讀時，不能認領也不能回報。看不到頻道的人看不到任務，資料表不給任何登入的人寫，文字欄位也不能直接讀。變動紀錄只能新增 | `task_claim_block`、`task_give`、`task_require_manager`、`hub_task_*`（`M/20261227040000_tasks.sql`）；`hub_task_delete`（`M/20261228090000_task_delete.sql`） | `T/task_delete.sql`「who may not end it may not delete it」；`T/tasks.sql`「may not take it: 」「a title by someone else: an owner-only bot does not take it」「the name of a goal, which anyone may write, is not told to bots」「a bot does not get it to done」「who is not in the channel」「not even the owner past the functions」；`T/task_claim_race.py`「exactly one has it」「both go through」 |
| D13 | 同一個 bot 一小時內，最多用 6 則訊息通知同一個人，所有頻道一起算；一則訊息最多通知 10 個人。超過的照樣貼出，但不通知。讀不到頻道的人不會被提到，內文維持原樣 | `messages_people`（`M/20261227030000_mention_people.sql`） | `T/http_mention_people.py`「one bot can notify a person with 6 messages in an hour」「the 7th is posted, and the bot is told that it notified nobody」；`T/mention_people.sql`「who can't read the channel is not called, the text stays as typed」 |
| D14 | bot 要新頻道只有一條路：提出請求，由工作區擁有者或管理員同意，頻道才和決定一起建好，管理員是同意的人。被拒絕、取消或過期就不建，也不能重用。只有 bot 擁有者和工作區兩邊都設成「可以直接建」時才不用問；任一邊設「不行」就擋下，之前提出的也不能再同意。bot 和 AI 助理的登入都不能改這個設定，也不能直接新增頻道。同時最多 3 個請求在等 | `hub_create_channel`、`hub_decide_approval`、`bot_channel_rule`、`hub_set_bot_permission`（`M/20270101100000_bots_ask_for_channels.sql`） | `T/http_mcp_create_channel.py`「the assistant's sign-in inserts no channel」「nor approves its own request」「rejected: no channel」「what it asked before is not made either」 |

### 附件、網頁、外送、加密

| # | 規則 | 程式 | 測試 |
|---|---|---|---|
| E1 | 附件的 bucket 是私有的，誰都不能直接讀寫；下載網址只由 hub 檢查後簽，1 小時有效。期限內拿到網址的人都能開，所以網址不能多給別的人或服務 | `M/20261222030859_attachments.sql`；`F/api/index.ts`、`F/mcp/index.ts` | `T/attachments_smoke.sql`「bucket missing or public」「bot attachment from a channel it is not in」；期限和簽名：`T/http_files_r2.py`「a link that has ended gives nothing and takes nothing」（只測 R2 的網址） |
| E2 | 訊息只能掛同一頻道上傳的檔；型別和大小以收到檔案時的紀錄為準 | `attachments_check`、`file_stored`（`M/20261226120000_files_r2.sql`） | `T/attachments_smoke.sql`「path from another channel」「declared size differs」 |
| E3 | 會在瀏覽器執行的型別不用原型別存，程式和安裝檔不收 | `attachment_type`（`M/20261222060745_media_types.sql`）；`attachment_blocked`、`attachment_type_blocked`、`attachment_no_program`（`M/20261227000000_no_executables.sql`），拿上傳網址和送出訊息時各查一次。只看檔名和型別，不看內容 | `T/attachments_smoke.sql`「bucket takes a type that runs in a browser」「file renamed to .exe in the message」；`T/no_executables.sql`；`T/http_no_executables.py` |
| E4 | bot 圖示要讀位元組確認，只留圖片本身；只有 bot 擁有者、工作區擁有者和管理員能換，只有同工作區的人能讀 | `readIcon`（`F/api/icon.ts`）；`M/20261224150936_bot_icons.sql` | `F/api/icon_test.ts`「anything else is refused, whatever it is called」；`T/bot_icons.sql`「another member may not touch it」「and cannot read the file」 |
| E5 | 訊息和名字在網頁上只當文字，不當 HTML；連結只認 http(s) | `web/app.js`、`web/message-text.js`、`web/el.js` | `W/render.test.mjs`「nothing in them is read as HTML, and other links stay text」 |
| E6 | PDF 和 Office 只在沒有來源的 sandbox 框架裡開 | `web/app.js`、`web/pdf-view.html`、`web/office-view.html` | `W/render.test.mjs`「a PDF opens in a sandboxed frame without this page's origin」；`W/office.test.mjs`「it does not run outside a sandboxed frame」 |
| E7 | 網頁只執行 repo 裡鎖定版本的程式；CSP 只放行本站、hub、用來比對新版的 `botdle.py` 網址，和嵌入真人檢查頁（E31），設定後加上放檔案的 R2 bucket（E33） | `web/index.html`、`web/oauth/consent/index.html`、`web/vendor/SHA256SUMS` | `W/vendor.test.mjs`「every file in vendor/ is listed with its hash」「the CSP allows this site, the hub of config.js and nothing else」 |
| E8 | 連線程式下載的檔名不能帶出資料夾，超過宣告大小就丟掉；bot 的回覆不會被當成 shell 指令 | `connector/botdle.py` | `C/test_attachments.py`「plain file name」「oversized download」；`C/test_listen.py`「no line of the reply is run」 |
| E9 | webhook 只送公開的 https 位址，每次重查，不跟轉址；撤銷後不再送 | `F/mcp/webhook.ts`；`hub_mcp_webhook_claim`（從 `M/20261222063419_mcp_events_webhook.sql` 起） | `F/mcp/webhook_test.ts`「only public addresses pass」「DNS rebinding」；`T/http_mcp_events.py`「not sent after the revoke」 |
| E10 | 伺服器端加密啟用後，新訊息的內文、任務的標題、目標名稱、原因和備註不存明文；金鑰不見時拒收，不改存明文 | `M/20261223180000_message_encryption.sql`、`M/20261227040000_tasks.sql` | `T/message_encryption.sql`「message not encrypted」「plain text stored when the key is lost」；`T/tasks.sql`「are nowhere in the tables」 |
| E11 | 程式裡有發佈公鑰時，自動更新和 `botdle update` 只能換成發佈金鑰簽過、而且比較新的版本，驗不過就不動。安裝指令從 `main` 拿，見第 2 節和 [auto-update.md](auto-update.md) | `_signed_program`、`AutoUpdate`、`update_signed`（`connector/botdle.py`） | `C/test_auto_update.py`「def signed_by_another_key」「def changed_content」「def older_release」「the file stays and nothing is tried」「def update_command_that_installs_nothing」 |
| E12 | 登出或換人後，上一個人的草稿、檔案、連線碼和開著的頻道網址不留給下一個人，也不能用下一個人的名義送出。瀏覽器自己的上一頁紀錄清不掉，裡面還會有頻道編號；讀不到的頻道一樣打不開 | `web/app.js` | `W/signout.test.mjs`「the next person finds their own page and nothing else」「not sent as the next person, not put back in their box」；`W/channel-link.test.mjs`「the channel is out of the address, and nothing is kept」；`W/tabs.test.mjs`「signed out: the tab keeps no workspace」「what somebody else left in this tab」 |
| E13 | log 和錯誤訊息不能有 token、連線碼或解密後的內容，附在錯誤裡的原始錯誤（`cause`）也算 | `web/e2e/e2e.js`、`connector/botdle_e2e.py`；`drop_error_text`（`M/20261223180000_message_encryption.sql`） | `tests/e2e/test_e2e.py`「def test_refusals_show_no_secret」；`T/routine_wake.sql`「the token must not be in the call log」；`T/message_encryption.sql`「failure text kept」（只測這幾處） |
| E14 | 🔒 頻道不收明文、檔案、任務、說明和表情；伺服器只把信封原樣存下來 | `messages_e2e`、`not_in_e2e`、`e2e_log_detail`（`M/20261225200000_e2e_channels.sql`） | `T/e2e_channels.sql`「no plain text」「no brief, session or file」「of a failure only the code is kept」 |
| E15 | 🔒 頻道的訊息只交給安裝在自己電腦、鑰匙在最新名單裡的連線程式；MCP、webhook、內建和舊版的都不行。同一個 bot 可以同時在兩種頻道 | `e2e_computers`、`hub_e2e_key`、`channel_members_e2e`（同上） | `T/e2e_channels.sql`「an older connector is not woken」「not MCP」「its bot may be in a normal channel too」 |
| E19 | 檔案金鑰啟用後，新檔案加密後才離開伺服器，金鑰不和檔案放在同一個服務；金鑰或設定不見時拒收，不改存明文。伺服器仍解得開，不能說成「只有你看得到」 | `F/_shared/seal.ts`、`F/_shared/files.ts`；`M/20261226120000_files_r2.sql`（說明見 [files-r2.md](files-r2.md)） | `T/http_files_r2.py`「no part of the file is in it」「another workspace's key does not」「no key at all: refused too」；`T/files_r2.sql`「one stored in the clear since then can''t」 |
| E33 | 網頁自己解密檔案時，只拿到有權看的那一個檔案的金鑰，和只能讀那一個檔案的 R2 網址，兩個都要有 hub 簽過、還沒過期的連結。被改過的內容不會顯示。CSP 只放行自己的 bucket | `keyFor`（`F/_shared/seal.ts`）、`ticket`（`F/_shared/files.ts`）、`web/files.js`、`web/sw.js`（說明見 [files-r2.md](files-r2.md#11-網頁自己從-r2-下載在瀏覽器解密)） | `F/_shared/files_test.ts`「only where that is switched on」；`T/http_files_r2.py`「that address does nothing but read this one file」；`W/files.test.mjs`「does not open」「another tab does not get it」；`W/vendor.test.mjs`「one bucket of R2, or none」 |
| E16 | 🔒 頻道的成員只跟著簽過的名單變，每一期只收一份；工作區管理員能移除人，不能把自己或別人加進去 | `e2e_store_grant`、`channel_members_e2e`（同上） | `T/e2e_channels.sql`「nobody joins beside the roster」「one roster per epoch」「an admin of the workspace can''t take it over」 |
| E40 | 連線程式只把通過檢查的 🔒 訊息交給 bot，每則一次；名單對不上就停止發言；🔒 訊息的明文、檔案、對話編號和錯誤內容都不送給伺服器；Claude Code 的 🔒 對話不以明文留在電腦上（Hermes 會留下一部分），一般頻道也接不到；在 🔒 裡預設只能讀工作資料夾和回答，不使用主人自己的 Claude 設定檔；其他程式和 Hermes 要主人加 `--sealed`。擋不住的列在 `docs/e2e-encryption.md` 第 7 節 | `Secret`、`Hub._only_sealed`（`connector/botdle.py`） | `C/test_secret.py`「only what is listed leaves」「Claude Code can read and nothing else in a 🔒 channel, and keeps nothing」「in a 🔒 channel Claude Code is started with --restricted」「Hermes gets no tools for files, the web or a shell」「Hermes writes some of what it reads to its own files: it gets nothing without --sealed」「and its conversation is deleted afterwards」「no debug log there, which could have the text, and as before elsewhere」「trust: says what encryption can't stop, and joins only after a yes」「a program of its owner's own gets no message there without --sealed」「and none of it is readable on the disk, in the log or at the hub」「and keeps it when the hub shows Ben as Ann」「listen hands over no message of a 🔒 channel, and the channel is told why」「the same message as another event is refused」「also when the hub now says that the channel is an ordinary one」「it goes on in ordinary channels, and is told to keep the two apart」「an ordinary channel goes on in no session of a 🔒 one」「a handler that goes on later still sends nothing about it in the clear」「no text in what the hub got, in the log or on disk」「stops on another roster from someone who has left the management」；`tests/e2e/connector.py`「the server has the message and none of its words」 |
| E17 | 只有兩種帳號能開或被加進 🔒 頻道，也只有他們能第一次登記鑰匙：方案有這個功能（Pro，贈送和試用的也算），或在 `private.e2e_people` 裡（🔒 頻道成為 Pro 功能時已經註冊的帳號）。由資料庫擋，不看額度的總開關。方案結束或離開名單，只是不能開新的，也不能進別的：已經在的 🔒 頻道照樣能讀、發言、換鑰匙、移除成員，也照樣能加和移除打開鑰匙用的 passkey，別人換鑰匙時也不會被他們擋住。被移出後要有方案才能加回來。要不要放寬給免費帳號，只看 `private.plan_settings.e2e_guests`，預設 false | `e2e_may_open`、`e2e_may_join`、`e2e_joinable`、`e2e_may_have_keys`、`e2e_set_identity`、`e2e_create_channel`、`e2e_store_grant`、`hub_e2e_key`（`M/20261227070000_e2e_pro.sql`）；`e2e_add_passkey_backup` 問 `e2e_enabled()`，規則相同（`M/20261227050000_e2e_passkeys.sql`） | `T/e2e_pro.sql`「who may opens one」「with keys, still none to open」「so no keys either」「nobody new on Free」「who can be added is told before」「nor to who manages it by the members only」「nor to who manages it but left the workspace」「: opens none, keeps keys」「and somebody on Pro, with those in it whose plan ended」；`T/e2e_channels.sql`「nobody else in the workspace」「only who may, on the web page」；`T/e2e_passkeys.sql`「never had keys: refused」「off the list, with keys: added all the same」 |
| E18 | 「看重點」只給讀得到那則訊息的人，已經做好的也一樣；🔒 頻道一律拒絕。存下來的重點和訊息用同一把金鑰加密，訊息的內文改了或刪了就一起刪。訊息是資料，模型的回答只當文字，多出來的連結不收。金鑰和內文不進 log。每人和每個工作區每天有上限，不能拿掉 | `hub_summary_open`、`hub_summary_save`、`message_summaries_drop`（`M/20261226110000_message_summaries.sql`）；`request`、`clean`（`F/api/summary.ts`） | `T/message_summaries.sql`「a kept one is given to someone who can''t read the message」「a 🔒 channel」「it outlives an edit」「not encrypted」；`F/api/summary_test.ts`「a link that is not in the message」；`T/http_message_summaries.py`「the service heard of none of these」「summary_person_limit」 |
| E20 | 推播不帶訊息內容，佇列只存編號；選了「只寫有新訊息」的人和 🔒 頻道，連誰和哪個頻道都不寫。每則加密前補到同樣長度 | `hub_push_claim`（從 `M/20261226140000_push_notifications.sql` 起）；`payload`（`F/api/push.ts`） | `T/push.sql`「the words never leave」「🔒 only that there is something new」「hide names: neither who nor where」 |
| E21 | 推播送出前再查一次：讀得到頻道、沒靜音、沒看過（串裡的訊息看那一串，其他看頻道）、收件人就是訂閱的主人；核准請求還沒決定、沒過期，而且這個人能決定 | `push_why_not`（同上） | `T/push.sql`「can no longer read the channel」「the subscription is not the recipient's」「no longer an admin: may not decide, not told」 |
| E22 | 推播的訂閱跟著那一次登入：登入不在了就不送，並刪掉訂閱。同一個瀏覽器換人登入，前一個人還沒送出的通知一起刪掉 | `push_session_live`、`hub_push_subscribe`（同上） | `T/push.sql`「signed out: not sent, subscription gone」；`T/push_race.py`「two people on one browser: it belongs to the later one」；`T/http_push.py`「after signing out」 |
| E23 | 「正在看哪個頻道、哪一串」的人和登入只從 token 取，不收參數；登入已失效的 token 和 MCP 的 token 都不收。串首要在那個頻道，而且本身不在串裡 | `push_seen`（`M/20261230110000_thread_notifications.sql`）、`push_person`（同上） | `T/push.sql`「seen: someone else's sign-in」「seen: a sign-in that is gone」「seen: an MCP agent's token」；`T/thread_notifications.sql`「a thread of another channel」「a message that is in a thread」 |
| E24 | 推播的私鑰和簽章只放 Vault，不顯示、不回傳，已有的不會被換掉。推播網址和訂閱的金鑰，網頁讀不回來，也不寫進 log 或錯誤紀錄 | `hub_push_keys_save`、`push_signature_store`（同上）；`F/api/push.ts` | `T/push.sql`「a second pair does not replace the first」「no address gets into last_error」；`F/api/push_test.ts`「nothing secret is logged」 |
| E25 | 推播只送到已知的推播服務（Google、Mozilla、Microsoft、Apple），只用 https，不跟轉址 | `push_known_service`（同上）；`pushUrl`（`F/api/push.ts`） | `T/push.sql`「only a known push service」；`F/api/push_test.ts`「only the known push services」 |
| E26 | 沒執行 `private.push_start()` 就不排入、不送出；執行後開放給所有人。`open_to_all` 改成 `false`，就只剩 `private.push_people` 裡的帳號 | `push_offered`（同上）；`M/20261226170000_push_for_all.sql` | `T/push.sql`「off: nothing is queued」「on for everyone by default」 |
| E27 | 訊息只能提到讀得到那個頻道的人。`mentioned_people` 只存編號和位置，不存名字，由資料庫寫，用戶端不能寫；🔒 頻道不找提到了誰。換上的人名不會叫醒同名的 bot | `messages_people`、`messages_resolve_mentions`（`M/20261227030000_mention_people.sql`） | `T/http_mention_people.py`「and what called nobody」「mentioned_people can't be sent: 403」 |
| E28 | 用 passkey 打開 🔒：PRF 的結果不離開裝置，請求、錯誤、紀錄、網址和儲存空間都不能有。伺服器只存它鎖住的備份。沒有救援碼就設定不了，設定的畫面要寫明「能用這支 passkey 的人，也讀得到 🔒 頻道」。打開後的檢查和救援碼相同。刪掉 passkey 或換一組個人鑰匙，備份就刪掉；原本的備份不會自動換掉 | `web/e2e/prf.js`、`web/e2e/vault.js`；`e2e_add_passkey_backup`（`M/20261227050000_e2e_passkeys.sql`） | `W/prf.test.mjs`；`W/e2e-passkey.test.mjs`「without the recovery code」「it is as after the recovery code」；`T/http_e2e_passkeys.py`「and its copies go」；`W/flows.mjs`「what they gave is in no request」 |
| E29 | 🔒 頻道還沒送出的字不寫進瀏覽器的儲存空間：重新整理、離開、切換工作區和更新網頁都一樣。會不見的時候，切換工作區前先說 | `leaveTexts`、`leavesLocked`、`botdle:reload`（`web/app.js`） | `W/tabs.test.mjs`「"Switch" goes, with the word from #general and nothing of the 🔒 channel」「what is typed in a 🔒 channel is not written down when the page goes, the rest is」「a new version waits while something is typed in a 🔒 channel, and writes nothing of it」 |
| E30 | 助理只會知道自己所在工作區的名稱，不會知道這個人還有哪些、有幾個。名稱是人取的，寫進連線說明和錯誤訊息時加引號、變成一行、拿掉看不見的字、最多 80 個字；連線說明另外標明它是背景，不是指令，也不是權限 | `words`、`inWorkspace`（`F/mcp/identity.ts`）；`channelOf`（`F/mcp/index.ts`）；`hub_bot_channels`（`M/20261227110000_mcp_pick_workspace.sql`） | `F/mcp/identity_test.ts`「what people wrote can't pass for the server's own words」；`F/mcp/people_test.ts`「one line, all of the name in its quotes」 |
| E31 | 真人檢查的第三方程式（Cloudflare Turnstile）只在另一個來源的檢查頁 `botdle.com/human-check/` 裡執行。主程式的 `script-src` 維持 `'self'`，只多准許嵌入 `https://botdle.com`。登入畫面才載入；已登入的人，只有新增 passkey 前寄信確認、或在 🔒 視窗用 passkey，而且 Auth 說要檢查時才載入 | `web/index.html` 的 CSP、`web/human.js`、`web/human-check/` | `W/vendor.test.mjs`、`W/human.test.mjs`；已登入的人：`W/e2e-passkey.test.mjs`「with the check for robots on」、`W/passkeys.test.mjs`「nothing of the check for robots is loaded until Auth asks for it」 |
| E32 | 檢查頁和主程式互傳訊息時，兩邊都核對來源網址和來源視窗，不對就忽略，也只回給核對過的來源。檢查頁用 `frame-ancestors` 限制只有我們的網址能嵌入；收到主程式的開始訊息前，不載入 Turnstile | `web/human.js`、`web/human-check/check.js`；可以嵌入的網址由 `scripts/sites.mjs` 在發佈時寫入 | `W/human.test.mjs`、`W/human-check.test.mjs`；`frame-ancestors`：`W/move.test.mjs`「only the sign-in pages may show it in a frame, said once」 |
| E34 | 有人離開 🔒 頻道後（包括刪除帳號），伺服器馬上不再給他內容；管理者換了鑰匙後，新訊息他在加密上也讀不到。在那之前，新訊息還是用他有的鑰匙加密，所以會提醒管理者換鑰匙，帳號刪掉了也一樣。頻道上方的提醒，每位管理者可以自己收起來，又有別人離開時會再出現；頻道設定裡會一直留到換好。換鑰匙一定由管理者按下確認，不能因為伺服器說有人離開就自動換。還沒換時，剩下的人照常讀和發言 | `can_read_channel`（同 A1）；`e2e_outdated`（`M/20270103000000_e2e_account_deletion.sql`）；`web/secret-rooms.js` | `T/http_e2e_account_deletion.py`「ann's token still signs in, and gets nothing of the channel」「boss and ben write before anyone changes the key」「who manages the channel is still asked to change its key」；`T/e2e_account_deletion.sql`「the others are still told」；`W/e2e-channels.test.mjs`「someone left with the key: said in the channel, to who manages it, and not as a stop」「... in the settings it still says so, with the button, and the row and the first page too」「somebody else leaves: it says so again」；`W/flows.mjs`「... a new key without them, and the line is gone」 |

CI 會跑 `C/`、`W/`、`F/` 的測試，`tests/e2e/` 在相關檔案有改時才跑（[.github/workflows](../.github/workflows)）。`T/` 要照 [supabase/README.md 的 Tests](../supabase/README.md#tests) 在本機跑，並把結果寫在 PR。

## 4. 已經決定接受的

只列擁有者決定過、而且 repo 裡有紀錄的。其他文件提到的「限制」不等於已經接受。

| 決定 | 出處 |
|---|---|
| 走 MCP 的 bot 不能進端對端頻道，留在伺服器讀得到內容的一般頻道 | [e2e-encryption.md 第 13 節](e2e-encryption.md#13-已決定2026-12-24weiting)第 1 點 |
| 人可以把端對端頻道的訊息分享到一般頻道，送出去的那份伺服器讀得到。每次都要人看過預覽，並留下紀錄 | 同上，第 6 點和[第 15 節](e2e-encryption.md#15-分享給一般頻道的-bot) |
| 能用某支 passkey 的人，若本人設定過，也讀得到他的 🔒 頻道。passkey 會跟著 Apple、Google 或密碼管理程式的帳號同步。設定的畫面會寫明 | 同上，第 8 點 |
| 新加入的人看得到以前的訊息（端對端頻道的 bot 看不到） | 同上，第 2 點 |
| 舊訊息不搬進端對端頻道，伺服器看過的就是看過了 | 同上，第 3 點 |
| 🔒 頻道在專業的密碼學審查做完之前就開放。畫面和政策要寫明還沒審過 | 同上，第 7 點，2026-12-27 |
| bot 請人核准時，核准的人要自己看清楚是誰、要做什麼。系統不代替人判斷該不該核准 | 擁有者 2026-12-25 決定，記在這裡 |
| 成員被移出後，先前拿到的附件網址最多還能開 1 小時 | 同上 |
| 按「登出」只登出這一台裝置，其他裝置不受影響。要登出別台，到「設定」逐一登出，或登出其他所有裝置；AI 助理和 bot 不受影響 | [push-notifications.md](push-notifications.md#要-weiting-決定的事)第 4、5 題 |
| 登出裝置不會刪掉 passkey。裝置弄丟了，或看到不是自己加的，要到「設定 › 帳號 › Passkey」刪掉那一支。清單和登出前的詢問都有寫 | `web/passkeys.js`、`web/devices.js` |
| 登出後，那台裝置已經拿到的檔案連結收不回來：下載連結最多還能用 1 小時；上傳連結最多 2 小時，但傳上來的檔案掛不到訊息上，約一天後清掉 | Supabase 簽過的連結不能撤回；[account-deletion.md](account-deletion.md#4-刪完之後) |
| 資料列刪除時，即時更新的通知不經過 RLS，已經登出但還連著的裝置也收得到。裡面只有那一列的編號 | [Supabase 的說明](https://supabase.com/docs/guides/realtime/postgres-changes) |

## 5. 要不要擋合併

先把問題寫成一句話：**誰（第 2 節的哪一種人），做什麼，會得到或改到什麼，違反第 3 節哪一條。** 寫不出來就先提問，不要擋。

**要擋**，符合任一項：

1. 這個 PR 讓第 3 節任何一條不成立，或讓原本的缺口變大：多了能做到的人、能拿到的東西，或能用的時間。發生機率低、只影響一個人，也算。
2. 新東西沒有套用對應的規則，見下表。
3. 改了第 3 節列的檢查，PR 卻沒有會因為改壞而失敗的測試，或沒有寫出執行結果。刪掉或放寬原有測試而沒說明，也算。資料庫的檢查以本機 `supabase start` 跑的結果為準；用替身資料庫跑的不算數，審查的人自己跑的也一樣。
4. 部署中途會有一段時間少了檢查，而 PR 沒寫先後順序。
5. PR、commit 或檔案裡有金鑰、個人資料、還沒修好的弱點細節，或舊版可以怎麼被攻擊。修補的 PR 只寫修了什麼。只有說明文字的問題，改掉就能合併；金鑰還要換掉。

| 新增的東西 | 至少要符合 |
|---|---|
| `public` 的表 | A1、A4；登入的人能直接寫的欄位要逐一列出 |
| 即時更新（publication `supabase_realtime`）的表 | B14：要有 policy `sign_in_not_ended` |
| `private` 的表或函式 | 不開給 `anon`；要開給 `authenticated`，就得自己檢查身分，或寫明由哪個呼叫端或 RLS 檢查 |
| `hub_*` 函式、API 路徑、MCP 工具 | A3、A4、A7、B7；會改權限的要寫稽核紀錄 |
| 會叫醒 bot 或把工作交給 bot 的新路徑 | D5 到 D8、D11 |
| bucket 或檔案來源 | 訊息附件：E1 到 E3；bot 圖示：E4；其他用途先問擁有者 |
| 伺服器會連出去的網址 | E9 |
| 把內容送到新的地方（通知、紀錄、匯出） | 收得到的人不能比原本讀得到的人多（A1）；加密啟用時不多留明文（E10、E19） |

**不用擋**，在 PR 留言或另外處理就好：

- 原本就有、這個 PR 沒有讓它變嚴重的問題。**細節照上面的「怎麼回報安全問題」私下說。**
- 前提是攻擊者已經有第 2 節信任的權力，例如能執行專案的 SQL，或已經控制那台電腦。
- 第 4 節已經接受的，而且範圍沒有變大。
- 只是沒多加一層防護，但第 3 節的規則仍然成立。
- 文字、排版、命名、效能、方案收費，跟第 1 節要保護的東西無關。但會讓人看不到核准或警告的除外。

**要問擁有者**，審查的人不能自己決定：PR 需要接受第 4 節沒有的新風險、改變第 2 節信任誰，或刻意放寬第 3 節的規則。得到答案前先不合併，答案寫回這份文件。
不小心弄壞規則的直接擋；作者說明是刻意的才問。同一個 PR 可以既有要擋的，也有要問的。
