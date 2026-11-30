import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildCfHtmlPayload } from './converter';

const execFileAsync = promisify(execFile);

export async function writeOneNoteClipboard(fragmentHtml: string, plainText: string): Promise<void> {
  if (process.platform === 'win32') {
    await writeWindowsClipboard(fragmentHtml, plainText);
    return;
  }
  if (process.platform === 'darwin') {
    await writeMacClipboard(fragmentHtml, plainText);
    return;
  }
  await writeLinuxClipboard(fragmentHtml);
}

async function writeWindowsClipboard(fragmentHtml: string, plainText: string): Promise<void> {
  const id = crypto.randomUUID();
  const tmpDir = os.tmpdir();
  const htmlFile = path.join(tmpDir, `md2onenote-${id}.cfhtml`);
  const textFile = path.join(tmpDir, `md2onenote-${id}.txt`);

  // Null-terminated CF_HTML payload ensures exact UTF-8 byte preservation in .NET MemoryStream
  const cfHtmlBytes = Buffer.concat([buildCfHtmlPayload(fragmentHtml), Buffer.from([0])]);

  await Promise.all([
    fs.writeFile(htmlFile, cfHtmlBytes),
    fs.writeFile(textFile, plainText, 'utf8'),
  ]);

  const psHtmlPath = htmlFile.replace(/'/g, "''");
  const psTextPath = textFile.replace(/'/g, "''");

  const psScript = [
    'Add-Type -AssemblyName System.Windows.Forms',
    `$bytes = [System.IO.File]::ReadAllBytes('${psHtmlPath}')`,
    '$ms = New-Object System.IO.MemoryStream(,$bytes)',
    `$txt = [System.IO.File]::ReadAllText('${psTextPath}', [System.Text.Encoding]::UTF8)`,
    '$do = New-Object System.Windows.Forms.DataObject',
    '$do.SetData([System.Windows.Forms.DataFormats]::Html, $ms)',
    '$do.SetData([System.Windows.Forms.DataFormats]::UnicodeText, $txt)',
    '[System.Windows.Forms.Clipboard]::SetDataObject($do, $true)',
  ].join('; ');

  try {
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-Command', psScript],
      { windowsHide: true, timeout: 15000 }
    );
  } finally {
    await Promise.allSettled([fs.unlink(htmlFile), fs.unlink(textFile)]);
  }
}

async function writeMacClipboard(fragmentHtml: string, plainText: string): Promise<void> {
  const fullHtml = `<html><head><meta charset="utf-8"></head><body>${fragmentHtml}</body></html>`;
  const hexHtml = Buffer.from(fullHtml, 'utf8').toString('hex');
  const id = crypto.randomUUID();
  const textFile = path.join(os.tmpdir(), `md2onenote-${id}.txt`);
  await fs.writeFile(textFile, plainText, 'utf8');

  const escapedTextFile = textFile.replace(/"/g, '\\"');
  const script = `set txt to read POSIX file "${escapedTextFile}" as «class utf8»\nset the clipboard to {«class HTML»:«data HTML${hexHtml}», string:txt}`;
  try {
    await execFileAsync('osascript', ['-e', script], { timeout: 10000 });
  } finally {
    await fs.unlink(textFile).catch(() => undefined);
  }
}

async function writeLinuxClipboard(fragmentHtml: string): Promise<void> {
  const id = crypto.randomUUID();
  const htmlFile = path.join(os.tmpdir(), `md2onenote-${id}.html`);
  await fs.writeFile(htmlFile, fragmentHtml, 'utf8');
  try {
    await execFileAsync('xclip', ['-selection', 'clipboard', '-t', 'text/html', '-i', htmlFile], {
      timeout: 10000,
    });
  } finally {
    await fs.unlink(htmlFile).catch(() => undefined);
  }
}
