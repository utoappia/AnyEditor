import { contextBridge, ipcRenderer } from 'electron';
// Pull in the frame preload's side effects so this renderer also
// gets `electronAPI` (decryptPdf, saveFile, signPdf, etc.) — the
// App running in tab mode calls those for its document operations.
import './preload';

/**
 * Preload for tab renderers (one per WebContentsView). Re-exposes
 * everything the frame preload sets up, plus a `tabAPI` bridge for
 * tab-lifecycle IPC (ready, load, command, title, dirty).
 */
contextBridge.exposeInMainWorld('tabAPI', {
  /** Called by the tab renderer once its EditorView is constructed
   *  and ready to receive its initial load. */
  ready(): void {
    ipcRenderer.send('tab:ready');
  },

  /** Main pushes file bytes + optional snapshot into the tab here.
   *  Fires once per tab when it's first opened, and again only when
   *  the file is replaced (e.g. external reload). */
  onLoad(
    callback: (event: any, payload: { bytes: Uint8Array; name: string; path?: string; snapshot?: unknown }) => void,
  ): void {
    ipcRenderer.on('tab:load', callback);
  },

  /** Inform main that the tab's title or dirty state changed so the
   *  frame's tab strip can update. */
  setTitle(title: string): void {
    ipcRenderer.send('tab:title', title);
  },
  setDirty(dirty: boolean): void {
    ipcRenderer.send('tab:dirty', dirty);
  },

  /** Menu accelerators routed in from the frame (via main) — e.g.
   *  Cmd+S, Cmd+F, Cmd+Plus etc. The tab renderer invokes the
   *  command on its mounted EditorView. */
  onCommand(callback: (event: any, command: string) => void): void {
    ipcRenderer.on('tab:command', callback);
  },

  // ---- Print renderer (only fires in print.html's window) ----
  /** Tell main this print renderer is alive and ready for bytes. */
  printReady(): void {
    ipcRenderer.send('print:renderer-ready');
  },
  /** Main pushes PDF bytes to render to canvases for printing. */
  onPrintLoad(callback: (event: any, bytes: Uint8Array) => void): void {
    ipcRenderer.on('print:load', callback);
  },
  /** Signal main that every page has been rendered to a canvas and the
   *  window is ready for webContents.print(). */
  signalPrintReady(): void {
    ipcRenderer.send('print:ready');
  },
});
