# ShotDesk 分鏡台

瀏覽器裡的分鏡工具:分鏡表、故事板與放映、拍攝計畫、拍攝通告、匯出 PDF / CSV。
純靜態網頁,沒有後端,沒有建置步驟。

## 資料存在哪

- 本機:瀏覽器 IndexedDB,離線可用。
- 雲端:你自己的 GitHub 私人 repo。每個專案一個 `projects/<id>.json`,圖片在 `images/`。

## 連接雲端

1. 建一個私人 repo(例如 `shotdesk-data`)。
2. 到 GitHub → Settings → Developer settings → Fine-grained tokens 建 token:
   Repository access 只選那個資料 repo,Permissions → Contents 設為 Read and write。
3. 在 ShotDesk 右上角的雲朵圖示填入帳號、repo 名、token。

token 只存在該瀏覽器的 localStorage。換裝置時再填一次,專案會自動拉下來。
兩台裝置同時改同一個專案時,較新的版本保留,另一份存成「(衝突副本)」。

## 本機執行

```
py -m http.server 3480
```

## 給 agent 用:MCP server

`mcp/server.mjs` 讓 agent 不經瀏覽器直接讀寫雲端資料 repo(零相依,Node 18+)。
13 個工具:list_projects、get_project、create_project、update_project、add_shots、update_shots、
delete_shots、move_shots、edit_scenes、edit_columns、edit_plans、update_call_sheet、export_project。

本機(stdio):

```json
{ "mcpServers": { "shotdesk": { "command": "node", "args": ["<路徑>/mcp/server.mjs"],
  "env": { "SHOTDESK_REPO": "owner/shotdesk-data", "SHOTDESK_SITE": "https://owner.github.io/shot-desk" } } } }
```

沒設 `SHOTDESK_TOKEN` 時會用本機 git 已存的 GitHub 登入。

網址(HTTP):`node mcp/server.mjs --http 8787`,端點 `/mcp`。對外開放時務必設 `SHOTDESK_TOKEN` 與 `SHOTDESK_KEY`
(呼叫端帶 `Authorization: Bearer <key>`,或用 `/mcp/<key>`)。

## 自己架(NAS / Docker):Google 登入,資料存在自己的機器

用 `docker-compose.yml` 起一個容器(先在旁邊建好 `data` 資料夾)。設了 `SHOTDESK_DATA` 後不再用 GitHub:
專案存 `data/projects/<id>.json`,圖片存 `data/images/`,網頁與 MCP 讀寫同一份。

1. Google Cloud Console → API 和服務 → 憑證 → 建立 OAuth 用戶端 ID(網頁應用程式),
   「已授權的 JavaScript 來源」填網站網址(例 `https://example.com:8443`)。
2. compose 填 `GOOGLE_CLIENT_ID`(要 Google 登入才填);不想開放註冊就設 `SHOTDESK_SIGNUP: "off"`,要給 agent 用再填 `SHOTDESK_KEY`。
3. 對外請走 HTTPS(反向代理)。開網站會跳出 Google 登入,名單內的帳號共用同一份資料。

網頁每 30 秒自動拉取,agent 改的內容會自己出現。
