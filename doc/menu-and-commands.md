# Menu Dispatch and Command Routing

How OS menu items, keyboard accelerators, and toolbar buttons reach
the active tab's `EditorView` — entirely format-agnostic. The PDF
save / print mechanics that the user-facing menu items trigger are
covered in [pdf/save-and-print.md](pdf/save-and-print.md).

## Where menus are built

`src/main/index.ts` → `buildMenu()`. Every menu item's `click`
delegates to `sendToFocusedFrame(channel, ...args)`:

```ts
const sendToFocusedFrame = (channel: string, ...args: any[]) => {
  const focused = BrowserWindow.getFocusedWindow();
  const target = focused ?? mainWindow ?? BrowserWindow.getAllWindows()[0];
  target?.webContents.send(channel, ...args);
};
```

Routes to the user-focused frame, not a hardcoded "main window".
Critical when:

- User has multiple windows open and Cmd+S should save the focused one
- The original first window has been closed (legacy `mainWindow`
  reference would be null)

## The channels

| Channel | Frame action |
|---|---|
| `menu:open` | `App.openFile()` — file dialog |
| `menu:save` | `runViewCommand('save')` |
| `menu:save-as` | `runViewCommand('saveAs')` |
| `menu:print` | `runViewCommand('print')` |
| `menu:find` | `runViewCommand('toggleSearch')` |
| `menu:zoom-in` / `menu:zoom-out` | `runViewCommand('zoomIn'\|'zoomOut')` |
| `menu:fit-width` / `menu:fit-page` | `runViewCommand('fitWidth'\|'fitPage')` |
| `menu:rotate-cw` / `menu:rotate-ccw` | `runViewCommand('rotateCW'\|'rotateCCW')` |
| `menu:first-page` / `menu:last-page` / `menu:prev-page` / `menu:next-page` | `runViewCommand('firstPage'\|...)` |
| `menu:toggle-sidebar` | App-level `toggleSidebar()` (frame, not forwarded) |
| `menu:preferences` | Frame-level `showPreferencesDialog()` |
| PDF-specific menu items (export-encrypted, export-flat, upgrade-ltv, add-timestamp) | Handled in the frame's App without forwarding — these flows need bytes from the frame's tab record. |

## Two-hop forwarding to tabs

For out-of-process tabs (every tab today),
`runViewCommand(name: ViewCommand)` does NOT execute in the frame.
It forwards via:

```ts
private runViewCommand(name: ViewCommand): void {
  if (!this.activeTabId) return;
  const tab = this.fileTabs.find((t) => t.id === this.activeTabId);
  if (!tab) return;
  if (tab.outOfProcess) {
    (window as any).frameAPI?.runCommandOnTab(tab.id, name);
    return;
  }
  // In-process (legacy) path: call the view's optional method directly.
  const view = tab.view;
  if (!view) return;
  const fn = view[name];
  if (typeof fn === 'function') fn.call(view);
}
```

Full hop chain:

```
Cmd+S (OS keystroke)
  → Electron menu accelerator dispatch
  → buildMenu's click handler → sendToFocusedFrame('menu:save')
  → frame's preload (electronAPI.onMenuSave) → App.runViewCommand('save')
  → frameAPI.runCommandOnTab(tabId, 'save')
  → ipcMain handler ('frame:run-tab-command')
  → tab's webContents.send('tab:command', 'save')
  → tab preload (tabAPI.onCommand) → tab/index.ts handler
  → tab-mode App.runViewCommand('save')
  → tab's EditorView.save() → callbacks.commands.save() → App.saveFile()
```

The tab-mode App's `runViewCommand` is **public** (not the frame
App's `private`) — the tab renderer's IPC handler calls it directly.

## The ViewCommand union

`apps/desktop/src/renderer/components/editor-view.ts`:

```ts
export type ViewCommand =
  | 'zoomIn'
  | 'zoomOut'
  | 'fitWidth'
  | 'fitPage'
  | 'prevPage'
  | 'nextPage'
  | 'firstPage'
  | 'lastPage'
  | 'save'
  | 'saveAs'
  | 'print'
  | 'toggleSearch'
  | 'rotateCW'
  | 'rotateCCW';
```

Only nullary methods that take no arguments — keeps the dispatch
type-safe at the call site without needing per-command argument
plumbing through IPC.

For commands that need an argument (`setZoom`, `goToPage`, `setTool`),
the relevant tab strip / sidebar UI calls them directly on the view;
they don't go through menu accelerators.

## Optional method semantics

Each `ViewCommand` corresponds to an **optional** method on
`EditorView`. The dispatcher checks before calling:

```ts
const fn = view[name];
if (typeof fn !== 'function') return;
fn.call(view);
```

Views that don't implement a command silently no-op. A `Cmd+S` on
an image tab produces no error or visible feedback — the user just
sees nothing happen. (Future improvement: surface "command not
supported for this format" in the status bar.)

Coverage matrix is in [editor-views.md](editor-views.md).

## Keyboard shortcuts vs menu accelerators

Two distinct paths:

### Menu accelerators (Cmd+S, Cmd+O, Cmd+P, Cmd+F, Cmd+=, …)

- Registered as `accelerator: 'CmdOrCtrl+S'` etc. on a `MenuItem`
- Fire through the OS menu system → main → `sendToFocusedFrame`
- Don't depend on which renderer has keyboard focus
- The menu's `accelerator` field also wires up the OS-standard
  key chord (e.g. shows "⌘S" next to "Save" in the menu)

### In-renderer shortcuts (Cmd+Z, Cmd+Y, Delete, Escape)

`App.bindKeyboard()` registers a `window.addEventListener('keydown')`
listener:

```ts
private bindKeyboard(): void {
  window.addEventListener('keydown', (e) => {
    const meta = e.metaKey || e.ctrlKey;
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedAnnotationId) {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      this.deleteSelectedAnnotation();
      return;
    }
    if (e.key === 'Escape') { /* clear selection */ return; }
    if (!meta) return;
    if (e.key === 'z' || e.key === 'y') {
      const t = e.target as HTMLElement;
      const inTextField = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if (inTextField) return;          // let the textarea handle Cmd+Z natively
      if (!this.activeViewAsPdf) return;// no PDF history to undo against
      if (e.key === 'z' && !e.shiftKey) { e.preventDefault(); this.undo(); }
      else if ((e.key === 'z' && e.shiftKey) || e.key === 'y') { e.preventDefault(); this.redo(); }
    }
  });
}
```

The two guards exist for distinct reasons:
- **`inTextField` skip** — so the browser's native textarea undo
  works for `TextEditorView`. Otherwise Cmd+Z would be swallowed by
  the App-level handler with nothing to undo, and the user couldn't
  undo their typing.
- **`!this.activeViewAsPdf` skip** — undo is currently scoped to PDF
  annotation history; firing it from a non-PDF tab (or empty
  welcome) would be a no-op but might confuse the user.

Both bindKeyboard listeners fire in their respective renderers:
- Frame-mode App handles keystrokes when focus is on the frame chrome
- Tab-mode App handles keystrokes when focus is in the tab's
  WebContentsView

There's no cross-renderer keyboard relay — each renderer handles its
own. This is correct because:
- For PDF tabs, the document state lives in the tab renderer; the
  tab's bindKeyboard handles its own undo
- For text tabs, the textarea handles its own undo
- For the frame chrome, there's no document; keyboard does nothing
  useful (welcome screen)

## Toolbar buttons

The viewer toolbar inside `PDFEditorView` (Save / Print / Zoom /
Fit / Find) wires its callbacks directly to App methods via the
`viewer` callback bundle:

```ts
viewer: {
  onSave: () => this.saveFile(),
  onPrint: () => this.print(),
  onZoomIn: () => this.zoomIn(),
  onZoomOut: () => this.zoomOut(),
  onZoomSet: (z) => this.setZoom(z),
  onFitWidth: () => this.fitWidth(),
  onFitPage: () => this.fitPage(),
  onSearch: () => this.toggleSearch(),
  …
}
```

These run in the tab's App directly — no IPC, no `runViewCommand`.
The tab renderer's toolbar talks to its own document.

## Tab strip clicks

Tab strip lives in the frame. Clicks fire through the toolbar
callback bundle:

```ts
new Toolbar({
  onOpen: () => this.openFile(),
  onSelectTab: (id) => this.selectTab(id),
  onCloseTab: (id) => this.closeTab(id),
  onReorderTabs: (fromId, toId) => this.reorderTabs(fromId, toId),
  onDetachTab: (id, x, y) => this.detachTab(id, x, y),
});
```

These are frame-only — they manipulate the frame's `fileTabs[]` and
delegate to main for the WebContentsView operations (activate / close
/ reparent).

## Debugging

To verify a menu accelerator reaches the right place:

1. Frame-side: `window.app.runViewCommand('save')` should produce the
   same result as the menu (with both reaching the active tab).
2. Tab-side: inside the tab renderer, `window.tab.app.runViewCommand('save')`
   runs the command locally.
3. Main: `console.log('[main] route', channel, 'to', frame.id)` in
   `sendToFocusedFrame` reveals routing decisions.

If "nothing happens" on Cmd+S:
- Check the focused window via `BrowserWindow.getFocusedWindow()` —
  null means nothing has focus (sometimes happens after dialog
  dismissal); restore by clicking the window
- Check the IPC chain in the renderer's devtools console for
  `'menu:save'` events
- Check the tab's devtools for `'tab:command'` arrival
