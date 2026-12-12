# Teams ↔ Telegram 橋接系統

在 Microsoft Teams 頻道與 Telegram 群組之間雙向轉發訊息的小型服務。Node.js 20+，無任何外部套件。

```
Telegram 群組 ──(Bot 長輪詢)──▶ 橋接服務 ──(Incoming Webhook)──▶ Teams 頻道
Telegram 群組 ◀──(Bot sendMessage)── 橋接服務 ◀──(Outgoing Webhook, HMAC)── Teams 頻道
```

| 方向 | 機制 | 需要 |
| --- | --- | --- |
| Telegram → Teams | Bot 收到群組訊息後，以 Adaptive Card 貼到頻道 | Teams Incoming Webhook 網址 |
| Teams → Telegram | 在頻道 **@提及** Outgoing Webhook，服務驗證簽章後轉發 | 服務需有公開的 HTTPS 網址 |

## 設定步驟

### 1. Telegram

1. 找 [@BotFather](https://t.me/BotFather) 執行 `/newbot`，取得 Bot Token。
2. 在 BotFather 執行 `/setprivacy` → 選該 Bot → **Disable**，否則 Bot 在群組裡只收得到指令。
3. 把 Bot 加進要橋接的群組。
4. 服務啟動後，在群組輸入 `/chatid`，Bot 會回覆該群組的 Chat ID。

### 2. Teams：Incoming Webhook（Telegram → Teams）

在目標頻道選 **⋯ → Workflows**，使用範本「**收到 webhook 要求時張貼至頻道**」(Post to a channel when a webhook request is received)，建立後複製產生的網址，填入 `TEAMS_INCOMING_WEBHOOK_URL`。

### 3. Teams：Outgoing Webhook（Teams → Telegram）

1. 團隊名稱旁 **⋯ → 管理團隊 → 應用程式 → 建立連出 Webhook**。
2. 名稱自訂（例如 `Telegram`），回呼 URL 填 `https://<你的網域>/teams/<bridge id>`（單一橋接時 id 為 `default`）。
3. 建立後會顯示一組**安全性權杖**，只會顯示一次，填入 `TEAMS_OUTGOING_SECRET`。
4. 之後在頻道輸入 `@Telegram 訊息內容` 即會轉發。

### 4. 啟動

```bash
cp .env.example .env   # 填入上述數值
node --env-file=.env src/index.js
```

或使用 Docker：

```bash
docker build -t teams-telegram-bridge .
docker run -d --env-file .env -p 3000:3000 teams-telegram-bridge
```

服務必須放在可由網際網路以 HTTPS 連到的位置（反向代理、雲端容器服務、或測試時用通道工具），Teams 才能呼叫 `/teams/<id>`。`GET /healthz` 可作為健康檢查。

## 多組橋接

以 `BRIDGES` 取代單一橋接的三個變數；每組的 Outgoing Webhook 回呼 URL 為 `/teams/<id>`：

```bash
BRIDGES='[
  {"id":"sales","telegramChatId":"-1001111111111","teamsIncomingWebhookUrl":"https://...","teamsOutgoingSecret":"..."},
  {"id":"support","telegramChatId":"-1002222222222","teamsIncomingWebhookUrl":"https://...","teamsOutgoingSecret":"..."}
]'
```

`teamsIncomingWebhookUrl` 與 `teamsOutgoingSecret` 可只填其一，成為單向橋接。

## 限制

- **Teams → Telegram 必須 @提及**：這是 Outgoing Webhook 的平台限制。若要轉發頻道內所有訊息，需改用 Azure Bot（RSC 權限）或 Microsoft Graph 變更通知，兩者都需要 Azure 應用程式註冊。
- **只轉發文字**：圖片、檔案、貼圖等會以 `[圖片]`、`[附件 ×1]` 這類標記代替，不會傳送檔案本身。
- 不同步訊息的編輯、刪除與回覆串關係。
- 同一個 Bot Token 不可同時設定 Telegram webhook（本服務使用長輪詢），也不可同時執行兩份本服務。

## 測試

```bash
npm test
```
