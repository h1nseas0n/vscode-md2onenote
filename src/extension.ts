import * as path from 'node:path';
import * as vscode from 'vscode';
import { DEFAULT_MAX_IMAGE_WIDTH, markdownToOneNoteHtml } from './converter';
import { writeOneNoteClipboard } from './clipboard';
import { replaceMermaidWithImages } from './mermaid';

function getMaxImageWidth(): number {
  const configured = vscode.workspace
    .getConfiguration('md2onenote')
    .get<number>('maxImageWidth', DEFAULT_MAX_IMAGE_WIDTH);
  return typeof configured === 'number' && configured >= 100 ? configured : DEFAULT_MAX_IMAGE_WIDTH;
}

function getFallbackBaseDir(): string {
  const activeEditor = vscode.window.activeTextEditor;
  if (activeEditor && activeEditor.document.uri.scheme === 'file') {
    return path.dirname(activeEditor.document.uri.fsPath);
  }
  const firstFolder = vscode.workspace.workspaceFolders?.[0];
  if (firstFolder) {
    return firstFolder.uri.fsPath;
  }
  return process.cwd();
}

export function activate(context: vscode.ExtensionContext): void {
  const copyEditorDisposable = vscode.commands.registerCommand(
    'md2onenote.copyEditor',
    async (resourceUri?: vscode.Uri) => {
      try {
        const activeEditor = vscode.window.activeTextEditor;
        let mdText = '';
        let baseDir = getFallbackBaseDir();
        let label = '';

        const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        const customUri = input instanceof vscode.TabInputCustom && /\.(md|markdown)$/i.test(input.uri.path)
          ? input.uri
          : undefined;
        const target = resourceUri ?? customUri;
        if (target && (customUri || target.toString() !== activeEditor?.document.uri.toString())) {
          const doc = await vscode.workspace.openTextDocument(target);
          mdText = doc.getText();
          baseDir = path.dirname(target.fsPath);
          label = path.basename(target.fsPath);
        } else if (activeEditor) {
          const doc = activeEditor.document;
          if (doc.uri.scheme === 'file') {
            baseDir = path.dirname(doc.uri.fsPath);
          }
          if (!activeEditor.selection.isEmpty) {
            mdText = doc.getText(activeEditor.selection);
            label = vscode.l10n.t('{0} (Selection)', path.basename(doc.fileName));
          } else {
            mdText = doc.getText();
            label = path.basename(doc.fileName);
          }
        } else {
          vscode.window.showWarningMessage(
            vscode.l10n.t("Please open a Markdown file first, or run 'Convert Clipboard Markdown to Rich Text'.")
          );
          return;
        }

        if (!mdText.trim()) {
          vscode.window.showWarningMessage(
            vscode.l10n.t('The current content is empty; there is no Markdown text to convert.')
          );
          return;
        }

        let fragmentHtml = markdownToOneNoteHtml(mdText, {
          baseDir,
          maxImageWidth: getMaxImageWidth(),
          locale: vscode.env.language,
        });
        const mermaidResult = await replaceMermaidWithImages(fragmentHtml, mdText, {
          locale: vscode.env.language,
          baseDir,
        });
        fragmentHtml = mermaidResult.html;
        await writeOneNoteClipboard(fragmentHtml, mdText);

        vscode.window.setStatusBarMessage(
          vscode.l10n.t('$(check) Copied [{0}] as OneNote rich text', label),
          4000
        );
        vscode.window.showInformationMessage(
          vscode.l10n.t('Converted [{0}] to OneNote rich text. Press Ctrl+V in OneNote to paste.', label)
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(vscode.l10n.t('Failed to copy to OneNote: {0}', msg));
      }
    }
  );

  const copyClipboardDisposable = vscode.commands.registerCommand(
    'md2onenote.copyClipboard',
    async () => {
      try {
        const mdText = await vscode.env.clipboard.readText();
        if (!mdText.trim()) {
          vscode.window.showWarningMessage(
            vscode.l10n.t('The clipboard is empty. Please copy some Markdown text first.')
          );
          return;
        }

        let fragmentHtml = markdownToOneNoteHtml(mdText, {
          baseDir: getFallbackBaseDir(),
          maxImageWidth: getMaxImageWidth(),
          locale: vscode.env.language,
        });
        const mermaidResult = await replaceMermaidWithImages(fragmentHtml, mdText, {
          locale: vscode.env.language,
          baseDir: getFallbackBaseDir(),
        });
        fragmentHtml = mermaidResult.html;
        await writeOneNoteClipboard(fragmentHtml, mdText);

        vscode.window.setStatusBarMessage(
          vscode.l10n.t('$(check) Converted clipboard Markdown to OneNote rich text'),
          4000
        );
        vscode.window.showInformationMessage(
          vscode.l10n.t('Converted clipboard Markdown to OneNote rich text. Press Ctrl+V in OneNote to paste.')
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(vscode.l10n.t('Failed to convert clipboard Markdown: {0}', msg));
      }
    }
  );

  context.subscriptions.push(copyEditorDisposable, copyClipboardDisposable);
}

export function deactivate(): void {}
