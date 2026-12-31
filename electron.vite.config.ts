import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { readFileSync } from 'node:fs';

// 只在正式建置時加上內容安全政策;開發模式的熱更新需要行內腳本
// nexus-file: 是對話圖片的受限讀檔協定;https: 只給使用者按了「載入圖片」的遠端圖片用,畫面不會自動載入
// L2D 立繪(白板 #252)要播放動畫,需要 script-src 加 'wasm-unsafe-eval'、connect-src 加 nexus-portrait:(瀏覽器版是 remote.ts 的 FULL_CSP)。
// 只放寬 wasm-unsafe-eval 與 nexus-portrait: 以支援桌面版 L2D 動態立繪;其餘 CSP 指令維持原狀
// media-src blob::語音模式播放合成語音、角色聲音的原音與試聽(都是主行程交給畫面的音訊,在畫面裡轉成 blob 網址)
const stripAbsComments = (): Plugin => ({ name: 'strip-abs-comments', apply: 'build', renderChunk(code) { return code.replace(/^\/\/ [A-Za-z]:\/.*\/node_modules\/.*$/gm, ''); } });
const csp = (): Plugin => ({
  name: 'nexus-csp',
  apply: 'build',
  transformIndexHtml: html => html.replace(
    '<head>',
    `<head>\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: nexus-portrait: nexus-file: https:; media-src 'self' blob:; connect-src 'self' nexus-file: nexus-portrait:; worker-src 'self' blob:" />`,
  ),
});

// L2D 立繪的播放器 wasm(白板 #252):`xxx.wasm?base64` 匯入成 base64 字串,打包進動態載入的那個檔案。
// 桌面畫面是 file:// 來源,不能用 fetch 讀打包的檔案,所以直接放進 JS 裡,不另外產生 .wasm。
const wasmBase64 = (): Plugin => ({
  name: 'nexus-wasm-base64',
  enforce: 'pre',
  load(id) {
    const [file, query] = id.split('?');
    if (query !== 'base64' || !file.endsWith('.wasm')) return null;
    return `export default ${JSON.stringify(readFileSync(file).toString('base64'))};`;
  },
});

// 測試掛鉤(測試腳本、模擬點擊、截圖、中斷模擬)只有 `npm run build:test` 與開發模式才編進去;正式建置時整段移除
export default defineConfig(({ mode, command }) => {
  const define = { __TEST_HOOKS__: JSON.stringify(mode === 'test' || command === 'serve') };
  return {
  // entry:依參數決定開主控台或更新畫面;cover、executor 是更新時的獨立程序
  main: { define, plugins: [stripAbsComments()], build: { rollupOptions: { input: { entry: 'src/main/entry.ts', index: 'src/main/index.ts', cover: 'src/main/update/cover.ts', executor: 'src/main/update/executor.ts', probe: 'src/main/update/probe.ts', prepare: 'src/main/update/prepare.ts', download: 'src/main/update/download.ts' } } } },
  preload: { define, build: { rollupOptions: { input: { index: 'src/preload/index.ts', cover: 'src/preload/cover.ts' } } } },
  renderer: { plugins: [react(), csp(), wasmBase64(), stripAbsComments()], build: { rollupOptions: { input: { index: 'src/renderer/index.html', update: 'src/renderer/update.html' } } } },
  };
});
