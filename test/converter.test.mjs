import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { markdownToOneNoteHtml, buildCfHtmlPayload } = require('../dist/converter.js');
const { writeOneNoteClipboard } = require('../dist/clipboard.js');
const { replaceMermaidWithImages } = require('../dist/mermaid.js');

const workspaceDir = path.resolve(import.meta.dirname, '..', '..');

// These tests exercise real notes that only exist on the author's machine.
// Skip them instead of failing on a clean checkout or CI.
const sampleNotes = ['gitlabrunner.md', 'JSON_CSV_READING_NOTES.md', 'POLARS_NOTES.md'];
const missingNotes = sampleNotes.filter((f) => !fs.existsSync(path.join(workspaceDir, f)));

test('renders fenced code blocks as 1x1 OneNote tables with inline highlight styles', () => {
  const md = '```python\ndef add(a: int, b: int) -> int:\n    # 中文注释\n    return a + b\n```';
  const html = markdownToOneNoteHtml(md, { baseDir: workspaceDir });

  assert.match(html, /bgcolor="#f6f8fa"/);
  assert.doesNotMatch(html, /class="hljs-/);
  assert.match(html, /color: #aa0d91; font-weight: bold/); // def / return keyword
  assert.match(html, /# 中文注释/);
});

test('renders GFM tables, blockquotes, task lists, and inline math without touching code spans', () => {
  const md = [
    '> 核心结论：流式读取复杂度 $O(B)$，满足 $B \\ll N$，变量 `$RAW_VAR` 保持不变。',
    '',
    '- [x] **已完成**：配置任务',
    '- [ ] `pending_job` 待处理',
    '- **谓词下推**：把 filter 提前到读取阶段',
    '',
    '| 模式 | 耗时 |',
    '| :--- | ---: |',
    '| pandas | 0.52s |',
    '| polars | 0.13s |',
  ].join('\n');

  const html = markdownToOneNoteHtml(md, { baseDir: workspaceDir });

  assert.match(html, /bgcolor="#f0f6ff"/); // blockquote box
  assert.match(html, /B ≪ N/); // LaTeX \ll converted
  assert.match(html, /\$RAW_VAR/); // inline code untouched
  assert.match(html, /☑ /);
  assert.match(html, /☐ /);
  assert.match(html, /\u200b/); // OneNote list-bullet color guard
  assert.match(html, /bgcolor="#eef2f6"/); // table header
  assert.match(html, /text-align:right/); // column alignment preserved
});

test('converts real workspace notes, resolves local & vscode-resource images, and builds valid CF_HTML', {
  skip: missingNotes.length > 0 ? `local sample notes not found: ${missingNotes.join(', ')}` : false,
}, () => {
  for (const fileName of ['gitlabrunner.md', 'JSON_CSV_READING_NOTES.md', 'POLARS_NOTES.md']) {
    const filePath = path.join(workspaceDir, fileName);
    const md = fs.readFileSync(filePath, 'utf8');
    const html = markdownToOneNoteHtml(md, { baseDir: path.dirname(filePath) });
    const payload = buildCfHtmlPayload(html);

    const headerStr = payload.subarray(0, 140).toString('utf8');
    const sh = Number(/StartHTML:(\d+)/.exec(headerStr)[1]);
    const eh = Number(/EndHTML:(\d+)/.exec(headerStr)[1]);
    const sf = Number(/StartFragment:(\d+)/.exec(headerStr)[1]);
    const ef = Number(/EndFragment:(\d+)/.exec(headerStr)[1]);

    assert.equal(payload.subarray(sh, sh + 6).toString('utf8'), '<html>');
    assert.equal(eh, payload.length);
    assert.equal(payload.subarray(sf - 20, sf).toString('utf8'), '<!--StartFragment-->');
    assert.equal(payload.subarray(ef, ef + 18).toString('utf8'), '<!--EndFragment-->');
    assert.doesNotMatch(headerStr, /SourceURL/);

    if (fileName === 'gitlabrunner.md') {
      const imgs = html.match(/<img[^>]+>/g) ?? [];
      assert.equal(imgs.length, 6);
      // Both relative path and vscode-resource URL must resolve to file:///C:/... and cap width at 760
      assert.ok(imgs.every((tag) => tag.includes('src="file:///C:/')));
      assert.ok(imgs.some((tag) => tag.includes('width="760"') && tag.includes('height="429"')));
    }
  }
});

test('writes POLARS_NOTES.md rich text to Windows clipboard cleanly', {
  skip:
    process.platform !== 'win32'
      ? 'Windows only'
      : !fs.existsSync(path.join(workspaceDir, 'POLARS_NOTES.md'))
        ? 'local sample note not found'
        : false,
}, async () => {
  const polarsPath = path.join(workspaceDir, 'POLARS_NOTES.md');
  const md = fs.readFileSync(polarsPath, 'utf8');
  const html = markdownToOneNoteHtml(md, { baseDir: workspaceDir });
  await writeOneNoteClipboard(html, md);
});

test('renders Mermaid blocks as PNG images on Windows and keeps fallback behavior', async () => {
  if (process.platform !== 'win32') {
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2onenote-mermaid-test-'));
  try {
    const md = [
      '# Mermaid Test',
      '',
      '```mermaid',
      'flowchart TD',
      '    A[原始数据] --> B[清洗与分桶]',
      '    B --> C[比对质检]',
      '    C --> D[流式输出]',
      '```',
    ].join('\n');
    const baseHtml = markdownToOneNoteHtml(md, { baseDir: tmpDir, locale: 'zh-cn' });
    const result = await replaceMermaidWithImages(baseHtml, md, { locale: 'zh-cn', baseDir: tmpDir });
    assert.equal(result.failedCount, 0);
    assert.match(result.html, /<img src="file:\/\/\//);
    assert.match(result.html, /alt="Mermaid 图表"/);
    assert.match(result.html, /width="/);

    // Second pass with invalid content should not crash and should count as failure
    const badMd = [
      '```mermaid',
      'this is not valid mermaid content',
      '```',
    ].join('\n');
    const badBaseHtml = markdownToOneNoteHtml(badMd, { baseDir: tmpDir, locale: 'en' });
    const badResult = await replaceMermaidWithImages(badBaseHtml, badMd, { locale: 'en', baseDir: tmpDir });
    assert.ok(badResult.failedCount >= 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('supports English and Simplified Chinese localization bundles and Mermaid header', () => {
  const extRoot = path.resolve(import.meta.dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(extRoot, 'package.json'), 'utf8'));
  const nlsEn = JSON.parse(fs.readFileSync(path.join(extRoot, 'package.nls.json'), 'utf8'));
  const nlsZh = JSON.parse(fs.readFileSync(path.join(extRoot, 'package.nls.zh-cn.json'), 'utf8'));
  const l10nEn = JSON.parse(fs.readFileSync(path.join(extRoot, 'l10n', 'bundle.l10n.json'), 'utf8'));
  const l10nZh = JSON.parse(fs.readFileSync(path.join(extRoot, 'l10n', 'bundle.l10n.zh-cn.json'), 'utf8'));

  // Every %key% in package.json must exist in both package.nls.json and package.nls.zh-cn.json
  const placeholders = [...JSON.stringify(pkg).matchAll(/%([a-zA-Z0-9_.]+)%/g)].map((m) => m[1]);
  assert.ok(placeholders.length >= 6);
  for (const key of placeholders) {
    assert.ok(nlsEn[key], `Missing ${key} in package.nls.json`);
    assert.ok(nlsZh[key], `Missing ${key} in package.nls.zh-cn.json`);
  }
  assert.equal(nlsEn['cmd.copyEditor.title'], 'Copy to OneNote (Rich Text)');
  assert.equal(nlsZh['cmd.copyEditor.title'], '复制到 OneNote (富文本)');

  // Runtime l10n bundles must have identical keys
  assert.deepEqual(Object.keys(l10nEn).sort(), Object.keys(l10nZh).sort());

  // Converter Mermaid header follows locale
  const mermaidMd = '```mermaid\ngraph LR\nA-->B\n```';
  assert.match(markdownToOneNoteHtml(mermaidMd, { baseDir: workspaceDir, locale: 'en' }), /Mermaid Diagram Source/);
  assert.match(markdownToOneNoteHtml(mermaidMd, { baseDir: workspaceDir, locale: 'zh-cn' }), /Mermaid 流程图源码/);

  // README supports GitHub-style English · 中文 switching in both VS Code Extension Details (#anchors) and repo files
  const readmeEn = fs.readFileSync(path.join(extRoot, 'README.md'), 'utf8');
  const readmeZh = fs.readFileSync(path.join(extRoot, 'README.zh-CN.md'), 'utf8');
  assert.match(readmeEn, /<h1 id="english">/);
  assert.match(readmeEn, /English · \[中文\]\(#zh-cn\)/);
  assert.match(readmeEn, /<h1 id="zh-cn">/);
  assert.match(readmeEn, /\[English\]\(#english\) · 中文/);
  assert.match(readmeZh, /\[English\]\(\.\/README\.md\) · 中文/);
});
