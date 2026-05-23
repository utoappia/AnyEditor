# PDF Forms — AcroForm + XFA

Two form systems coexist in PDF:

- **AcroForm** — ISO 32000-2 §12.7. Native PDF fields as annotation
  widgets. Each field has a value (`/V`), an appearance stream
  (`/AP`), optional default value (`/DV`), and action triggers
  (`/AA`).
- **XFA** — Adobe XML Forms Architecture. A separate XML-based form
  system embedded in the PDF as a `/XFA` stream. Deprecated by PDF 2.0
  but extremely common in government / banking forms.

Many real-world forms are **hybrid** — AcroForm widgets at the bottom
layer with XFA datasets bound to them at the top. AnyEditor renders
the AcroForm widgets and uses the XFA layer for richer field
metadata + validation + calculation.

## Managers

### `FormManager` — `packages/core/src/forms/form-manager.ts`

Wraps pdf-lib's `PDFForm`. Exposes a clean per-field interface:

```ts
class FormManager {
  getFields(): FormField[]
  setFieldValue(name: string, value: string | boolean | string[]): void
  // … action handlers, font helpers, etc.
}

interface FormField {
  id: string;
  name: string;
  type: 'text' | 'checkbox' | 'radio' | 'dropdown' | 'listbox' | 'button' | 'signature';
  value: string | boolean | string[];
  pageIndex: number;
  rect: { x, y, width, height };
  required: boolean;
  readOnly: boolean;
  options?: string[];        // for dropdown/listbox/radio
  maxLength?: number;
  comb?: boolean;            // /Ff bit 25 — divided into MaxLen cells
  fontSizePt?: number;
  typeface?: string;
  // …action references (validate, format, keystroke, calculate)
}
```

`getFields()` walks pdf-lib's `PDFForm.getFields()` and **merges in**
XFA field values for hybrid forms — if an AcroForm field's `/V` is
empty but the XFA dataset has a binding to it with a value, the
merged field carries that value. The XfaManager caches the lookup.

`setFieldValue(name, value)` dispatches on field type (PDFTextField,
PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList) and calls the
right pdf-lib mutator. Trying to set a text value on a checkbox
throws — explicit dispatch, no silent coercion.

**Every successful `setFieldValue` also sets the AcroForm dict's
`/NeedAppearances` flag to true.** Per ISO 32000-2 §12.7.3, this
tells viewers to regenerate field appearance streams from `/V` on
next open — necessary because pdf-lib's setter doesn't regenerate
`/AP` automatically, and viewers like Adobe Acrobat otherwise show
the cached old appearance until the user clicks the field.

### `XfaManager` — `packages/core/src/forms/xfa-manager.ts`

Reads + writes the XFA template / data / config / layout packets
embedded in `/AcroForm /XFA`. The XFA packet stream is parsed and
held in `templateDom` (a DOM tree of `<field>`, `<subform>`,
`<exclGroup>`, etc.).

Public surface:

```ts
class XfaManager {
  detectVersion(): XfaVersion
  classifyForm(): { kind: 'static-only' | 'dynamic' | 'hybrid'; acroFieldCount: number }
  getFields(): XfaField[]
  writeFieldValue(bindingPath: string, value: string): boolean
  writeFieldValuesBatch(updates: Array<{ bindingPath, value }>): boolean
  readPackets(): XfaPacket[]
  // ... event firing, validation, calculation, submit, etc.
}
```

The 35 files in `forms/xfa-*.ts` implement:
- **xfa-template-parser / -elements** — parse the XFA template XML
- **xfa-data-binding / -data-dom / -data-description** — resolve `<bind>` references between template fields and data DOM
- **xfa-som** — Scripting Object Model — XFA's path-like syntax (`form1.Page1[0].field`) for cross-field references
- **xfa-formcalc/** — FormCalc compiler (ast / lexer / parser / evaluator) for `<calculate>` formulas
- **xfa-javascript-bridge** — minimal JS evaluator for `<event activity="...">` script blocks
- **xfa-locale / xfa-picture** — locale-aware formatting (numbers, dates, currency)
- **xfa-measurements** — unit parsing (`12mm`, `1in`, `36pt`)
- **xfa-validate** — `<validate>` rule application
- **xfa-occur** — min/max occurrence on subforms (dynamic add/remove rows)
- **xfa-form-merge** — merge template + data → rendered form
- **xfa-flow-layout / -layout** — flow-direction layout for dynamic forms
- **xfa-rich-text** — `<value><exData contentType="text/html">` parsing
- **xfa-signatures** — XFA's separate signature mechanism
- **xfa-submit** — `<submit>` element + URL building + form-data encoding (FDF/XFDF/XML/PDF)
- **xfa-canonical** — canonicalisation for digital signing
- **xfa-xml-transform / -xml-walker** — DOM walker utilities
- **xfa-connection-set / -config / -ux / -types / -version / -events / -errors** — supporting modules
- **xfa-barcode** — barcode field rendering

For hybrid forms, the codebase prefers to render the AcroForm widgets
(visible on the page) and use XFA only for validation rules,
calculation triggers, and locale-aware formatting. Truly dynamic XFA
(with `<subform>` `occur` adding rows at runtime) is detected and
flagged in the status bar: `⚠ XFA form (N fields, edit via Form
panel — PDF 2.0 deprecated)`.

## Form rendering — `FormLayer`

`apps/desktop/src/renderer/components/form-layer.ts`.

For each page, an absolutely-positioned `<div class="form-layer">`
overlays the canvas. For each `FormField` on that page, a wrapper
`<div class="form-field">` is positioned at the field's PDF coords
(converted to CSS pixels via the page scale). Inside:

| Field type | DOM element |
|---|---|
| `text` (single-line) | `<input type="text">` |
| `text` (multiline / `/Ff` bit 13 set) | `<textarea>` |
| `text` (comb — bit 25 + maxLength) | N transparent `<input maxlength=1>` cells, one per character position |
| `checkbox` | `<input type="checkbox">` |
| `radio` | One `<input type="radio">` per option, sharing a group name |
| `dropdown` | `<select>` with options |
| `listbox` | `<select size>` with `multiple` if /Ff bit 22 |
| `button` | Transparent overlay (let pdfjs render the visual; capture clicks) |
| `signature` | Click-to-sign hotspot |

The form-layer reads `f.fontSizePt`, `f.typeface`, `f.hAlign`,
`f.fontColor`, etc. from the FormField record and styles the input
accordingly — so the editable input matches the on-page appearance.

### The "appearance passthrough" pattern

For an unfilled or unfocused field, we want the user to see the PDF's
own appearance stream (`/AP /N`) rendered on the canvas. The HTML
`<input>` overlays that area but starts with `background:
transparent`. On focus, the background flips to `#e7eef9` (so the
text cursor is visible against a solid background, not competing with
canvas pixels).

Once the user has interacted (i.e. value differs from the original),
the background stays solid even after blur — because the
canvas-rendered `/AP` is stale and would show through.

### Value-commit flow

User types into a text field → input fires `'input'` events (which
the form-layer uses for error-clearing) → on `'change'` (typically
fired by blur), the form-layer:

1. Runs `/AA /V` (validate) action if present:
   ```ts
   const result = await this.onValidate?.(f.name, inp.value, f.validateAction);
   if (result?.ok === false) showFieldError(wrap, result.message);
   ```
2. Runs `/AA /F` (format) action if present:
   ```ts
   const formatted = this.onFormat?.(f.name, inp.value, f.formatAction);
   if (formatted !== undefined) inp.value = formatted;
   ```
3. Fires `onChange(name, value)` → App's `handleFormChange` →
   `formManager.setFieldValue` → pdf-lib field `/V` updated.

The critical path is the `change` event. If the user types and hits
Cmd+S before blurring, `change` hasn't fired yet — App.saveFile
explicitly **blurs the active element** before serializing, so
in-flight typing gets committed:

```ts
const active = document.activeElement as HTMLElement | null;
if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
  active.blur();
  await Promise.resolve();   // microtask: lets the change listener run
}
```

### `/AA` action support

The full `/AA` set (Additional Actions, ISO 32000 §12.6.4 / Table
194):

| Action | When | Implemented |
|---|---|---|
| `/E` (Enter) | Cursor enters field | partial |
| `/X` (Exit) | Cursor leaves field | partial |
| `/D` (Down) | Mouse down inside field | — |
| `/U` (Up) | Mouse up | — |
| `/Fo` (Focus) | Receive keyboard focus | — |
| `/Bl` (Blur) | Lose focus | — |
| `/F` (Format) | Render the field value for display | ✓ |
| `/V` (Validate) | Value changed, validate | ✓ |
| `/C` (Calculate) | Trigger calc chain | ✓ (via FormManager.runCalculate) |
| `/K` (Keystroke) | Per-keystroke filter | ✓ (numeric-only via `beforeinput`) |

The Validate / Format / Keystroke / Calculate handlers come from
`FormManager.getFields()` — each FormField carries the parsed
JavaScript code as `{ type, code }` records for the calling
PDFViewer to dispatch.

### Calculate chain

`/AcroForm /CO` lists the calculation order. When any field with a
`/AA /C` action is committed, FormManager runs the calculations in
order. We support the canonical Acrobat functions (`AFSimple_Calculate`,
`AFRange_Validate`, etc.) without running arbitrary JavaScript.
Custom JS is matched against known patterns and the result is the
intent of the formula, not a literal interpretation.

## XFA-specific UI

The sidebar has a "Form" tab that, for hybrid/dynamic XFA forms,
shows a tree of XFA fields keyed by binding path. Editing here calls
`xfaManager.writeFieldValue(bindingPath, value)`. The XFA datasets
get updated and (for hybrid) the corresponding AcroForm field gets
synced too.

For XFA-only ("dynamic") forms, the on-page render falls back to the
PDF's static layout — only the AcroForm widgets get the editable
overlay. The XFA template's dynamic rules (occur, layout flow) are
detected and reported via status bar but not rendered.

## Saving with forms

`App.saveFile()` flow specific to forms:

1. **Blur active input** so pending typing commits via `change`
2. `annotationManager.serializeToDocument()` — writes annotation
   `/Annots` arrays
3. `form.updateFieldAppearances()` — regenerates `/AP` streams for
   every field whose `/V` changed since load
4. Build `modifiedRefs` for incremental save: page refs + catalog
   ref + AcroForm root + every form field ref + every widget
   annotation ref (so the new `/V` + `/AP` appear in the appended xref)
5. `saveIncremental(modifiedRefs)` writes the appended objects + new
   xref + trailer with `/Prev` pointing to the original startxref
6. For XRef-stream sources (`startxref` points at an indirect object,
   not the `xref` keyword), fall through to full `save()` instead —
   Preview can't parse the resulting hybrid file otherwise.

## Form submit (XFA `<submit>`)

XFA forms can have submit buttons that POST form data to a URL. The
encoding can be FDF, XFDF, URL-encoded, XML, or PDF. Our XfaManager
parses the submit target + format from the `<submit>` element, then
the App's `handleXfaSubmit` callback:

1. Builds the encoded form data (delegated to `xfa-submit.ts`)
2. Constructs an HTTP POST request via `fetch`
3. Surfaces the result in a status message

Failed submits leave the form dirty for retry. We don't bake the
submission into the document (per spec the form continues to be
editable after submission).

## Known gaps

- **Dynamic XFA layout** — fields whose `<occur min=0 max=-1>` adds
  rows at runtime aren't reflowed. The static layout from the
  template is shown.
- **XFA rich-text rendering** — `<exData contentType="text/html">`
  field contents are parsed but rendered as plain text in inputs;
  the page canvas still shows the `/AP` appearance (which Adobe
  Reader rendered from rich text on load).
- **XFA scripts beyond canonical patterns** — arbitrary JavaScript in
  `<script contentType="application/x-javascript">` events isn't
  evaluated. We match known Acrobat helpers and infer intent.
- **Signature fields** — clicking surfaces our sign dialog; the
  signing flow itself runs through `signatures/signature-manager.ts`
  with hardware-token (PKCS#11) and software (PKCS#12) backends.

## Reference

`packages/core/src/types.ts` defines `FormField`, `FormFieldType`,
`FormFieldAction`, etc. Cross-reference for what's available on
each field.
