# Architecture

## Process layout

```
┌─────────────────────────────────────────────────────────────────┐
│ Electron main process (Node.js)                                 │
│ • src/main/index.ts        — entry, menu, IPC handlers           │
│ • src/main/window-manager.ts — frames + tabs (WindowManager)     │
│                                                                  │
│  ┌──────────────────────────────────┐                            │
│  │ Frame (BrowserWindow)            │  (one or more)             │
│  │ — main webContents loads         │                            │
│  │   index.html → src/renderer/     │                            │
│  │   index.ts                       │                            │
│  │ — renders the tab strip +        │                            │
│  │   toolbar at the top, leaves     │                            │
│  │   content area empty             │                            │
│  │ — App in non-tabMode (frame      │                            │
│  │   mode): menu binding, drag-drop │                            │
│  │   receiver, fileTabs[] tracking  │                            │
│  └──────────────────────────────────┘                            │
│                                                                  │
│  ┌──────────────────────────────────┐                            │
│  │ Tab (WebContentsView)            │  (zero or more per frame)  │
│  │ — own renderer process           │                            │
│  │ — loads tab.html → src/renderer/ │                            │
│  │   tab/index.ts                   │                            │
│  │ — App in tabMode: toolbar        │                            │
│  │   suppressed, one document, owns │                            │
│  │   the EditorView                 │                            │
│  │ — positioned at (0, 36) within   │                            │
│  │   its owning frame's contentView │                            │
│  └──────────────────────────────────┘                            │
└─────────────────────────────────────────────────────────────────┘
```

## Why this shape

Earlier the App ran in a single renderer per BrowserWindow, with all
open files as in-process tabs sharing one DOM. Cross-window drag had
to **serialize** the active document (bytes + per-format snapshot) →
IPC → reconstruct in the destination renderer. Worked, but the
reconstruction caused a visible flash and lost transient state (text
field caret, in-flight async, fine-grained undo).

With each tab in its own `WebContentsView`, moving a tab between
windows becomes a *view reparent*: main detaches the
`WebContentsView` from frame A's `contentView` and attaches it to
frame B's. The renderer process keeps running. DOM, JS heap,
in-flight network, focus, undo stack — all survive automatically.

Chrome uses exactly this model: a browser window is a thin frame
around interchangeable tab `WebContentsView`s.

## Window manager

`src/main/window-manager.ts` is the source of truth:

```ts
export class WindowManager {
  private frames = new Map<number, BrowserWindow>();    // frame id → window
  private tabs = new Map<string, TabInfo>();            // tab id → { view, frameId, … }
  private activeByFrame = new Map<number, string | null>();
  private nextTabId = 1;
}
```

Public surface:

| Method | What it does |
|---|---|
| `registerFrame(win)` | Track a new BrowserWindow + wire its `resize` / `closed` |
| `createTab(frameId, opts)` | Build a WebContentsView, load tab.html, attach to frame, store pending bytes |
| `setActiveTab(frameId, tabId)` | Position the active tab's view at `(0, 36, w, h-36)`, zero-size everything else |
| `moveTabToFrame(tabId, targetFrameId)` | Reparent the WebContentsView between frames |
| `destroyTab(tabId)` | Remove from contentView + close the webContents |
| `drainPendingLoad(tabId)` | Send queued `tab:load` bytes once the tab reports `tab:ready` |

The 36-pixel offset is the frame's tab strip height (`TAB_STRIP_HEIGHT`).
WebContentsView's bounds are *frame-relative*, not screen coordinates.

## Tab strip ↔ content coordination

The frame renderer has a `<div class="tab-content-host">` placeholder
below the toolbar. WebContentsView children of the frame's
`contentView` are positioned on top of the frame's main webContents
(which paints the tab strip + content host background). The tab views
overlay the content host area; the frame's own DOM beneath them is
invisible while a tab is active.

When the active tab is non-PDF (text/image) and the frame had an
in-process view mounted (rare, but the path still exists for parity),
the `contentHost.style.visibility = 'hidden'` keeps any stale DOM out
of the way.

## IPC contract

Three channels of communication: **frame → main**, **main → frame**,
**main → tab**. Tab → frame never happens directly — main relays.

### Frame → main (invoke / send)

| Channel | Direction | Payload | Purpose |
|---|---|---|---|
| `frame:create-tab` | invoke | `{ fileType, fileName, path?, bytes, snapshot? }` | Spawn a tab WebContentsView |
| `frame:activate-tab` | send | `tabId \| null` | Switch active tab (null hides all) |
| `frame:close-tab` | send | `tabId` | Destroy a tab |
| `frame:detach-tab-to-window` | invoke | `{ tabId, screenX, screenY }` | Move tab to another window (or spawn one) |
| `frame:run-tab-command` | send | `(tabId, command)` | Forward a menu accelerator to a tab |
| `app:openFile` / `dialog:saveFile` / `app:print` / ... | invoke | ... | Existing file/dialog/print IPC |
| `app:encryptPdf` / `app:signPdf` / ... | invoke | ... | PDF security ops in main |

### Main → frame

| Channel | Payload | Purpose |
|---|---|---|
| `frame:tab-renamed` | `{ id, name }` | Tab's title changed (e.g. parsed /Info /Title) |
| `frame:tab-dirty` | `{ id, dirty }` | Tab's dirty state changed |
| `frame:tab-removed` | `{ id }` | Source-frame side of cross-window drag |
| `frame:tab-arrived` | `{ id, fileName, fileType, path? }` | Target-frame side of cross-window drag |
| `menu:open` / `menu:save` / `menu:print` / ... | (no payload) | Menu accelerators (route to focused frame, not always mainWindow) |

### Tab → main / main → tab

| Channel | Direction | Payload | Purpose |
|---|---|---|---|
| `tab:ready` | tab → main | (no payload) | Tab renderer is ready to receive `tab:load` |
| `tab:title` | tab → main | `title: string` | Update tab strip label (relayed to frame) |
| `tab:dirty` | tab → main | `dirty: boolean` | Update tab strip dot (relayed to frame) |
| `tab:load` | main → tab | `{ bytes, name, path?, snapshot? }` | Initial document load |
| `tab:command` | main → tab | `command: string` | Run an EditorView command (e.g. `'save'`) |

## Frame preload (electronAPI + frameAPI)

`src/main/preload.ts` exposes two bridges:
- **`electronAPI`** — generic file dialog / save / read / print / sign /
  encrypt / decrypt / etc. Used by App for document operations.
- **`frameAPI`** — tab-strip operations (createTab, activateTab,
  closeTab, detachTabToWindow, runCommandOnTab, onTabRenamed, etc.)
  Used by frame-mode App's tab-strip glue.

## Tab preload (tabAPI + electronAPI + frameAPI)

`src/main/tab-preload.ts` does `import './preload'` so the tab process
gets `electronAPI` and `frameAPI` (App in tabMode calls
`electronAPI.decryptPdf`, `electronAPI.saveFile`, etc.). On top of
that it adds **`tabAPI`** — tab-lifecycle channels:
`ready()`, `onLoad(cb)`, `setTitle()`, `setDirty()`, `onCommand(cb)`.

> The tab renderer must not call `frameAPI.activateTab(null)` —
> `BrowserWindow.fromWebContents(event.sender)` resolves the tab's
> owning frame and main interprets the message as "deactivate my own
> tab," collapsing the WebContentsView to 0×0. App in tabMode gates
> these calls behind `!this.tabMode`.

## Frame vs tab renderer

Both run `App`. Mode-dependent behaviour:

| Behaviour | Frame (`tabMode: false`) | Tab (`tabMode: true`) |
|---|---|---|
| Renders toolbar with tab strip | yes | no (stub toolbar) |
| `bindMenuEvents()` | yes (routes via runViewCommand) | no |
| `bindDragDrop()` | yes | no |
| `bindFrameTabEvents()` | yes | no |
| `bindKeyboard()` | yes (Cmd+Z/Y for in-process state) | yes (handles its own document) |
| `showWelcome()` | yes (when no tabs) | no |
| Owns `fileTabs[]` | yes | implicitly (one entry, its own document) |
| Acts as detach origin | yes | n/a |

## Bounds management

The frame's main webContents renders a tab strip at top (~36px). Below
is the content area. Each tab's WebContentsView lives as a child of
`frame.contentView`, positioned by main at:

```ts
{ x: 0, y: TAB_STRIP_HEIGHT, width: w, height: h - TAB_STRIP_HEIGHT }
```

where `w, h` come from `frame.getContentSize()`. On `resize`,
`repositionTabsIn(frameId)` reapplies these bounds to the active tab.

Non-active tabs are kept attached (so switching back is instant) but
their bounds are `{ 0, 0, 0, 0 }` so they don't draw.

## What survives a cross-window drag (and what doesn't)

The cross-window drag is a `WebContentsView` reparent. **Same process
keeps running.** Inside the renderer:

| Survives | Doesn't |
|---|---|
| DOM tree (form fields, scroll, canvases) | n/a |
| JS heap (App instance, pdfjs document, managers) | n/a |
| Native textarea undo / redo stack | n/a |
| In-flight `fetch` / async I/O | n/a |
| Focus, selection, caret position | n/a |
| Active devtools window (attaches to webContents) | n/a |

There is no longer a snapshot transit step for any format. Snapshots
exist in the `EditorView` interface for *historical reasons* and as
the export hook for future "save session" features, but the running
transit path doesn't use them.

## File layout summary

- `src/main/index.ts` — Electron entry. Owns the menu, `BrowserWindow`
  creation, the `createWindow()` helper, all top-level `ipcMain.handle`
  IPC for file dialogs, signing, decryption, conformance, print.
- `src/main/window-manager.ts` — Frame/tab bookkeeping + the
  `frame:*` IPC handlers.
- `src/main/preload.ts` — `electronAPI` + `frameAPI` contextBridge.
- `src/main/tab-preload.ts` — `tabAPI` (+ inherits `electronAPI` +
  `frameAPI` via `import './preload'`).
- `src/renderer/index.ts` — Frame entry. Builds the App and mounts.
- `src/renderer/tab/index.ts` — Tab entry. Builds the App in tabMode,
  routes `tab:load` + `tab:command`.
- `src/renderer/app.ts` — The App controller — both modes.
- `src/renderer/components/editor-view.ts` — The interface.
- `src/renderer/components/{pdf,image,text}-editor-view.ts` — The
  three implementations.
- `src/renderer/components/{pdf-viewer,sidebar,form-layer,
  annotation-layer,status-bar,search-bar}.ts` — PDF sub-components.

Cross-cutting topics each have their own doc — see
[README.md](README.md).
