# AnyEditor

A desktop editor for any kind of file. View, edit, save — same
familiar window chrome regardless of what's open.

Right now the only fully-implemented format is **PDF** (with deep
support for AcroForm + XFA forms, annotations, digital signatures,
3D models, conformance checking, and the rest of ISO 32000-2). Text
files (40+ extensions including source code, JSON, Markdown) and
images (PNG, JPEG, GIF, WEBP, BMP, SVG) ship with full save /
detach / menu integration too. The architecture is built so adding
new formats is a contained per-format job, not a rewrite.

The longer-term plan: spreadsheets, CAD, design files, archives,
audio/video — anything where "view + edit + save" is the right
verb. Each lives behind the same `EditorView` interface and gets
the tab strip, cross-window drag, menu dispatch, and per-document
process isolation for free.

## Quick start

```bash
git clone <repo-url>
cd PDFEditor
npm install
cd apps/desktop
npm run dev
```

Opens the dev build with Vite HMR. Drag a file onto the window or
hit `Cmd+O` / `Ctrl+O`.

To produce installer artifacts:

```bash
cd apps/desktop
npm run build       # → out/make/*.dmg + *.zip
```

See [`doc/build-and-dev.md`](doc/build-and-dev.md) for the full
build + development guide.

## Architecture in one paragraph

Each open file runs in its **own renderer process** as a Chromium
`WebContentsView`. The Electron `BrowserWindow` only hosts the tab
strip + global toolbar; content lives in the `WebContentsView`
children below. Dragging a tab between windows *reparents* the
view: the renderer keeps running, the DOM persists, scroll +
undo + in-flight async + everything else is preserved
automatically. Adding a new file format is a single class that
implements the `EditorView` interface, plus a handful of dispatch
hooks.

## Documentation

Comprehensive developer documentation lives in
[**`doc/`**](doc/README.md). The docs are written with two audiences
in mind:

- **Human contributors**: start at [`doc/README.md`](doc/README.md)
  and follow the "where to start" pointers.
- **AI coding agents** (Claude Code, Cursor, etc.): the docs are
  structured so an agent loading the project context can find the
  right file for any task without code-spelunking. Format-agnostic
  systems are at the top level (`architecture.md`,
  `editor-views.md`, `menu-and-commands.md`, etc.); PDF-specific
  systems live under [`doc/pdf/`](doc/pdf/README.md). Subdirectories
  will grow as new formats land.

When making non-trivial changes, update the relevant doc alongside
the code — the docs encode subtle invariants (e.g. eight separate
fixes that, stacked together, make PDF save work correctly in
Acrobat + Preview) that you'd otherwise hit as bugs.

## Project status — mid-2026

- ✅ Architecture stable (the EditorView refactor + the
  WebContentsView refactor are both landed)
- ✅ PDF coverage ~93% of ISO 32000-2 features (+ ISO/TS 32001 SHA-3
  + 32002 ECDSA/EdDSA + 32003 AES-GCM + 32004 PDF MAC + 32005
  namespaces, plus PDF/UA-2 + WTPDF 1.0)
- ✅ Text + image formats with full integration
- ✅ Cross-window drag with live-DOM preservation
- ✅ Form filling (AcroForm + XFA hybrid) with `/AP` regeneration on
  save so values round-trip cleanly through Acrobat / Preview
- ✅ Digital signatures: PAdES B-B / B-LT / B-LTA, software (PKCS#12)
  and hardware (PKCS#11) keys

## Repository layout

```
PDFEditor/
├── apps/
│   └── desktop/      # The Electron app
├── packages/
│   └── core/         # @anyeditor/core — format-agnostic PDF library
├── doc/              # Developer documentation (you'll want this)
│   ├── README.md
│   ├── architecture.md
│   ├── editor-views.md
│   ├── menu-and-commands.md
│   ├── cross-window-drag.md
│   ├── build-and-dev.md
│   └── pdf/          # PDF-specific docs (subdirs grow per format)
├── package.json      # npm workspaces root
└── README.md         # this file
```

## License

[MIT](LICENSE) © Utoappia.
