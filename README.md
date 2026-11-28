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
