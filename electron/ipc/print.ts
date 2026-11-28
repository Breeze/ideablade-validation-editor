// IPC: printing the rules (File → Print Rules…, Export Rules as HTML… / PDF…). The renderer writes the rules as a
// page of their own (src/lib/rules-html.ts, a complete HTML document without scripts); this prints it, saves it as
// a PDF, or saves the HTML itself. Printing and the PDF go through a hidden window that loads only that page, with
// JavaScript off, so nothing of the editor's own page ends up on paper.
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PrintMode, PrintResult } from '../types';
import { mainWindow } from '../window/main-window';

/** The footer of each PDF page: the page number, and the title. Chrome fills in the classes. */
const FOOTER = `<div style="font: 8pt 'Segoe UI', Arial, sans-serif; color: #777; width: 100%; padding: 0 14mm; display: flex; justify-content: space-between">
  <span class="title"></span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`;

/** Loads the page into a hidden window that runs no scripts; `use` prints it or makes the PDF, then it's closed. */
async function withPrintWindow<T>(html: string, use: (win: BrowserWindow) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'validation-rules-'));
  const file = path.join(dir, 'rules.html');
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
  });
  try {
    await fs.writeFile(file, html, 'utf8');
    await win.loadFile(file);
    return await use(win);
  } finally {
    if (!win.isDestroyed()) win.destroy();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** The page as a PDF: Letter or A4 as the system's locale has it, with page numbers. */
export function rulesPdf(win: BrowserWindow): Promise<Buffer> {
  const letter = /^(en-US|en-CA|es-MX|fr-CA)$/i.test(app.getLocale());
  return win.webContents.printToPDF({
    pageSize: letter ? 'Letter' : 'A4',
    printBackground: true,
    displayHeaderFooter: true,
    headerTemplate: '<div></div>',
    footerTemplate: FOOTER,
    margins: { top: 0.6, bottom: 0.7, left: 0.55, right: 0.55 },
    generateDocumentOutline: true,
  });
}

/** Registers the `print:*` handler. */
export function registerPrintHandlers(): void {
  /**
   * Prints the rules page (the system's print dialog), or saves it as HTML or PDF where the user chooses. `name` is
   * the suggested file name, without extension.
   */
  ipcMain.handle('print:rules', async (_e, mode: PrintMode, html: string, name: string): Promise<PrintResult> => {
    if (mode === 'print') {
      return withPrintWindow(html, (win) =>
        new Promise<PrintResult>((resolve) =>
          win.webContents.print({ printBackground: true }, (success, reason) =>
            resolve(success ? { done: true } : { done: false, error: reason === 'cancelled' ? undefined : reason }),
          ),
        ),
      );
    }
    const ext = mode === 'pdf' ? 'pdf' : 'html';
    const result = await dialog.showSaveDialog(mainWindow(), {
      title: mode === 'pdf' ? 'Export Rules as PDF' : 'Export Rules as HTML',
      defaultPath: path.join(app.getPath('documents'), `${name.replace(/[\\/:*?"<>|]/g, '_')}.${ext}`),
      filters: [mode === 'pdf' ? { name: 'PDF', extensions: ['pdf'] } : { name: 'HTML', extensions: ['html', 'htm'] }],
    });
    if (result.canceled || !result.filePath) return { done: false };
    try {
      if (mode === 'html') await fs.writeFile(result.filePath, html, 'utf8');
      else await fs.writeFile(result.filePath, await withPrintWindow(html, rulesPdf));
      return { done: true, path: result.filePath };
    } catch (e) {
      return { done: false, error: (e as Error).message };
    }
  });
}
