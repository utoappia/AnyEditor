/**
 * Print renderer.
 *
 * Lives in its own hidden BrowserWindow during a print operation.
 * Main pushes the PDF bytes in via `print:load`; we use pdfjs to
 * render each page to a `<canvas>` at the page's exact size in CSS
 * pixels, then signal `print:ready`. Main then invokes
 * `webContents.print({ silent: false })`, which surfaces the OS
 * native print dialog targeting our pages — Chromium's print engine
 * honours @page { size: auto } so each canvas fits to its own sheet
 * with no clipping / no trailing blank.
 *
 * Cross-platform by construction: NSPrintPanel on macOS, PrintDlg
 * on Windows, GtkPrintOperation on Linux — all the OS-native
 * dialogs, accessed through Electron's webContents.print.
 */
import * as pdfjsLib from 'pdfjs-dist';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.mjs',
  import.meta.url,
).toString();

const api = (window as any).tabAPI;
if (!api) {
  // Should never happen — tab preload exposes this. If it does, fall
  // back to a minimal error display so debugging is at least possible.
  document.body.innerHTML =
    '<div style="padding:24px;color:#f88;font-family:monospace">' +
    'tabAPI bridge missing — print preload failed?</div>';
} else {
  api.onPrintLoad?.(async (_event: any, bytes: Uint8Array) => {
    try {
      // Pixel scale: 96 dpi (browser default for "1 CSS pixel = 1/96 in")
      // is what Chromium's print engine treats as 100% target. PDF user
      // units are 1/72 in, so we scale by 96/72 ≈ 1.333.
      const SCALE = 96 / 72;
      const doc = await pdfjsLib.getDocument({ data: new Uint8Array(bytes) }).promise;
      for (let pageIndex = 1; pageIndex <= doc.numPages; pageIndex++) {
        const page = await doc.getPage(pageIndex);
        const viewport = page.getViewport({ scale: SCALE });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        // CSS size = pixel size, so 1 device pixel = 1 CSS pixel and
        // the @page sizing logic picks up the right paper dimensions.
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        document.body.appendChild(canvas);
        const ctx = canvas.getContext('2d')!;
        await page.render({ canvasContext: ctx, viewport }).promise;
      }
    } catch (e: any) {
      console.error('Print render failed:', e);
    } finally {
      // Signal main that we're ready — main shows the print dialog now.
      api.signalPrintReady?.();
    }
  });
  api.printReady?.();
}
