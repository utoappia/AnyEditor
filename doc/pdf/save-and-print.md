# PDF Save and Print

How the PDF format implements `save` and `print` from the
`EditorView` interface. For the format-agnostic command dispatch
that delivers Cmd+S etc. to the active view, see
[../menu-and-commands.md](../menu-and-commands.md).

## Save

### Path resolution

`App.saveFile()` first checks `currentFilePath`:
- If set, save in place (no dialog)
- If null, fall through to `saveFileAs()` which prompts

`currentFilePath` is set during `loadDocument(bytes, path, name)`
when path is provided. Drag-drop in modern Electron strips
`file.path` for security; we recover it via
`webUtils.getPathForFile(file)` (Electron 32+) in the drop handler.

### Pre-serialize hooks

Before pdf-lib writes anything:

```ts
// 1. Blur focused input so in-flight typing fires the form-layer's
//    `change` event and reaches FormManager.
const active = document.activeElement as HTMLElement | null;
if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
  active.blur();
  await Promise.resolve();
}

// 2. Serialize annotations into /Annots arrays + tag in /StructTreeRoot
this.annotationManager?.serializeToDocument({
  tagged: true,
  structureManager: this.structureManager,
});

// 3. Regenerate /AP appearance streams for any field whose /V changed
//    so viewers don't show stale text
try { this.documentModel.getDocument().getForm().updateFieldAppearances(); }
catch (e) { console.warn(e); }
```

The `updateFieldAppearances()` step is **critical** for save
correctness. Adobe Acrobat honours `/NeedAppearances=true` only on
focus; until the user clicks a field, it displays the cached `/AP`.
Without regeneration, the previous text shows through.

### Incremental vs full save

```ts
try {
  // 1. Collect every ref that may have been mutated
  const modifiedRefs = doc.getPages().map((p) => p.ref);
  if (catalogRef) modifiedRefs.push(catalogRef);
  const form = doc.getForm();
  const acroFormRef = form.acroForm?.ref;
  if (acroFormRef) modifiedRefs.push(acroFormRef);
  for (const f of form.getFields()) {
    const ref = f.acroField?.ref;
    if (ref) modifiedRefs.push(ref);
    for (const w of f.acroField?.getWidgets?.() ?? []) {
      if (w.ref) modifiedRefs.push(w.ref);
    }
  }
  // 2. Try incremental
  bytes = await documentModel.saveIncremental(modifiedRefs);
} catch (e) {
  // 3. Fall back to full save
  bytes = await documentModel.save();
}
```

#### Incremental save mechanics

`PDFDocumentModel.saveIncremental(modifiedRefs)` writes:

```
[original bytes]
[any newly-added or modified indirect object]
[any other newly-allocated indirect object (collected by scanning
 ctx.enumerateIndirectObjects for refs not in originalRefs)]
xref
0 1
0000000000 65535 f
<obj_num> <count>
<offset> <gen> n
…
trailer
<<
  /Size <newSize>
  /Prev <originalStartXref>
  /Root <fromCtx.trailerInfo.Root>
  /Info <fromCtx.trailerInfo.Info>
  /ID <fromCtx.trailerInfo.ID>     ← prefer pdf-lib parse; regex misses binary `]`
>>
startxref <newXrefStart>
%%EOF
```

The trailer entries come from `ctx.trailerInfo` (which pdf-lib parses
even for XRef-stream sources, where the regex-based fallback would
return null). The `/ID` parse must use pdf-lib's because the regex
fallback truncates at any `]` byte in the binary literal strings.

#### Bail-out: XRef-stream sources

When the original `startxref` points to an indirect object (XRef
stream) rather than the `xref` keyword, we fall back to the full
pdf-lib save. The classic-xref + XRef-stream hybrid output is
technically valid per ISO 32000-1 §7.5.8.4 but Preview and some
Acrobat versions refuse to parse it.

```ts
const peek = decodeLatin1(originalBytes.subarray(origStartXref, origStartXref + 64));
const looksStream = /^\s*\d+\s+\d+\s+obj/.test(peek);
if (looksStream && !classic) return this.save();
```

#### Full save

`documentModel.save()` calls pdf-lib's `PDFDocument.save()`. Output:
- Single XRef stream at end (pdf-lib's default)
- No `/Prev` chain
- Full layout possibly reordered (objects coalesced)
- Larger byte size than incremental for small changes (no original
  prefix reuse)

### Save flow summary

```
saveFile()
  └─ blur focused input
  └─ annotationManager.serializeToDocument()
  └─ form.updateFieldAppearances()
  └─ try saveIncremental(refs)
       └─ if origStartXref points at xref stream → return this.save()
       └─ append modified+new objects
       └─ write classic xref + trailer + /Prev
  └─ catch → save() (full)
  └─ electronAPI.saveFile(currentFilePath, bytes)
  └─ statusBar.setStatus('Saved')
  └─ isDirty = false
```

## Print

### Why not `window.print()`

The first iteration used `window.print()` on the tab renderer. The
output had two problems:

- Left side of page 1 was clipped (rendered canvas was wider than
  print page after sidebar was `display: none`'d for print)
- Trailing blank page (viewer-scroll's extra height past the last
  page break)

`window.print()` snapshots the renderer's HTML DOM. Our HTML doesn't
map 1:1 to print page boundaries.

### Current path: hidden print window + `webContents.print`

`App.print()` serializes the PDF (so the user's edits print) and
sends bytes to main:

```ts
const bytes = await this.documentModel.save();
await window.electronAPI.print(bytes);
```

Main spawns a small, dedicated `BrowserWindow` that loads
`print.html` (a renderer entrypoint at
`src/renderer/print/index.ts`). That renderer uses **pdfjs** —
already a project dependency — to draw each PDF page to its own
`<canvas>` at `96/72` scale (CSS px ↔ PDF user units). The HTML
applies `@page { size: auto; margin: 0 }` so Chromium's print engine
picks paper size per page from each canvas's dimensions, with
`page-break-after: always` separating pages.

Once the renderer signals `print:ready`, main calls:

```ts
await win.webContents.print({ silent: false, printBackground: true });
```

`webContents.print({ silent: false })` is Electron's cross-platform
wrapper around each OS's native print dialog:

- **macOS** → `NSPrintPanel` (sheet attached to the print window)
- **Windows** → `PrintDlgEx`
- **Linux** → `GtkPrintOperation`

All three give the user printer choice, page range, copies,
orientation, and (on macOS) the "PDF ▸ Save as PDF" submenu — the
same dialog Preview would have shown, without Preview being in the
picture. Because we're rendering through pdfjs and not relying on
Chromium's built-in PDF plugin (which Electron does **not** ship),
page geometry stays faithful: no left-edge clipping, no trailing
blank page.

The print window itself is small (600×80) and visible — macOS
requires the parent window to be on-screen for the native print
sheet to attach. After the dialog closes (or after the user
cancels), the window is destroyed.

### No-printer modal

`NSPrintPanel` on macOS bails out when zero printers are
enumerated, so `webContents.print` immediately calls its callback
with `success: false, failureReason: /no printers? available/i` and
no dialog is shown. (Chromium's `PrintingContextMac::AskUserForSettings`
short-circuits in that case — Electron doesn't expose a way around
it.)

When that happens we surface the state instead of silently swapping
in a save dialog. A modal message box appears:

> **No printer detected**
> No printer is configured on this system, so the print dialog
> cannot be shown. Would you like to save the document as a
> flattened PDF instead?
>
> [Save as PDF…] [Cancel]

If the user picks Save as PDF, main calls
`webContents.printToPDF` on the print window (so the output matches
what would have been printed: pdfjs-rendered canvases, one per
page) and writes the bytes to the user's chosen location via
`dialog.showSaveDialog`. If they cancel, nothing is written and the
print window is destroyed.

### Print CSS

The PDF print path uses its own minimal `print.html`, so the main
tab renderer's `@media print` rules are no longer involved in PDF
printing. Those rules remain in `main.css` for the future case
where non-PDF formats (text or image tabs hitting Cmd+P) use
`window.print()` on the tab renderer directly.

## Save correctness checklist

These were the bugs that took multiple fixes; the fixes added up to
the current correct flow:

1. **`webUtils.getPathForFile`** for drag-drop path recovery → Save
   writes back to source file instead of prompting
2. **Blur before serialize** → in-flight typing reaches FormManager
3. **`updateFieldAppearances()` before save** → Acrobat shows current
   value on first open, not the cached `/AP`
4. **Include field refs in `modifiedRefs`** → incremental save
   actually picks up `/V` changes
5. **Set `/NeedAppearances=true`** on every setFieldValue → viewers
   honour our `/V` over the cached `/AP`
6. **`ctx.trailerInfo` for incremental trailer** → XRef-stream
   sources get a valid `/Root` / `/Info`
7. **`/ID` from pdf-lib not regex** → trailer `/ID` arrays don't
   truncate at binary `]` bytes
8. **Bail to full save for XRef-stream sources** → Preview can read
   the output

If you're debugging a "save doesn't work" report, check each of
these against the saved file:

```bash
node -e "
const fs = require('fs');
const buf = fs.readFileSync('OUTPUT.pdf');
const s = buf.toString('latin1');
console.log('size:', buf.length);
console.log('NeedAppearances:', /NeedAppearances/.test(s));
console.log('Root in trailer:', /trailer[\s\S]*?\/Root\s+\d+\s+\d+\s+R/.test(s.slice(-2000)));
console.log('/AP count appended:', (s.slice(-50000).match(/\/AP\s*<</g) || []).length);
"
```

…and re-open the output in the same App; the `formManager.getFields()`
result should carry the new values.

## Related operations

The File menu also has these PDF-specific operations (handled by the
frame's App, not forwarded as `runViewCommand`):

- **Export Encrypted…** — `App.exportEncrypted()` → prompt for
  user / owner password → main's `app:encryptPdf` IPC → writes
  AESV3 / AESV4 output. See [security.md](security.md).
- **Export as Flat PDF…** — `App.exportFlat()` → flatten annotations
  + form fields into the page content streams → save. Useful for
  delivering a "filled" PDF that doesn't require viewer support for
  forms/annotations.
- **Security → Upgrade to LTV (PAdES-B-LT)…** — adds DSS with embedded
  certs + OCSP + CRL to an existing signature. See
  [security.md](security.md).
- **Security → Add Document Timestamp…** — appends a DTS signature
  covering the whole prior document.
