# Editor Views

The format-agnostic substrate that lets PDF, text, image, and future
file types share one infrastructure (tab strip, cross-window drag,
menu dispatch, snapshot persistence).

## The contract

`apps/desktop/src/renderer/components/editor-view.ts`:

```ts
export interface EditorView {
  readonly element: HTMLElement;
  readonly fileName: string;
  readonly filePath?: string;

  getDisplayName(): string;
  getBytes(): Uint8Array;
  isDirty(): boolean;

  /** Opaque snapshot — defined by the implementation. */
  getSnapshot(): unknown;
  applySnapshot(snapshot: unknown): Promise<void> | void;

  load(bytes: Uint8Array): Promise<void>;
  dispose(): void;

  // ---- Optional viewer commands ----
  // Each is invoked by the menu/keyboard dispatch via App.runViewCommand.
  // Views implement whichever make sense for their format.
  zoomIn?(): void;
  zoomOut?(): void;
  setZoom?(scale: number): void;
  fitWidth?(): void;
  fitPage?(): void;
  goToPage?(pageIndex: number): void;
  prevPage?(): void;
  nextPage?(): void;
  firstPage?(): void;
  lastPage?(): void;
  save?(): Promise<void>;
  saveAs?(): Promise<void>;
  print?(): Promise<void>;
  toggleSearch?(): void;
  setTool?(tool: string): void;
  rotateCW?(): void;
  rotateCCW?(): void;
}
```

The companion `ViewCommand` type is the union of nullary command
names — `runViewCommand(name: ViewCommand)` uses it for type-checked
dispatch.

## Three implementations

### `PDFEditorView` — `pdf-editor-view.ts`

The PDF case is the most involved. Bundles five sub-components into
one root element:

```
.pdf-editor-view
  └─ .main-area
        ├─ Sidebar           (pages / bookmarks / forms / images / attachments / tags)
        ├─ .sidebar-resize-handle
        └─ PDFViewer (.viewer-toolbar + .viewer-scroll + .page-nav-bar)
              ├─ SearchBar (inside viewer)
              ├─ FormLayer overlay (over each page)
              └─ AnnotationLayer overlay (over each page)
        └─ StatusBar (mounted inside sidebar)
```

**Holds all per-document state** — pdfjs doc, pdf-lib document model,
form/XFA/annotation/attachment managers, page count, scale, dirty
flag, search results, history, etc. The App class accesses this state
through proxy getters that forward to `activeViewAsPdf` (see
[architecture.md](architecture.md)).

PDF view commands delegate to App via a `commands` callback bundle —
`save()` calls `app.saveFile()`, `zoomIn()` calls `app.zoomIn()`, etc.

PDF snapshot shape (`PDFSnapshot`): `{ currentPage, scale,
formFieldValues, xfaFieldValues, annotations, isDirty }`. Used
historically for the snapshot-based cross-window pipeline; now mostly
dormant since the WebContentsView refactor preserves DOM directly.

### `ImageEditorView` — `image-editor-view.ts`

Self-contained. Renders an `<img>` element inside a pan/zoom scroll
shell with a zoom-controls footer. The image is loaded as a `Blob`
URL (so the renderer doesn't keep the original `Uint8Array` pinned).

| Command | Implementation |
|---|---|
| `zoomIn` / `zoomOut` | Multiplies the CSS scale (clamped 5%–2000%) |
| `setZoom(scale)` | Direct set |
| `fitWidth` / `fitPage` | `fitToScreen()` — fits naturalWidth/Height to scroll area |
| Save / page nav / print / search | Omitted (silently no-op via dispatch) |

Image snapshot shape: `{ scale, scrollLeft, scrollTop }`. Restored on
load (deferred until `<img>` has finished loading).

Supported extensions: `.png .jpg .jpeg .gif .webp .bmp .svg`. See
`IMAGE_EXTENSIONS`.

### `TextEditorView` — `text-editor-view.ts`

A `<textarea>` with monospace font, a status footer (filename + line/col
+ dirty marker + line count + encoding), and font-size zoom buttons.

| Command | Implementation |
|---|---|
| `zoomIn` / `zoomOut` | Adjusts CSS font-size (clamped 8–48px) |
| `fitWidth` / `fitPage` | Resets to 14px |
| `save` | `electronAPI.saveFile(filePath, getBytes())`. If no path, calls `saveAs`. |
| `saveAs` | `electronAPI.saveFileDialog(...)` → `saveFile` |
| Page nav / print / search | Omitted |

**Decoding**: text loaded via `TextDecoder('utf-8', { fatal: false })`.
A leading BOM (0xFEFF) is stripped. Invalid byte sequences become
U+FFFD.

**Dirty tracking**: keeps `originalText` (the loaded content). `isDirty()`
is `textarea.value !== originalText`. The status footer shows a `●`
glyph when dirty.

Snapshot shape: `{ text, originalText, caret, scrollTop, fontSize,
dirty }`. The `originalText` field is critical — the receiver seeds
the textarea with `originalText` first (clearing the native undo
stack), then applies the diff to `text` via
`document.execCommand('insertText', false, edited)` so the browser
records *one* undoable operation. Cmd+Z in the receiver reverts to the
saved state, Cmd+Shift+Z restores the edits.

Supported extensions: ~40, from `.txt` / `.md` / `.json` to common
source-code extensions (`.ts .js .py .rb .go .rs .c .cpp ...`),
configuration formats (`.yaml .toml .ini .conf`), data formats
(`.csv .tsv`), and shell scripts. See `TEXT_EXTENSIONS`.

## App in two modes

`src/renderer/app.ts` is the controller class. The same source runs
in both contexts via the `tabMode` flag passed to `mount()`.

### Frame mode (`tabMode: false`)

- Renders the global toolbar with the tab strip
- Binds menu events, drag-drop, frame-tab-events
- Maintains `fileTabs[]` array and `activeTabId`
- Owns `contentHost` placeholder (positioned below toolbar)
- Routes commands to active tab via main IPC (when tab is
  out-of-process) or directly to in-process view (legacy path,
  currently unreachable)

### Tab mode (`tabMode: true`)

- Stub toolbar; content host fills the entire window
- No menu binding (menu accelerators fire on the frame and are
  forwarded via `tab:command`)
- No drag-drop (frame handles file drops onto its window)
- No welcome view; one document always loaded
- `onDirtyChange` / `onDocumentLoaded` callbacks let the tab renderer
  push state up to main → frame's tab strip
- `runViewCommand` is public so the tab renderer's `tab:command`
  handler can invoke commands

## File-type dispatch — adding a new format

There are four touchpoints. Worked example: adding `.svg` (currently
handled as an image, but pretend we want a dedicated SVG editor):

### 1. Implement `EditorView`

```ts
// apps/desktop/src/renderer/components/svg-editor-view.ts
import type { EditorView } from './editor-view';

export const SVG_EXTENSIONS = new Set(['svg']);

export class SVGEditorView implements EditorView {
  element = document.createElement('div');
  readonly fileName: string;
  readonly filePath?: string;
  private dirty = false;
  private lastBytes: Uint8Array | null = null;

  constructor(opts: { fileName: string; filePath?: string }) {
    this.fileName = opts.fileName;
    this.filePath = opts.filePath;
    // build DOM …
  }
  getDisplayName() { return this.fileName; }
  getBytes() { return this.lastBytes ?? new Uint8Array(0); }
  isDirty() { return this.dirty; }
  getSnapshot() { return { /* … */ }; }
  applySnapshot(s: unknown) { /* … */ }
  async load(bytes: Uint8Array) { this.lastBytes = bytes; /* parse + render */ }
  dispose() { this.element.remove(); }

  // Optional commands:
  zoomIn() { /* … */ }
  async save() { /* … */ }
}
```

The interface is small enough that the file is ~150 lines of view
implementation — see `image-editor-view.ts` for a complete example.

### 2. Register in the factory

`app.ts` → `createEditorViewForFile()`:

```ts
private createEditorViewForFile(name, filePath?) {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (IMAGE_EXTENSIONS.has(ext)) return new ImageEditorView({ fileName: name, filePath });
  if (TEXT_EXTENSIONS.has(ext)) return new TextEditorView({ fileName: name, filePath });
  if (SVG_EXTENSIONS.has(ext))  return new SVGEditorView({ fileName: name, filePath });   // ← here
  // Fallback: PDF
  return this.createEditorView();
}
```

### 3. Tab-renderer dispatch

`src/renderer/tab/index.ts` already builds the right view via the
factory inside its App instance. For non-PDF formats that follow the
standard `openInTab` path, you don't need to touch the tab renderer at
all — `openInTab` calls `createEditorViewForFile` and then `load`.

### 4. Frame entry-point recognition

Three frame paths feed into `openOutOfProcessTab`:

- Drag-drop: `bindDragDrop()` in `app.ts`. The check is
  `ext === 'pdf' || IMAGE_EXTENSIONS.has(ext) || TEXT_EXTENSIONS.has(ext)`
  — add your set.
- Menu File>Open: same — `openFile()` reads `result.path`'s extension.
- IPC receiver (cross-window drag arrival): handled generically through
  the WebContentsView reparent path — no extension dispatch needed.

Then update `apps/desktop/src/main/index.ts`'s `dialog:openFile`
handler to include your extensions in its filter list.

That's it. The new format gets the tab strip, menu dispatch (for
whichever optional commands it implements), cross-window drag with
DOM preservation, dirty/title push-up, and the snapshot conduit for
free.

## Optional command coverage by view

| Command | PDF | Text | Image |
|---|---|---|---|
| `zoomIn` / `zoomOut` / `setZoom` | ✓ (viewer scale) | ✓ (font size) | ✓ (CSS scale) |
| `fitWidth` / `fitPage` | ✓ (fits viewer) | ✓ (resets font) | ✓ (fitToScreen) |
| `goToPage` / `prevPage` / `nextPage` / `firstPage` / `lastPage` | ✓ | — | — |
| `save` / `saveAs` | ✓ (incremental + full) | ✓ | — |
| `print` | ✓ (hidden window + `webContents.print`) | — | — |
| `toggleSearch` | ✓ | — | — |
| `setTool` | ✓ (annotation tools) | — | — |
| `rotateCW` / `rotateCCW` | ✓ (page rotation) | — | — |

Missing commands silently no-op via the dispatcher — a Cmd+S on an
image tab produces no error or visible feedback. (Future: surface
"this command isn't supported for this file type" status.)

## Snapshot system — current state

The `EditorView.getSnapshot()` / `applySnapshot()` contract exists for
historical reasons (the original cross-window drag implementation
serialized state). The WebContentsView refactor made it unnecessary
for the live drag path: the renderer keeps running, so there's
nothing to serialize.

Snapshots are still useful as future API for:
- Session restore on app relaunch
- Undo across "close + reopen" cycles
- Synced state in collaborative scenarios

Implementations should keep `getSnapshot` / `applySnapshot`
implemented correctly — they're not actively called in the standard
flow today, but the interface promises them.
