# 額度顯示(初稿規格)

基底:`endfield-ui`(build 26122540,1b45984)。請從分支 `duet-quota-spec` 開 `duet-quota-ui`,**不要動 `endfield-ui`、`main`,不要 force push,不發 Release**。

## 資料
- `src/shared/types.ts` 的 `BackendUsage` / `UsageWindow`;解析在 `src/main/adapters/{claude,codex,antigravity}.ts`。
- 四組:Claude Code、Codex、Antigravity(Gemini 群組)、Antigravity 調用的 Claude／GPT 群組(依 `group` / `match` 區分)。
- 顯示 5 小時視窗的「剩餘」= 1 − used。
- 還沒有讀數:虛線空框,不可當成 0% 或 100%。
- 每週額度用盡:該格標「週額度用盡」(即使 5 小時是滿的)。
- 雲端沒有真實額度,請用 fake 資料測(僅測試建置可用)。

## 顏色與位置
| 組別 | 顏色 | 圓環內位置 |
|---|---|---|
| Antigravity (Gemini) | 藍 | 左上 |
| Claude Code | 紫 | 右上 |
| Codex | 綠 | 右下 |
| Antigravity Claude/GPT | 白(淺色主題改用深色墨色) | 左下 |

## 1. 圓環內的四個扇區(示意 `ref-ring.png`,手繪僅表示位置)
- 每格固定外框;填色面積隨剩餘額度沿圓弧後退,面積與剩餘量成比例。
- 格內或 hover 顯示百分比與重置時間(數字用 Novecento)。
- 剩餘低於 15% 加**淡**斜紋,斜紋不可影響讀字。
- 圓環裡原本的綠色裝飾弧線改成灰色。
- 總管的名字與「待命」標籤拿掉;改成 hover 總管時出現卡片,卡片內含名字與狀態,卡片沿用同一套工業風素材。
- 元件參考:`Ring.tsx`、`ring-layout.ts`、`Hover.tsx`。

## 2. 右側收合列(「任務・白板」tray,示意 `ref-tray.png`)
- 開會(圓環內空間被佔用)或打開對話(圓環不顯示)時,額度改顯示在這裡。
- 四條直條 + 數字,顏色同上。樣式在 `tray.css`。

## 3. 左上角 LOGO 的 hover 底線
- 現在是一條黃線(`shell.css` 的 `.brand::after`)。改成灰色底軌 + 四色線段。
- 每段長度 = 該組剩餘 ÷ 4(佔底軌比例)。四組都 100% 時各 25%;用掉的部分露出灰底;某組 0% 時該色消失。

## 4. 補滿通知
- 某組 5 小時額度補滿時,命令列下方右側跳出:「<名稱> 5 小時額度已補滿 · 下次重置 HH:MM」。
- 還不知道下次重置時間時寫「下次使用後起算」。
- 同一次補滿只通知一次;啟動時本來就滿的不通知。

## 5. 既有黃底斜紋標籤可讀性(示意 `ref-badge.png`)
- 「今天 x% / y%」超出預算等黃底加深色斜紋的樣式(`styles.css` 的 `--hatch-ink`,`.dq-pct` / `.dq-budget` / `.df-used`)字很難讀。把斜紋調淡或避開文字。

## 共通
- 以上都要有動效:短、機械感、一次播完;**不可有無限循環動畫**(之前閒置 CPU 因此偏高);支援 `prefers-reduced-motion`。
- 不放寬 CSP;不把字型檔打包進 repo;不使用遊戲原圖或 LOGO。
- 對話視窗(`Dialog.tsx`、`Rail.tsx`、`MeetingDialog`)除了讓 tray 顯示額度所需外不改。
- 1280、1366、1600、1920 與 1080 以下、深淺兩色都要能看。

## 素材
- 專案內:`docs/介面規範.md`、`src/renderer/src/update/` 的既有圖形與樣式。
- 風格與元件:<https://github.com/hhikr/endfield-ui-skill>、<https://github.com/ymh0000123/dsh-theme-endfield>、<https://github.com/magicuidesign/magicui>(只當動效參考)、<https://github.com/YunYouJun/ak-ui>(前兩者沒有合適組件時)、<https://github.com/Yue-plus/endfield_icons>。
- 收尾:<https://github.com/heydamir/unslop>(輕度修整,不改掉 Endfield 風格),再跑 <https://github.com/dietrichgebert/ponytail>。
- 字型(系統已安裝,只寫 font-family):`HarmonyOS Sans TC`(標題、內文)、`Novecento sans wide`(數字)、`Iosevka`(等寬)。雲端沒有這些字型,版面請留餘裕。

## 回報
分支名、提交編號、改了哪些檔、**每一項實際測了什麼、哪些沒測**、截圖。提交作者用 GitHub noreply 信箱。
