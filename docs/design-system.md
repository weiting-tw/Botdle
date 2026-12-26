# Botdle 設計規範（Design System v1.3）

> **先讀這段（和下文不同時，以這段為準）**
> - **現況**以 [design-system-gaps.md](design-system-gaps.md) 為準；下文的狀態（包括第 11 節）是定稿當時的，有些已經過期。
> - **對比度**以 `web/tests/theme.test.mjs` 為準，它讀 `web/style.css` 的實際值，每個 PR 的 CI 都會跑。`scripts/check_contrast.py` 不是 CI 關卡，只在改規範色碼時手動跑。
> - 差距表[「要先決定的事」](design-system-gaps.md#要先決定的事)定案前，先不要照規範改那幾項。

> 狀態：完整定稿（可直接放入 repo `docs/design-system.md` 作為單一設計規格來源）
> 變更摘要（自 v1.2）：補齊 **§9 動態特效、緩動曲線與微互動規範**（按鈕回饋、Modal/Toast 進出、引用高亮淡出、捲動底部漸層提示、骨架屏 shimmer 與無障礙降級），並同步更新第 11 節 MUST 檢查清單。
> 適用範圍：`web/` 所有畫面（桌面版、手機 360px+、PWA 已安裝模式、淺色／深色／五色主題）
> 偏好鍵值：`localStorage['botdle.mode']`（`light | dark | system`）、`localStorage['botdle.theme']`（`blue | green | pink | purple | amber`）
> **分級定義**：**MUST**＝PR 合併前必須通過（第 11 節清單僅列 MUST）；**SHOULD**＝建議項目，清楚與可用性優先。
> **驗證狀態標記**：本文第 1 節色碼對比度**已由隨附 `check_contrast.py` 實測驗證（262 項配對，0 失敗）**；其餘元件行為項目標示「已合入」或「待實作／待驗收」。

---

## 1. 色彩 Token（沿用 `web/style.css` 現有變數名稱）

採雙層控制屬性：`<html data-mode="light | dark | system" data-theme="blue | green | pink | purple | amber">`。
為避免與其他前端 PR 產生大範圍 diff 衝突，**直接沿用 `web/style.css` 現有變數名稱**，深淺模式僅切換變數值。

### 1.1 中性色、浮層、停用態與更新橫幅（已驗證）

| Token（沿用舊名／新增） | 淺色值（Light） | 深色值（Dark） | 用途 | 實測對比度（Light｜Dark） |
|---|---|---|---|---|
| `--paper` | `#FFFFFF` | `#0F1419` | 主訊息區、輸入框底 | 主文字 `16.49:1`｜`16.75:1` |
| `--paper-elevated` *(新增，自 `--paper` 拆出)* | `#FFFFFF` | `#1F2933` | Modal、Popover、Toast | 主文字 `16.49:1`｜`13.35:1` |
| `--mist` | `#F6F8FA` | `#171E26` | 卡片底色、次要區塊 | 主文字 `15.49:1`｜`15.20:1` |
| `--text` | `#182026` | `#F0F4F8` | 主要內文、標題 | 對應 `--paper`：`16.49`｜`16.75` |
| `--muted` | `#52606D` | `#A6B5C5` | 時間戳、輔助說明 | 對 `--paper` `6.46`｜`8.85`；對 `--mist` `6.06`｜`8.03` |
| `--edge` *(加深)* | `#7D8996` | `#6B7C8F` | 輸入框／按鈕／控制項邊框（≥ 3.0:1） | 對 `--paper` `3.56`｜`4.32`；對 `--mist` `3.35`｜`3.92` |
| `--line` | `#D9E2EC` | `#2E3B47` | 純裝飾分隔線、引用外框 | 裝飾用途（非資訊承載） |
| `--chip` *(補齊)* | `#E8EEF5` | `#27323E` | 標籤、篩選膠囊底 | 搭配 `--text`：`14.12:1`｜`11.79:1` |
| `--disabled-bg` *(新增)* | `#E4E9F0` | `#222B35` | 停用按鈕／輸入框底 | — |
| `--disabled-text` *(新增)* | `#566370` | `#8B9AA9` | 停用按鈕／輸入框文字 | 對 `--disabled-bg`：`5.04:1`｜`4.98:1` |
| `--scrim` *(新增)* | `rgba(15, 23, 42, 0.45)` | `rgba(0, 0, 0, 0.65)` | Modal 遮罩背景 | 遮罩層 |
| `--banner-bg` *(新增)* | `#102A43` | `#F0F4F8` | `#update-note` 更新橫幅高對比底 | 搭配 `--banner-text`：`14.64:1`｜`16.75:1` |
| `--banner-text` *(新增)* | `#FFFFFF` | `#0F1419` | 更新橫幅文字 | — |
| `--banner-btn-bg` *(新增)* | `#FFFFFF` | `#0F1419` | `#update-now` 按鈕底 | 搭配 `--banner-btn-text`：`14.64:1`｜`18.51:1` |
| `--banner-btn-text` *(新增)* | `#102A43` | `#FFFFFF` | `#update-now` 按鈕字 | — |

### 1.2 五組配色主題與同色系深色側欄（已驗證）

- 預設 `blue` 維持現有深藍側欄 `--bg-sidebar: #191A2E` 與主色 `#3A4FE0`；深色模式側欄再暗一階（`#101120`）。
- 其餘四組色系（`green`、`pink`、`purple`、`amber`）使用**同色系深色側欄**，深色模式再暗一階。
- 淺色 `--accent-soft` 微幅加深，讓自己的訊息氣泡與白底 `#FFFFFF` 更容易區分（對白底 `1.11–1.19:1`），且仍維持 `--accent-text` ≥ `4.5:1`、`--edge` ≥ `3.0:1`。
- 側欄內禁止再寫死 `#9ba6ff`、`#d5d9ff`、`#4a4c70` 等舊色碼，一律改用 `--on-sidebar`、`--on-sidebar-muted`、`--sidebar-hover` 等變數。

| 主題 | 模式 | `--accent` | `--on-accent` | `--accent-press` | `--accent-text` | `--accent-soft` | `--bg-sidebar` | `--on-sidebar` | `--on-sidebar-muted` | `--sidebar-hover` |
|---|---|---|---|---|---|---|---|---|---|---|
| `blue`（預設） | light | `#3A4FE0` | `#FFFFFF` | `#2C3EC0` | `#3144C8` | `#E8ECFD` | `#191A2E` | `#F4F6FC` | `#B6BDD4` | `#262847` |
| `blue` | dark | `#7C93FA` | `#0F1419` | `#99AAFC` | `#93A6FC` | `#1B223C` | `#101120` | `#F0F3FA` | `#A7AFC9` | `#1B1D36` |
| `green` | light | `#047857` | `#FFFFFF` | `#065F46` | `#047857` | `#D8F3E6` | `#0F2A22` | `#F0FAF6` | `#A7D3C5` | `#193E33` |
| `green` | dark | `#34D399` | `#0F1419` | `#6EE7B7` | `#6EE7B7` | `#122923` | `#091A15` | `#ECF7F3` | `#98C4B6` | `#122A22` |
| `pink` | light | `#BE185D` | `#FFFFFF` | `#9D174D` | `#BE185D` | `#FCE6F0` | `#2E1424` | `#FCF2F8` | `#DAB4C9` | `#421F35` |
| `pink` | dark | `#F472B6` | `#0F1419` | `#F9A8D4` | `#F9A8D4` | `#2D1725` | `#1C0C16` | `#FAF0F6` | `#CAA3B9` | `#2E1525` |
| `purple` | light | `#6D28D9` | `#FFFFFF` | `#5B21B6` | `#6D28D9` | `#EFEAFE` | `#211536` | `#F6F3FC` | `#C3B6DF` | `#32214F` |
| `purple` | dark | `#A78BFA` | `#0F1419` | `#C4B5FD` | `#C4B5FD` | `#221A37` | `#140C22` | `#F3F0FA` | `#B4A7D1` | `#23163B` |
| `amber` | light | `#B45309` | `#FFFFFF` | `#92400E` | `#B45309` | `#FEF2D6` | `#2E1D0E` | `#FCF6EF` | `#D7BEA4` | `#432B16` |
| `amber` | dark | `#FBBF24` | `#0F1419` | `#FCD34D` | `#FCD34D` | `#2D2112` | `#1C1108` | `#FAF3EC` | `#C8AE94` | `#2E1D0F` |

**`check_contrast.py` 實測對比度（全數 PASS）**

| 主題／模式 | `on-acc/acc` | `on-acc/press` | `at/paper` | `at/mist` | `at/soft` | `text/soft` | `edge/soft` | `soft/paper` | `on-sb/sb` | `sb-muted/sb` | `on-sb/hover` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `blue` light | 6.22 | 8.21 | 7.52 | 7.07 | 6.39 | 14.02 | 3.03 | 1.18 | 15.82 | 9.13 | 13.16 |
| `blue` dark | 6.53 | 8.38 | 8.02 | 7.28 | 6.79 | 14.17 | 3.66 | 1.18 | 16.83 | 8.56 | 14.82 |
| `green` light | 5.48 | 7.68 | 5.48 | 5.15 | 4.67 | 14.04 | 3.04 | 1.17 | 14.34 | 9.29 | 11.08 |
| `green` dark | 9.63 | 12.14 | 12.14 | 11.02 | 10.08 | 13.90 | 3.59 | 1.21 | 16.38 | 9.32 | 13.89 |
| `pink` light | 6.04 | 7.88 | 6.04 | 5.67 | 5.09 | 13.91 | 3.01 | 1.19 | 15.46 | 9.14 | 12.98 |
| `pink` dark | 6.99 | 10.21 | 10.21 | 9.26 | 9.18 | 15.07 | 3.89 | 1.11 | 16.94 | 8.49 | 15.09 |
| `purple` light | 7.10 | 8.98 | 7.10 | 6.67 | 6.05 | 14.03 | 3.03 | 1.18 | 15.63 | 9.04 | 13.06 |
| `purple` dark | 6.80 | 10.03 | 10.03 | 9.10 | 8.95 | 14.95 | 3.86 | 1.12 | 16.88 | 8.49 | 14.93 |
| `amber` light | 5.02 | 7.09 | 5.02 | 4.72 | 4.52 | 14.83 | 3.21 | 1.11 | 15.07 | 9.08 | 12.26 |
| `amber` dark | 11.09 | 12.84 | 12.84 | 11.65 | 10.89 | 14.20 | 3.67 | 1.18 | 16.85 | 8.77 | 14.70 |

> 注意：`green` 主色同 `--ok`、`amber` 主色同 `--busy`；狀態燈旁禁止放置 `--accent` 裝飾圓點，避免視覺混淆。

### 1.3 固定語意狀態色與 Soft 底色（已驗證；MUST 不隨主色系改變）

> 統一命名：忙碌狀態的 Soft 底色名稱固定為 **`--warn-soft`**（與既有 CSS 一致）。

| 狀態 | 主 Token | Light（fg｜on-fg｜對比） | Dark（fg｜on-fg｜對比） | Soft 底 Token | Light（bg｜fg｜對比） | Dark（bg｜fg｜對比） | 必備非色彩標記（MUST） |
|---|---|---|---|---|---|---|---|
| 在線 | `--ok` | `#047857`｜`#FFFFFF`｜5.48 | `#34D399`｜`#0F1419`｜9.63 | `--ok-soft` | `#ECFDF5`｜`#065F46`｜7.29 | `#122923`｜`#6EE7B7`｜10.08 | 實心圓＋`aria-label="在線"` |
| 忙碌 | `--busy` | `#B45309`｜`#FFFFFF`｜5.02 | `#FBBF24`｜`#0F1419`｜11.09 | `--warn-soft` | `#FFFBEB`｜`#92400E`｜6.84 | `#2D2112`｜`#FCD34D`｜10.89 | 沙漏或脈動環＋「執行中」 |
| 睡著／離線 | `--idle` | `#4B5563`｜`#FFFFFF`｜7.56 | `#9CA3AF`｜`#0F1419`｜7.29 | `--idle-soft` | `#F3F4F6`｜`#374151`｜9.37 | `#222831`｜`#D1D5DB`｜10.07 | 空心圓或 `zZz`＋相對時間 |
| 錯誤／危險 | `--bad` | `#B91C1C`｜`#FFFFFF`｜6.47 | `#F87171`｜`#0F1419`｜6.69 | `--bad-soft` | `#FEF2F2`｜`#991B1B`｜7.60 | `#321818`｜`#FCA5A5`｜8.65 | 警示三角＋人話原因 |
| 加密 | `--e2e` | `#0F766E`｜`#FFFFFF`｜5.47 | `#2DD4BF`｜`#0F1419`｜9.94 | `--e2e-soft` | `#F0FDFA`｜`#115E59`｜7.27 | `#102826`｜`#5EEAD4`｜10.49 | 鎖頭＋`aria-label="端對端加密"` |

### 1.4 側欄 `#sidebar` 專屬覆寫（已驗證）

因淺色模式五組側欄均為**深色底**，不得沿用淺色模式的 `--accent` 焦點框與深色狀態色。`#sidebar` 內部 MUST 覆寫如下：

- **焦點框（MUST）**：`#sidebar :focus-visible` 改用 **`--on-sidebar`**（`outline: 2px solid var(--on-sidebar); outline-offset: 2px;`），全數主題實測對比度 `11.08–16.94:1`。
- **固定深色狀態色組（MUST，含 `#174` 修正）**：
  - `--ok: #34D399`（最低 `6.14:1` @ `green` light hover）
  - `--busy: #FBBF24`（最低 `7.07:1` @ `green` light hover）
  - `--idle: #9CA3AF`（最低 `4.65:1` @ `green` light hover）
  - **`--bad: #FCA5A5`**（`#174` 修正自 `#F87171`，最低 `6.22:1` @ `green` light hover、`6.93:1` @ `amber` light hover）
  - `--e2e: #2DD4BF`（最低 `6.34:1` @ `green` light hover）
- **MUST**：bot 臉色／角色識別色保持固定，不隨 `data-theme` 改變。

### 1.5 可重現對比度檢查腳本

隨附 **`check_contrast.py`** 作為 CI gate（建議放入 `scripts/check_contrast.py`），直接執行 `python3 scripts/check_contrast.py`：
1. 檢查中性色、停用態、更新橫幅文字對比 ≥ `4.5:1`，`--edge` ≥ `3.0:1`。
2. 檢查五色 × 深淺主題之 `--on-accent`、`--accent-text`（含對 `--accent-soft`）≥ `4.5:1`，`--edge` 對 `--accent-soft` ≥ `3.0:1`。
3. 檢查 `#sidebar` 內 `--on-sidebar`、`--on-sidebar-muted`、`--on-sidebar` 焦點框及五個固定狀態色對 **`--bg-sidebar` 與 `--sidebar-hover`** 均 ≥ `4.5:1`（焦點框 ≥ `3.0:1`）。
4. 任意配對失敗即 exit code `1` 擋下合併。

---

## 2. 字體級距（Typography）
- 無襯線：`system-ui, -apple-system, "PingFang TC", "Noto Sans TC", "Segoe UI", sans-serif`
- 等寬：`ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace`
- 級距：`--text-xs` `12px/16px`（MUST ≥ 12px）、`--text-sm` `13px/18px`、`--text-base` `15px/22px`、`--text-md` `16px/24px`（手機 `<input>`／`<textarea>` **MUST ≥ 16px** 防 iOS 自動縮放）、`--text-lg` `18px/26px`。
- **SHOULD**：時間戳、計數與稽核編號加 `font-variant-numeric: tabular-nums`。

---

## 3. 間距、圓角與陰影
- **間距**：`--space-1: 4px`、`--space-2: 8px`、`--space-3: 12px`、`--space-4: 16px`、`--space-6: 24px`。
- **圓角**：`--radius-sm: 6px`、`--radius-md: 10px`、`--r: 14px`（沿用原 14px）、`--radius-full: 9999px`。
- **陰影**：`--shadow-sm`、`--shadow-md`、`--shadow-lg`（深色模式加重透明度至 `0.40 / 0.55 / 0.65`）。

---

## 4. Icon 使用原則
- **MUST**：僅高共識通用圖示可單獨顯示：`＋`、`×`、`🔍`、`⚙`、`📎`、`➤`、`⋯`、`↩`。
  - *建議擴充（待 Weiting 確認）*：加入表情、返回、上一則／下一則、選單圖示；「回到最新訊息」維持可見文字。
- **MUST**：高風險或不易直覺判斷的動作（刪除、永久刪除、撤銷、核准、拒絕、封存、錯誤原因、「為什麼 bot 沒回」）必須保留可見文字。
- **移除未送出附件**：採 `×` 純圖示（附 `aria-label="移除附件"`）**搭配 5 秒「復原（Undo）」Toast**（對齊文字盤點與 `@wilber-company` 建議）。
- **MUST**：純圖示按鈕必須同時具備 `aria-label` 與 `title`；手機無 hover，禁止只靠 tooltip 傳達必要資訊。

---

## 5. 按鈕尺寸、44px 觸控熱區與鍵盤焦點
- **MUST**：手機與觸控裝置所有可點元素實際熱區 **≥ 44×44px**。
- **MUST（不重疊驗收）**：相鄰控制項的實際觸控熱區不可互相覆蓋；`browser.mjs` 掃描時除量中心點到四邊距離外，須檢查兩兩熱區 bounding box 交集為空。
- 側欄小 `＋` 按鈕（已於 `#169` 實作）：視覺 `26px` 圖示，以透明熱區外擴至 `44×44px`（不覆蓋標題文字或相鄰項目）。
- **MUST（焦點框）**：
  - 主內容區與彈窗：`outline: 2px solid var(--accent); outline-offset: 2px;`
  - `#sidebar` 內部：`outline: 2px solid var(--on-sidebar); outline-offset: 2px;`

---

## 6. 核心元件結構規範

### 6.1 側欄雙區捲動（對齊 `#169`）
- `height: 100dvh`，採 **CSS Grid** 分配頻道區與 bot 區高度（取代舊版 `max-height: 45%`），讓兩區各自項目少時不浪費空間、多時各自獨立 `overflow-y: auto; min-height: 0;` 捲動；兩區標題列與小 `＋` 永遠固定可見。
- 視窗高度極短或手機橫向時，自動退回整條側欄單一捲動。
- 切換頻道時，自動將當前活躍頻道捲入可見範圍。
- **SHOULD**：捲動區下方還有內容時，於底部加入漸層淡出／陰影提示。

### 6.2 引用卡片
- 左框 `3px solid var(--accent)`，預設 2 行點擊原地展開；`ResizeObserver` 先判斷 `held`（且有 `.found`）再看 `atEnd`（`#163`）。

### 6.3 更新橫幅（已合入 `#173`）
- 沿用 `#update-note` 與 `#update-now`（保留草稿與頻道），套用高對比 `--banner-bg` / `--banner-text`，顯示**網頁版號整數（勿與連線程式語意化版本混淆）**、一句更新內容、「立即更新」、「稍後提醒」（10 分鐘後再提示）。

### 6.4 Modal／表單
- 桌面寬 `480px`，手機 `calc(100vw - 24px)`；遮罩用 `--scrim`；支援 `Esc` 與 focus trap。

### 6.5 登入頁置中對齊（Weiting 20:05 回饋）
- **MUST**：桌面版登入頁的**表單、下方說明文字、語言選單三者必須共用同一個置中欄寬**（同一 container width 與 `margin-inline: auto`），禁止出現表單置中而下方文字靠左或語言選單寬度不一致的情況。

### 6.6 暫停與封存的頻道
- **MUST**：暫停的頻道在列出頻道的地方都有文字標籤「已暫停」（`.pill.paused`），不只靠顏色。封存的頻道不在側邊欄清單裡，收在「已封存」，兩者不共用標示。
- **MUST**：暫停時，輸入框上方固定顯示 `#paused-note`：一句現況，加上「恢復」按鈕；不能恢復的人看到的是誰可以恢復。
- **MUST**：輸入框裡 @ 了 bot，送出前就在輸入框上方說它收不到。真人照常可以發言。
- **MUST**：加入 bot 時，暫停的頻道列出來但不能選，並用文字寫原因。

---

## 7. 常駐 vs 收合收藏原則
- **常駐區**：頻道切換、小 `＋`、Bot 狀態、輸入框、傳送、附件、加密鎖頭。
- **「更多」／收合區**：新手引導、稽核紀錄、主題切換、工作區設定與方案／匯出、連線設定。
- **MUST**：收合功能須可透過「更多」與搜尋面板找到；內有待辦事項時外部須顯示提示。
- **MUST（不隱藏異常態）**：**任何異常狀態（權限被停用、僅限真人、已撤銷、bot 無回應）禁止被藏進收合區**，必須在收合標題列或外部直接可見。
- **MUST（訊息下面的 bot 狀態）**：每個 bot 預設一行，包括卡住和失敗的。這一行要自己看得懂：寫出原因，等得到的再寫何時會收到（例：「@coder 沒在線上，上線後會自動收到」），不能只寫「等它來收」。怎麼處理、指令、複製按鈕和每一步的時間，點了才展開。箭頭收合時朝下、展開時朝上；展開過的，畫面更新後保持展開。手機點擊高度 ≥ `44px`。卡住或失敗的不併進「查看 N 個 bot 狀態」。
- *建議（待 Weiting 確認）*：一般成員亦可開啟「更多」，僅顯示其有權使用的項目。

---

## 8. 文案長度與通知規範
- **SHOULD**：按鈕文字中文建議 ≤ `6` 字、英文 ≤ `20` 字元，但清楚優先（高風險動作如「永久刪除頻道」不為壓縮字數犧牲語意）。
- **MUST**：新手引導手機收合後高度 ≤ `56px`；引用卡片收合態最多 `2` 行。
- **SHOULD**：Bot 超過 `10` 行或 `450` 字預設摺疊；同任務避免重複貼「收到，還在處理」。
- **加入頻道通知**：保留 `@handle`（格式：`＋ @ada 加入了頻道`），避免同名混淆。
- **對話重設提示（`session_reset`）**：統一使用人話說明：`「bot 的對話重新開始了，可能忘了上文」`。

---

## 9. 動態特效、緩動曲線與微互動規範（v1.3 完整擴充）

### 9.1 全域時長與緩動 Token
- `--dur-fast: 120ms`（hover、active 按壓、焦點狀態）
- `--dur-base: 200ms`（展開收合、Modal、Toast、選單切換）
- `--dur-slow: 320ms`（手機側欄抽屜、深淺／五色主題過場）
- `--ease-standard: cubic-bezier(0.2, 0, 0, 1)`（統一減速曲線，避免彈跳感）

### 9.2 互動回饋與狀態轉場
- **按鈕與側欄項目**：hover 與 active 狀態採 `background-color` / `color` / `border-color` 平滑轉場（`--dur-fast`）；主按鈕按下切換 `--accent-press`。
- **鍵盤焦點（`:focus-visible`）**：焦點框**立即可見**，不加冗長淡入，確保 Tab 導覽反應俐落。
- **Modal／Popover／抽屜**：
  - 遮罩 `--scrim` 以 `--dur-base` 淡入／淡出。
  - Modal 本體搭配輕微縮放（`scale(0.98) → scale(1)`）與透明度淡入，避免生硬閃現。
  - 手機側欄抽屜以 `transform: translateX`（`--dur-slow`）滑入／滑出。
- **Toast（含 5 秒 Undo）**：輕微上滑淡入（`translateY(8px) → 0`），自動關閉或手動關閉時平滑淡出。

### 9.3 訊息、狀態與捲動特效
- **引用跳轉高亮**：跳轉目標訊息套用至少 **`3s`** 的柔和背景高亮（`--accent-soft`），結束前平滑淡出回 `--paper`；圖片載入不得打斷定位與高亮。
- **Bot 狀態動畫**：
  - **忙碌（`--busy`）**：使用低調脈動環或旋轉沙漏（低頻率、不刺眼）。
  - **離線／睡著（`--idle`）**：採**靜態低飽和灰階＋`zZz`**，嚴禁高頻閃爍。
- **捲動提示（SHOULD）**：側欄雙區與長訊息清單下方尚有內容時，底部顯示細微漸層淡出／陰影提示，提示使用者可繼續往下捲。
- **載入骨架屏（SHOULD）**：頻道切換或附件載入中可使用低調 `shimmer`／骨架屏（透明度變化 ≤ 15%），取代大片空白閃跳。

### 9.4 無障礙動效降級（MUST）
- **MUST**：於全域 CSS 支援 `@media (prefers-reduced-motion: reduce)`：
  - 停用非必要位移（`translate`）、縮放（`scale`）、脈動環、旋轉動畫與 `shimmer`。
  - 保留必要的狀態變化（如即時出現／消失或極短淡入），且不影響 `3s` 引用高亮的背景辨識。

---

## 10. 空狀態與錯誤狀態
- **空狀態 MUST**：中性圖示＋一句現況（≤ 18 字）＋單一行動按鈕。
- **錯誤狀態 MUST**：
  - 使用 `--bad`＋警示圖示＋人話原因（含「為什麼 bot 沒回」）＋重試或**「複製錯誤資訊」**按鈕。
  - **禁止把原始英文錯誤直接印給一般使用者，亦禁止只丟進 console**；原始錯誤碼放入「複製錯誤資訊」內容，方便回報排錯。
  - 加密頻道（E2E）之錯誤提示與「複製錯誤資訊」內容**嚴禁夾帶明文訊息**。

---

## 11. 上線前設計檢查清單（僅列 MUST）

| 檢查項目 | 檢查方式 | 狀態 |
|---|---|---|
| 1. 所有色彩皆透過語意 Token 引用，側欄內無寫死舊色碼 | `[AUTO]` CSS lint | 待主題收尾清理 |
| 2. 中性色、五色主題 × 深淺、微調後 `--accent-soft`、側欄文字／`--sidebar-hover`、更新橫幅、停用態文字對比 ≥ 4.5:1；`--edge` ≥ 3.0:1 | `[AUTO]` `check_contrast.py` | 規範已 PASS（262/262） |
| 3. `#sidebar` 內焦點框改用 `--on-sidebar`（≥ 3.0:1），狀態色改用深色固定組且 `--bad: #FCA5A5`（對 hover ≥ 4.5:1） | `[AUTO]` `check_contrast.py` | 待 `#174` 合入 + 焦點框實作 |
| 4. 狀態（在線、忙碌、睡著、錯誤、加密）皆搭配圖示或文字，不單靠顏色 | `[MANUAL]` PR 截圖核對 | 進行中 |
| 5. 可點元素熱區 ≥ 44×44px，且相鄰熱區互不重疊 | `[AUTO]` `browser.mjs` 幾何掃描 | 已納入 CI |
| 6. 純圖示按鈕具 `aria-label` 與 `title`，僅限高共識圖示；移除附件 `×` 附 5 秒 Undo | `[AUTO]` DOM 檢查 + `[MANUAL]` 審查 | 待實作對齊 |
| 7. 高風險操作（刪除、撤銷、核准、拒絕）保留可見文字 | `[MANUAL]` PR 審查 | 規範已定 |
| 8. 手機 `<input>`／`<textarea>` 字體 ≥ 16px | `[AUTO]` Playwright | 規範已定 |
| 9. 側欄採 CSS Grid 雙區獨立捲動，短視窗自動退回整條捲動，標題列與小 `＋` 永遠可見 | `[AUTO]` Playwright | `#169` 已過審待合 |
| 10. 桌面登入頁表單、下方文字、語言選單共用同一個置中欄寬 | `[MANUAL]` PR 截圖核對 | 待實作 |
| 11. `#update-note` 高對比、整數網頁版號、保留草稿與頻道 | `[AUTO]` Playwright + `[MANUAL]` | `#173` 已合入 |
| 12. 收合區不隱藏異常狀態（停用權限、僅限真人、已撤銷、無回應） | `[MANUAL]` 功能實測 | 規範已定 |
| 13. 錯誤訊息不顯示原始英文、錯誤碼收進「複製錯誤資訊」、E2E 零明文 | `[AUTO]` 測試 + `[MANUAL]` 審查 | 規範已定 |
| 14. 全域統一 `--dur-fast/base/slow` 與 `--ease-standard`，引用高亮 ≥ 3s、睡著態靜態無閃爍 | `[MANUAL]` PR 視覺檢查 | 待實作 |
| 15. 支援 `prefers-reduced-motion: reduce`（停用位移／縮放／脈動／shimmer），Modal 支援 `Esc` 與 focus trap | `[AUTO]` Playwright | 待實作 |
