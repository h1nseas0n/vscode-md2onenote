import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { FONT_SANS } from './converter';

const execFileAsync = promisify(execFile);

function getMmdcCliPath(): string {
  // The bundle lives in <extensionRoot>/dist/, while node_modules sits at
  // <extensionRoot>/node_modules. Resolve relative to the extension root so
  // the path is correct both from dist/ and from src/ during development.
  const extensionRoot = path.resolve(__dirname, '..');
  const candidates = [
    path.join(extensionRoot, 'node_modules', '@mermaid-js', 'mermaid-cli', 'src', 'cli.js'),
    path.join(__dirname, 'node_modules', '@mermaid-js', 'mermaid-cli', 'src', 'cli.js'),
  ];
  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0]!;
}

export interface MermaidRenderContext {
  locale: string;
  baseDir: string;
}

function isProbablyMermaid(mdText: string): boolean {
  return /```\s*mermaid\b[\s\S]*?```/i.test(mdText);
}

function findLocalBrowserExecutable(): string | undefined {
  if (process.platform === 'win32') {
    const envPath = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
    const edgePath = path.join(envPath, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
    if (fsSync.existsSync(edgePath)) {
      return edgePath;
    }
    const chromePath = path.join(
      process.env['ProgramFiles'] ?? 'C:\\Program Files',
      'Google',
      'Chrome',
      'Application',
      'chrome.exe'
    );
    if (fsSync.existsSync(chromePath)) {
      return chromePath;
    }
  } else if (process.platform === 'darwin') {
    const chromeMac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (fsSync.existsSync(chromeMac)) {
      return chromeMac;
    }
    const edgeMac = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
    if (fsSync.existsSync(edgeMac)) {
      return edgeMac;
    }
  } else {
    for (const candidate of [
      '/usr/bin/chromium-browser',
      '/usr/bin/chromium',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/google-chrome',
    ]) {
      if (fsSync.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

function decodeEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, '/');
}

function extractMermaidBlocks(mdText: string): string[] {
  const pattern = /```\s*mermaid[^\n]*\n([\s\S]*?)```/gi;
  const blocks: string[] = [];
  for (const match of mdText.matchAll(pattern)) {
    const content = (match[1] ?? '').trim();
    if (content) {
      blocks.push(content);
    }
  }
  return blocks;
}

async function renderMermaidPng(
  mmdText: string,
  outPngPath: string,
  browserExecutable: string | undefined,
  vscodeMermaidRoot?: string
): Promise<void> {
  const renderDir = await fs.mkdtemp(path.join(os.tmpdir(), 'md2onenote-mermaid-'));
  const mmdPath = path.join(renderDir, 'diagram.mmd');
  const configPath = path.join(renderDir, 'config.json');
  const puppeteerConfigPath = path.join(renderDir, 'puppeteer.json');

  await fs.writeFile(mmdPath, mmdText, 'utf8');
  await fs.writeFile(
    configPath,
    JSON.stringify({
      theme: 'default',
      fontFamily: FONT_SANS,
      flowchart: { htmlLabels: true, useMaxWidth: true },
      sequence: { useMaxWidth: true },
      journey: { useMaxWidth: true },
      timeline: { useMaxWidth: true },
    }),
    'utf8'
  );

  const puppeteerConfig: Record<string, unknown> = {
    headless: true,
    args: ['--headless=new'],
  };
  if (browserExecutable) {
    puppeteerConfig['executablePath'] = browserExecutable;
  } else if (process.platform !== 'win32') {
    puppeteerConfig['args'] = [...(puppeteerConfig['args'] as string[]), '--no-sandbox'];
  }
  await fs.writeFile(puppeteerConfigPath, JSON.stringify(puppeteerConfig), 'utf8');

  const args = [
    getMmdcCliPath(),
    '--input',
    mmdPath,
    '--output',
    outPngPath,
    '--backgroundColor',
    'white',
    '--scale',
    '2',
    '--configFile',
    configPath,
    '--puppeteerConfigFile',
    puppeteerConfigPath,
    '--quiet',
  ];

  try {
      await execFileAsync(process.execPath, args, {
        timeout: 60000,
        cwd: path.dirname(getMmdcCliPath()),
        env: {
          ...process.env,
          // The bundled Chromium download is intentionally skipped; we drive the
          // locally installed Edge/Chrome instead.
          PUPPETEER_SKIP_DOWNLOAD: '1',
          PUPPETEER_SKIP_CHROMIUM_DOWNLOAD: '1',
        },
      });
  } finally {
    await fs.rm(renderDir, { recursive: true, force: true });
  }
}

async function injectMermaidImage(
  html: string,
  imagePath: string,
  id: string,
  altText: string
): Promise<string> {
  const fileUri = pathToFileURL(imagePath).href;
  let sizeAttrs = '';
  try {
    const buf = await fs.readFile(imagePath);
    if (
      buf.length >= 24 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    ) {
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      if (width > 0 && height > 0) {
        sizeAttrs = ` width="${width}" height="${height}"`;
      }
    }
  } catch {
    // ignore sizing failures
  }

  const imgTag =
    `<img src="${fileUri}" alt="${altText.replace(/"/g, '&quot;')}"${sizeAttrs}/>`;
  return html.replace(`data-md2onenote-mermaid="${id}"`, imgTag);
}

export async function replaceMermaidWithImages(
  html: string,
  mdText: string,
  context: MermaidRenderContext
): Promise<{ html: string; failedCount: number }> {
  if (!isProbablyMermaid(mdText)) {
    return { html, failedCount: 0 };
  }

  const blockPattern =
    /(<table width="100%" cellspacing="0" cellpadding="8" style="border-collapse: collapse; width: 100%; margin: 6pt 0pt;"><tr><td[^>]*>Mermaid(?: Diagram Source| 流程图源码)<\/td><\/tr><tr><td[^>]*><pre[^>]*>([\s\S]*?)<\/pre><\/td><\/tr><\/table>)/g;
  const blocks = Array.from(html.matchAll(blockPattern));
  if (blocks.length === 0) {
    return { html, failedCount: 0 };
  }

  const browserExecutable = findLocalBrowserExecutable();
  const tempImagesDir = path.join(context.baseDir, '.md2onenote-mermaid');
  await fs.mkdir(tempImagesDir, { recursive: true });

  const extractedBlocks = extractMermaidBlocks(mdText);
  let outHtml = html;
  let failedCount = 0;

  for (let i = 0; i < blocks.length; i++) {
    const fullBlock = blocks[i]![0];
    const preInnerHtml = blocks[i]![2] ?? '';
    const preMmdText = decodeEntities(preInnerHtml.replace(/<[^>]+>/g, '')).trim();
    const mmdText = extractedBlocks[i] ?? preMmdText;
    if (!mmdText) {
      failedCount++;
      continue;
    }

    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    const placeholder = `<img data-md2onenote-mermaid="${id}"/>`;
    const imagePath = path.join(tempImagesDir, `mermaid-${id}.png`);

    try {
      await renderMermaidPng(mmdText, imagePath, browserExecutable);
      const isZh = context.locale.toLowerCase().startsWith('zh');
      const altText = isZh ? 'Mermaid 图表' : 'Mermaid diagram';
      outHtml = outHtml.replace(fullBlock, placeholder);
      outHtml = await injectMermaidImage(outHtml, imagePath, id, altText);
    } catch {
      failedCount++;
    }
  }

  return { html: outHtml, failedCount };
}

export async function cleanMermaidTempImages(baseDir: string): Promise<void> {
  const dir = path.join(baseDir, '.md2onenote-mermaid');
  await fs.rm(dir, { recursive: true, force: true });
}
