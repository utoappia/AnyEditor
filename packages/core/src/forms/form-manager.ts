import {
  PDFDocument, PDFTextField, PDFCheckBox, PDFDropdown, PDFRadioGroup, PDFButton, PDFOptionList,
  PDFArray, PDFBool, PDFDict, PDFName, PDFNumber, PDFString, type PDFRef,
} from 'pdf-lib';
import { PDFDocumentModel } from '../parser/document-model';
import type { FormField, FormFieldType } from '../types';
import { XfaManager } from './xfa-manager';

/**
 * /MK appearance-characteristics dict per ISO 32000-2:2020 §12.5.6.19
 * Table 197. Lives on a widget annotation and controls how the widget
 * is drawn (rotation, border + background colour, button captions and
 * icons, icon-fit, text-position relative to icon).
 */
export interface MKAppearance {
  /** /R — rotation 0/90/180/270 (default 0). Counter-clockwise. */
  rotation?: 0 | 90 | 180 | 270;
  /** /BC — border colour. Length 0 (transparent), 1 (gray), 3 (RGB), 4 (CMYK). */
  borderColor?: number[];
  /** /BG — background colour. Same shapes as BC. */
  backgroundColor?: number[];
  /** /CA — normal caption (button). */
  normalCaption?: string;
  /** /RC — rollover caption. */
  rolloverCaption?: string;
  /** /AC — alternate (down) caption. */
  alternateCaption?: string;
  /** /I — normal icon: ref to a form XObject. */
  normalIcon?: PDFRef;
  /** /RI — rollover icon. */
  rolloverIcon?: PDFRef;
  /** /IX — alternate icon. */
  alternateIcon?: PDFRef;
  /**
   * /IF — icon-fit dict: SW (always/bigger/smaller/never),
   * S (anamorphic / proportional), A [horiz vert] in 0..1,
   * FB (fit on bounds).
   */
  iconFit?: {
    sw?: 'A' | 'B' | 'S' | 'N';
    s?: 'A' | 'P';
    align?: [number, number];
    fb?: boolean;
  };
  /**
   * /TP — text-position relative to icon (§12.5.6.19 Table 198):
   * 0 = no icon (caption only), 1 = no caption (icon only),
   * 2 = caption below icon, 3 = caption above icon,
   * 4 = caption to the right of icon, 5 = caption to the left of icon,
   * 6 = caption overlaid on icon.
   */
  textPosition?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
}

/**
 * XFA detection result. PDF 2.0 deprecated XFA in Annex K; conforming
 * processors aren't required to render it. Many real-world forms (especially
 * from Adobe LiveCycle / Designer) ship as XFA-only — the page contains
 * only a "Please wait…" stub and the actual form is generated at runtime
 * by Adobe Reader's XFA engine. Detecting this lets us tell users why
 * their form fields aren't rendering.
 */
export interface XfaInfo {
  /** True if the catalog /AcroForm has an /XFA entry. */
  present: boolean;
  /**
   * 'dynamic'  — XFA-only form; the page typically contains only the
   *              "Please wait…" stub and the real UI is XFA-generated.
   * 'hybrid'   — XFA + AcroForm /Fields both present; the AcroForm side
   *              renders normally, the XFA template/datasets are extra.
   * 'static-only' — /AcroForm has no /XFA entry. This is the normal case.
   */
  kind: 'dynamic' | 'hybrid' | 'static-only';
  /**
   * /NeedsRendering catalog flag (§12.7.8). Adobe sets this when the file
   * uses dynamic XFA. A value of true is a strong signal that the page
   * content is the "Please wait…" stub.
   */
  needsRendering: boolean;
  /** Number of AcroForm /Fields entries (for the hybrid case). */
  acroFieldCount: number;
}

export class FormManager {
  constructor(private model: PDFDocumentModel) {}

  /**
   * Detect XFA presence in the catalog /AcroForm. Returns kind=='static-only'
   * for normal AcroForm-only files; 'dynamic' for XFA-only; 'hybrid' when
   * both are present.
   *
   * Detection heuristics (in priority order):
   *   1. /AcroForm /XFA stream/array — explicit XFA, the standard location.
   *   2. /NeedsRendering=true + zero AcroForm fields + zero widget annots —
   *      dynamic XFA where Adobe Reader generates the UI at runtime. Many
   *      LiveCycle-authored forms strip /XFA from the catalog at PDF/A-3
   *      conversion time but still rely on this flag.
   */
  getXfaInfo(): XfaInfo {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
    const acroFormRef = get(doc.catalog, '/AcroForm');
    const acroForm = acroFormRef ? lookup(acroFormRef) : null;
    const xfa = acroForm?.entries ? lookup(get(acroForm, '/XFA')) : null;
    const explicitXfa = !!xfa;
    const fieldsArr = acroForm?.entries ? lookup(get(acroForm, '/Fields')) : null;
    const acroFieldCount = (fieldsArr as any)?.array?.length ?? 0;
    // Count "real" interactive fields (anything that isn't a /FT /Sig
    // signature widget). When we sign a dynamic-XFA PDF we add a Sig
    // field for the visible signature, but the form content is still
    // XFA-only — without this distinction the post-sign reload would
    // flip the kind from 'dynamic' to 'hybrid' and our renderer would
    // hide the dynamic-XFA overlay, leaving only the "Please wait…"
    // stub visible.
    let nonSigFieldCount = 0;
    try {
      const arr = (fieldsArr as any)?.array ?? [];
      for (const ref of arr) {
        const fld = lookup(ref);
        const ft = String(get(fld, '/FT') ?? '').replace(/^\//, '');
        if (ft !== 'Sig') nonSigFieldCount++;
      }
    } catch {}
    const needsRendering = String(get(doc.catalog, '/NeedsRendering') ?? 'false').toLowerCase() === 'true';

    // Count widget annotations across all pages — signals real visible form
    // controls even when /AcroForm /Fields is empty.
    let widgetCount = 0;
    try {
      for (const page of doc.getPages()) {
        const annotsRef = page.node.entries().find(([k]: any[]) => k.toString() === '/Annots')?.[1];
        const annots = annotsRef ? lookup(annotsRef) : null;
        if (!(annots as any)?.array) continue;
        for (const a of (annots as any).array) {
          const d = lookup(a);
          const subtype = String(get(d, '/Subtype') ?? '').replace(/^\//, '');
          if (subtype === 'Widget') widgetCount++;
        }
      }
    } catch {}

    let kind: XfaInfo['kind'];
    let present: boolean;
    if (explicitXfa) {
      present = true;
      kind = nonSigFieldCount > 0 ? 'hybrid' : 'dynamic';
    } else if (needsRendering && acroFieldCount === 0 && widgetCount === 0) {
      // Strong inferred-XFA signal: the catalog says "needs rendering" but
      // there are zero static form controls. The Adobe XFA engine is the
      // only thing that would draw fields here.
      present = true;
      kind = 'dynamic';
    } else if (this.hasXfaPacketsInRawBytes()) {
      // Some authoring tools (Anark, LiveCycle 2014+) store XFA as standalone
      // indirect objects rather than under /AcroForm/XFA. The pdf-lib
      // catalog walk misses these, but a raw-byte scan finds them.
      present = true;
      kind = nonSigFieldCount > 0 ? 'hybrid' : 'dynamic';
    } else {
      present = false;
      kind = 'static-only';
    }
    return { present, kind, needsRendering, acroFieldCount };
  }

  /**
   * Probe: does the document have XFA packets accessible via XfaManager
   * (which inflates streams + scans for /XFA arrays)? Used as a fallback
   * when the catalog's /AcroForm doesn't have /XFA but the file is
   * XFA-bound via standalone indirect objects (Anark, LiveCycle 2014+).
   */
  private hasXfaPacketsInRawBytes(): boolean {
    try {
      if (!this._xfaProbed) {
        this._xfaProbed = true;
        this._xfaManagerCache = new XfaManager(this.model);
      }
      if (!this._xfaManagerCache) return false;
      const packets = this._xfaManagerCache.readPackets();
      return packets.some((p: any) => p.name === 'datasets' || p.name === 'template');
    } catch {
      return false;
    }
  }

  getFields(): FormField[] {
    const doc = this.model.getDocument();
    const form = doc.getForm();
    const fields = form.getFields();

    // Pre-fetch XFA values keyed by SOM-style binding path, so any AcroForm
    // field whose /V is empty (e.g. rich-text fields that pdf-lib throws on,
    // or fields whose data lives in <xfa:datasets>) can borrow the XFA
    // value. Order-preserved: when multiple XFA fields share a path
    // (repeated subforms), they're matched to AcroForm by occurrence index.
    const xfaByPath = this.collectXfaValuesByPath();
    const xfaIndexCounters = new Map<string, number>();

    // Per-field try/catch — pdf-lib throws RichTextFieldReadError for XFA
    // rich-text fields, which would otherwise abort the entire form
    // enumeration (and thus the document load). Skip such fields with a
    // warning so the rest of the form (and downstream features like
    // /3D annotation detection) can still be processed.
    const out: FormField[] = [];
    for (const field of fields) {
      try {
        const widgets = field.acroField.getWidgets();
        const widget = widgets[0];
        const rect = widget?.getRectangle() ?? { x: 0, y: 0, width: 0, height: 0 };
        const pageRef = widget?.P();
        let pageIndex = 0;
        if (pageRef) {
          const pages = doc.getPages();
          pageIndex = pages.findIndex((p) => p.ref === pageRef);
          if (pageIndex === -1) pageIndex = 0;
        }

        let type: FormFieldType = 'text';
        let value: string | boolean | string[] = '';
        let options: string[] | undefined;

        if (field instanceof PDFTextField) {
          // Use textArea for multi-line text fields so the renderer
          // produces a <textarea> with top-aligned text and word
          // wrapping, instead of a single-line <input> whose value
          // gets vertically centered in a tall row.
          type = field.isMultiline() ? 'textArea' : 'text';
          try {
            value = field.getText() ?? '';
          } catch (e) {
            // Rich-text fields throw RichTextFieldReadError. Try the XFA
            // datasets path next; many LiveCycle/Anark forms keep the
            // visible value in <xfa:datasets> instead of /V.
            value = '';
          }
        } else if (field instanceof PDFCheckBox) {
          type = 'checkbox';
          value = field.isChecked();
        } else if (field instanceof PDFDropdown) {
          type = 'dropdown';
          value = field.getSelected();
          options = field.getOptions();
        } else if (field instanceof PDFRadioGroup) {
          type = 'radio';
          value = field.getSelected() ?? '';
          options = field.getOptions();
        }

        // Capture per-option widget rectangles for radio groups so the
        // renderer can place each radio button at its own position rather
        // than cramming all options into the first widget's tiny rect.
        let radioWidgetRects: FormField['radioWidgetRects'];
        if (field instanceof PDFRadioGroup) {
          radioWidgetRects = widgets.map((wg) => {
            const r = wg.getRectangle();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
          });
        } else if (field instanceof PDFButton) {
          type = 'button';
        } else if (field instanceof PDFOptionList) {
          type = 'listbox';
          value = field.getSelected();
          options = field.getOptions();
        }

        // Borrow XFA value when AcroForm value is empty.
        const acroFormName = field.getName();
        const xfaPath = this.acroFormNameToXfaPath(acroFormName);
        if (xfaPath && (value === '' || value === undefined ||
            (Array.isArray(value) && value.length === 0))) {
          const candidates = xfaByPath.get(xfaPath);
          if (candidates && candidates.length > 0) {
            const occ = xfaIndexCounters.get(xfaPath) ?? 0;
            const xfaVal = candidates[Math.min(occ, candidates.length - 1)];
            xfaIndexCounters.set(xfaPath, occ + 1);
            if (xfaVal !== undefined && xfaVal !== '') {
              if (type === 'checkbox') value = xfaVal === '1' || xfaVal === 'true';
              else if (type === 'listbox') value = [xfaVal];
              else value = xfaVal;
            }
          }
        }

        // Capture text-field /AA scripts — V (Validate), F (Format),
        // K (Keystroke), C (Calculate). Acrobat puts most of these on
        // the field-level dict, but some forms attach them to the
        // widget instead — we fall through to the widget for any slot
        // that's empty at the field level.
        const validateAction = this.parseFieldAction(field.acroField.dict, '/AA', 'V');
        const formatAction = this.parseFieldAction(field.acroField.dict, '/AA', 'F');
        const keystrokeAction = this.parseFieldAction(field.acroField.dict, '/AA', 'K');
        const calculateAction = this.parseFieldAction(field.acroField.dict, '/AA', 'C');

        // /F annotation-flag bits per PDF 32000-2 §12.5.3 Table 165:
        //   bit 1 (1) Invisible — never render
        //   bit 2 (2) Hidden    — never render or print
        //   bit 6 (32) NoView   — render-on-print only (hide in UI)
        // We treat any of these as "don't render in the UI". The
        // Hide / Show button click can flip this off later.
        const widgetFlags = (() => {
          const w = widgets[0];
          if (!w?.dict) return 0;
          const fEntry = w.dict.entries().find(([k]) => k.toString() === '/F')?.[1];
          if (!fEntry) return 0;
          const n = typeof (fEntry as any).asNumber === 'function'
            ? (fEntry as any).asNumber()
            : Number(String(fEntry));
          return Number.isFinite(n) ? n : 0;
        })();
        const initiallyHidden = (widgetFlags & 1) !== 0
          || (widgetFlags & 2) !== 0
          || (widgetFlags & 32) !== 0;

        // Buttons can have multiple widgets (e.g. a single "reset"
        // field with two visible buttons on the page, each carrying
        // its own /A action). Emit one FormField per widget so each
        // renders independently with its own rect + action.
        if (type === 'button' && widgets.length > 1) {
          for (let w = 0; w < widgets.length; w++) {
            const wgt = widgets[w];
            const wRect = wgt.getRectangle();
            const wPageRef = wgt.P();
            let wPageIndex = pageIndex;
            if (wPageRef) {
              const pages = doc.getPages();
              const idx = pages.findIndex((p) => p.ref === wPageRef);
              if (idx >= 0) wPageIndex = idx;
            }
            const widgetAction = this.parseFieldAction(wgt.dict, '/A');
            out.push({
              id: `${field.getName()}#${w}`,
              name: field.getName(),
              type,
              value,
              pageIndex: wPageIndex,
              rect: { x: wRect.x, y: wRect.y, width: wRect.width, height: wRect.height },
              required: field.isRequired(),
              readOnly: field.isReadOnly(),
              options,
              widgetAction,
              validateAction,
            });
          }
          continue;
        }

        // Single-widget path (also used for non-button fields).
        const widgetForPage = widgets.find((w) => {
          try {
            const pages = doc.getPages();
            const idx = pages.indexOf(w.getPage());
            return idx === pageIndex;
          } catch { return false; }
        }) ?? widgets[0];
        const widgetAction = widgetForPage ? this.parseFieldAction(widgetForPage.dict, '/A') : undefined;
        const widgetValidateFallback = (!validateAction && widgetForPage)
          ? this.parseFieldAction(widgetForPage.dict, '/AA', 'V')
          : undefined;

        // Text-field /MaxLen + Comb (/Ff bit 25). Comb requires MaxLen
        // to be set, and bits 13/18/24 (Multiline/Password/FileSelect)
        // to be clear (ISO 32000-2 §12.7.5.3). pdf-lib's isCombed()
        // already enforces those preconditions.
        let maxLength: number | undefined;
        let comb: boolean | undefined;
        let password: boolean | undefined;
        let spellCheck: boolean | undefined;
        let noScroll: boolean | undefined;
        let richText: boolean | undefined;
        let richValue: string | undefined;
        let editable: boolean | undefined;
        let sortOptions: boolean | undefined;
        let commitOnSelChange: boolean | undefined;
        let noToggleToOff: boolean | undefined;
        let radiosInUnison: boolean | undefined;
        if (field instanceof PDFTextField) {
          const ml = field.getMaxLength();
          if (typeof ml === 'number' && ml > 0) maxLength = ml;
          if (field.isCombed()) comb = true;
          if (field.isPassword()) password = true;
          // pdf-lib reports "spell-check ON" when bit 23 is clear. We
          // surface the inverse only when the author explicitly set it
          // — leaving spellCheck=undefined preserves browser default.
          if (!field.isSpellChecked()) spellCheck = false;
          if (field.isRichFormatted()) {
            richText = true;
            const rv = readDictString(field.acroField.dict, 'RV');
            if (rv) richValue = rv;
          }
          // /Ff bit 24 DoNotScroll. pdf-lib doesn't expose a helper,
          // so read the flag directly.
          if (acroHasFlag(field.acroField.dict, 24)) noScroll = true;
        } else if (field instanceof PDFDropdown) {
          if (field.isEditable()) editable = true;
          if (field.isSorted()) sortOptions = true;
          if (!field.isSpellChecked()) spellCheck = false;
          if (acroHasFlag(field.acroField.dict, 27)) commitOnSelChange = true;
        } else if (field instanceof PDFOptionList) {
          if (field.isSorted()) sortOptions = true;
          if (acroHasFlag(field.acroField.dict, 27)) commitOnSelChange = true;
        } else if (field instanceof PDFRadioGroup) {
          // pdf-lib exposes isOffToggleable() — inverse of NoToggleToOff.
          if (!field.isOffToggleable()) noToggleToOff = true;
          if (acroHasFlag(field.acroField.dict, 26)) radiosInUnison = true;
        }

        // /TU alternate field name (tooltip). PDF strings can be
        // PDFHexString or PDFString — both expose decodeText().
        const tooltip = readDictString(field.acroField.dict, 'TU');

        // /DV default value, used by ResetForm. For text-ish fields it's
        // a PDF string; for choice it can be string or array; for
        // checkbox it's a name (typically /Off or the on-state name);
        // for radio it's the export name of the default-selected
        // button. Push raw values; the renderer converts to its
        // FormField.value shape.
        const dv = lookupKey(field.acroField.dict, 'DV');
        let defaultValue: string | boolean | string[] | undefined;
        if (dv !== undefined && dv !== null) {
          if (typeof (dv as any).decodeText === 'function') {
            defaultValue = (dv as any).decodeText();
          } else if (dv instanceof PDFArray) {
            defaultValue = dv.asArray()
              .map((x) => typeof (x as any).decodeText === 'function'
                ? (x as any).decodeText() : String(x))
              .filter((s) => s.length > 0);
          } else if (dv instanceof PDFName) {
            const n = dv.toString().replace(/^\//, '');
            defaultValue = type === 'checkbox' ? (n !== 'Off') : n;
          } else if (typeof (dv as any).asString === 'function') {
            defaultValue = (dv as any).asString();
          }
        }

        // /Q quadding (0=L, 1=C, 2=R) — only set when the field
        // doesn't already have an XFA-derived hAlign. We don't
        // overwrite the XFA value because XFA <para hAlign="..."/> is
        // more expressive (can be 'justify').
        let quadHAlign: string | undefined;
        const q = lookupKey(field.acroField.dict, 'Q');
        if (q && typeof (q as any).asNumber === 'function') {
          const qn = (q as any).asNumber();
          if (qn === 1) quadHAlign = 'center';
          else if (qn === 2) quadHAlign = 'right';
          else if (qn === 0) quadHAlign = 'left';
        }

        // /DA default appearance string. Format: "/Helv 12 Tf 0 g".
        // We only fill DA-derived font/size/colour when XFA didn't
        // already set them.
        const da = readDictString(field.acroField.dict, 'DA');
        const daParsed = da ? parseDefaultAppearance(da) : null;

        // Widget /MK appearance (background/border/captions). Always
        // read from the rendered widget so per-widget overrides win.
        const mkInfo = widgetForPage ? readMK(widgetForPage.dict) : null;

        // Widget /BS border style.
        const widgetBorder = widgetForPage ? readBS(widgetForPage.dict) : undefined;

        out.push({
          id: field.getName(),
          name: field.getName(),
          type,
          value,
          pageIndex,
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          required: field.isRequired(),
          readOnly: field.isReadOnly(),
          options,
          maxLength,
          comb,
          password,
          editable,
          noToggleToOff,
          radiosInUnison,
          spellCheck,
          noScroll,
          richText,
          richValue,
          sortOptions,
          commitOnSelChange,
          tooltip,
          defaultValue,
          hAlign: quadHAlign,
          fontSizePt: daParsed?.size,
          typeface: daParsed?.font,
          fontColor: daParsed?.color,
          mkBackground: mkInfo?.background,
          mkBorder: mkInfo?.border,
          mkCaption: mkInfo?.caption,
          mkRolloverCaption: mkInfo?.rolloverCaption,
          mkDownCaption: mkInfo?.downCaption,
          widgetBorder,
          radioWidgetRects,
          widgetAction,
          validateAction: validateAction ?? widgetValidateFallback,
          formatAction,
          keystrokeAction,
          calculateAction,
          hidden: initiallyHidden || undefined,
        });
      } catch (e) {
        console.warn(`FormManager.getFields: skipping unreadable field: ${(e as Error).message}`);
      }
    }
    return out;
  }

  setFieldValue(fieldName: string, value: string | boolean | string[]): void {
    const doc = this.model.getDocument();
    const form = doc.getForm();
    const field = form.getField(fieldName);
    if (!field) {
      throw new Error(`Failed to set field "${fieldName}": field not found`);
    }
    // Mark the form so viewers regenerate field appearance streams
    // from /V on next open. Without this, pdf-lib writes /V but the
    // cached /AP appearance from the on-disk file still renders
    // (typically blank or with the previous value) — viewers like
    // Adobe Reader, macOS Preview, and pdfjs honour /NeedAppearances
    // by re-rendering from the live value. ISO 32000-2 §12.7.3.
    try {
      const acroForm = (form as any).acroForm?.dict as PDFDict | undefined;
      if (acroForm) acroForm.set(PDFName.of('NeedAppearances'), PDFBool.True);
    } catch (e) {
      // Non-fatal: the field value still writes, only the viewer
      // re-render hint is missing.
    }

    try {
      // Dispatch by the actual field type — never by trial-and-error catch
      // chains, which silently coerce booleans into strings on the wrong
      // field type, mishandle multi-select listboxes, and crash on signature
      // fields. Field type comes from /FT in the AcroField dictionary.
      if (field instanceof PDFTextField) {
        if (typeof value !== 'string') throw new Error('text field requires a string value');
        field.setText(value);
      } else if (field instanceof PDFCheckBox) {
        // Accept boolean OR a string the AcroForm uses as the "on" state name
        // (typically "Yes" / "Off") — many form filling clients send strings.
        const truthy = typeof value === 'boolean' ? value
          : typeof value === 'string' ? value !== '' && value !== '/Off' && value.toLowerCase() !== 'off' && value.toLowerCase() !== 'false'
          : false;
        if (truthy) field.check(); else field.uncheck();
      } else if (field instanceof PDFRadioGroup) {
        if (typeof value !== 'string') throw new Error('radio group requires a string value');
        // Empty string deselects the group (Acrobat treats /V = /Off as "no
        // option selected"). Reached when the user re-clicks the currently
        // selected button in the renderer to toggle it off.
        if (value === '') field.clear(); else field.select(value);
      } else if (field instanceof PDFDropdown) {
        if (typeof value !== 'string') throw new Error('dropdown requires a single string value');
        field.select(value);
      } else if (field instanceof PDFOptionList) {
        // Listbox — supports multi-select (PDF spec /Ff bit 22 MultiSelect).
        const arr = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
        field.select(arr);
      } else if (field instanceof PDFButton) {
        // Pushbuttons hold no value per ISO 32000-2 §12.7.5.2; ignore writes.
        return;
      } else {
        // Sig fields and any unrecognised type. Sig fields' /V is a signature
        // dict, not a primitive value — refuse cleanly rather than corrupting it.
        const ft = (field as any).acroField?.dict?.get?.(/* /FT */ null);
        const ftStr = ft ? String(ft) : '(unknown)';
        throw new Error(`unsupported field type ${ftStr} for field "${fieldName}"`);
      }
    } catch (e) {
      throw new Error(`Failed to set field "${fieldName}": ${e instanceof Error ? e.message : e}`);
    }
  }

  flattenFields(): void {
    const doc = this.model.getDocument();
    const form = doc.getForm();
    form.flatten();
  }

  /**
   * Read /MK appearance-characteristics from a widget annotation
   * (§12.5.6.19 Table 197). Returns null when the widget has no /MK.
   */
  getMKAppearance(widget: any): MKAppearance | null {
    const w: any = (() => {
      if (!widget) return null;
      try { return this.model.getDocument().context.lookup(widget); } catch { return widget; }
    })();
    if (!w?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
    const mk = lookup(get(w, '/MK'));
    if (!mk?.entries) return null;

    const numArr = (entry: any): number[] | undefined => {
      const arr = lookup(entry);
      if (!(arr as any)?.array) return undefined;
      return (arr as any).array.map((x: any) => {
        const n = typeof x.asNumber === 'function' ? x.asNumber() : Number(String(x));
        return Number.isFinite(n) ? n : 0;
      });
    };
    const text = (entry: any): string | undefined => {
      if (entry === undefined) return undefined;
      if (typeof (entry as any).decodeText === 'function') return (entry as any).decodeText();
      return String(entry).replace(/^\((.*)\)$/, '$1').replace(/^<(.*)>$/, '$1');
    };
    const num = (entry: any): number | undefined => {
      if (entry === undefined) return undefined;
      const n = typeof (entry as any).asNumber === 'function' ? (entry as any).asNumber() : Number(String(entry));
      return Number.isFinite(n) ? n : undefined;
    };
    const name = (entry: any): string | undefined =>
      entry === undefined ? undefined : String(entry).replace(/^\//, '');

    const out: MKAppearance = {};
    const r = num(get(mk, '/R'));
    if (r === 0 || r === 90 || r === 180 || r === 270) out.rotation = r;
    const bc = numArr(get(mk, '/BC'));
    if (bc) out.borderColor = bc;
    const bg = numArr(get(mk, '/BG'));
    if (bg) out.backgroundColor = bg;
    const ca = text(get(mk, '/CA'));
    if (ca !== undefined) out.normalCaption = ca;
    const rc = text(get(mk, '/RC'));
    if (rc !== undefined) out.rolloverCaption = rc;
    const ac = text(get(mk, '/AC'));
    if (ac !== undefined) out.alternateCaption = ac;
    const i = get(mk, '/I');
    if (i) out.normalIcon = i;
    const ri = get(mk, '/RI');
    if (ri) out.rolloverIcon = ri;
    const ix = get(mk, '/IX');
    if (ix) out.alternateIcon = ix;
    const ifDict = lookup(get(mk, '/IF'));
    if (ifDict?.entries) {
      const sw = name(get(ifDict, '/SW')) as 'A' | 'B' | 'S' | 'N' | undefined;
      const s = name(get(ifDict, '/S')) as 'A' | 'P' | undefined;
      const a = numArr(get(ifDict, '/A'));
      const fb = String(get(ifDict, '/FB')) === 'true';
      const fit: MKAppearance['iconFit'] = {};
      if (sw) fit.sw = sw;
      if (s) fit.s = s;
      if (a && a.length === 2) fit.align = [a[0], a[1]];
      if (get(ifDict, '/FB') !== undefined) fit.fb = fb;
      if (Object.keys(fit).length) out.iconFit = fit;
    }
    const tp = num(get(mk, '/TP'));
    if (tp !== undefined && tp >= 0 && tp <= 6) out.textPosition = tp as MKAppearance['textPosition'];
    return out;
  }

  /**
   * Write /MK on a widget annotation. Pass null to remove. Replaces any
   * existing /MK wholesale.
   */
  setMKAppearance(widget: any, mk: MKAppearance | null): void {
    const w: any = (() => {
      try { return this.model.getDocument().context.lookup(widget); } catch { return widget; }
    })();
    if (!w?.set) return;
    if (mk === null) {
      w.delete?.(PDFName.of('MK'));
      return;
    }
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    if (typeof mk.rotation === 'number') m.set(PDFName.of('R'), PDFNumber.of(mk.rotation));
    if (mk.borderColor !== undefined) {
      const arr = PDFArray.withContext(ctx);
      for (const n of mk.borderColor) arr.push(PDFNumber.of(n));
      m.set(PDFName.of('BC'), arr);
    }
    if (mk.backgroundColor !== undefined) {
      const arr = PDFArray.withContext(ctx);
      for (const n of mk.backgroundColor) arr.push(PDFNumber.of(n));
      m.set(PDFName.of('BG'), arr);
    }
    if (mk.normalCaption !== undefined) m.set(PDFName.of('CA'), PDFString.of(mk.normalCaption));
    if (mk.rolloverCaption !== undefined) m.set(PDFName.of('RC'), PDFString.of(mk.rolloverCaption));
    if (mk.alternateCaption !== undefined) m.set(PDFName.of('AC'), PDFString.of(mk.alternateCaption));
    if (mk.normalIcon) m.set(PDFName.of('I'), mk.normalIcon);
    if (mk.rolloverIcon) m.set(PDFName.of('RI'), mk.rolloverIcon);
    if (mk.alternateIcon) m.set(PDFName.of('IX'), mk.alternateIcon);
    if (mk.iconFit) {
      const fitMap = new Map<any, any>();
      if (mk.iconFit.sw) fitMap.set(PDFName.of('SW'), PDFName.of(mk.iconFit.sw));
      if (mk.iconFit.s) fitMap.set(PDFName.of('S'), PDFName.of(mk.iconFit.s));
      if (mk.iconFit.align) {
        const a = PDFArray.withContext(ctx);
        a.push(PDFNumber.of(mk.iconFit.align[0]));
        a.push(PDFNumber.of(mk.iconFit.align[1]));
        fitMap.set(PDFName.of('A'), a);
      }
      if (typeof mk.iconFit.fb === 'boolean') fitMap.set(PDFName.of('FB'), mk.iconFit.fb ? PDFBool.True : PDFBool.False);
      m.set(PDFName.of('IF'), PDFDict.fromMapWithContext(fitMap, ctx));
    }
    if (typeof mk.textPosition === 'number') m.set(PDFName.of('TP'), PDFNumber.of(mk.textPosition));
    w.set(PDFName.of('MK'), PDFDict.fromMapWithContext(m, ctx));
  }

  /**
   * Lazily build a `Map<somPath, value[]>` from the document's XFA fields,
   * so AcroForm-side merging in {@link getFields} can borrow values when
   * /V is unset. Multiple XFA fields with the same binding path produce
   * an ordered array, matched to AcroForm fields by occurrence index.
   */
  private collectXfaValuesByPath(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    if (!this._xfaProbed) {
      this._xfaProbed = true;
      try {
        this._xfaManagerCache = new XfaManager(this.model);
      } catch {
        this._xfaManagerCache = null;
      }
    }
    if (!this._xfaManagerCache) return out;
    let xfaFields: any[] = [];
    try { xfaFields = this._xfaManagerCache.getFields(); } catch { return out; }
    for (const f of xfaFields) {
      const path = String(f.bindingPath ?? '').replace(/\//g, '.');
      if (!path) continue;
      // Pick value source: prefer displayValue (formatted) then value.
      const v = typeof f.displayValue === 'string' && f.displayValue !== ''
        ? f.displayValue
        : typeof f.value === 'string' ? f.value : '';
      const arr = out.get(path) ?? [];
      arr.push(v);
      out.set(path, arr);
    }
    return out;
  }
  private _xfaProbed = false;
  private _xfaManagerCache: any = null;

  /**
   * Convert an AcroForm field name (e.g. "data[0].Page1[0].PLOT_NOTES[0]")
   * into the SOM path used by XFA bindings ("Page1.PLOT_NOTES"). Drops the
   * "data[0]." root prefix and all `[N]` indices. Returns null when the
   * name doesn't look XFA-style.
   */
  private acroFormNameToXfaPath(name: string): string | null {
    if (!/\[\d+\]/.test(name)) return null;
    let p = name.replace(/^data\[\d+\]\./, '').replace(/\[\d+\]/g, '');
    if (!p) return null;
    return p;
  }

  /**
   * Resolve a /GoTo /D destination into { pageIndex, x, y, zoom }.
   * The destination may be:
   *   • An array `[pageRef, /XYZ, x, y, zoom]` (or other view types).
   *   • A name (`/Name (DestName)`) that maps to an array via the
   *     catalog's /Names /Dests tree or /Dests dict.
   *   • A string acting like a name in older PDFs.
   */
  private resolveDestination(dest: any): { pageIndex?: number; x?: number; y?: number; zoom?: number } {
    try {
      const ctx = this.model.getDocument().context;
      const lookup = (o: any): any => { try { return ctx.lookup(o); } catch { return o; } };
      const get = (d: any, k: string): any => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

      // If it's a name/string, walk the catalog's destination map.
      const isNameOrString = (v: any): boolean =>
        typeof v === 'string'
        || (v && typeof v === 'object' && (v.constructor?.name === 'PDFName' || v.constructor?.name === 'PDFString' || v.constructor?.name === 'PDFHexString'));
      if (isNameOrString(dest)) {
        const key = String(dest).replace(/^\//, '').replace(/^\(|\)$/g, '');
        const cat = this.model.getDocument().catalog;
        // Try /Catalog /Names /Dests (a name tree)
        const names = lookup(get(cat, '/Names'));
        const destsTree = lookup(get(names, '/Dests'));
        let mapped: any = null;
        if (destsTree?.entries) {
          mapped = this.lookupNameTree(destsTree, key);
        }
        // Fall back to /Catalog /Dests (a flat dict)
        if (!mapped) {
          const flatDests = lookup(get(cat, '/Dests'));
          mapped = lookup(get(flatDests, '/' + key));
        }
        if (mapped) {
          // The mapped object is sometimes wrapped in /D
          const dArr = lookup(get(mapped, '/D')) ?? mapped;
          dest = dArr;
        } else {
          return {};
        }
      }

      // Now expect an array [pageRef, viewType, ...args].
      const arr = (dest as any)?.array ?? dest;
      if (!Array.isArray(arr) || arr.length < 1) return {};
      const pageRef = arr[0];
      const pages = this.model.getDocument().getPages();
      let pageIndex: number | undefined;
      // pageRef may be a PDFRef or a resolved PDFPage; try each.
      for (let i = 0; i < pages.length; i++) {
        if (pages[i].ref === pageRef) { pageIndex = i; break; }
      }
      if (pageIndex === undefined && pageRef && typeof pageRef === 'object') {
        for (let i = 0; i < pages.length; i++) {
          // Compare object identity / object number for resolved refs.
          const r = (pages[i] as any).ref;
          if (r && pageRef && r.objectNumber !== undefined && pageRef.objectNumber === r.objectNumber) {
            pageIndex = i; break;
          }
        }
      }

      const num = (v: any): number | undefined => {
        if (v === undefined || v === null) return undefined;
        if (typeof v === 'number') return v;
        const n = typeof v.asNumber === 'function' ? v.asNumber() : Number(String(v));
        return Number.isFinite(n) ? n : undefined;
      };
      // Common forms: /XYZ x y zoom   /Fit   /FitH y   /FitV x
      const view = String(arr[1] ?? '').replace(/^\//, '');
      let x: number | undefined; let y: number | undefined; let zoom: number | undefined;
      if (view === 'XYZ') { x = num(arr[2]); y = num(arr[3]); zoom = num(arr[4]); }
      else if (view === 'FitH') { y = num(arr[2]); }
      else if (view === 'FitV') { x = num(arr[2]); }
      return { pageIndex, x, y, zoom };
    } catch {
      return {};
    }
  }

  /** Resolve a name in a PDF name-tree (/Names /Dests has one). */
  private lookupNameTree(node: any, key: string): any {
    try {
      const ctx = this.model.getDocument().context;
      const lookup = (o: any): any => { try { return ctx.lookup(o); } catch { return o; } };
      const get = (d: any, k: string): any => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
      const namesArr = lookup(get(node, '/Names'));
      if (namesArr?.array) {
        for (let i = 0; i + 1 < namesArr.array.length; i += 2) {
          const k = String(lookup(namesArr.array[i])).replace(/^\(|\)$/g, '');
          if (k === key) return lookup(namesArr.array[i + 1]);
        }
      }
      const kids = lookup(get(node, '/Kids'));
      if (kids?.array) {
        for (const kidRef of kids.array) {
          const kid = lookup(kidRef);
          const limits = lookup(get(kid, '/Limits'));
          if (limits?.array && limits.array.length === 2) {
            const lo = String(lookup(limits.array[0])).replace(/^\(|\)$/g, '');
            const hi = String(lookup(limits.array[1])).replace(/^\(|\)$/g, '');
            if (key < lo || key > hi) continue;
          }
          const found = this.lookupNameTree(kid, key);
          if (found) return found;
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Parse an action dictionary off a widget or field. `key` is the
   * dictionary key holding the action ref (`/A` for click, `/AA` for
   * additional actions). When `aaSubKey` is supplied, the dict is an
   * /AA dict and we walk into the named entry (e.g. 'V' for Validate,
   * 'F' for Format, 'K' for Keystroke).
   */
  private parseFieldAction(
    dict: any,
    key: '/A' | '/AA',
    aaSubKey?: 'V' | 'F' | 'K' | 'C',
  ): import('../types').FormFieldAction | undefined {
    try {
      const ctx = this.model.getDocument().context;
      const lookup = (o: any): any => { try { return ctx.lookup(o); } catch { return o; } };
      const get = (d: any, k: string): any => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
      let actionDict: any = lookup(get(dict, key));
      if (!actionDict?.entries) return undefined;
      if (key === '/AA' && aaSubKey) {
        actionDict = lookup(get(actionDict, '/' + aaSubKey));
        if (!actionDict?.entries) return undefined;
      }
      const subtype = String(get(actionDict, '/S') ?? '').replace(/^\//, '');
      switch (subtype) {
        case 'ResetForm': {
          const fieldsArr = lookup(get(actionDict, '/Fields'));
          const fields: string[] = [];
          if (fieldsArr?.array) {
            for (const f of fieldsArr.array) {
              const v = lookup(f);
              const s = String(v).replace(/^\(|\)$/g, '');
              if (s) fields.push(s);
            }
          }
          const flags = Number(get(actionDict, '/Flags') ?? 0);
          // Bit 1 of /Flags: when set, /Fields lists are EXCLUDED;
          // when clear, the listed fields are the ONLY ones reset.
          const exclude = (flags & 1) !== 0;
          return { type: 'ResetForm', fields, exclude };
        }
        case 'SubmitForm': {
          const fRef = lookup(get(actionDict, '/F'));
          const url = String(get(fRef, '/F') ?? fRef ?? '').replace(/^\(|\)$/g, '');
          const flags = Number(get(actionDict, '/Flags') ?? 0);
          return { type: 'SubmitForm', url, flags };
        }
        case 'URI': {
          const uri = String(get(actionDict, '/URI') ?? '').replace(/^\(|\)$/g, '');
          return { type: 'URI', uri };
        }
        case 'Named': {
          const name = String(get(actionDict, '/N') ?? '').replace(/^\//, '');
          return { type: 'Named', name };
        }
        case 'JavaScript': {
          const jsRaw = lookup(get(actionDict, '/JS'));
          let code = '';
          if (jsRaw?.contents) {
            // Stream: decode contents
            try { code = new TextDecoder('latin1').decode(jsRaw.contents); } catch {}
          } else {
            code = String(jsRaw ?? '').replace(/^\(/, '').replace(/\)$/, '');
            // Unescape PDF-string escapes for parens / backslashes / newlines
            code = code.replace(/\\([\\()nrtbf])/g, (_m, c) => {
              switch (c) {
                case 'n': return '\n';
                case 'r': return '\r';
                case 't': return '\t';
                case 'b': return '\b';
                case 'f': return '\f';
                default: return c;
              }
            });
          }
          return { type: 'JavaScript', code };
        }
        case 'GoTo': {
          const dest = lookup(get(actionDict, '/D'));
          const resolved = this.resolveDestination(dest);
          return { type: 'GoTo', dest, ...resolved };
        }
        case 'Hide': {
          // /T can be a single string, an array of strings, or a
          // single annotation reference. The widget-level encoding
          // we see most often is a string field name.
          const t = lookup(get(actionDict, '/T'));
          const targets: string[] = [];
          const collectTarget = (v: any): void => {
            if (!v) return;
            if (Array.isArray(v)) { v.forEach(collectTarget); return; }
            if (typeof v === 'string') {
              targets.push(v.replace(/^\(|\)$/g, ''));
              return;
            }
            // PDFArray
            if ((v as any)?.array) { (v as any).array.forEach((e: any) => collectTarget(lookup(e))); return; }
            // PDFString
            const s = String(v).replace(/^\(|\)$/g, '');
            if (s) targets.push(s);
          };
          collectTarget(t);
          // /H boolean — default true (hide). Acrobat writes 'false'
          // for show buttons.
          const hRaw = get(actionDict, '/H');
          const hide = hRaw === undefined ? true
            : (typeof hRaw === 'boolean' ? hRaw : String(hRaw).toLowerCase() !== 'false');
          return { type: 'Hide', targets, hide };
        }
        default:
          return { type: 'Unknown', subtype };
      }
    } catch {
      return undefined;
    }
  }
}

/** Look up `/Key` in a PDF dict (untyped — handles both pdf-lib's
 *  PDFDict.lookup and the alternative `entries()` form). Returns the
 *  raw object, not a string. */
function lookupKey(dict: any, key: string): any {
  if (!dict) return undefined;
  try {
    if (typeof dict.lookup === 'function') {
      const v = dict.lookup(PDFName.of(key));
      if (v !== undefined && v !== null) return v;
    }
  } catch { /* fall through to entries() form */ }
  try {
    const e = dict.entries?.().find((kv: any[]) => kv[0]?.toString?.() === `/${key}`);
    return e?.[1];
  } catch { return undefined; }
}

/** Decode a PDF text string from `/Key` in `dict`. Handles both
 *  PDFString (literal) and PDFHexString (hex-encoded UTF-16BE). */
function readDictString(dict: any, key: string): string | undefined {
  const v = lookupKey(dict, key);
  if (!v) return undefined;
  if (typeof (v as any).decodeText === 'function') return (v as any).decodeText();
  if (typeof (v as any).asString === 'function') return (v as any).asString();
  return String(v);
}

/** True when the AcroForm /Ff bit `bitNumber` (1-indexed per spec) is
 *  set. Walks the inheritance chain via /Parent so child widgets pick
 *  up flags inherited from the parent field dict. */
function acroHasFlag(dict: any, bitNumber: number): boolean {
  let cur = dict;
  let depth = 0;
  while (cur && depth < 8) {
    const ff = lookupKey(cur, 'Ff');
    if (ff && typeof (ff as any).asNumber === 'function') {
      const n = (ff as any).asNumber();
      if (Number.isFinite(n) && (n & (1 << (bitNumber - 1))) !== 0) return true;
    }
    cur = lookupKey(cur, 'Parent');
    depth++;
  }
  return false;
}

/** Parse a PDF /DA default-appearance string. Examples:
 *    "/Helv 12 Tf 0 g"       → font=Helv, size=12, color=#000
 *    "/F1 10 Tf 1 0 0 rg"    → font=F1,   size=10, color=#f00
 *    "/Cour 0 Tf 0.5 g"      → font=Cour, size=auto (0), color=#808080
 *  Per ISO 32000-2 §12.7.4.3 the operators of interest are Tf
 *  (set font + size) and the colour operators g/rg/k. */
function parseDefaultAppearance(da: string): { font?: string; size?: number; color?: string } {
  const out: { font?: string; size?: number; color?: string } = {};
  // Tf: "/Name size Tf"
  const tf = da.match(/\/(\S+)\s+(-?\d*\.?\d+)\s+Tf/);
  if (tf) {
    out.font = tf[1];
    const s = parseFloat(tf[2]);
    if (Number.isFinite(s) && s > 0) out.size = s;
  }
  // rg: "r g b rg"
  const rg = da.match(/(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+rg\b/);
  if (rg) {
    const r = Math.round(clamp01(parseFloat(rg[1])) * 255);
    const g = Math.round(clamp01(parseFloat(rg[2])) * 255);
    const b = Math.round(clamp01(parseFloat(rg[3])) * 255);
    out.color = rgbToHex(r, g, b);
  } else {
    // k: "c m y k k" (CMYK)
    const k = da.match(/(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+k\b/);
    if (k) {
      const [c, m, y, kk] = [parseFloat(k[1]), parseFloat(k[2]), parseFloat(k[3]), parseFloat(k[4])].map(clamp01);
      const r = Math.round(255 * (1 - c) * (1 - kk));
      const g = Math.round(255 * (1 - m) * (1 - kk));
      const b = Math.round(255 * (1 - y) * (1 - kk));
      out.color = rgbToHex(r, g, b);
    } else {
      // g: "v g" (single grey)
      const gOp = da.match(/(-?\d*\.?\d+)\s+g\b/);
      if (gOp) {
        const v = Math.round(clamp01(parseFloat(gOp[1])) * 255);
        out.color = rgbToHex(v, v, v);
      }
    }
  }
  return out;
}

/** Read /MK appearance dict on a widget annotation. Returns CSS-ready
 *  colour strings + caption text; returns null when /MK is absent. */
function readMK(widgetDict: any): {
  background?: string; border?: string;
  caption?: string; rolloverCaption?: string; downCaption?: string;
} | null {
  const mk = lookupKey(widgetDict, 'MK');
  if (!mk) return null;
  const out: ReturnType<typeof readMK> & object = {};
  const bg = lookupKey(mk, 'BG');
  if (bg) {
    const c = colorArrayToCss(bg);
    if (c) out.background = c;
  }
  const bc = lookupKey(mk, 'BC');
  if (bc) {
    const c = colorArrayToCss(bc);
    if (c) out.border = c;
  }
  const ca = readDictString(mk, 'CA');
  if (ca) out.caption = ca;
  const rc = readDictString(mk, 'RC');
  if (rc) out.rolloverCaption = rc;
  const ac = readDictString(mk, 'AC');
  if (ac) out.downCaption = ac;
  return out;
}

/** Read /BS border-style dict on a widget. Returns undefined when
 *  /BS is absent or malformed. */
function readBS(widgetDict: any): { width: number; style: 'S' | 'D' | 'B' | 'I' | 'U'; dash?: number[] } | undefined {
  const bs = lookupKey(widgetDict, 'BS');
  if (!bs) return undefined;
  const w = lookupKey(bs, 'W');
  const s = lookupKey(bs, 'S');
  const d = lookupKey(bs, 'D');
  const width = (w && typeof (w as any).asNumber === 'function') ? (w as any).asNumber() : 1;
  const style = (s ? String(s).replace(/^\//, '') : 'S') as 'S' | 'D' | 'B' | 'I' | 'U';
  let dash: number[] | undefined;
  if (d && d instanceof PDFArray) {
    dash = d.asArray()
      .map((x: any) => typeof x.asNumber === 'function' ? x.asNumber() : Number(String(x)))
      .filter((n: number) => Number.isFinite(n));
  }
  return { width, style, dash };
}

/** Convert a PDF colour array to a CSS colour string. Handles:
 *    [] → 'transparent'
 *    [g] → grey
 *    [r,g,b] → RGB
 *    [c,m,y,k] → CMYK (converted to RGB) */
function colorArrayToCss(arr: any): string | undefined {
  if (!(arr instanceof PDFArray)) return undefined;
  const nums = arr.asArray()
    .map((x: any) => typeof x.asNumber === 'function' ? x.asNumber() : Number(String(x)))
    .filter((n: number) => Number.isFinite(n))
    .map(clamp01);
  if (nums.length === 0) return 'transparent';
  if (nums.length === 1) {
    const v = Math.round(nums[0] * 255);
    return rgbToHex(v, v, v);
  }
  if (nums.length === 3) {
    return rgbToHex(Math.round(nums[0] * 255), Math.round(nums[1] * 255), Math.round(nums[2] * 255));
  }
  if (nums.length === 4) {
    const [c, m, y, k] = nums;
    return rgbToHex(
      Math.round(255 * (1 - c) * (1 - k)),
      Math.round(255 * (1 - m) * (1 - k)),
      Math.round(255 * (1 - y) * (1 - k)),
    );
  }
  return undefined;
}

function clamp01(n: number): number { return Math.max(0, Math.min(1, n)); }
function rgbToHex(r: number, g: number, b: number): string {
  const h = (n: number) => n.toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}
