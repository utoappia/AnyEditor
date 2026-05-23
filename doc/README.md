# AnyEditor — Developer Documentation

A multi-format document editor built on Electron. Started as a PDF
editor; the WebContentsView refactor (mid-2026) generalised the
architecture so any file format can plug in as a first-class tab type.

Documentation is split between **format-agnostic infrastructure** (in
this directory) and **format-specific systems** (in subdirectories
like `pdf/`).

## Quick orientation

```
PDFEditor/
├── apps/desktop/             # The Electron app
│   ├── src/main/             # Main-process code (Node + Electron APIs)
│   │   ├── index.ts          # App entrypoint, menu, IPC handlers
│   │   ├── preload.ts        # Frame-renderer preload (electronAPI + frameAPI)
│   │   ├── tab-preload.ts    # Tab-renderer preload (tabAPI + everything in preload.ts)
│   │   └── window-manager.ts # WindowManager singleton: frames + tabs
│   ├── src/renderer/
│   │   ├── index.ts          # Frame-renderer entry
│   │   ├── app.ts            # App class — controller, runs in both frame + tab
│   │   ├── tab/index.ts      # Tab-renderer entry (App in tabMode)
│   │   ├── components/       # EditorView implementations + sub-components
│   │   ├── history.ts        # Per-document undo/redo
│   │   └── styles/main.css   # All renderer styling (incl. @media print)
│   ├── index.html            # Frame entrypoint HTML
│   └── tab.html              # Tab entrypoint HTML
└── packages/core/            # Format-agnostic PDF library
    └── src/                  # see pdf/README.md for the full subsystem map
```

## Format-agnostic docs (this folder)

| File | Topic |
|---|---|
| [architecture.md](architecture.md) | Process model, IPC, frame/tab separation, WebContentsView reparenting, bounds management |
| [editor-views.md](editor-views.md) | EditorView contract, three implementations, **how to add a new format** (4 touchpoints) |
| [menu-and-commands.md](menu-and-commands.md) | Menu dispatch, `runViewCommand` routing, ViewCommand union, keyboard shortcuts |
| [cross-window-drag.md](cross-window-drag.md) | Tab tear-out, WebContentsView reparenting, what survives, drop-zone resolution |
| [build-and-dev.md](build-and-dev.md) | Vite + Forge multi-renderer build, dev launch, agent-driven testing |

## Format-specific docs

### [pdf/](pdf/README.md)

PDF — the most-developed format. Sub-documents cover the load
pipeline, forms (AcroForm + XFA), annotations, save + print
mechanics, security (encryption + signing + conformance), and 3D
embedded models (PRC + U3D).

### Future formats

When a new format gets non-trivial complexity, add a corresponding
subdirectory:

- `doc/text/` — text editor specifics (encoding detection, syntax
  highlighting if added, etc.)
- `doc/image/` — image-specific concerns
- `doc/markdown/` — if markdown gets a richer renderer than the
  plain-text approach
- `doc/cad/`, `doc/spreadsheet/`, etc. as the project grows

The format-agnostic docs in this folder won't need to change for new
formats — adding a format is described in
[editor-views.md](editor-views.md).

## High-level architecture in one paragraph

Each open file runs in its **own renderer process** as a Chromium
`WebContentsView`. The main Electron `BrowserWindow` ("frame") only
hosts the tab strip + global toolbar — content lives in the
WebContentsView children below it. When the user drags a tab between
windows, the `WebContentsView` is *reparented* between frames: the
renderer process keeps running, DOM persists, scroll/undo/JS heap are
intact. No serialization round-trip. Each tab renderer runs an
instance of the same `App` class as the frame, but in `tabMode: true`
— toolbar suppressed, single-document, owning a `PDFEditorView` /
`TextEditorView` / `ImageEditorView`.

## Where to start as a contributor

- **New file format?** Read [editor-views.md](editor-views.md).
- **PDF behaviour change?** Start with [pdf/pipeline.md](pdf/pipeline.md).
- **PDF form bug?** See [pdf/forms.md](pdf/forms.md).
- **PDF save / print issue?** See [pdf/save-and-print.md](pdf/save-and-print.md).
- **Cross-window weirdness?** See [architecture.md](architecture.md)
  and [cross-window-drag.md](cross-window-drag.md).
- **Menu dispatch not reaching the active tab?** See
  [menu-and-commands.md](menu-and-commands.md).
- **Build problem?** [build-and-dev.md](build-and-dev.md).

## Project state — May 2026

- Architecture: stable. The four-phase EditorView refactor + the
  seven-sub-phase WebContentsView refactor are both landed.
- PDF coverage: ~93% of ISO 32000-2 features. AcroForm + XFA +
  annotations + signing + conformance + 3D + transparency all
  supported. See [pdf/README.md](pdf/README.md) for the full
  spec-coverage tracker.
- Other formats: text (40+ extensions) and image (7 extensions)
  ship with full save / detach / menu integration.
- Known limitations: PDFium-grade rendering correctness is bound by
  pdfjs; pdf-lib cannot write encrypted output (we have a native
  R6/R7 writer for that); 3D viewer renders U3D / PRC to a basic
  Three.js scene, not full Acrobat-fidelity.
