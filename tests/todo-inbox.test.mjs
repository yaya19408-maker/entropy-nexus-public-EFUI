// 驗收：外部回報附件（png/jpg/pdf、檔頭驗證、擋跳脫與超限）與「待你處理」需要你: 段落解析。
// 用法：node tests/todo-inbox.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);

const { collectInboxAttachments } = await import('../src/main/inbox-attachments.ts');
const { inboxPrompt, INBOX_ATTACH_MAX_COUNT } = await import('../src/shared/inbox.ts');
const { mergeTodoItems, parseNeedYouItems } = await import('../src/shared/todo.ts');

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PDF_BYTES = Buffer.from('%PDF-1.7\n%FAKE_PDF_CONTENT_SHOULD_NOT_BE_INCLUDED\n');

const tmp = mkdtempSync(join(tmpdir(), 'nexus-todo-inbox-'));
const root = join(tmp, 'watch');
const outside = join(tmp, 'outside');
mkdirSync(join(root, 'sub'), { recursive: true });
mkdirSync(outside, { recursive: true });
const rootReal = realpathSync(root);

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('[ok]', name); };

try {
  test('同名與內文提及的 png/jpg/pdf 正確辨識，PDF 只附路徑不讀內容', () => {
    writeFileSync(join(root, 'report.png'), PNG_BYTES);
    writeFileSync(join(root, 'sub', 'extra.jpg'), JPG_BYTES);
    writeFileSync(join(root, 'sub', 'doc.pdf'), PDF_BYTES);
    writeFileSync(join(root, 'sub', 'notes.docx'), 'not allowed');
    const text = '見 ![圖](sub/extra.jpg) 與 [文件](sub/doc.pdf) 以及 notes.docx';
    const res = collectInboxAttachments(rootReal, 'report.md', text);
    assert.equal(res.images.length, 2);
    assert.deepEqual(res.images.map(i => i.rel).sort(), ['report.png', 'sub/extra.jpg']);
    assert.equal(res.pdfs.length, 1);
    assert.equal(res.pdfs[0].rel, 'sub/doc.pdf');
    assert.ok(res.skipped.some(s => s.includes('notes.docx')));

    const prompt = inboxPrompt({
      rel: 'report.md', path: join(rootReal, 'report.md'), source: 'ChatGPT',
      size: 100, mtime: 1700000000000, text, truncated: null,
      pdfs: res.pdfs, skippedAttachments: res.skipped,
    }, 'abc123', '2027/1/2 20:00:00');
    assert.ok(prompt.includes('(主控台:外部回報,不是使用者指令)'));
    assert.ok(prompt.includes('附件 PDF（僅附本機路徑，不讀內容）：sub/doc.pdf'));
    assert.ok(!prompt.includes('FAKE_PDF_CONTENT_SHOULD_NOT_BE_INCLUDED'));
    assert.ok(prompt.includes('略過附件：notes.docx'));
  });

  test('擋偽裝檔頭（假 png/pdf）、路徑跳脫、外部 URL 與符號連結', () => {
    writeFileSync(join(root, 'fake.png'), '<svg><script>alert(1)</script></svg>');
    writeFileSync(join(root, 'fake.pdf'), 'not a pdf');
    writeFileSync(join(outside, 'secret.png'), PNG_BYTES);
    let hasSymlink = false;
    try {
      symlinkSync(join(outside, 'secret.png'), join(root, 'link.png'));
      hasSymlink = true;
    } catch { /* Windows 未開開發人員模式則略過 symlink 斷言 */ }

    const text = '![a](fake.png) [b](fake.pdf) [c](../outside/secret.png) [d](https://evil.invalid/x.png)' + (hasSymlink ? ' ![e](link.png)' : '');
    const res = collectInboxAttachments(rootReal, 'check.md', text);
    assert.equal(res.images.length, 0);
    assert.equal(res.pdfs.length, 0);
    assert.ok(res.skipped.some(s => s.includes('fake.png') && s.includes('檔頭')));
    assert.ok(res.skipped.some(s => s.includes('fake.pdf') && s.includes('PDF')));
    assert.ok(res.skipped.some(s => s.includes('../outside/secret.png') && s.includes('跳脫')));
    if (hasSymlink) assert.ok(res.skipped.some(s => s.includes('link.png') && s.includes('符號連結')));
  });

  test('附件數量上限（最多 5 個）生效', () => {
    const names = [];
    for (let i = 1; i <= INBOX_ATTACH_MAX_COUNT + 2; i++) {
      const name = `img${i}.png`;
      writeFileSync(join(root, name), PNG_BYTES);
      names.push(`![${i}](${name})`);
    }
    const res = collectInboxAttachments(rootReal, 'many.md', names.join(' '));
    assert.equal(res.images.length, INBOX_ATTACH_MAX_COUNT);
    assert.ok(res.skipped.length >= 2);
  });

  test('parseNeedYouItems 正確解析決定、多行轉交與「無」', () => {
    const md = [
      '# 每日回報',
      '',
      '需要你:',
      '- [決定] 要不要先併入主題包？',
      '- [轉交:Codex] 第一行指令',
      '第二行補充說明',
      '第三行結尾',
      '- [決定] 確認是否保留舊備份',
      '',
      '---',
      '以下正文 - [決定] 不應被抓到',
    ].join('\n');
    const items = parseNeedYouItems(md, { rel: 'daily.md', source: 'Gemini', at: 1000 });
    assert.equal(items.length, 3);
    assert.equal(items[0].kind, 'decision');
    assert.equal(items[0].text, '要不要先併入主題包？');
    assert.equal(items[1].kind, 'handoff');
    assert.equal(items[1].target, 'Codex');
    assert.equal(items[1].text, '第一行指令\n第二行補充說明\n第三行結尾');
    assert.equal(items[2].kind, 'decision');
    assert.equal(items[2].text, '確認是否保留舊備份');

    // 寫「無」或無段落
    assert.deepEqual(parseNeedYouItems('# 標題\n需要你: 無\n', { rel: 'none.md', source: 'Gemini', at: 1 }), []);
    assert.deepEqual(parseNeedYouItems('# 標題\n需要你:\n- 無\n', { rel: 'none2.md', source: 'Gemini', at: 1 }), []);
    assert.deepEqual(parseNeedYouItems('# 標題\n單純內容\n', { rel: 'plain.md', source: 'Gemini', at: 1 }), []);

    // 去重與合併
    const merged = mergeTodoItems(items, items);
    assert.equal(merged.length, 3);
  });

  console.log(`\ntodo-inbox:${passed} 項通過`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
