import { BrowserWindow, WebContentsView, ipcMain } from 'electron';
import * as path from 'path';

/**
 * Manages the relationship between frame windows ({@link BrowserWindow})
 * and tab views ({@link WebContentsView}). Each tab has its own
 * renderer process; this class is the source of truth for which tab
 * belongs to which frame, which is active, and where to position the
 * view inside the frame's content area.
 *
 * Sub-phase 1 scope: register frames, spawn one test tab inside each
 * frame, position it below a fixed-height tab strip. No tab creation
 * on-demand yet, no cross-window moves, no file loading.
 */

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;

/** Height of the tab strip in the frame renderer. The content area
 *  for tab WebContentsViews starts at this Y inside each frame. */
const TAB_STRIP_HEIGHT = 36;

export interface TabInfo {
  id: string;
  view: WebContentsView;
  frameId: number;
  fileType: string;
  fileName: string;
  path?: string;
  /** Initial bytes queued for the tab. Drained when the tab reports
   *  ready, then cleared. */
  pendingLoad?: { bytes: Uint8Array; name: string; path?: string; snapshot?: unknown };
  /** Resolves once the tab has reported ready and received its initial
   *  load — callers can await this to know the tab is fully usable. */
  ready: Promise<void>;
  resolveReady: () => void;
}

export class WindowManager {
  private frames = new Map<number, BrowserWindow>();
  private tabs = new Map<string, TabInfo>();
  /** Map of frame id → active tab id. */
  private activeByFrame = new Map<number, string | null>();
  private nextTabId = 1;

  registerFrame(win: BrowserWindow): void {
    this.frames.set(win.id, win);
    this.activeByFrame.set(win.id, null);

    // Reposition any attached tab when the frame resizes.
    win.on('resize', () => this.repositionTabsIn(win.id));
    win.on('closed', () => {
      this.frames.delete(win.id);
      this.activeByFrame.delete(win.id);
      // Destroy any tabs that were owned by this frame.
      for (const [id, tab] of this.tabs) {
        if (tab.frameId === win.id) {
          this.destroyTab(id);
        }
      }
    });
  }

  /** Spawn a fresh tab WebContentsView, attach it to the given frame,
   *  and make it the active tab there. If `bytes` are supplied, they
   *  are queued and sent to the tab once it reports ready. */
  createTab(
    frameId: number,
    opts: { fileType: string; fileName: string; path?: string; bytes?: Uint8Array; snapshot?: unknown },
  ): TabInfo {
    const frame = this.frames.get(frameId);
    if (!frame) throw new Error(`Unknown frameId: ${frameId}`);

    const id = `t-${this.nextTabId++}`;
    const view = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, 'tab-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    const tabUrl = MAIN_WINDOW_VITE_DEV_SERVER_URL
      ? `${MAIN_WINDOW_VITE_DEV_SERVER_URL}/tab.html?id=${id}&type=${encodeURIComponent(opts.fileType)}`
      : `file://${path.join(__dirname, '../renderer/main_window/tab.html')}?id=${id}&type=${encodeURIComponent(opts.fileType)}`;
    view.webContents.loadURL(tabUrl);

    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    const tab: TabInfo = {
      id, view, frameId,
      fileType: opts.fileType,
      fileName: opts.fileName,
      path: opts.path,
      pendingLoad: opts.bytes
        ? { bytes: opts.bytes, name: opts.fileName, path: opts.path, snapshot: opts.snapshot }
        : undefined,
      ready, resolveReady,
    };
    this.tabs.set(id, tab);

    frame.contentView.addChildView(view);
    this.setActiveTab(frameId, id);
    return tab;
  }

  /** Drain the pending load and push it to the tab. Called when the
   *  tab reports ready. */
  drainPendingLoad(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab || !tab.pendingLoad) return;
    tab.view.webContents.send('tab:load', tab.pendingLoad);
    tab.pendingLoad = undefined;
    tab.resolveReady();
  }

  /** Move a tab's WebContentsView from its current frame to a
   *  different one — the renderer process keeps running, DOM and JS
   *  state are preserved. The previous frame's tab strip + the new
   *  frame's tab strip are notified separately by the caller (or by
   *  ipcMain handlers below). */
  moveTabToFrame(tabId: string, targetFrameId: number): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const oldFrame = this.frames.get(tab.frameId);
    const newFrame = this.frames.get(targetFrameId);
    if (!newFrame) return;
    if (oldFrame) oldFrame.contentView.removeChildView(tab.view);
    if (this.activeByFrame.get(tab.frameId) === tabId) {
      this.activeByFrame.set(tab.frameId, null);
    }
    tab.frameId = targetFrameId;
    newFrame.contentView.addChildView(tab.view);
    this.setActiveTab(targetFrameId, tabId);
  }

  setActiveTab(frameId: number, tabId: string | null): void {
    const frame = this.frames.get(frameId);
    if (!frame) return;
    this.activeByFrame.set(frameId, tabId);
    // Hide every other tab by setting its bounds offscreen (faster
    // than detach/reattach). The active tab fills the content area.
    for (const [id, tab] of this.tabs) {
      if (tab.frameId !== frameId) continue;
      if (id === tabId) {
        this.positionTab(tab, frame);
      } else {
        // Zero-size keeps the view attached but invisible. Renderer
        // process stays alive so switching back is instant.
        tab.view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
      }
    }
  }

  destroyTab(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const frame = this.frames.get(tab.frameId);
    frame?.contentView.removeChildView(tab.view);
    // WebContentsView's webContents must be explicitly closed to
    // release the renderer process.
    (tab.view.webContents as any).close?.();
    this.tabs.delete(tabId);
    if (this.activeByFrame.get(tab.frameId) === tabId) {
      this.activeByFrame.set(tab.frameId, null);
    }
  }

  /** When a frame is resized, the active tab needs to re-fit. */
  private repositionTabsIn(frameId: number): void {
    const frame = this.frames.get(frameId);
    if (!frame) return;
    const activeId = this.activeByFrame.get(frameId);
    if (!activeId) return;
    const tab = this.tabs.get(activeId);
    if (tab) this.positionTab(tab, frame);
  }

  private positionTab(tab: TabInfo, frame: BrowserWindow): void {
    const [w, h] = frame.getContentSize();
    tab.view.setBounds({
      x: 0,
      y: TAB_STRIP_HEIGHT,
      width: w,
      height: Math.max(0, h - TAB_STRIP_HEIGHT),
    });
  }

  getTab(id: string): TabInfo | undefined {
    return this.tabs.get(id);
  }

  isActive(tabId: string): boolean {
    const tab = this.tabs.get(tabId);
    if (!tab) return false;
    return this.activeByFrame.get(tab.frameId) === tabId;
  }

  getActiveTab(frameId: number): TabInfo | undefined {
    const id = this.activeByFrame.get(frameId);
    if (!id) return undefined;
    return this.tabs.get(id);
  }

  getTabByWebContentsId(wcId: number): TabInfo | undefined {
    for (const tab of this.tabs.values()) {
      if (tab.view.webContents.id === wcId) return tab;
    }
    return undefined;
  }
}

/** Singleton — main process has exactly one. */
export const windowManager = new WindowManager();

// ---- IPC wiring (frame ↔ tab ↔ main relay) ----

ipcMain.on('tab:ready', (event) => {
  const tab = windowManager.getTabByWebContentsId(event.sender.id);
  if (!tab) return;
  windowManager.drainPendingLoad(tab.id);
});

ipcMain.on('tab:title', (event, title: string) => {
  const tab = windowManager.getTabByWebContentsId(event.sender.id);
  if (!tab) return;
  tab.fileName = title;
  // Notify the frame so the tab strip can update.
  const frame = BrowserWindow.fromId(tab.frameId);
  frame?.webContents.send('frame:tab-renamed', { id: tab.id, name: title });
});

ipcMain.on('tab:dirty', (event, dirty: boolean) => {
  const tab = windowManager.getTabByWebContentsId(event.sender.id);
  if (!tab) return;
  const frame = BrowserWindow.fromId(tab.frameId);
  frame?.webContents.send('frame:tab-dirty', { id: tab.id, dirty });
});

// Frame asks main to spawn a new out-of-process tab.
ipcMain.handle('frame:create-tab', async (event, opts: {
  fileType: string; fileName: string; path?: string; bytes: Uint8Array; snapshot?: unknown;
}) => {
  const frame = BrowserWindow.fromWebContents(event.sender);
  if (!frame) return { error: 'no frame for sender' };
  const tab = windowManager.createTab(frame.id, opts);
  return { id: tab.id, fileName: tab.fileName };
});

// Frame asks main to switch the active out-of-process tab.
ipcMain.on('frame:activate-tab', (event, tabId: string | null) => {
  const frame = BrowserWindow.fromWebContents(event.sender);
  if (!frame) return;
  windowManager.setActiveTab(frame.id, tabId);
});

// Frame asks main to destroy a tab.
ipcMain.on('frame:close-tab', (_event, tabId: string) => {
  windowManager.destroyTab(tabId);
});

// Frame forwards a menu accelerator to a specific tab's renderer.
ipcMain.on('frame:run-tab-command', (_event, tabId: string, command: string) => {
  const tab = windowManager.getTab(tabId);
  if (!tab) return;
  tab.view.webContents.send('tab:command', command);
});
