# Cross-Window Tab Drag

When the user drags a tab handle out of one window and drops it into
another (or onto empty desktop), the tab moves *with its renderer
process intact*. No serialization, no re-parse, no flash.

This is the entire payoff of the WebContentsView architecture.

## End-to-end flow

```
┌─────────────────────────────┐                ┌─────────────────────────────┐
│ Source frame                │                │ Target frame (or new spawn) │
│                             │                │                             │
│  Tab strip: [Foo.pdf×]    ←─ user drag ─→    │  Tab strip: (empty)         │
│  WebContentsView attached   │                │  contentView empty           │
└─────────────────────────────┘                └─────────────────────────────┘

         1. mousedown on tab handle (Toolbar's dragstart)
         2. user drags cursor outside the source tab strip → dragend
         3. cursor screen coords captured: dragend.screenX, dragend.screenY
         4. Source's App.detachTab(id, screenX, screenY) fires:
              frameAPI.detachTabToWindow({ tabId, screenX, screenY })
         5. Main process app:openInNewWindow → app:detach-tab-to-window handler:
              a. Locate target frame: any BrowserWindow whose bounds contain (x, y),
                 excluding the source. If none, createWindow() a fresh frame
                 positioned at (x-80, y-20) and await did-finish-load.
              b. windowManager.moveTabToFrame(tabId, target.id):
                 — oldFrame.contentView.removeChildView(tab.view)
                 — newFrame.contentView.addChildView(tab.view)
                 — setActiveTab(newFrame.id, tabId)  → repositions bounds
              c. Notify the source frame: 'frame:tab-removed' { id }
              d. Notify the target frame: 'frame:tab-arrived' { id, fileName, … }
         6. Source frame's onTabRemoved drops its strip entry.
         7. Target frame's onTabArrived pushes a tab record + makes active +
            hides contentHost so the reparented view is unobstructed.
```

## The reparent itself

```ts
// window-manager.ts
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
```

`tab.view` is a `WebContentsView` instance. The `WebContents` it wraps
(the renderer process) is NOT touched — `removeChildView` /
`addChildView` only manipulate the parent contentView's hierarchy.
The renderer process keeps running through the entire reparent.

## What survives because the renderer kept running

In the tab's renderer:
- DOM tree (every form input, scroll position, every canvas with
  rendered pages)
- JavaScript heap (the `App` instance in tabMode, its pdfjs document,
  pdf-lib document model, FormManager, XfaManager, AnnotationManager,
  history stack with every push)
- Textarea native undo stack (for `TextEditorView`)
- Image blob URLs (for `ImageEditorView`)
- Focused element + caret offset
- In-flight `fetch` / `setTimeout` / `requestAnimationFrame` callbacks
- An attached devtools window (it's bound to the webContents, not the
  BrowserWindow)

Before the refactor, all of this was rebuilt from a snapshot. The
flash + lost state were noticeable to users editing forms.

## Spawning a new window

If the user drops outside any existing frame:

```ts
// main/index.ts — frame:detach-tab-to-window handler
if (!target) {
  target = createWindow({
    x: Math.max(0, x - 80),
    y: Math.max(0, y - 20),
  });
  // Wait for the new frame's renderer to finish loading before
  // reparenting the view + notifying it.
  await new Promise<void>((resolve) => {
    target!.webContents.once('did-finish-load', () => resolve());
  });
}
```

The `(x-80, y-20)` offset places the new BrowserWindow's title bar
slightly above and to the left of the cursor — matches Chrome's
tear-off feel.

`did-finish-load` is critical: the target frame's renderer must have
booted its App + bound `frame:tab-arrived` before we send that event.
If we sent it earlier, the target frame's App wouldn't have a
listener yet.

## Frame ↔ frame coordination

The source frame's strip needs to drop the tab. The target frame's
strip needs to add it. Neither frame knows about the other —
everything flows through main.

```ts
// main: notify source
if (sourceFrameId) {
  const oldFrame = BrowserWindow.fromId(sourceFrameId);
  oldFrame?.webContents.send('frame:tab-removed', { id: params.tabId });
}
// main: notify target
target.webContents.send('frame:tab-arrived', {
  id: params.tabId,
  fileName: tab.fileName,
  fileType: tab.fileType,
  path: tab.path,
});
target.focus();
```

Source-frame handler (in `App.bindFrameTabEvents()`):

```ts
fapi.onTabRemoved((_e, payload) => {
  const idx = this.fileTabs.findIndex((t) => t.id === payload.id);
  if (idx < 0) return;
  this.fileTabs.splice(idx, 1);
  if (this.activeTabId === payload.id) {
    this.activeTabId = null;
    const fallback = this.fileTabs[idx] ?? this.fileTabs[idx - 1];
    if (fallback) void this.selectTab(fallback.id);
    else this.closeFile();
  }
  this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);
});
```

Target-frame handler:

```ts
fapi.onTabArrived((_e, payload) => {
  this.fileTabs.push({
    id: payload.id,
    name: payload.fileName,
    displayName: payload.fileName,
    path: payload.path,
    bytes: new Uint8Array(0),
    outOfProcess: true,
  });
  this.activeTabId = payload.id;
  if (this.welcomeView) { this.welcomeView.remove(); this.welcomeView = null; }
  this.contentHost.style.visibility = 'hidden';
  this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);
  document.title = payload.fileName;
});
```

The arriving tab's `bytes` is `new Uint8Array(0)` in the frame's
fileTabs — the actual document data lives inside the tab's renderer,
where the App's `documentModel.originalBytes` already has it. The
frame only needs identity to render the tab strip entry.

## Drop-zone resolution

How main determines "which frame is the cursor over":

```ts
for (const w of BrowserWindow.getAllWindows()) {
  if (w.isDestroyed()) continue;
  if (w.id === sourceFrameId) continue;  // skip the source
  const b = w.getBounds();
  if (x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height) {
    target = w;
    break;  // first match wins
  }
}
```

Limitations:
- **First match wins**, not topmost. If two windows overlap and the
  user drops on the lower one, the iteration order decides which
  receives. Should ideally use macOS `NSWindow` z-order via a native
  module; not done.
- **No precise drop-zone visualization** during drag. The user gets
  no preview of where the tab will land before releasing.

## Reorder within same window

Pure DOM rearrangement in the frame, no IPC needed:

```ts
reorderTabs(fromId: string, toId: string): void {
  const fromIdx = this.fileTabs.findIndex((t) => t.id === fromId);
  const toIdx = this.fileTabs.findIndex((t) => t.id === toId);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
  const [moved] = this.fileTabs.splice(fromIdx, 1);
  const insertAt = fromIdx < toIdx ? toIdx - 1 : toIdx;
  this.fileTabs.splice(insertAt, 0, moved);
  this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);
}
```

The active tab's WebContentsView doesn't need to move — it's already
parented to this frame. Only the tab-strip order changes.

## Edge cases handled

- **Drop on source frame's own bounds**: the source-skip check
  prevents this from short-circuiting. The detach just becomes a
  no-op (tab stays in its strip).
- **Source frame closes mid-drag**: main checks `w.isDestroyed()` and
  skips. The tab survives on the target frame.
- **Last tab in source frame**: after `frame:tab-removed`, the source
  frame falls to a neighbour tab or `closeFile()` → welcome screen.
  The source frame is NOT closed (user can still open new files
  there).
- **New-frame spawn with no displays**: `createWindow` with `x, y`
  outside any display still works; macOS clamps the position to a
  visible area on focus.

## What still uses snapshots

The `EditorView.getSnapshot()` / `applySnapshot()` plumbing is intact
but not on the cross-window drag path. Possible future uses:
- App-relaunch session restore (write snapshots to disk on quit)
- Sync over IPC to a sibling app

## Verifying the renderer didn't restart

After a drag, query the tab's CDP page list and compare URLs. The
URL `tab.html?id=t-N&type=...` is the same instance — Vite's
HMR id, document fingerprints, blob URLs all match. Sanity check:

```js
// Before drag:
window.tab.app.pdfjsDoc.fingerprints  // → ["abc…", null]
// After drag (in CDP-attached tab page):
window.tab.app.pdfjsDoc.fingerprints  // → ["abc…", null]  ← identical
```
