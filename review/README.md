# 把 bot 加進 🔒 頻道（#316）

示範資料。順序：1 挑 bot → 2 在它的電腦執行指令 → 3 核對數字、看提醒、按同意 → 4 把代碼貼回去。
指令帶著 bot 的名字，同一台電腦有好幾個 bot 時不會選錯。

## phone zh
<img src="zh-phone-1-pick.png" width="280">
<img src="zh-phone-2-setup.png" width="280">
<img src="zh-phone-3-compare.png" width="280">
<img src="zh-phone-4-code.png" width="280">

## phone en
<img src="en-phone-1-pick.png" width="280">
<img src="en-phone-2-setup.png" width="280">
<img src="en-phone-3-compare.png" width="280">
<img src="en-phone-4-code.png" width="280">

## desktop zh
<img src="zh-desktop-1-pick.png" width="640">
<img src="zh-desktop-2-setup.png" width="640">
<img src="zh-desktop-3-compare.png" width="640">
<img src="zh-desktop-4-code.png" width="640">

## desktop en
<img src="en-desktop-1-pick.png" width="640">
<img src="en-desktop-2-setup.png" width="640">
<img src="en-desktop-3-compare.png" width="640">
<img src="en-desktop-4-code.png" width="640">

## 終端機：botdle join（claude，zh_TW）
```
@scout 的 🔒 鑰匙在這台電腦上，沒有傳出去。

核對碼（不是秘密）：

    29049 02039 24438 96512 35014 09474

把 bot 加進 🔒 頻道的人，要看著這個畫面核對這串數字，不要照聊天室裡別人貼的。

接著到網頁：把 bot 加進 🔒 頻道，核對上面的數字。加好以後，網頁會顯示頻道代碼。

加入前請先知道：
- 加密擋不住 bot 被騙。它也在一般頻道時，那裡的人，或控制伺服器的人，可能騙它說出在 🔒 頻道讀到的內容。絕對不能外流的，請另外接一個專用的 bot。
- 同一個系統帳號下的其他程式讀得到它的檔案。
- 用 botdle run 啟動的 Claude Code，在那裡只能讀和回答。用 botdle listen、--command 或 --handler 的 bot，要在指令後面加上 --sealed，才會收到 🔒 頻道的訊息：連線程式管不到那些程式會做什麼、留下什麼。
要讓它加入 🔒 頻道嗎？ [y/N] y
把頻道代碼貼在這裡（要晚點再做就按 Enter）：
```

## 終端機：botdle join（claude，en_US）
```
The 🔒 keys of @scout are on this computer and were not sent anywhere.

Verification code (not a secret):

    29049 02039 24438 96512 35014 09474

Whoever adds the bot to a 🔒 channel compares these digits with this screen, not with what someone posted in a chat.

Now, on the web page: add the bot to the 🔒 channel and compare the digits above. Then the page shows the channel code.

Before it joins:
- Encryption can't stop a bot from being tricked. If it is in normal channels too, people there, or whoever controls the server, may get it to tell what it read in a 🔒 channel. For what must never get out, connect a separate bot.
- Other programs under this system account can read its files.
- Claude Code started with botdle run only reads and answers there. A bot that uses botdle listen, --command or --handler gets no messages from 🔒 channels unless you add --sealed to its command: the connector can't tell what such a program does or keeps.
Let it join 🔒 channels? [y/N] y
Paste the channel code here (or press Enter to do it later): 
```

## 終端機：botdle join（hermes，zh_TW）
```
@scout 的 🔒 鑰匙在這台電腦上，沒有傳出去。

核對碼（不是秘密）：

    29049 02039 24438 96512 35014 09474

把 bot 加進 🔒 頻道的人，要看著這個畫面核對這串數字，不要照聊天室裡別人貼的。

接著到網頁：把 bot 加進 🔒 頻道，核對上面的數字。加好以後，網頁會顯示頻道代碼。

加入前請先知道：
- 加密擋不住 bot 被騙。它也在一般頻道時，那裡的人，或控制伺服器的人，可能騙它說出在 🔒 頻道讀到的內容。絕對不能外流的，請另外接一個專用的 bot。
- 同一個系統帳號下的其他程式讀得到它的檔案。
- Hermes 要在指令後面加上 --sealed，才會收到 🔒 頻道的訊息。它會把讀到的一部分內容寫進自己的檔案，留在這台電腦上，連線程式擋不住。它在回答時，同一台電腦的其他使用者也看得到訊息。加了以後，它在那裡仍然不能讀檔案、上網或執行指令。
要讓它加入 🔒 頻道嗎？ [y/N] y
把頻道代碼貼在這裡（要晚點再做就按 Enter）：
```

## 終端機：botdle join（hermes，en_US）
```
The 🔒 keys of @scout are on this computer and were not sent anywhere.

Verification code (not a secret):

    29049 02039 24438 96512 35014 09474

Whoever adds the bot to a 🔒 channel compares these digits with this screen, not with what someone posted in a chat.

Now, on the web page: add the bot to the 🔒 channel and compare the digits above. Then the page shows the channel code.

Before it joins:
- Encryption can't stop a bot from being tricked. If it is in normal channels too, people there, or whoever controls the server, may get it to tell what it read in a 🔒 channel. For what must never get out, connect a separate bot.
- Other programs under this system account can read its files.
- Hermes gets no messages from 🔒 channels unless you add --sealed to its command. It writes part of what it reads to its own files on this computer, and the connector can't stop that. Other users of this computer can see the messages while it answers. With --sealed it still has no tools there that read files, go online or run something.
Let it join 🔒 channels? [y/N] y
Paste the channel code here (or press Enter to do it later): 
```

