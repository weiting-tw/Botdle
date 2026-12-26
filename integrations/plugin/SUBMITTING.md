# 送件前要補的

**結論：檔案的格式都備好了，還不能送件。** 主人決定等開放註冊再送。這個資料夾之後會整個搬到獨立的公開 repo，裡面的檔案不靠外面的任何東西。

查證日期：2026-12-26，照官方頁面當下的內容。

## 待定的欄位

沒有的就不寫進檔案，不放假的網址。

| 欄位 | 在哪裡 | 狀態 |
|---|---|---|
| 授權條款（`license` 和 LICENSE 檔） | 全部 | 待定 |
| 開發者的真實姓名（`developerName`、`author.name`） | `plugin.json` | 待填，只填在 OpenAI 後台，不寫進 repo |
| `supportURL`、`privacyPolicyURL`、`termsOfServiceURL` | `plugin.json` | 送審必填，要 `https` 網址。等政策和支援頁發佈後再填（Botdle repo 的 `docs/policies/README.md`） |
| `category`、`publication.countries`、`publication.release_notes`、`review.demo_recording_url` | `plugin.json` | 待定 |
| `repository` | `plugin.json`、`.cursor-plugin/plugin.json` | 等新 repo 開好再加。`server.json` 現在寫的是伺服器原始碼的位置 |
| `version` | 全部 | 暫定 `1.0.0`，每個檔案要一樣 |

審查帳號的帳密只填在 OpenAI 後台。寫在檔案裡會被退。

## 各平台

| 平台 | 怎麼送 | 來源 |
|---|---|---|
| OpenAI／Codex | 把 `plugin.json`、`mcp.json`、`assets/` 壓成 ZIP，在後台上傳。測試案例 5 正 3 反已在 `plugin.json` | [送件](https://developers.openai.com/plugins/deploy/submission)、[外掛格式](https://developers.openai.com/plugins/build/plugins) |
| Gemini CLI | 不用送件。repo 公開、加上主題 `gemini-cli-extension`、`gemini-extension.json` 在 repo 最上層，就會自動收錄。**所以搬過去時，這個資料夾的內容要放在新 repo 的最上層** | [發佈](https://github.com/google-gemini/gemini-cli/blob/main/docs/extensions/releasing.md)、[遠端伺服器和登入](https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md) |
| Cursor | 到 <https://cursor.com/marketplace/publish> 填公開 repo 的網址，人工審查 | [外掛格式](https://cursor.com/docs/reference/plugins) |
| MCP Registry | 先驗證 `botdle.com`，再發佈 `server.json` | [遠端伺服器](https://modelcontextprotocol.io/registry/remote-servers) |

壓 ZIP，在這個資料夾裡執行：

```bash
zip -r ../botdle-openai.zip plugin.json mcp.json assets
```

## 未確認

- **還沒在任何平台實際安裝過。** 只對過官方頁面和格式檔。
- `mcp.json` 裡的 `extensions` 是 OpenAI 要的登入設定，照它的官方範例寫。但 Agent Plugins 1.0.0 的格式檔不接受伺服器底下有這個欄位，1.1.0 的才接受。OpenAI 的文件只寫 1.0.0，所以先照它。送件前確認它收不收 1.1.0。
- Cursor 的文件頁現在會轉到 `docs.grok.com`，內容寫的是 Grok Build，送件頁仍是 `cursor.com`。送件前再看一次它收的是哪一種。
- `plugin.json` 和 `.cursor-plugin/plugin.json` 同時存在時，Cursor 先讀哪一個，文件沒有寫。如果先讀 `plugin.json`，又照格式檔跳過不合格的伺服器，可能會連不到 Botdle。**送件前一定要在 Cursor 裡裝一次。**
- Gemini 的登入照文件是自動找到的，所以沒有寫登入設定。`gemini-extension.json` 哪些欄位必填，文件沒有寫。
