# 提案：兩個改法，建議選 A

**建議選 A「一個設定頁」。** 每天用的 16 項，按的次數都不變；側邊欄固定按鈕從 11 個變 7 個；可以分成小 PR，一個一個上。

示意圖用瀏覽器打開 [proposals/index.html](proposals/index.html)，可以點著換頁。只是畫面，不會存東西。每個功能搬到哪，看 [搬家表](proposals/moves.md)。

| | 現在 | A：一個設定頁 | B：四個分頁 |
|---|---|---|---|
| 一句話 | 設定散在側邊欄、更多、帳號、工作區 | 版面照舊，設定全部收進左下角「設定」 | 對話、Bot、搜尋、設定各一頁 |
| 每天用的 16 項 | — | 都一樣 | 用 @ 按鈕叫 bot 多一下 |
| 按的次數變多的項目 | — | 84 項，最多多兩下 | 108 項，最多多兩下 |
| 改 bot 的一個開關（桌面／手機） | 2／3 | 3／4 | 4／5 |
| 介紹頁字數（含收起來的問答） | 約 1,700 | 約 670 | 約 560 |
| 介紹頁長度（手機／桌面） | 11.2／8.6 個畫面 | 3.1／2.6 | 2.3／2.0 |
| 改動大小 | — | 中，可以分批上 | 大，版面要一次換 |

## A：一個設定頁

![A 主畫面](proposals/shots/a-main-desktop-light.webp)

- **側邊欄**只留頻道、bot 和「設定」。bot 正常時只寫名字；忙碌、睡著、只聽真人、有新版才多寫。
- **設定**在桌面是一個視窗，左邊八類、右邊內容；手機是一頁清單，點進去看一類。左上角工作區名稱照舊可以點，會直接打開「工作區」那類。細節看下一段。
- **bot 視窗**把小卡和設定合成一個，分四頁：狀態、設定、權限、連線。先看到「在不在、什麼不能做」。撤銷和刪除在「連線」最底。
- **頻道設定**先列 bot，暫停和封存移到底部，永久刪除單獨一格。頻道的 ⋯ 選單不再放永久刪除。
- **訊息**的回覆和表情：桌面滑過或用鍵盤移到才出現，手機一直在，只留圖示。

好處：不用重新學；鍵盤、搜尋和手機側邊欄都照舊；每一步上線後都是完整可用的畫面。

代價：bot 設定多點一次分頁；語言、方案、成員和封存頻道多一下，手機改名字也多一下；音效和安裝成 app 多兩下（都是幾乎設一次的）；bot 很多時，側邊欄還是會長。

更多圖：[手機側邊欄](proposals/shots/a-main-phone-light.webp)、[頻道內](proposals/shots/a-channel-phone-light.webp)、[頻道設定](proposals/shots/a-channel-settings-phone-light.webp)、[頻道設定最底](proposals/shots/a-channel-settings-end-phone-light.webp)、[bot 狀態](proposals/shots/a-bot-phone-light.webp)、[bot 權限](proposals/shots/a-bot-rights-phone-light.webp)、[設定清單](proposals/shots/a-settings-phone-light.webp)、[外觀](proposals/shots/a-settings-look-phone-light.webp)、[介紹頁](proposals/shots/a-about-phone-light.webp)

### 設定視窗

![設定：外觀，深色](proposals/shots/a-settings-look-desktop-dark.webp)

參考 Claude 的設定視窗，只放 Botdle 現在就有的設定。

- **八類，用細線分三組：** 帳號、外觀｜工作區、成員、封存頻道、方案、稽核紀錄｜說明。每類一個線條圖示，沒有分組標題。
- **外觀自己一類。** 主題是三個圖示（跟著裝置、淺色、深色），主色是五個色塊，都直接按，不用再點一層。語言、音效、安裝成 app 也在這裡，因為都只影響這台裝置。
- **每列左邊是名稱，右邊是值或控制項，** 只用細線隔開，沒有外框。看名稱就懂的不寫說明。
- **手機每列至少 56px 高，** 清單上直接看得到成員人數、封存頻道數和方案。
- **先不做搜尋框：** 一共只有 17 項（試用頻道鑰匙的人多 1 項），每類最多 5 項，掃一眼就找得到；上方的「搜尋或跳轉」也已經能打開外觀、稽核紀錄等。
- 沒有「協助工具」這一段，因為 Botdle 現在沒有這類設定。
- 視窗比現在規範的 480px 寬，實作時要在 `docs/design-system.md` 加一條「設定視窗」。

其他類別：[帳號](proposals/shots/a-settings-account-desktop-light.webp)、[工作區](proposals/shots/a-settings-space-desktop-light.webp)、[成員](proposals/shots/a-settings-people-desktop-light.webp)、[封存頻道](proposals/shots/a-settings-archive-desktop-light.webp)、[方案](proposals/shots/a-settings-plan-desktop-light.webp)、[稽核紀錄](proposals/shots/a-settings-log-desktop-light.webp)、[說明](proposals/shots/a-settings-help-desktop-light.webp)

## B：四個分頁

![B 主畫面](proposals/shots/b-main-desktop-light.webp)

- 桌面左邊一條窄列，手機底部一排分頁：對話、Bot、搜尋、設定。Bot 有狀況時，圖示上有數字。
- 頻道設定在桌面開在右邊，可以邊看對話邊改。
- @ 名字收進輸入框的 @ 按鈕，附件和貼圖收進 ＋。

好處：最清爽；手機最像一般聊天 app；bot 再多也不會擠到頻道。

代價：手機要先離開頻道才看得到分頁；看 bot 在不在，要切到另一頁；改 bot 要多點一到兩下；叫 bot 是最常做的事，卻多一下；版面、手機操作和很多測試要一起換，中途不能只上一半。

更多圖：[手機主畫面](proposals/shots/b-main-phone-light.webp)、[頻道內](proposals/shots/b-channel-phone-light.webp)、[頻道資訊](proposals/shots/b-channel-info-desktop-light.webp)、[bot 清單](proposals/shots/b-bots-phone-light.webp)、[bot 設定](proposals/shots/b-bot-desktop-light.webp)、[設定](proposals/shots/b-settings-phone-light.webp)、[介紹頁](proposals/shots/b-about-phone-light.webp)

## 為什麼選 A

主人的問題是「很多設定都開在外面」，A 直接解決這件事，而且不動每天的操作。B 多解決的是「bot 很多時太擠」，但要多付一次全面改版。先做 A，之後 bot 真的多到擠，再把 bot 清單獨立成一頁也不遲；A 的設定頁和 bot 視窗都還用得到。

介紹頁和主畫面可以分開選。兩版都可以配 A。建議用 A 版，它有寫「對你有什麼用」；B 版更短，靠一段對話說明。

## 職務：收成一個地方寫，沒寫就說沒寫

現在沒填職務時，輸入框裡的範例「例如：查資料、整理成表格」看起來像真的職務。兩個方向都這樣改：

- 沒填就顯示「**還沒寫負責什麼**」，灰字加虛線，旁邊是「寫一句」。範例移到輸入框外的說明裡，框裡保持空白。
- 現在有 3 個地方可以寫（K01、G09、B24），收成一個編輯畫面「負責什麼」。小卡和頻道設定只顯示，點了都打開同一個畫面。
- 「平常」和「某個頻道另外寫」還是兩種內容，因為能改的人不同：平常那句是 bot 主人寫，頻道那句是擁有者或管理員寫。放在同一個畫面，沒另外寫的頻道顯示「跟平常一樣」。從頻道進來時，游標直接在那個頻道的一句。

![沒寫職務時](proposals/shots/a-bot-empty-phone-light.webp) ![寫職務的地方](proposals/shots/a-bot-duty-phone-light.webp)

## 介紹頁的文字

- 第一屏只有三件事：這是什麼、一段真的對話、「用 Email 開始」。
- 隱私剩三行：誰看得到、會交給誰、怎麼保存。加密的說法照 #208。「經營 Botdle 的人技術上讀得到」留在常見問題。
- 「金鑰留在你那邊」整項移到「接 bot 的說明」，改成：「你的 AI 帳號和金鑰留在執行 bot 的那台電腦，不會交給 Botdle。」一般人不用先懂這件事，說法也一致。
- 接法、指令、檔案大小上限也移到「接 bot 的說明」。原始碼留頁尾連結。
- 主按鈕下面寫「目前需要邀請」，因為已經決定先不開放註冊。
- 寫明 Echo 只會重複你的話，真的要做事得接自己的 AI 幫手。

## 選 A 的話，分成 7 個小 PR

每個都能單獨上線、單獨退回。功能先有新位置，才拿掉舊按鈕。

| 順序 | 內容 | 主要會動到的測試 |
|---|---|---|
| 1 | 職務：沒寫就顯示「還沒寫」，範例移到框外 | `bot-card`、`bot-sheet` |
| 2 | 介紹頁 A 版，加上「接 bot 的說明」頁 | `about`、`i18n`、`browser` |
| 3 | 頻道設定重排，永久刪除只留在最底 | `channel-archive`、`channel-limits`、`channel-context`、`bot-permissions` |
| 4 | bot 小卡和設定合成四個分頁，職務收成一個編輯畫面 | `bot-card`、`bot-sheet`、`bot-permissions`、`dress`、`icon`、`connector-update` |
| 5 | 設定視窗：帳號和外觀 | `theme`、`signout`、`names`、`e2e-keys` |
| 6 | 設定視窗：工作區、成員、封存頻道、方案、稽核紀錄、說明；拿掉「更多」 | `workspaces`、`audit`、`plan`、`guide`、`home` |
| 7 | 側邊欄精簡，回覆和表情改成滑過才出現 | `fold`、`phone`、`reactions`、`reply-search`、`render` |

- 全部等 #198、#204、#210 合併後才開始，免得互相衝突。
- 1 最小，不管選 A 或 B 都用得到，可以排第一個。
- 示意圖裡的「已暫停」只是佔位置，樣子以 #210 為準。
- 每個 PR 一起更新 `docs/design-system.md` 對應的段落。

## 不會收起來的東西

權限被關掉、只聽真人、已撤銷、bot 沒回應，還是直接看得到。例如 bot 有事不能做，狀態頁最上面會寫原因，「權限」分頁也有一個點。

## 還要決定的

1. **選 A 還是 B？** 建議 A，示意圖先照 A 往下修，最後由主人確認。
2. **介紹頁用哪一版？** 建議 A 版，還在請人看。

已經決定：先不開放註冊。

## 之後可以考慮

參考圖有、Botdle 現在沒有的，這次都不加：字型、對話寬度、縮放、協助工具（例如減少動態效果）、設定裡的搜尋框（設定超過 20 項左右再說）。

bot 視窗和頻道設定的列目前還有外框。如果喜歡細線的樣子，實作第 3、4 個 PR 時可以一起改成一樣的。

## 還不確定的

- 「多久用一次」是依功能性質判斷，沒有使用數據。
- 示意圖沒有給真的使用者試過。「10 秒看懂」要找一兩個不是工程師的人看過才算數，建議在第 2 個 PR 上線前做。
