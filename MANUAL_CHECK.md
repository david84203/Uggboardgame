# 烏嘎嘎 APP 資安收緊：上線前後要手動做的事

分支 `security-lockdown`（未推、未部署）。下面是 Lu 或下一個 agent 要手動處理的。

## 一、Vercel 環境變數（uggboardgame 專案，Production＋Preview）

新增（只放伺服器，不要加 `VITE_` 前綴）

| 名稱 | 內容 |
|---|---|
| `FIREBASE_SERVICE_ACCOUNT_JSON` | ugg-store-system 的服務帳號金鑰整份 JSON（單行貼上）。用來發 custom token、讀寫 Firestore |
| `LINE_LOGIN_CHANNEL_ID` | LIFF 所屬那個 LINE Login channel 的 Channel ID（驗 idToken 的 aud 用；不是 Messaging API 那個） |
| `OWNER_LINE_ID` | Lu 本人的 LINE userId（原本前端的 `VITE_OWNER_LINE_ID` 那串，搬到伺服器） |
| `GAS_BOOKING_URL` | 預約日曆 Apps Script 的 Web App 網址（原本的 `VITE_GAS_BOOKING_URL` 值） |
| `GAS_BOOKING_SECRET` | **新的**密鑰（舊的已外洩要作廢）。同一串要填到 Apps Script「指令碼屬性」的 `BOOKING_SECRET` |

刪除（前端不再讀）

- `VITE_GAS_BOOKING_URL`
- `VITE_GAS_BOOKING_SECRET`
- `VITE_OWNER_LINE_ID`

保留不動：`VITE_FIREBASE_*`（公開金鑰本來就公開）、`VITE_LIFF_ID`。

換密鑰的順序：先在 Apps Script 指令碼屬性把 `BOOKING_SECRET` 改成新值，再在 Vercel 設 `GAS_BOOKING_SECRET`，最後才部署。

## 二、LINE／Firebase 設定

- LINE Login channel：不用改 channel 本身；要確認 **LIFF app 的 Scope 有勾 `openid`**（前端用 `liff.getIDToken()` 拿 idToken，沒勾會拿到空值，LINE 內自動登入會一律失敗）。
- `LINE_LOGIN_CHANNEL_ID` 必須是這個 LIFF 所屬的 channel，否則 aud 核對會全部失敗。
- Firebase 主控台：ugg-store-system 的 Authentication 要先按過「開始使用」（custom token 不需要開任何登入方式）。服務帳號需有發 token 的權限（預設 Firebase Admin SDK 那把就有）。
- package.json 已把 `firebase-admin` 從 devDependencies 移到 dependencies（伺服器 API 執行時要用）。
- ugg-suite 那邊（另一個工作）要驗 `Authorization: Bearer <Firebase ID token>`，並在 CORS 放行 Authorization 標頭；前端已對 send-line、food-menu、write-sheet 帶上 token。**部署先後：ugg-suite 新版先上、APP 新版同一天緊接著上**（ugg-suite 一上線，舊版 APP 的發 LINE／改零食價目／寫開盒表就會 401；反過來 APP 先上則新版帶 token 打舊版 ugg-suite 沒差，但舊版仍是全開）。

## 三、已知行為變化（請 Lu 知道）

- 管理員（Lu）只剩 LINE 內開 APP 這一條路（OWNER_LINE_ID）。電腦瀏覽器沒有「打 GM」可用了，預約管理要用 LINE 開。
- 店員在 LINE 外、或不是會員：在會員專區輸入姓名＋手機，會員查不到就改比對店員名單；也可在店員專區直接輸入手機登入。同時是會員又是店員的人，登入後只會是其中一種身分（會員專區用姓名＋手機登入＝會員；要店員專區就按會員卡下方「我是店員 → 店員登入」輸入手機）。
- GM 搜尋會員維持「包含」比對（fc339aa 改回），但只有管理員（owner）身分讀得到全部會員。
- 遊戲卡「已被租借 N 次」改由伺服器統計（`borrowed&counts=1`），每次開遊戲列表會讀一次已歸還租借；若覺得慢再加快取。
- 二手販售（EventBoardPage）的「可管理」判斷改成：管理員或店員身分（原本是看姓名／編號是不是 gm、ugg、0000）。
- 預約通知：客人那邊同一筆預約的「新預約通知」「取消通知」「取消日曆」各只會送一次（防狂刷推播），店長不受限；`confirm`／`decline` 只有管理員身分過得了；客人取消與新預約通知靠預約 id（不可猜）。
- 預約畫面沒有顯示預約編號，所以沒有新增 6 碼顯示代碼，也沒有動預約的 15 個欄位。

## 四、上線後手動走一輪（規則發佈前後都要）

1. 會員，LINE 內
   - 已綁定的會員用 LINE 開 APP → 會員專區自動出現會員卡（不用輸入）。
   - 看入場紀錄、租借、優惠券、遊戲收藏、朋友入場數、在場朋友數都有數字。
   - 隔天再開仍是登入狀態（不會一小時被踢）。
   - 沒綁過的 LINE：出現「綁定 LINE 帳號」表單，輸入姓名＋手機 → 登入並完成綁定，關掉重開自動登入。
2. 會員，LINE 外（一般瀏覽器）
   - 姓名＋手機登入成功；同一支手機故意連錯 5 次 → 顯示「請 15 分鐘後再試」；同一個 IP（店內 WiFi）要錯到 20 次才鎖，避免客人打錯害店員也進不去。
3. 陌生客人預約與取消
   - 沒登入、沒綁 LINE 的瀏覽器，到預約頁送出預約 → 成功；「我的預約」顯示剛送的那筆（靠手機記得的 id）。
   - 取消這筆 → 成功，店長收到通知。
   - 換一台沒送過預約的裝置：看不到別人的預約。
4. 預約管理（Lu 的 LINE）
   - 開預約管理 → 看得到待確認清單；確認一筆 → Google 日曆出現行程、客人收到 LINE；婉拒、取消、手動新增並確認、標記放鳥、「發 LINE 給客人」各試一次。
   - 非 Lu 的 LINE／沒登入 → 顯示「請用店長本人的 LINE 開啟」。
5. 店員專區
   - 店員專區輸入店員手機 → 進得去；班表、必學、值班工作（開班點錢）、遊戲資料、零食價目編輯都能讀寫；押金「應有金額」有數字。
   - 錯 5 次手機 → 被鎖 15 分鐘。
   - 用會員身分進店員專區 → 顯示「此區僅限店員使用」與手機登入欄。
6. 遊戲列表
   - 「借出中」標示正常、遊戲卡「已被租借 N 次」正常；故意斷網時列表上方出現紅字提示而不是靜默空白。

## 五、測試與檢查指令

```
npx firebase emulators:exec --config tests/firebase.emulator.json --only firestore,auth --project demo-ugg "node --test tests/member-api.test.mjs"
npm run lint     # 基準就有 1 個錯誤（AkropolisPage.jsx 不規則空白），不是這次造成的
npm run build
```
需要 Java 21（PATH 找不到時補 `C:\Program Files\Eclipse Adoptium\jre-21.0.13.10002-hotspot\bin`）。
