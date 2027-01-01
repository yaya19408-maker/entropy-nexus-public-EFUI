# Entropy Nexus v1.20.0（build 27010100）

把 Claude Code、Codex、Antigravity 三家 CLI 的 agent 集中在一個面板上管理的 Windows 桌面主控台。本版併入上游 2.0.0-alpha.6；**上游 2.0.0 目前是 alpha 預覽版**，功能與資料格式都可能再變。

## 第一次安裝：下載哪個

下載 **`entropy-nexus-build-27010100.zip`**（完整程式包）。這個 release 沒有 Setup.exe 安裝檔，不需要安裝程式：

1. 把 `entropy-nexus-build-27010100.zip` 解壓到一個你有寫入權限的資料夾（例如 `C:\Users\<你的帳號>\EntropyNexus\`，不要放在需要系統管理員權限的位置）。
2. 進入解壓出來的 `build-27010100` 資料夾，執行 **`Entropy Nexus.exe`**。
3. 第一次執行時 Windows SmartScreen 可能跳出警告（程式沒有程式碼簽章）：按「其他資訊」→「仍要執行」。
4. 之後要啟動就執行同一個 `Entropy Nexus.exe`；可以自己建立捷徑。資料存在 `%APPDATA%\entropy-nexus`，跟程式資料夾分開，換版時不要刪那個資料夾。

其他附件是給程式內更新用的，第一次安裝不用下載：

- `entropy-nexus-app-27010100.zip`：應用程式層差量包，只含執行檔、`resources/app.asar` 與 `resources/build.json`，要靠既有安裝補齊其他檔案，**不能單獨執行**。
- `manifest.json`、`SHA256SUMS.txt`：更新程式核對版本與檔案完整性用。

已經裝過舊版的人不用手動下載：主控台會連 GitHub 檢查更新（啟動約 20 秒後一次，之後每 5 分鐘一次），下載時自動核對大小與 SHA-256，差量包失敗會自動退回完整包。

## 需求

- Windows 10 或 11（目前只在 Windows 上開發與測試）。
- 至少安裝並登入一家 AI CLI：Claude Code、Codex 或 Antigravity（`agy`）。沒安裝的那幾家會顯示成不可用；主控台內有 CLI 安裝精靈可以檢查與安裝。
- 遠端操作（手機／另一台電腦瀏覽器）建議搭配 Tailscale，選用。

## 核對 SHA256（選用）

想確認下載的檔案完整，在 PowerShell 執行：

```powershell
Get-FileHash .\entropy-nexus-build-27010100.zip -Algorithm SHA256
```

把輸出的雜湊和 `SHA256SUMS.txt` 裡 `entropy-nexus-build-27010100.zip` 那一行的值比對，一致才解壓。`manifest.json` 與差量包的雜湊也在同一份檔案裡。

## 從舊版更新前先看

- **先關掉主控台，並備份 `%APPDATA%\entropy-nexus` 整個資料夾**，再更新。1.20.0 第一次啟動會遷移節點身分與統計檔格式，備份是出問題時退回去的依據。
- **退回 1.19.0 或更舊版本之前，先移除使用自訂 ACP 後台的節點**，舊版不認得這類節點。
- **L2D 動態立繪要自備模型**：安裝包不附範例角色，模型要用 psd2live 輸出的 `.p2lrt`，放法見 repo 的 `docs/L2D立繪匯入與角色格式.md`。Windows 實機播放尚未驗證。

## 1.20.0 主要變更

- 併入上游 2.0.0-alpha.6：節點身分與延續角色、換新對話、別名、健康檢查、CLI 安裝精靈、語音套件下載、git 歷史唯讀瀏覽、自訂 ACP 後台（新增支援 ACP 的 CLI 當後台）、桌面助手（需 Hoshimi 桌面角色）、專案關閉、L2D 動態立繪。
- 設定改成分頁抽屜（頂部齒輪）：介面主題、關閉時縮到系統匣、回覆元件在「顯示與提示」；上限、自動調度、排程、閒置休眠、標籤提醒在「執行與額度」。對話視窗較少用的按鈕收進「⋯ 更多」。
- 選項回覆帶上補充條件並認得是回覆哪一張卡；使用者訊息、節點訊息、白板回報與節點提問以 Markdown 排版。
- 修正 AQ 主題閃爍、Windows 右上角深淺切換鈕壓到視窗按鈕、EF 對話窗「展開」鈕狀態與小視窗輸入框被擠扁、角色卡 `card.json` 讀不懂時被洗掉、記憶寫入登記損壞時被空表蓋掉等問題。

完整紀錄見 repo 的 `CHANGELOG.md`。
