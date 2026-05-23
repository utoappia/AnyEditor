# PDF Lifecycle: Load → Render → Save

The PDF path is the most-developed format in the codebase. This doc
walks the bytes-to-disk-and-back lifecycle.

## Entry points

A PDF arrives by one of three paths, all converging on
`openOutOfProcessTab` in the frame's App:

| Path | Where |
|---|---|
| Drag-drop | `bindDragDrop()` in `app.ts` — `webUtils.getPathForFile` recovers path (Electron 32+) |
| Menu File>Open | `openFile()` — `electronAPI.openFile()` opens the dialog |
| IPC `frame:tab-arrived` | Cross-window drag — view's already alive, just track identity |

For drag-drop and menu open, the frame calls
`frameAPI.createTab({ fileType, fileName, path, bytes })` → main spawns
a tab WebContentsView → tab renderer's `onLoad` fires → tab's App
calls `loadDocument(bytes, path, name)`.

## `loadDocument` — the entry into the parse pipeline

`apps/desktop/src/renderer/app.ts` (~250 lines, the heaviest method).

### 1. Provisional tab + view creation

If `activeTabId` is null (first-time load in this App), `loadDocument`:
- Generates a tab id
- Builds a fresh `PDFEditorView` via `createEditorView()` with all
  callbacks wired
- Pushes a tab record, sets `activeTabId`
- Calls `activateEditorView(view)` to mount it in `contentHost`

After this point, `this.activeViewAsPdf` resolves to the view and
all the App's proxy getters (documentModel, formManager, etc.) read
from it.

### 2. pdf-lib load (with encryption detection)

```ts
const looksEncryptedUpFront = /\/Encrypt\b/.test(
  new TextDecoder('latin1').decode(data.subarray(Math.max(0, data.length - 8192))),
);
```

We peek at the file's tail for the `/Encrypt` keyword. pdf-lib's
parser is *too forgiving* — it will silently load an encrypted file
with `/Encrypt` left in the trailer, then later `save()` will write
output with the `/Encrypt` reference still there (pointing at nothing
useful), confusing every PDF reader.

So if encrypted-looking, we **decrypt first** via the main-process
`electronAPI.decryptPdf` (which routes to
`packages/core/src/security/decryption-reader.ts`), then feed the
decrypted bytes to pdf-lib. pdf-lib only ever sees genuinely
plaintext bytes.

If not encrypted-looking, direct `documentModel.load(data)`. If that
throws with an "/Encrypt" / "encrypted" / "PDFDict" message, we fall
through to the decrypt path.

The output of this phase: `pdfLibFailed: boolean`. When true, the
document is read-only (we can render but not edit/save). Status bar
reflects this.

### 3. pdfjs load

Independent of pdf-lib. `pdfjsLib.getDocument({ data, password })`
returns a `PDFDocumentProxy`. The renderer (canvas-based) uses this.

If pdfjs needs a password, `loadPdfjsWithPassword` shows a
`window.prompt` and retries. User cancel → load aborts with status
"Cancelled (password required)".

If pdfjs fails to parse but pdf-lib succeeded, we **normalize** via
pdf-lib `save()` and re-feed pdfjs the normalized bytes.

### 4. Manager construction

```ts
this.annotationManager = new AnnotationManager(this.documentModel);
if (this.annotationManager) await this.annotationManager.importFromPdfjs(this.pdfjsDoc);
this.formManager = new FormManager(this.documentModel);
this.xfaManager = new XfaManager(this.documentModel);
this.attachmentManager = new AttachmentManager(this.documentModel);
this.pageLabels = new PageLabels(this.documentModel);
```

All `null` if `pdfLibFailed`. The app degrades gracefully:
form-filling, annotation drawing, etc. all check for these and skip
when null.

`AnnotationManager.importFromPdfjs` walks pdfjs's annotation objects
(which include the file's existing annotations as parsed by pdfjs)
and builds our own `Annotation[]` array. This is what the
`AnnotationLayer` overlay renders.

### 5. Render kickoff

```ts
await this.viewer.loadDocument(this.pdfjsDoc, this.scale);
```

`PDFViewer.loadDocument` clears any previous pages and renders each
page as a canvas (`<canvas>`) into a scroll container. Each page also
gets:
- A text layer (for selection / search highlights)
- An annotation layer (our `AnnotationLayer` for `/Annots` rendering)
- A form layer (our `FormLayer` for `/Widget` interactive overlays)

pdfjs's own annotation/form rendering is suppressed via
`annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS` — pdfjs paints
the field rect + caption but doesn't create interactive widgets. We
overlay our own HTML inputs on top.

### 6. Sidebar population

```ts
this.refreshAnnotationOverlay();
this.refreshFormOverlay();
this.refreshAttachments();
this.refreshImages();
this.sidebar.loadLayers(await this.ocgManager.list());
this.structureManager.setPdfjsDoc(this.pdfjsDoc);
this.sidebar.loadStructure(await this.structureManager.getStructure());
await this.sidebar.loadThumbnails(this.pdfjsDoc);
const outline = await this.pdfjsDoc.getOutline();
if (outline) this.sidebar.loadBookmarks(outline);
```

Each side panel (thumbnails, bookmarks, attachments, images, forms,
layers, tags, specialized) lazy-populates from the loaded document.

### 7. Specialized feature detection

`FeatureDetector` walks the doc for 3D, multimedia, geospatial,
prepress, web-capture, alternate presentations. Result feeds the
"Specialized" sidebar tab.

For 3D specifically, `U3DParser` / `PRCParser` pre-parse each
embedded 3D model (so the inline viewer can mount immediately).

### 8. XFA detection

PDF 2.0 deprecated XFA forms but many existing forms (CRA T1, IRS
fillables, etc.) are XFA. Three classifications:
- `static-only` — XFA only renders into legacy Acrobat readers
- `dynamic` — full XFA, dynamic templates, runs in Acrobat only
- `hybrid` — both AcroForm fields + XFA fields present (most common)

`XfaManager.getFields()` walks the XFA template and datasets and
exposes a flat field list. Hybrid forms get rendered via our
AcroForm overlay against the AcroForm widget rectangles, with the
XFA dataset values mapping into the AcroForm `/V` entries.

### 9. Signatures

```ts
const sigs = new SignatureManager(this.documentModel).list();
```

Lists all signature dictionaries. Each entry gets cryptographic
verification: digest validity, certificate subject, signed-at time,
"covers whole document" check (ByteRange covers the prefix and the
content insertion isn't tampered with).

Status bar shows "signed by X" with an "(N unverified)" suffix if
applicable.

### 10. Conformance

Optional manual check via sidebar button. Runs
`ConformanceChecker.check(documentModel)` → returns rules for
PDF/A-1/-2/-3/-4, PDF/UA-1, PDF/UA-2, WTPDF, plus security rules
(AESV4 ↔ V=6 etc.). Each rule has `pass: bool`, `detail: string`.

## Rendering pipeline (per page)

```
pdfjsDoc.getPage(n)                              // pdfjs PageProxy
  └─ page.getViewport({ scale })                 // CSS pixel dimensions
  └─ page.render({ canvasContext, viewport })    // paints to <canvas>
  └─ page.getTextContent()                       // text items for selection
  └─ page.getAnnotations()                       // for our layer (or skip if we have AnnotationManager)
```

Each page wrapper (`.page-wrapper`):

```html
<div class="page-wrapper">
  <canvas class="page-canvas">              <!-- pdfjs paints here -->
  <div class="textLayer">                   <!-- selectable text DOM -->
  <div class="annotationLayer">             <!-- our AnnotationLayer -->
  <div class="form-layer">                  <!-- our FormLayer -->
</div>
```

Scale changes (`zoomIn`, `fitWidth`, etc.) trigger
`viewer.setScale(newScale)` which re-renders every visible page at the
new scale and updates the overlays' positions.

## Save pipeline

See [save-and-print.md](save-and-print.md) for the full save flow.
Highlights:

- **Incremental save** by default — fast, preserves digital signatures,
  appends a new xref + trailer pointing back to the original via `/Prev`.
- **Full save** as fallback. Also forced for XRef-stream sources because
  hybrid xref-table + xref-stream files trip up some readers (notably
  macOS Preview).
- Before serialization: `annotationManager.serializeToDocument()` writes
  any added/modified annotations into pdf-lib's PDFDocument. Then
  `form.updateFieldAppearances()` regenerates `/AP` streams for fields
  whose `/V` changed (so viewers don't show stale text). The
  AcroForm dict's `/NeedAppearances` flag also gets set.
- The active textarea / input is blurred first — so any in-flight
  typing fires the form-layer's `change` event and reaches the
  FormManager before pdf-lib serializes.

## Failure modes

| Symptom | Likely cause |
|---|---|
| "Loaded: N pages (read-only — encrypted)" | pdf-lib couldn't parse — usually a /Encrypt that the decryption pass also failed on, or some other parse fault |
| "Cancelled (password required)" | pdfjs needed a user password and got null from the prompt |
| No form fields editable on an XFA-only form | `formCount === 0`, `xfaCount > 0` — currently we render the XFA sidebar but no overlay on the page |
| Form field shows old value after save in Acrobat | /AP stale and /NeedAppearances not honoured — make sure save called updateFieldAppearances() |
| Saved file unparseable by Preview | XRef-stream source mixed with classic xref — saveIncremental now bails out to full save when it sees this |

## Where each piece lives

| Concern | File |
|---|---|
| Entry | `app.ts` (frame in frame mode, tab in tab mode) |
| Tab-strip + multi-tab management | `app.ts` (frame mode only) |
| pdf-lib document wrapper | `packages/core/src/parser/document-model.ts` |
| pdfjs document | Native pdfjs `PDFDocumentProxy` — held on App as `pdfjsDoc` |
| Page rendering | `apps/desktop/src/renderer/components/pdf-viewer.ts` |
| Sidebar | `apps/desktop/src/renderer/components/sidebar.ts` |
| Form overlay | `apps/desktop/src/renderer/components/form-layer.ts` |
| Annotation overlay | `apps/desktop/src/renderer/components/annotation-layer.ts` |
| Search bar | `apps/desktop/src/renderer/components/search-bar.ts` |
| Status / page-nav bar | `apps/desktop/src/renderer/components/status-bar.ts` |
| Forms (AcroForm) | `packages/core/src/forms/form-manager.ts` |
| Forms (XFA) | `packages/core/src/forms/xfa-*.ts` (35 files) |
| Annotations | `packages/core/src/annotations/annotation-manager.ts` |
| Attachments | `packages/core/src/attachments/attachment-manager.ts` |
| Signatures | `packages/core/src/signatures/signature-manager.ts` |
| Security | `packages/core/src/security/*` |
| 3D | `packages/core/src/3d/*` |
| Conformance | `packages/core/src/conformance/conformance-checker.ts` |
| Structure (tags) | `packages/core/src/structure/structure-manager.ts` |
| OCG layers | `packages/core/src/ocg/ocg-manager.ts` |
| Optional content config | `packages/core/src/ocg/ocg-manager.ts` |
| Metadata + XMP | `packages/core/src/metadata/metadata-manager.ts` |
| Embedded JavaScript | `packages/core/src/javascript/javascript-bridge.ts` |
| Specialized features detector | `packages/core/src/specialized/feature-detector.ts` |
