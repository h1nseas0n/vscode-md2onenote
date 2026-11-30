import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js/lib/common';
import powershellLang from 'highlight.js/lib/languages/powershell';
import dockerfileLang from 'highlight.js/lib/languages/dockerfile';

hljs.registerLanguage('powershell', powershellLang);
hljs.registerLanguage('dockerfile', dockerfileLang);

export const FONT_SANS = "'Microsoft YaHei', 'Segoe UI', Calibri, sans-serif";
export const FONT_MONO = "Consolas, 'Microsoft YaHei', 'Courier New', monospace";
export const DEFAULT_MAX_IMAGE_WIDTH = 760;

export interface ConvertOptions {
  baseDir: string;
  maxImageWidth?: number;
  locale?: string;
}

const LATEX_SYMBOLS: ReadonlyArray<readonly [string, string]> = [
  ['\\Longleftrightarrow', '⟺'],
  ['\\Leftrightarrow', '⇔'],
  ['\\Longrightarrow', '⟹'],
  ['\\Rightarrow', '⇒'],
  ['\\rightarrow', '→'],
  ['\\leftarrow', '←'],
  ['\\approx', '≈'],
  ['\\times', '×'],
  ['\\infty', '∞'],
  ['\\cdot', '·'],
  ['\\leq', '≤'],
  ['\\geq', '≥'],
  ['\\neq', '≠'],
  ['\\ll', '≪'],
  ['\\gg', '≫'],
  ['\\le', '≤'],
  ['\\ge', '≥'],
  ['\\ne', '≠'],
  ['\\pm', '±'],
  ['\\to', '→'],
];

const HLJS_CLASS_STYLES: Readonly<Record<string, string>> = {
  'hljs-keyword': 'color: #aa0d91; font-weight: bold',
  'hljs-built_in': 'color: #5c2699',
  'hljs-type': 'color: #5c2699',
  'hljs-literal': 'color: #aa0d91',
  'hljs-number': 'color: #1c00cf',
  'hljs-operator': 'color: #24292f',
  'hljs-punctuation': 'color: #24292f',
  'hljs-property': 'color: #005cc5',
  'hljs-regexp': 'color: #c41a16',
  'hljs-string': 'color: #c41a16',
  'hljs-char.escape_': 'color: #c41a16',
  'hljs-subst': 'color: #24292f',
  'hljs-symbol': 'color: #1c00cf',
  'hljs-variable': 'color: #005cc5',
  'hljs-variable.language_': 'color: #aa0d91',
  'hljs-variable.constant_': 'color: #005cc5',
  'hljs-title': 'color: #1d3d81; font-weight: bold',
  'hljs-title.class_': 'color: #3f6e74; font-weight: bold',
  'hljs-title.function_': 'color: #1d3d81; font-weight: bold',
  'hljs-params': 'color: #24292f',
  'hljs-comment': 'color: #177500; font-style: italic',
  'hljs-doctag': 'color: #177500; font-weight: bold',
  'hljs-meta': 'color: #633820',
  'hljs-section': 'color: #1d3d81; font-weight: bold',
  'hljs-tag': 'color: #22863a',
  'hljs-name': 'color: #22863a',
  'hljs-attr': 'color: #005cc5',
  'hljs-attribute': 'color: #005cc5',
  'hljs-Addition': 'color: #22863a; background-color: #f0fff4',
  'hljs-addition': 'color: #22863a; background-color: #f0fff4',
  'hljs-deletion': 'color: #b31d28; background-color: #ffeef0',
};

const LANG_ALIASES: Readonly<Record<string, string>> = {
  py: 'python',
  ps1: 'powershell',
  pwsh: 'powershell',
  sh: 'bash',
  zsh: 'bash',
  js: 'javascript',
  ts: 'typescript',
  yml: 'yaml',
  cs: 'csharp',
  md: 'markdown',
  htm: 'xml',
  html: 'xml',
};

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatInlineMath(mdText: string): string {
  const codeOrInlinePattern = /(```[\s\S]*?```|`[^`\n]+`)/g;
  const parts = mdText.split(codeOrInlinePattern);
  const inlineMathPattern = /(?<!\$)\$(?!\$)([^$\n]+?)(?<!\$)\$(?!\$)/g;

  for (let i = 0; i < parts.length; i += 2) {
    const chunk = parts[i];
    if (!chunk) {
      continue;
    }
    parts[i] = chunk.replace(inlineMathPattern, (fullMatch, rawExpr: string) => {
      let expr = rawExpr.trim();
      if (!expr) {
        return fullMatch;
      }
      for (const [latex, symbol] of LATEX_SYMBOLS) {
        expr = expr.split(latex).join(symbol);
      }
      let escaped = escapeHtml(expr);
      escaped = escaped.replace(/\^\{([^}]+)\}/g, '<sup>$1</sup>');
      escaped = escaped.replace(/_\{([^}]+)\}/g, '<sub>$1</sub>');
      escaped = escaped.replace(/\^([0-9nmkABijxy])/g, '<sup>$1</sup>');
      escaped = escaped.replace(/_([0-9ijknmABxy])/g, '<sub>$1</sub>');
      return `<span style="font-family: 'Cambria Math', 'Times New Roman', ${FONT_SANS}; font-style: italic; color: #1f2328;">${escaped}</span>`;
    });
  }

  return parts.join('');
}

export function readImageDimensions(imgPath: string): { width: number; height: number } | null {
  try {
    const buf = fs.readFileSync(imgPath);
    // PNG: 8-byte signature + IHDR width/height at offset 16..24
    if (
      buf.length >= 24 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    ) {
      return {
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
      };
    }
    // JPEG: scan SOF markers
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let idx = 2;
      while (idx + 9 < buf.length) {
        if (buf[idx] !== 0xff) {
          idx++;
          continue;
        }
        let marker = buf[idx + 1] ?? 0;
        while (marker === 0xff && idx + 2 < buf.length) {
          idx++;
          marker = buf[idx + 1] ?? 0;
        }
        if (
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf)
        ) {
          return {
            height: buf.readUInt16BE(idx + 5),
            width: buf.readUInt16BE(idx + 7),
          };
        }
        if (marker === 0xd8 || marker === 0xd9 || idx + 4 >= buf.length) {
          break;
        }
        const segLen = buf.readUInt16BE(idx + 2);
        if (segLen < 2) {
          break;
        }
        idx += 2 + segLen;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function toCanonicalFileUrl(filePath: string): string {
  const resolved = path.resolve(filePath).replace(/^[a-z]:/, (d) => d.toUpperCase());
  return pathToFileURL(resolved).href;
}

export function resolveLocalImage(
  rawSrc: string,
  baseDir: string
): { resolvedSrc: string; localPath: string | null } {
  const src = rawSrc.trim();
  if (!src || src.startsWith('data:')) {
    return { resolvedSrc: src, localPath: null };
  }

  // VS Code internal preview URL: https://file+.vscode-resource.vscode-cdn.net/c%3A/Users/...
  if (src.includes('vscode-resource') || src.includes('vscode-cdn.net')) {
    try {
      const parsed = new URL(src);
      const decodedPath = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
      if (fs.existsSync(decodedPath)) {
        const resolved = path.resolve(decodedPath);
        return { resolvedSrc: toCanonicalFileUrl(resolved), localPath: resolved };
      }
    } catch {
      // fall through
    }
  }

  if (src.startsWith('file://')) {
    try {
      const parsed = new URL(src);
      let localStr = decodeURIComponent(parsed.pathname);
      if (/^\/[a-zA-Z]:/.test(localStr)) {
        localStr = localStr.slice(1);
      }
      if (fs.existsSync(localStr)) {
        const resolved = path.resolve(localStr);
        return { resolvedSrc: toCanonicalFileUrl(resolved), localPath: resolved };
      }
    } catch {
      return { resolvedSrc: src, localPath: null };
    }
    return { resolvedSrc: src, localPath: null };
  }

  if (src.startsWith('http://') || src.startsWith('https://')) {
    return { resolvedSrc: src, localPath: null };
  }

  const candidates = [src];
  try {
    const decoded = decodeURIComponent(src);
    if (decoded !== src) {
      candidates.push(decoded);
    }
  } catch {
    // ignore malformed % sequence
  }

  for (const item of candidates) {
    const candidatePath = path.isAbsolute(item) ? item : path.resolve(baseDir, item);
    if (fs.existsSync(candidatePath)) {
      const resolved = path.resolve(candidatePath);
      return { resolvedSrc: toCanonicalFileUrl(resolved), localPath: resolved };
    }
  }

  return { resolvedSrc: src, localPath: null };
}

function expandTabs(text: string, tabSize = 4): string {
  return text
    .split('\n')
    .map((line) => {
      if (!line.includes('\t')) {
        return line;
      }
      let out = '';
      for (const ch of line) {
        if (ch === '\t') {
          const spaces = tabSize - (out.length % tabSize);
          out += ' '.repeat(spaces);
        } else {
          out += ch;
        }
      }
      return out;
    })
    .join('\n');
}

function resolveHljsInlineStyle(classAttr: string): string {
  const tokens = classAttr.trim().split(/\s+/);
  let style = '';
  if (tokens.length >= 2) {
    const combined = `${tokens[0]}.${tokens[1]}`;
    if (HLJS_CLASS_STYLES[combined]) {
      style = HLJS_CLASS_STYLES[combined] ?? '';
    }
  }
  if (!style) {
    for (const cls of tokens) {
      if (HLJS_CLASS_STYLES[cls]) {
        style = HLJS_CLASS_STYLES[cls] ?? '';
        break;
      }
    }
  }
  const baseFont = `font-family: ${FONT_MONO}; font-size: 10pt;`;
  return style ? `${style}; ${baseFont}` : `color: #24292f; ${baseFont}`;
}

export function highlightCodeForOneNote(codeText: string, lang: string): string {
  const cleanCode = expandTabs(codeText.replace(/\r\n/g, '\n').replace(/[\r\n]+$/, ''), 4);
  const rawLang = (lang.trim().split(/\s+/)[0] ?? '').toLowerCase();
  const normLang = LANG_ALIASES[rawLang] ?? rawLang;

  let htmlBody: string;
  if (normLang && hljs.getLanguage(normLang)) {
    htmlBody = hljs.highlight(cleanCode, { language: normLang, ignoreIllegals: true }).value;
  } else {
    htmlBody = escapeHtml(cleanCode);
  }

  const styledHtml = htmlBody.replace(
    /<span class="([^"]+)">/g,
    (_m, cls: string) => `<span style="${resolveHljsInlineStyle(cls)}">`
  );

  return `<span style="font-family: ${FONT_MONO}; font-size: 10pt; color: #24292f;">${styledHtml}</span>`;
}

function buildCodeBoxHtml(codeText: string, lang: string, locale: string): string {
  const isMermaid = lang.trim().toLowerCase() === 'mermaid';
  const bgColor = isMermaid ? '#f8fafc' : '#f6f8fa';
  const borderColor = isMermaid ? '#cbd5e1' : '#d0d7de';
  const mermaidTitle = locale.toLowerCase().startsWith('zh')
    ? 'Mermaid 流程图源码'
    : 'Mermaid Diagram Source';

  const headerRow = isMermaid
    ? `<tr><td bgcolor="#eef2f6" style="background-color: #eef2f6; border: 1px solid ${borderColor}; padding: 3pt 8pt; font-family: ${FONT_SANS}; font-size: 9pt; color: #475569; font-weight: bold;">${mermaidTitle}</td></tr>`
    : '';

  const highlighted = highlightCodeForOneNote(codeText, lang);
  return (
    `<table width="100%" cellspacing="0" cellpadding="8" style="border-collapse: collapse; width: 100%; margin: 6pt 0pt;">` +
    headerRow +
    `<tr><td bgcolor="${bgColor}" style="background-color: ${bgColor}; border: 1px solid ${borderColor}; padding: 8pt 10pt;">` +
    `<pre style="margin: 0pt; font-family: ${FONT_MONO}; font-size: 10pt; line-height: 1.4; color: #24292f; white-space: pre-wrap;">${highlighted}</pre>` +
    `</td></tr></table>\n`
  );
}

interface RenderEnv {
  [key: PropertyKey]: unknown;
  blockquoteDepth: number;
  inTableBody: boolean;
  tableBodyRowIndex: number;
  baseDir: string;
  maxImageWidth: number;
  locale: string;
}

function asEnv(env: unknown): RenderEnv {
  return env as RenderEnv;
}

function renderImageTag(
  rawSrc: string,
  altText: string,
  titleAttr: string | null,
  baseDir: string,
  maxImageWidth: number
): string {
  const { resolvedSrc, localPath } = resolveLocalImage(rawSrc, baseDir);
  let sizeAttrs = '';
  if (localPath) {
    const dims = readImageDimensions(localPath);
    if (dims && dims.width > 0 && dims.height > 0) {
      let { width, height } = dims;
      if (width > maxImageWidth) {
        height = Math.max(1, Math.round(height * (maxImageWidth / width)));
        width = maxImageWidth;
      }
      sizeAttrs = ` width="${width}" height="${height}"`;
    }
  }
  const titlePart = titleAttr ? ` title="${escapeHtml(titleAttr)}"` : '';
  return `<img src="${escapeHtml(resolvedSrc)}" alt="${escapeHtml(altText)}"${titlePart}${sizeAttrs}/>`;
}

function rewriteRawHtmlImages(htmlChunk: string, baseDir: string, maxImageWidth: number): string {
  if (!/<img\b/i.test(htmlChunk)) {
    return htmlChunk;
  }
  return htmlChunk.replace(/<img\b([^>]*?)\bsrc=(["'])([^"']+)\2([^>]*)>/gi, (full, pre, quote, src, post) => {
    const { resolvedSrc, localPath } = resolveLocalImage(src, baseDir);
    let extraSize = '';
    const attrsCombined = `${pre} ${post}`;
    if (localPath && !/\bwidth\s*=/i.test(attrsCombined)) {
      const dims = readImageDimensions(localPath);
      if (dims && dims.width > maxImageWidth) {
        const h = Math.max(1, Math.round(dims.height * (maxImageWidth / dims.width)));
        extraSize = ` width="${maxImageWidth}" height="${h}"`;
      }
    }
    return `<img${pre}src=${quote}${escapeHtml(resolvedSrc)}${quote}${extraSize}${post}>`;
  });
}

const HEADING_STYLES: Readonly<Record<string, readonly [string, string, string, string]>> = {
  h1: ['20pt', '#0f172a', '14pt', '6pt'],
  h2: ['16pt', '#1e3a8a', '12pt', '5pt'],
  h3: ['13.5pt', '#1e293b', '10pt', '4pt'],
  h4: ['11.5pt', '#334155', '8pt', '3pt'],
  h5: ['11pt', '#475569', '6pt', '2pt'],
  h6: ['10.5pt', '#64748b', '6pt', '2pt'],
};

function createOneNoteMarkdownEngine() {
  const md = new MarkdownIt('commonmark', {
    html: true,
    typographer: false,
  })
    .enable('table')
    .enable('strikethrough');

  // Post-process list items for task checkboxes and OneNote bullet-color guard
  md.core.ruler.after('inline', 'onenote_list_enhancer', (state) => {
    const tokens = state.tokens;
    let inListItem = false;
    let handledFirstInlineInItem = false;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (tok.type === 'list_item_open') {
        inListItem = true;
        handledFirstInlineInItem = false;
        continue;
      }
      if (tok.type === 'list_item_close') {
        inListItem = false;
        continue;
      }
      if (inListItem && !handledFirstInlineInItem && tok.type === 'inline' && tok.children) {
        handledFirstInlineInItem = true;
        const children = tok.children;

        // 1) Task list [ ] / [x]
        const firstNonEmpty = children.find((c) => !(c.type === 'text' && !c.content.trim()));
        if (firstNonEmpty && firstNonEmpty.type === 'text') {
          const m = /^\[([ xX])\]\s+/.exec(firstNonEmpty.content);
          if (m) {
            const box = m[1]!.toLowerCase() === 'x' ? '☑ ' : '☐ ';
            firstNonEmpty.content = box + firstNonEmpty.content.slice(m[0].length);
          }
        }

        // 2) Guard against OneNote copying the first inline span/strong/link style onto the list bullet
        const firstVisible = children.find((c) => !(c.type === 'text' && !c.content.trim()));
        if (
          firstVisible &&
          (firstVisible.type === 'code_inline' ||
            firstVisible.type === 'strong_open' ||
            firstVisible.type === 'em_open' ||
            firstVisible.type === 'link_open' ||
            firstVisible.type === 'html_inline')
        ) {
          const guardToken = new state.Token('html_inline', '', 0);
          guardToken.content = `<span style="font-family: ${FONT_SANS}; font-size: 11pt; color: #24292f; font-weight: normal;">\u200b</span>`;
          children.unshift(guardToken);
        }
      }
    }
  });

  md.renderer.rules.fence = (tokens, idx, _opts, rawEnv) => {
    const tok = tokens[idx]!;
    return buildCodeBoxHtml(tok.content, tok.info, asEnv(rawEnv).locale);
  };

  md.renderer.rules.code_block = (tokens, idx, _opts, rawEnv) => {
    const tok = tokens[idx]!;
    return buildCodeBoxHtml(tok.content, '', asEnv(rawEnv).locale);
  };

  md.renderer.rules.code_inline = (tokens, idx) => {
    const tok = tokens[idx]!;
    return `<span style="font-family: ${FONT_MONO}; font-size: 10pt; color: #c7254e; background-color: #f1f3f5;">${escapeHtml(tok.content)}</span>`;
  };

  md.renderer.rules.blockquote_open = (_tokens, _idx, _opts, rawEnv) => {
    const env = asEnv(rawEnv);
    env.blockquoteDepth = (env.blockquoteDepth || 0) + 1;
    return (
      `<table width="100%" cellspacing="0" cellpadding="8" style="border-collapse: collapse; width: 100%; margin: 6pt 0pt;">` +
      `<tr><td bgcolor="#f0f6ff" style="background-color: #f0f6ff; border: 1px solid #bfdbfe; padding: 6pt 10pt; font-family: ${FONT_SANS}; font-size: 10.5pt; color: #334155;">`
    );
  };

  md.renderer.rules.blockquote_close = (_tokens, _idx, _opts, rawEnv) => {
    const env = asEnv(rawEnv);
    env.blockquoteDepth = Math.max(0, (env.blockquoteDepth || 1) - 1);
    return `</td></tr></table>\n`;
  };

  md.renderer.rules.table_open = () => {
    return `<table cellspacing="0" cellpadding="6" style="border-collapse: collapse; border: 1px solid #cbd5e1; font-family: ${FONT_SANS}; font-size: 10.5pt; margin: 6pt 0pt;">\n`;
  };

  md.renderer.rules.thead_open = (_tokens, _idx, _opts, rawEnv) => {
    asEnv(rawEnv).inTableBody = false;
    return '<thead>\n';
  };

  md.renderer.rules.tbody_open = (_tokens, _idx, _opts, rawEnv) => {
    const env = asEnv(rawEnv);
    env.inTableBody = true;
    env.tableBodyRowIndex = 0;
    return '<tbody>\n';
  };

  md.renderer.rules.tbody_close = (_tokens, _idx, _opts, rawEnv) => {
    asEnv(rawEnv).inTableBody = false;
    return '</tbody>\n';
  };

  md.renderer.rules.tr_open = (_tokens, _idx, _opts, rawEnv) => {
    const env = asEnv(rawEnv);
    if (env.inTableBody) {
      env.tableBodyRowIndex = (env.tableBodyRowIndex || 0) + 1;
    }
    return '<tr>';
  };

  md.renderer.rules.th_open = (tokens, idx) => {
    const alignStyle = String(tokens[idx]?.attrGet('style') ?? '');
    return `<th bgcolor="#eef2f6" style="background-color: #eef2f6; border: 1px solid #cbd5e1; padding: 5pt 9pt; font-weight: bold; color: #1f2328; ${alignStyle}">`;
  };

  md.renderer.rules.td_open = (tokens, idx, _opts, rawEnv) => {
    const env = asEnv(rawEnv);
    const alignStyle = String(tokens[idx]?.attrGet('style') ?? '');
    const rowBg = env.tableBodyRowIndex % 2 === 1 ? '#ffffff' : '#fafbfc';
    return `<td bgcolor="${rowBg}" style="background-color: ${rowBg}; border: 1px solid #cbd5e1; padding: 5pt 9pt; color: #24292f; ${alignStyle}">`;
  };

  md.renderer.rules.heading_open = (tokens, idx) => {
    const tag = tokens[idx]!.tag;
    const [fsize, color, mtop, mbot] = HEADING_STYLES[tag] ?? ['11pt', '#24292f', '6pt', '3pt'];
    return `<${tag} style="font-family: ${FONT_SANS}; font-size: ${fsize}; font-weight: bold; color: ${color}; margin-top: ${mtop}; margin-bottom: ${mbot};">`;
  };

  md.renderer.rules.paragraph_open = (tokens, idx, _opts, rawEnv) => {
    if (tokens[idx]?.hidden) {
      return '';
    }
    if (asEnv(rawEnv).blockquoteDepth > 0) {
      return `<p style="margin: 2pt 0pt; font-family: ${FONT_SANS}; font-size: 10.5pt; color: #334155;">`;
    }
    return `<p style="font-family: ${FONT_SANS}; font-size: 11pt; color: #24292f; margin-top: 3pt; margin-bottom: 5pt; line-height: 1.5;">`;
  };

  md.renderer.rules.bullet_list_open = () => {
    return `<ul style="font-family: ${FONT_SANS}; font-size: 11pt; color: #24292f; margin-top: 3pt; margin-bottom: 5pt;">\n`;
  };

  md.renderer.rules.ordered_list_open = (tokens, idx) => {
    const start = tokens[idx]?.attrGet('start');
    const startAttr = start !== null && start !== undefined ? ` start="${escapeHtml(String(start))}"` : '';
    return `<ol${startAttr} style="font-family: ${FONT_SANS}; font-size: 11pt; color: #24292f; margin-top: 3pt; margin-bottom: 5pt;">\n`;
  };

  md.renderer.rules.list_item_open = () => {
    return `<li style="font-family: ${FONT_SANS}; font-size: 11pt; color: #24292f; margin-bottom: 2pt;">`;
  };

  md.renderer.rules.link_open = (tokens, idx) => {
    const tok = tokens[idx]!;
    const href = String(tok.attrGet('href') ?? '');
    const title = tok.attrGet('title');
    const titleAttr = title !== null ? ` title="${escapeHtml(String(title))}"` : '';
    return `<a href="${escapeHtml(href)}"${titleAttr} style="color: #0969da; text-decoration: underline;">`;
  };

  md.renderer.rules.hr = () => {
    return `<hr style="border: 0; border-top: 1px solid #d0d7de; margin: 10pt 0pt;"/>\n`;
  };

  md.renderer.rules.image = (tokens, idx, _opts, rawEnv, self) => {
    const env = asEnv(rawEnv);
    const tok = tokens[idx]!;
    const rawSrc = String(tok.attrGet('src') ?? '');
    const rawTitle = tok.attrGet('title');
    const title = rawTitle !== null ? String(rawTitle) : null;
    const altText = tok.children ? self.renderInlineAsText(tok.children, _opts, env) : '';
    return renderImageTag(rawSrc, altText, title, env.baseDir, env.maxImageWidth);
  };

  md.renderer.rules.html_block = (tokens, idx, _opts, rawEnv) => {
    const env = asEnv(rawEnv);
    return rewriteRawHtmlImages(tokens[idx]!.content, env.baseDir, env.maxImageWidth);
  };

  md.renderer.rules.html_inline = (tokens, idx, _opts, rawEnv) => {
    const env = asEnv(rawEnv);
    return rewriteRawHtmlImages(tokens[idx]!.content, env.baseDir, env.maxImageWidth);
  };

  return md;
}

const markdownEngine = createOneNoteMarkdownEngine();

export function markdownToOneNoteHtml(mdText: string, options: ConvertOptions): string {
  const preprocessed = formatInlineMath(mdText);
  const env: RenderEnv = {
    blockquoteDepth: 0,
    inTableBody: false,
    tableBodyRowIndex: 0,
    baseDir: options.baseDir,
    maxImageWidth: options.maxImageWidth ?? DEFAULT_MAX_IMAGE_WIDTH,
    locale: options.locale ?? 'en',
  };

  const bodyInner = markdownEngine.render(preprocessed, env).trim();
  return (
    `<div style="font-family: ${FONT_SANS}; font-size: 11pt; color: #24292f;">\n` +
    `${bodyInner}\n` +
    `</div>`
  );
}

export function buildCfHtmlPayload(fragmentHtml: string): Buffer {
  const prefix =
    '<html>\r\n' +
    '<head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"></head>\r\n' +
    '<body>\r\n' +
    '<!--StartFragment-->';
  const suffix = '<!--EndFragment-->\r\n</body>\r\n</html>';

  const formatHeader = (sh: number, eh: number, sf: number, ef: number): string =>
    `Version:0.9\r\n` +
    `StartHTML:${String(sh).padStart(10, '0')}\r\n` +
    `EndHTML:${String(eh).padStart(10, '0')}\r\n` +
    `StartFragment:${String(sf).padStart(10, '0')}\r\n` +
    `EndFragment:${String(ef).padStart(10, '0')}\r\n`;

  const headerByteLen = Buffer.byteLength(formatHeader(0, 0, 0, 0), 'utf8');
  const prefixBuf = Buffer.from(prefix, 'utf8');
  const fragBuf = Buffer.from(fragmentHtml, 'utf8');
  const suffixBuf = Buffer.from(suffix, 'utf8');

  const startHtml = headerByteLen;
  const startFrag = startHtml + prefixBuf.length;
  const endFrag = startFrag + fragBuf.length;
  const endHtml = endFrag + suffixBuf.length;

  const headerBuf = Buffer.from(formatHeader(startHtml, endHtml, startFrag, endHtml - suffixBuf.length), 'utf8');
  return Buffer.concat([headerBuf, prefixBuf, fragBuf, suffixBuf]);
}
