# Annotations

PDF annotations are non-rendered objects layered on top of pages —
text highlights, sticky notes, free-text overlays, shapes, ink, etc.
ISO 32000-2 §12.5 defines the type system; we implement the read +
write + edit surface for most subtypes.

## Pieces

| Layer | Where | Role |
|---|---|---|
| Model | `packages/core/src/annotations/annotation-manager.ts` | Maintains an `Annotation[]` array; serializes to/from pdf-lib's PDFDocument |
| Overlay (DOM) | `apps/desktop/src/renderer/components/annotation-layer.ts` | Per-page absolute-positioned `<div>` overlays the canvas, draws + handles interaction |
| Drawing | `pdf-viewer.ts` | Mouse tracking when a draw tool is active |
| Subtype writers | `packages/core/src/annotations/annotation-writers.ts` | Per-subtype /Annot dictionary builders |
| Appearance streams | `packages/core/src/annotations/appearance-streams.ts` | /AP /N content stream generation |

## Subtypes supported

The AnnotationType union covers most of ISO 32000-2 Table 169:

- **Text-markup**: Highlight, Underline, Strikethrough, Squiggly
- **Text** (sticky note)
- **FreeText** (text overlay rendered to page)
- **Ink** (freehand drawing)
- **Square**, **Circle**
- **Line** with optional /LE line endings
- **Polygon**, **PolyLine**
- **Stamp** (with built-in stamps + custom image stamps)
- **Caret** (insertion-point markup)
- **FileAttachment**
- **Link** (with /Dest or /A action — typically GoTo or URI)
- **Sound**, **Movie**, **Screen** — read-only (multimedia path)
- **Widget** — used by `FormLayer`, not annotation-layer
- **Watermark**

## The `Annotation` interface

```ts
interface Annotation {
  id: string;
  type: AnnotationType;
  pageIndex: number;
  rect: { x, y, width, height };          // PDF user coords (origin bottom-left)
  color?: string;                          // hex like '#FFFF00'
  opacity?: number;                        // 0..1
  contents?: string;                       // popup / note body
  author?: string;
  subject?: string;
  createdAt: Date;
  modifiedAt: Date;
  // subtype-specific:
  quadPoints?: number[][];                 // text-markup quads
  inkLists?: number[][][];                 // ink strokes
  vertices?: number[][];                   // polygon/polyline
  lineEndings?: [string, string];          // Line /LE
  strokeStyle?: 'solid' | 'dashed' | 'dotted';
  caretSymbol?: 'None' | 'P';
  // …
}
```

The `id` is internal (UUID). Each annotation maps 1:1 to a PDF
`/Annot` dictionary in pdf-lib's document when serialized.

## Lifecycle

### Load

`AnnotationManager.importFromPdfjs(pdfjsDoc)` walks pdfjs's parsed
annotation objects (which include the file's existing annotations)
and converts each to our `Annotation` shape. Stored in
`this.annotations: Map<id, Annotation>`.

For loaded annotations we set `imported = true` so writers can choose
to leave them in-place rather than re-emit them (preserves /AP
appearance streams etc.).

### Display

`PDFViewer` creates an `AnnotationLayer` per page. On
`refreshAnnotationOverlay()`, App pushes the relevant
annotation array to the viewer:

```ts
this.viewer.setAnnotations(this.annotationManager.getAllAnnotations());
```

Each layer renders its annotations as SVG / DOM elements:

| Subtype | DOM |
|---|---|
| Highlight / Underline / Strikethrough / Squiggly | SVG `<path>` per quad in `quadPoints` |
| FreeText | Positioned `<div>` with text content + font styles |
| Ink | SVG `<path>` with smoothed curves between ink points |
| Square / Circle / Line / Polygon | SVG primitives |
| Text (sticky note) | Small icon at rect origin; click opens popup |
| Stamp | `<img>` from /AP /N's rendered image, or fallback icon |
| Link | Invisible `<a>` covering the rect — click triggers handler |
| FileAttachment | Paperclip icon |

### Edit

Clicking an annotation:
- Selects it: `viewer.selectAnnotation(id)` fires onAnnotationSelect
  → App tracks `selectedAnnotationId`
- Shows selection handles (8 resize grips around the bounding rect)
- Style panel in sidebar updates to the selected annotation's
  style (color, opacity, width, etc.)

Dragging the body moves it; dragging a handle resizes. Both fire
`onAnnotationGeometryChange(id, rect, extra)` which calls App's
`handleAnnotationGeometryChange` → updates the annotation's
geometry via `annotationManager.updateAnnotation(id, {...})`.

Double-click on a Text (sticky note) opens the note popup; on a
FreeText opens the inline text editor.

### Draw

Selecting a draw tool (highlight, ink, square, etc.) puts the
viewer in draw mode. Mouse events on the page canvas are captured;
on mouse-up, `onAnnotationDraw(action)` fires with the new
annotation data. App's `handleAnnotationDraw`:

```ts
const ann = this.annotationManager.addAnnotation({
  type, pageIndex, rect, color, opacity, …
});
this.history.push({ /* undo/redo command */ }, false);
this.refreshAnnotationOverlay();
this.isDirty = true;
```

The new annotation is pushed to history as a command — undo removes
it, redo re-adds.

### Save

`App.saveFile` calls `annotationManager.serializeToDocument({ tagged,
structureManager })` before pdf-lib serializes. This walks
`annotations` and:
1. For each new (non-`imported`) annotation, builds a `/Annot` dict
   via the subtype writer in `annotation-writers.ts`
2. Builds an appearance stream `/AP /N` for the visible state
3. Appends the new annotation to its page's `/Annots` array
4. If `tagged` is true, tags it in `/StructTreeRoot` for accessibility

For modified annotations (geometry / color / contents changed), the
existing `/Annot` dict gets updated in place — the field's pdf-lib
ref stays the same, so the incremental save picks it up as a
modified ref and writes the new dict to the appended objects.

## Tool styles

`App.toolStyles` holds per-tool defaults:

```ts
{
  highlight:     { color: '#FFFF00', opacity: 0.4, width: 1, fontSize: 0 },
  underline:     { color: '#00FF00', opacity: 1,   width: 1, fontSize: 0 },
  strikethrough: { color: '#FF0000', opacity: 1,   width: 1, fontSize: 0 },
  squiggly:      { color: '#00FF00', opacity: 1,   width: 1, fontSize: 0 },
  note:          { color: '#FFCC00', opacity: 1,   width: 0, fontSize: 0 },
  freetext:      { color: '#000080', opacity: 1,   width: 0, fontSize: 14 },
  ink:           { color: '#FF0000', opacity: 1,   width: 2, fontSize: 0 },
  …
}
```

The sidebar's tool-style panel reads + writes these. Changes apply to
the **next** annotation drawn — existing annotations retain their
own styles.

For selected annotations, `applySelectedAnnotationStylePatch(patch)`
writes the new style values to the selected annotation and refreshes
the overlay.

## Per-line text markup

For multi-line text selections (e.g. highlighting a paragraph that
spans 5 lines), the highlight annotation gets per-line quads in
`/QuadPoints`. The annotation-layer renders one SVG `<path>` per
quad:

```
QuadPoints = [
  [x1, y1, x2, y2, x3, y3, x4, y4],   // line 1: 4 corners of the quad
  [x1, y1, x2, y2, x3, y3, x4, y4],   // line 2
  ...
]
```

Each quad is a 4-corner polygon: top-left, top-right, bottom-left,
bottom-right (PDF convention — careful, some tools use a different
corner order).

## Ink smoothing

Freehand ink uses Catmull-Rom spline interpolation between captured
mouse points to produce smooth curves. The raw ink points are stored
in `/InkList` (a list of stroke arrays); the SVG `<path>` `d`
attribute is computed at render time so the smoothing is purely
visual — saved `/InkList` always carries the raw coordinates.

## Tagged annotations

When `serializeToDocument({ tagged: true, structureManager })` runs,
each annotation gets a structure element entry pointed at by its
`/StructParents` page entry. This is required for PDF/UA conformance
— without it, screen readers won't announce annotations.

The structure manager handles `/StructTreeRoot` + `/ParentTree`
construction. Roles default to `/Annot` but can be overridden via
the annotation's `structureRole` property (e.g. `/Caption`).

## Popup / Reply chains

Some annotations have a `/Popup` reference to a separate `/Popup`
annotation that displays the comment text on demand. We handle this
transparently — the popup contents live on the parent annotation's
`contents` field, and the renderer shows the popup overlay on demand.

Reply threads (`/IRT`) are read for display but the create-reply UI
isn't fully wired yet — clicking a note opens the popup for the
parent only.

## Known gaps

- Stamp gallery is small (a few built-ins + the image-stamp path).
  Acrobat-equivalent custom-stamp library import isn't done.
- 3D annotations (subtype /3D) go through `three-d/three-d-annotation-manager.ts`
  in a different flow — see [3d-models.md](3d-models.md).
- Sound / Movie / Screen annotations are read-only.
- Some advanced action targets in /Link annotations (named actions,
  embedded files, JavaScript) work via the action manager but aren't
  surfaced in the UI for editing.
