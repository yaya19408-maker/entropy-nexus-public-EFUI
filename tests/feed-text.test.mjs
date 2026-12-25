import assert from 'node:assert/strict';
import { CODE_ONLY_LABEL, extractDialogue, pickLatestMessage, stripUserMarkdown } from '../src/renderer/src/feed-text.ts';

let passed = 0;
const test = (name, fn) => {
  fn();
  passed++;
  console.log(`[unit] OK: ${name}`);
};

const msg = (role, text, tsMs) => ({ type: 'message', agentId: 'a1', role, text, ts: tsMs });

test('混合文字與圍欄程式碼區塊', () => {
  const raw = '## 已修好\n我已經處理完成，請確認。\n```ts\nconst x = (a) => ({ a, secretCode: 42 });\n```\n另外也 **更新** 了說明。';
  const out = extractDialogue(raw);
  assert.equal(out, '已修好 我已經處理完成，請確認。 另外也 更新 了說明。');
  assert.ok(!out.includes('`'));
  assert.ok(!out.includes('{'));
  assert.ok(!out.includes('=>'));
  assert.ok(!out.includes('secretCode'));
});

test('行內程式碼保留文字、去掉反引號', () => {
  const out = extractDialogue('把 `Ring.tsx` 裡面的 `useMemo(() => 1)` 刪掉並測試。');
  assert.equal(out, '把 Ring.tsx 裡面的 useMemo(() => 1) 刪掉並測試。');
  assert.ok(!out.includes('`'));
});

test('縮排程式碼移除', () => {
  const raw = '這是說明文字\n    const hidden = () => 1;\n\treturn hidden();\n結尾確認。';
  const out = extractDialogue(raw);
  assert.equal(out, '這是說明文字 結尾確認。');
  assert.ok(!out.includes('hidden'));
});

test('JSON / 工具輸出 / diff / log / 路徑清單移除', () => {
  const raw = [
    '{"type":"tool","name":"Read","args":{"path":"a.ts"}}',
    '[test] OK: something',
    'Tool output: ok',
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1234567..89abcde 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,2 +1,2 @@',
    '-const oldVal = 1;',
    '+const newVal = 2;',
    '',
    'D:\\work\\repo\\src\\a.ts',
    'src/renderer/src/Ring.tsx',
    '> 提醒：_已驗證_ 完成',
  ].join('\n');
  const out = extractDialogue(raw);
  assert.equal(out, '提醒：已驗證 完成');
  assert.ok(!out.includes('{'));
  assert.ok(!out.includes('newVal'));
  assert.ok(!out.includes('Ring.tsx'));
});

test('整則純 JSON 回傳空字串', () => {
  assert.equal(extractDialogue('{"result":"ok","count":3}'), '');
  assert.equal(extractDialogue('[1, 2, {"a": 3}]'), '');
});

test('純程式碼訊息往前回溯至上一則對話回覆', () => {
  const events = [
    msg('user', '幫我修一下', 100),
    msg('agent', '我先檢查邊界條件，等一下回報。', 200),
    msg('agent', '```ts\nexport const fn = () => ({ ok: true });\n```', 300),
    msg('agent', '{"type":"result","ok":true}', 400),
  ];
  const got = pickLatestMessage(events);
  assert.equal(got?.text, '我先檢查邊界條件，等一下回報。');
  assert.equal(got?.ts, 200);
  assert.equal(got?.codeOnly, false);
  assert.equal(got?.isAgent, true);
});

test('全部僅程式碼時回傳 (僅程式碼)', () => {
  const events = [
    msg('user', '```js\nconsole.log(1)\n```', 100),
    msg('agent', '```ts\nconst a = () => 1;\n```', 200),
  ];
  const got = pickLatestMessage(events);
  assert.equal(got?.text, CODE_ONLY_LABEL);
  assert.equal(got?.codeOnly, true);
});

test('PR-E5: 使用者指令比節點回覆新時顯示最新指令(isAgent=false, 畫面加「你:」)', () => {
  const events = [
    msg('agent', '我完成第一階段了。', 200),
    msg('user', '好，那接著做第二階段。', 300),
  ];
  const got = pickLatestMessage(events);
  assert.equal(got?.text, '好，那接著做第二階段。');
  assert.equal(got?.ts, 300);
  assert.equal(got?.isAgent, false);
  assert.equal(got?.codeOnly, false);
});

test('PR-E5: 節點回覆比使用者指令新時顯示回覆(isAgent=true, 無前綴)', () => {
  const events = [
    msg('user', '請幫我檢查一下版面位置。', 100),
    msg('agent', '檢查完成，沒有重疊。', 250),
  ];
  const got = pickLatestMessage(events);
  assert.equal(got?.text, '檢查完成，沒有重疊。');
  assert.equal(got?.ts, 250);
  assert.equal(got?.isAgent, true);
  assert.equal(got?.codeOnly, false);
});

test('PR-E5: 使用者最新指令整句都是程式碼時往前回溯至上一則回覆', () => {
  const events = [
    msg('agent', '第一版改好了。', 150),
    msg('user', '```ts\nconst x = (a) => ({ a });\n```', 300),
  ];
  const got = pickLatestMessage(events);
  assert.equal(got?.text, '第一版改好了。');
  assert.equal(got?.ts, 150);
  assert.equal(got?.isAgent, true);
  assert.equal(got?.codeOnly, false);
});

test('沒有回覆時退回使用者對話指令', () => {
  const events = [
    msg('user', '請幫我確認一下版面位置。', 100),
  ];
  const got = pickLatestMessage(events);
  assert.equal(got?.text, '請幫我確認一下版面位置。');
  assert.equal(got?.isAgent, false);
});

test('Markdown 連結與圖片保留可讀文字、移除符號', () => {
  const out = extractDialogue('請看 [設計說明](https://example.com) 與 **重點**、__粗體__、~~刪除~~。');
  assert.equal(out, '請看 設計說明 與 重點、粗體、刪除。');
});

test('PR-E4: 保留不應誤刪的真實對話(Error/Result/日期/連結開頭/箭頭/英文散文)', () => {
  assert.equal(extractDialogue('Error: 我這邊沒辦法連線到遠端主機'), 'Error: 我這邊沒辦法連線到遠端主機');
  assert.equal(extractDialogue('Result: 測試全部通過'), 'Result: 測試全部通過');
  assert.equal(extractDialogue('2026-12-25 10:00 記得開會'), '2026-12-25 10:00 記得開會');
  assert.equal(extractDialogue('[連結](https://example.com) 請參考這裡'), '連結 請參考這裡');
  assert.equal(extractDialogue('[文件](https://example.com)'), '文件');
  assert.equal(extractDialogue('流程是 A => B'), '流程是 A => B');
  assert.equal(extractDialogue('We should import that module later.'), 'We should import that module later.');
  assert.equal(extractDialogue('This const keeps the retry limit stable.'), 'This const keeps the retry limit stable.');
});

test('PR-E4: Drooling edge.log 邊界案例', () => {
  assert.equal(extractDialogue('請把 `npm test` 跑完再回報結果'), '請把 npm test 跑完再回報結果');
  assert.equal(extractDialogue('`foo()`'), 'foo()');
  assert.equal(extractDialogue('```js\nconst a = 1;\n```'), '');
  assert.equal(extractDialogue('我先看一下:\n```ts\nconst x = 1;'), '我先看一下:');
  assert.equal(extractDialogue('https://github.com/foo/bar/pull/12'), 'https://github.com/foo/bar/pull/12');
  assert.equal(extractDialogue('參考 https://example.com/docs 的說明'), '參考 https://example.com/docs 的說明');
  assert.equal(extractDialogue('{"type":"tool","name":"Read","args":{"path":"a.ts","k":"v","n":1}}'), '');
  assert.equal(extractDialogue('{"type":"tool","broken":'), '');
  assert.equal(extractDialogue('# 標題\n**重點**\n- 一\n> 引用'), '標題 重點 一 引用');
  assert.equal(extractDialogue('他說 {重點} 很重要'), '他說 很重要');
  assert.equal(extractDialogue('改好了\ndiff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-old\n+new'), '改好了');
  assert.equal(extractDialogue('說明如下:\n    const a = 1;\n完成'), '說明如下: 完成');
  assert.equal(extractDialogue('請改 max_retry_count 這個設定'), '請改 max_retry_count 這個設定');
  assert.equal(extractDialogue('D:\\work\\repo\\src\\a.ts'), '');
  assert.equal(extractDialogue('import { foo } from "./bar";'), '');
  assert.equal(extractDialogue('const count = 42;'), '');
  assert.equal(extractDialogue('const fn = (a) => ({ a });'), '');
});

test('PR-E6: Drooling reverse.mjs 全部反向案例(機器輸出必須剔除)', () => {
  const N = '\n';
  assert.equal(extractDialogue('修好了:' + N + '```ts' + N + 'const a = 1;' + N + 'export function f() {}' + N + '```'), '修好了:');
  assert.equal(extractDialogue('~~~' + N + 'rm -rf out' + N + '~~~' + N + '清好了'), '清好了');
  assert.equal(extractDialogue('請跑 `npm test -- --watch` 看看'), '請跑 npm test -- --watch 看看');
  assert.equal(extractDialogue('結果如下' + N + '{' + N + '  "ok": true,' + N + '  "count": 3' + N + '}'), '結果如下');
  assert.equal(extractDialogue('{"type":"tool_result","content":"done"}'), '');
  assert.equal(extractDialogue('[{"id":1},{"id":2}]'), '');
  assert.equal(extractDialogue('{"msg":"完成","ok":true}'), '');
  // PR-E7 總原則:含中文字的非三類行不整行刪除,保留給對話優先
  assert.equal(extractDialogue('  "說明": "已完成",'), '"說明": "已完成",');
  assert.equal(extractDialogue("TypeError: Cannot read properties of undefined (reading 'x')" + N + '    at foo (src/a.ts:1:2)' + N + '    at bar (src/b.ts:3:4)'), '');
  assert.equal(extractDialogue('Error: ENOENT: no such file or directory' + N + 'at Object.openSync (node:fs:573:3)'), '');
  assert.equal(extractDialogue('Error: connect ECONNREFUSED 127.0.0.1:47911'), '');
  assert.equal(extractDialogue('Result: 12 passed, 0 failed'), '');
  assert.equal(extractDialogue('2026-12-24T15:19:00.123Z [info] server started'), '');
  assert.equal(extractDialogue('[test] OK: 冷重啟後 10 張卡片'), '');
  assert.equal(extractDialogue('[warn] deprecated option --foo'), '');
  assert.equal(extractDialogue('> ring-v2@1.0.0 build' + N + '> electron-vite build' + N + '✓ built in 3.2s'), '');
  assert.equal(extractDialogue('Tool output: exit code 0'), '');
  assert.equal(extractDialogue('工具輸出: 建置完成'), '');
  assert.equal(extractDialogue('exit code: 1'), '');
  assert.equal(extractDialogue('stdout: hello'), '');
  assert.equal(extractDialogue('items.map(x => x.id)'), '');
  assert.equal(extractDialogue('把 items.map(x => x.id) 改掉'), '把 items.map(x => x.id) 改掉');
  assert.equal(extractDialogue('const total = items.length;'), '');
  assert.equal(extractDialogue("import { foo } from './foo';"), '');
  assert.equal(extractDialogue('On branch main' + N + 'Changes not staged for commit:' + N + '  modified:   src/a.ts'), '');
  assert.equal(extractDialogue('a1b2c3d PR-E4: 修正動態牆'), '');
  assert.equal(extractDialogue('$ git push origin main'), '');
  assert.equal(extractDialogue('PS D:/work> npm test'), '');
  assert.equal(extractDialogue('-  const a = 1;' + N + '+  const a = 2;'), '');
  assert.equal(extractDialogue('src/renderer/src/Ring.tsx:398'), '');
  assert.equal(extractDialogue('<div className="x">hi</div>'), '');
  assert.equal(extractDialogue('.rv2-feed { width: 100%; }'), '');
  assert.equal(extractDialogue('def foo(x):' + N + 'return x + 1'), '');
  assert.equal(extractDialogue('SELECT * FROM agents WHERE id = 1;'), '');
  assert.equal(extractDialogue('Bash · 執行 git push origin main'), '');
});

test('PR-E6: Drooling edge.mjs 正向邊界案例(中文對話與散文必須保留)', () => {
  assert.equal(extractDialogue('請把 `npm run build` 跑完再回報結果'), '請把 npm run build 跑完再回報結果');
  assert.equal(extractDialogue('`git push origin main`'), 'git push origin main');
  assert.equal(extractDialogue('```ts\nconst a = 1;\n```'), '');
  assert.equal(extractDialogue('我先看一下:\n```python\nprint(1)\nfor i in range(3):'), '我先看一下:');
  assert.equal(extractDialogue('https://github.com/foo/bar/pull/12'), 'https://github.com/foo/bar/pull/12');
  assert.equal(extractDialogue('參考 https://example.com/docs 的說明'), '參考 https://example.com/docs 的說明');
  assert.equal(extractDialogue(JSON.stringify({ a: 1, b: { c: 'x'.repeat(500) }, d: [1, 2, 3] })), '');
  // PR-E7 總原則:含中文行不整行刪除(僅清除括號)
  assert.ok(extractDialogue('{"a":1, 然後我說明一下').includes('然後我說明一下'));
  assert.equal(extractDialogue('We need to import the data before the meeting.'), 'We need to import the data before the meeting.');
  assert.equal(extractDialogue('Let me check; the const value seems wrong.'), 'Let me check; the const value seems wrong.');
  assert.equal(extractDialogue('2026-12-25 10:00 記得開會'), '2026-12-25 10:00 記得開會');
  assert.equal(extractDialogue('Error: 我這邊沒辦法連線,請協助'), 'Error: 我這邊沒辦法連線,請協助');
  assert.equal(extractDialogue('Result: 測試全部通過'), 'Result: 測試全部通過');
  assert.equal(extractDialogue('流程是 A => B,這樣比較清楚'), '流程是 A => B,這樣比較清楚');
  assert.equal(extractDialogue('## 標題\n- **重點** 一\n> 引用\n[連結](http://x.y)'), '標題 重點 一 引用 連結');
  assert.equal(extractDialogue('src/renderer/src/Ring.tsx'), '');
  assert.equal(extractDialogue('他說 {這段} 很重要'), '他說 很重要');
  assert.equal(extractDialogue('diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b\n改好了'), '改好了');
  assert.equal(extractDialogue('說明如下:\n    npm install\n    npm test\n完成'), '說明如下: 完成');
  assert.equal(extractDialogue('請改 max_retry_count 這個設定'), '請改 max_retry_count 這個設定');
});

test('PR-E7: Drooling fp.mjs 全部 51 條誤傷保護案例(一律必須保留)', () => {
  const N = '\n';
  const keep = [
    '$ 100 元的方案就夠了',
    '$ 5 per month is fine',
    '> 你剛剛說要先跑測試',
    '> npm 的版本要先更新嗎?',
    '> node 版本我建議用 24',
    '- 先修版面' + N + '- 再補測試',
    '-  先修版面',
    '+ 新增抽屜' + N + '+ 移除舊樣式',
    '+   新增抽屜',
    '* 第一點',
    'modified 的檔案我都看過了',
    'modified: 三個檔案我都看過了',
    'deleted: 那兩個暫存檔已經刪掉',
    'On branch 這個詞是 git 的輸出,不用管',
    '1234567 個請求都成功了',
    '20261224 的版本已經上線',
    'deadbeef 這個值是測試用的',
    'facade pattern is fine here',
    'Note: 這裡要注意快取',
    'Tool: 我用 Bash 跑過了',
    'Command: 請幫我重跑一次',
    'Output: looks good to me',
    'Exit: the meeting ended early',
    "Sounds good, I'll push it after review.",
    'Return to the main page',
    'return to the main page please',
    'I will return the laptop tomorrow',
    'Select the second option',
    'select the files from the list where you saved them',
    'SELECT ALL FROM THE MENU WHERE POSSIBLE',
    'Delete the old branch from the remote',
    'def not the right approach',
    'Define the scope first',
    'Update the settings and set it to auto',
    'Create a table for the results',
    'Map old => new names in the config',
    'Use a => b ordering',
    'The style {color: red} looks off',
    'I like the <b>bold</b> one',
    "Error: I couldn't reach the server, can you check?",
    'Result: we shipped it on time',
    'at least (mostly) done',
    'PS> remember to sign',
    'PS: remember to sign the form',
    'Bash · 執行 這段我手動跑過了',
    '"好"這個字用得不錯',
    '"結論": "可以上線",',
    '把 A => B 的對應寫進文件',
    'src/a.ts 這支檔案我改好了',
    '[設計稿](https://x.y/z) 已更新',
    '{ 這是我的註記 }',
  ];
  for (const s of keep) {
    const out = extractDialogue(s);
    assert.ok(out.length > 0, `誤刪對話: ${JSON.stringify(s)}`);
  }
  // 特別斷言表格點名項目內容正確保留
  assert.equal(extractDialogue('> npm 的版本要先更新嗎?'), 'npm 的版本要先更新嗎?');
  assert.equal(extractDialogue('> node 版本我建議用 24'), 'node 版本我建議用 24');
  assert.equal(extractDialogue('-  先修版面'), '先修版面');
  assert.equal(extractDialogue('+   新增抽屜'), '新增抽屜');
  assert.equal(extractDialogue('20261224 的版本已經上線'), '20261224 的版本已經上線');
  assert.equal(extractDialogue('1234567 個請求都成功了'), '1234567 個請求都成功了');
  assert.equal(extractDialogue('deadbeef 這個值是測試用的'), 'deadbeef 這個值是測試用的');
  assert.equal(extractDialogue('deleted: 那兩個暫存檔已經刪掉'), 'deleted: 那兩個暫存檔已經刪掉');
  assert.equal(extractDialogue('modified: 三個檔案我都看過了'), 'modified: 三個檔案我都看過了');
  assert.equal(extractDialogue('On branch 這個詞是 git 的輸出,不用管'), 'On branch 這個詞是 git 的輸出,不用管');
  assert.equal(extractDialogue('$ 100 元的方案就夠了'), '$ 100 元的方案就夠了');
  assert.equal(extractDialogue('return to the main page please'), 'return to the main page please');
  assert.equal(extractDialogue('at least (mostly) done'), 'at least (mostly) done');
});

test('Batch1: 行內程式碼保留文字不留空洞(並保護底線與星號)', () => {
  assert.equal(extractDialogue('已提交(commit `abc`,接續 `def`)'), '已提交(commit abc,接續 def)');
  assert.equal(extractDialogue('已完成(`123` 建置)'), '已完成(123 建置)');
  assert.equal(extractDialogue('(`only`) 應該保留'), '(only) 應該保留');
  assert.equal(extractDialogue('請改 `foo_bar.ts` 的 `a * b`'), '請改 foo_bar.ts 的 a * b');
  assert.equal(extractDialogue('已整理好 (`commit`, 接續 `hash`) 以及 (`建置`) 已完成。'), '已整理好 (commit, 接續 hash) 以及 (建置) 已完成。');
});

test('duet-r2: stripUserMarkdown 去掉 Markdown 符號但保留指令文字、底線與 # 編號', () => {
  assert.equal(stripUserMarkdown('**粗體** 與 *斜體* 和 ~~刪除線~~'), '粗體 與 斜體 和 刪除線');
  assert.equal(stripUserMarkdown('# 標題\n## 次標題\n> 引用說明'), '標題 次標題 引用說明');
  assert.equal(stripUserMarkdown('請改 `foo_bar.ts` 裡的 `__init__.py` 跟 `a * b`'), '請改 foo_bar.ts 裡的 __init__.py 跟 a * b');
  assert.equal(stripUserMarkdown('修正 #180 和 #ff0000，不要動 C# 與 snake_case_name'), '修正 #180 和 #ff0000，不要動 C# 與 snake_case_name');
  assert.equal(stripUserMarkdown('請把 foo_bar_baz 改成 _新的_'), '請把 foo_bar_baz 改成 新的');
  assert.equal(stripUserMarkdown('查看 [設計稿](https://example.com) 與 `*.ts`'), '查看 設計稿 與 *.ts');
  assert.equal(stripUserMarkdown('2**3 和 2 * 3 不要吃掉'), '2**3 和 2 * 3 不要吃掉');
  assert.equal(stripUserMarkdown('指令：\n```ts\nconst my_var = 1;\n```\n完成'), '指令： const my_var = 1; 完成');
  assert.equal(stripUserMarkdown('**未閉合重點'), '未閉合重點');
  assert.equal(stripUserMarkdown('__雙底線粗體__ 與 foo__bar'), '雙底線粗體 與 foo__bar');
  assert.equal(stripUserMarkdown('* 清單項目一\n* 清單項目二'), '清單項目一 清單項目二');
});

console.log(`[unit] SUMMARY: ${passed} 通過 / 0 失敗`);
