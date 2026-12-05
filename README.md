# Capture Light｜最終整合版

## 上傳步驟（一次完成）

### 1. GitHub（TonyWeng21/capture-light）
「Add file → Upload files」，把以下檔案全部拖進去，按「Commit changes」：

- 手機網頁：`index.html`、`phone.js`、`config.js`、`qr.html`、`manifest.webmanifest`、`icon.png`
- 側拍站：`side.html`、`side.js`、`pose.js`、`pose-worker.js`、`yolov8n-pose-416.onnx`

不用上傳：`apps-script/`、`啟動檔/`、`README.md`

### 2. Apps Script
1. 試算表 →「擴充功能 → Apps Script」
2. 用 `apps-script/Code.gs` 取代全部內容 → 儲存 → 執行 `setup`
3. 「部署 → 管理部署作業 → 鉛筆 → 版本：新版本 → 部署」（不要按「新增部署作業」）

### 3. 側拍電腦
- Windows：雙擊 `啟動檔/側拍站_Windows.bat`
- Mac：對 `啟動檔/側拍站_Mac.command` 按右鍵 →「打開」（第一次），之後可直接雙擊
- 開啟後按 Ctrl + F5（Mac：Cmd + Shift + R）確保是新版
- 上方選 USB 攝影機 → 「高度校正」→ 看下方「對時」是否正常

### 4. 現場檢查
- [ ] 電腦時間已同步（Windows：設定 → 時間與語言 → 立即同步；Mac：系統設定 → 一般 → 日期與時間 → 自動設定）
- [ ] 側拍站下方顯示「待機：等待有人掃 QR code」
- [ ] 用手機掃 QR code → 側拍站在幾秒內變成「側拍中」
- [ ] 拍一張 → 側拍站右邊出現配對（綠色骨架在拍照的人身上）→ 約 8 秒後回到待機
- [ ] 試算表該列有側拍照片與骨架圖連結
- [ ] 電腦接上電源、關閉自動更新與睡眠

## 這一版包含
- 手機：中英文、旋轉互動介紹、每次掃碼一張、選填 Email、LINE 自動改用外部瀏覽器、IG／FB 等提示改用瀏覽器
- 側拍：掃碼才側拍、快門瞬間鎖定畫面、攝影機實際拍攝時間戳、自動對時與補正、YOLO 416（GPU 優先）、手機舉近臉判斷拍攝者、旁觀者人臉自動馬賽克、待機時降低詢問頻率
- Apps Script：掃碼／快門訊號、對時、Email 另存 `followup` 工作表、側拍讀取改用快取（減少 Google 限流風險）
