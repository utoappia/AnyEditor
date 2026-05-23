import type { FormField } from '@anyeditor/core';

export interface FormChangeHandler {
  (fieldName: string, value: string | boolean | string[]): void;
}

/** Format a PDF /M date string ("D:20260509093610-07'00'") into a human-
 *  readable form. Returns the input as-is if it isn't recognisably a
 *  PDF date. */
function formatPdfDate(raw: string): string {
  const m = /^D:?(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?(?:Z|([+-])(\d{2})'?(\d{2})'?)?/.exec(raw);
  if (!m) return raw;
  const [, y, mo, d, hh = '00', mm = '00', ss = '00', tzS, tzH, tzM] = m;
  const tz = tzS && tzH ? ` ${tzS}${tzH}'${tzM ?? '00'}'` : '';
  return `${y}.${mo}.${d} ${hh}:${mm}:${ss}${tz}`;
}

/**
 * Renders form field widgets as HTML overlays positioned over the page canvas.
 * Each field gets the appropriate input element (input/checkbox/select/etc).
 */
export class FormLayer {
  private overlay: HTMLDivElement;
  private pageHeight: number;
  private scale: number;
  private rotation: number;
  onChange?: FormChangeHandler;
  /** Fired when a button bound to an embedded-file attachment is clicked
   *  (e.g. XFA row-attachment paperclip). Receives the Filename to open. */
  onAttachmentOpen?: (filename: string) => void;
  /** Fired when an XFA signature field is clicked. Receives the field name. */
  onSignClick?: (fieldName: string) => void;
  /** Fired when an XFA button with a `<submit>` event is clicked. */
  onSubmit?: (target: string, format: string) => void;
  /** Fired when an AcroForm widget action (Reset/Submit/URI/Named/JS)
   *  triggers — the App resolves the action's intent. */
  onWidgetAction?: (fieldName: string, action: import('@anyeditor/core').FormFieldAction) => void;
  /** Fired when a text field's /AA /V (Validate) script needs to run.
   *  The handler runs the script (or our compatible shim) and returns
   *  whether the value passed validation along with the failure
   *  message to surface. */
  onValidate?: (
    fieldName: string,
    value: string,
    action: import('@anyeditor/core').FormFieldAction,
  ) => { ok: boolean; message?: string } | Promise<{ ok: boolean; message?: string }>;
  /** Fired after a value change to format the displayed string per
   *  the field's /AA /F script (e.g. AFNumber_Format → "1,234.50"). */
  onFormat?: (
    fieldName: string,
    value: string,
    action: import('@anyeditor/core').FormFieldAction,
  ) => string;

  constructor(
    overlay: HTMLDivElement,
    _pageWidth: number,
    pageHeight: number,
    scale: number,
    rotation: number,
  ) {
    this.overlay = overlay;
    this.pageHeight = pageHeight;
    this.scale = scale;
    this.rotation = rotation;
  }

  setTransform(scale: number, rotation: number): void {
    this.scale = scale;
    this.rotation = rotation;
  }

  render(fields: FormField[]): void {
    this.overlay.querySelectorAll('.form-field').forEach((n) => n.remove());

    for (const f of fields) {
      // Radio groups have one widget per option, each with its own rect.
      // Render one input per widget rather than packing all into the
      // group's primary rect (which is just widget[0]'s tiny square).
      if (f.type === 'radio' && f.radioWidgetRects && f.radioWidgetRects.length > 0) {
        const opts = f.options ?? [];
        for (let i = 0; i < f.radioWidgetRects.length; i++) {
          const wRect = f.radioWidgetRects[i];
          const opt = opts[i] ?? '';
          const el = this.makeRadioWidget(f, wRect, opt);
          if (el) this.overlay.appendChild(el);
        }
        continue;
      }
      const el = this.makeFieldElement(f);
      if (el) this.overlay.appendChild(el);
    }
  }

  /**
   * Render a single radio button at its widget's rect. The page itself
   * usually draws the visual radio + label in its content stream, so we
   * render the input transparent: it provides the click target and the
   * checked-state visual without duplicating page text.
   */
  private makeRadioWidget(
    f: FormField,
    wRect: { x: number; y: number; width: number; height: number },
    opt: string,
  ): HTMLElement {
    const tl = this.toCss(wRect.x, wRect.y + wRect.height);
    const w = wRect.width * this.scale;
    const h = wRect.height * this.scale;
    const wrap = document.createElement('div');
    wrap.className = 'form-field';
    wrap.dataset.fieldName = f.name;
    wrap.dataset.option = opt;
    wrap.style.position = 'absolute';
    // Overhang the widget rect by 2px on each side so the white
    // background fully covers the page-drawn square outline whose
    // stroke extends 1px outside the widget rect (the rect's
    // mathematical position is the centre of the stroke, not the
    // inner edge).
    const overhang = 2;
    wrap.style.left = `${tl.x - overhang}px`;
    wrap.style.top = `${tl.y - overhang}px`;
    wrap.style.width = `${w + overhang * 2}px`;
    wrap.style.height = `${h + overhang * 2}px`;
    wrap.style.pointerEvents = 'auto';
    // The page content stream draws a square at the widget rect (the
    // PDF author treated radio widgets as boxes). Cover it with a
    // white background so only our circular HTML radio shows through.
    // This mirrors what Acrobat does — its native viewer renders a
    // circle and hides any extraneous shapes the author drew below.
    wrap.style.background = '#fff';
    const inp = document.createElement('input');
    inp.type = 'radio';
    inp.name = f.name;
    inp.value = opt;
    inp.checked = f.value === opt;
    inp.disabled = f.readOnly;
    inp.style.width = '100%';
    inp.style.height = '100%';
    inp.style.margin = '0';
    inp.style.cursor = f.readOnly ? 'default' : 'pointer';
    // Click-to-deselect: re-clicking the already-selected button clears
    // the radio group. Native <input type="radio"> doesn't support this
    // on its own (clicks on a checked radio are no-ops and don't fire
    // `change`), so we capture the prior `checked` state on mousedown
    // and force-clear on click when it was already on. We allow this
    // even when /Ff bit 15 (NoToggleToOff) is set — that flag is often
    // toggled on by authoring tools without a corresponding default
    // value, leaving users stuck on whichever option they tap first.
    let wasChecked = inp.checked;
    inp.addEventListener('mousedown', () => { wasChecked = inp.checked; });
    inp.addEventListener('click', () => {
      if (wasChecked && !inp.disabled) {
        inp.checked = false;
        wasChecked = false;
        this.onChange?.(f.name, '');
      }
    });
    inp.addEventListener('change', () => this.onChange?.(f.name, opt));
    wrap.appendChild(inp);
    return wrap;
  }

  /** Pin a red error label below a field's wrap. Replaces any
   *  existing one so consecutive failures don't stack. */
  private showFieldError(wrap: HTMLDivElement, message: string): void {
    this.clearFieldError(wrap);
    const err = document.createElement('div');
    err.className = 'form-field-error';
    err.textContent = message;
    err.style.position = 'absolute';
    err.style.left = '0';
    err.style.top = '100%';
    err.style.marginTop = '2px';
    err.style.maxWidth = '320px';
    err.style.padding = '4px 8px';
    err.style.background = '#fff';
    err.style.color = '#c0392b';
    err.style.fontSize = '11px';
    err.style.fontFamily = 'Arial, sans-serif';
    err.style.border = '1px solid #c0392b';
    err.style.borderRadius = '3px';
    err.style.boxShadow = '0 2px 6px rgba(0,0,0,0.15)';
    err.style.zIndex = '50';
    err.style.pointerEvents = 'none';
    err.style.whiteSpace = 'normal';
    err.style.lineHeight = '1.3';
    wrap.appendChild(err);
  }

  /** Wire up the "/AP appearance shows through until focused" pattern.
   *  pdfjs draws each widget's /AP /N onto the page canvas as part of
   *  the page render (annotationMode default = ENABLE). Our HTML inputs
   *  sit on top — so to let the appearance be visible passively, the
   *  input starts with a transparent background. On focus we paint it
   *  opaque so the editable cursor + value isn't competing visually
   *  with the canvas /AP. Once the user has interacted with the field,
   *  the background stays opaque: /AP under it has gone stale (it was
   *  rendered against the load-time /V) and would draw the old value
   *  through the new typed value. */
  private wireAppearancePassthrough(
    el: HTMLInputElement | HTMLTextAreaElement,
    opaqueBg: string,
    field?: FormField,
  ): void {
    // For fields flagged `transparentBg` (hybrid XFA where the page
    // artwork draws the cell label INSIDE our overlay's bounds — e.g.
    // CRA TD1 "Last name" header inside the field rect), we must NEVER
    // paint an opaque background, or the label gets hidden. Also keep
    // comb-style fields transparent so the page-drawn divider lines
    // stay visible underneath the typed glyphs.
    if (field?.transparentBg || field?.comb) {
      el.style.background = 'transparent';
      return;
    }
    // When the field already holds a value at load time, pdfjs has
    // drawn that value through /AP — stacking our HTML text on top
    // would double-render. Stay opaque in that case so the user only
    // sees one copy. Empty fields start transparent so the page
    // appearance underneath is visible.
    const hasInitial = el.value !== '';
    el.style.background = hasInitial ? opaqueBg : 'transparent';
    let interacted = hasInitial;
    el.addEventListener('focus', () => {
      interacted = true;
      el.style.background = opaqueBg;
    });
    el.addEventListener('blur', () => {
      if (interacted) el.style.background = opaqueBg;
    });
  }

  private clearFieldError(wrap: HTMLDivElement): void {
    wrap.querySelectorAll('.form-field-error').forEach((n) => n.remove());
  }

  private toCss(x: number, y: number): { x: number; y: number } {
    // Same projection as AnnotationLayer for 0° rotation; widgets aren't
    // typically rotation-aware in PDF viewers so this only handles 0° well.
    return { x: x * this.scale, y: (this.pageHeight - y) * this.scale };
  }

  private makeFieldElement(f: FormField): HTMLElement | null {
    // /Hide actions can pin a `hidden` flag on a field — skip
    // rendering entirely when set.
    if (f.hidden) return null;
    const tl = this.toCss(f.rect.x, f.rect.y + f.rect.height);
    const w = f.rect.width * this.scale;
    const h = f.rect.height * this.scale;

    const wrap = document.createElement('div');
    wrap.className = 'form-field';
    wrap.dataset.fieldName = f.name;
    wrap.style.position = 'absolute';
    wrap.style.left = `${tl.x}px`;
    wrap.style.top = `${tl.y}px`;
    wrap.style.width = `${w}px`;
    wrap.style.height = `${h}px`;
    wrap.style.pointerEvents = 'auto';
    if (f.cellBorder) {
      // Acrobat-style table cell: thin black border + white background so
      // the cell stands distinct from sibling cells.
      wrap.style.border = '0.5px solid #000';
      wrap.style.boxSizing = 'border-box';
      wrap.style.background = '#fff';
    }
    // Apply per-edge borders from XFA <border><edge>. This is how Acrobat
    // draws the divider lines and partial-border field styles (e.g.
    // bottom-only edge for "row underline" appearance).
    if (f.edges) {
      wrap.style.boxSizing = 'border-box';
      wrap.style.borderTop = f.edges.top ? '0.5px solid #000' : 'none';
      wrap.style.borderRight = f.edges.right ? '0.5px solid #000' : 'none';
      wrap.style.borderBottom = f.edges.bottom ? '0.5px solid #000' : 'none';
      wrap.style.borderLeft = f.edges.left ? '0.5px solid #000' : 'none';
    }
    // /TU tooltip — most viewers also expose this to assistive
    // technology. The browser's native title attribute covers both.
    if (f.tooltip) wrap.title = f.tooltip;
    // Widget /BS border style + /MK BC border colour. Map style codes
    // to CSS: S→solid, D→dashed, U→underline (bottom only), B→ridge
    // (the spec calls it 'beveled'), I→inset.
    // Radios and checkboxes get a circle/box drawn by the underlying
    // PDF page artwork (or the widget's /AP) — wrapping our HTML
    // widget with another /BS or /MK BC border would enclose the
    // circle inside a square. Skip the wrap border for those types.
    const isToggleWidget = f.type === 'radio' || f.type === 'checkbox';
    if (!isToggleWidget && f.widgetBorder) {
      wrap.style.boxSizing = 'border-box';
      const cssStyle =
        f.widgetBorder.style === 'D' ? 'dashed'
          : f.widgetBorder.style === 'B' ? 'ridge'
            : f.widgetBorder.style === 'I' ? 'inset'
              : 'solid';
      const cssColor = f.mkBorder ?? '#000';
      const cssWidth = `${Math.max(0.5, f.widgetBorder.width * this.scale)}px`;
      if (f.widgetBorder.style === 'U') {
        // Underline: only the bottom edge is drawn.
        wrap.style.border = 'none';
        wrap.style.borderBottom = `${cssWidth} solid ${cssColor}`;
      } else {
        wrap.style.border = `${cssWidth} ${cssStyle} ${cssColor}`;
      }
    } else if (!isToggleWidget && f.mkBorder) {
      // Border colour set without /BS — Acrobat falls back to a
      // 1pt solid line in the colour from /MK /BC.
      wrap.style.boxSizing = 'border-box';
      wrap.style.border = `1px solid ${f.mkBorder}`;
    }

    // XFA-derived fields can have a caption rendered to the LEFT of the
    // input (carved from the field's left edge by `captionReserve`).
    // For staticText (XFA <draw> labels), the caption fills the entire
    // field — left-align and use a slightly larger weight.
    const captionReservePx = f.captionReserve ? f.captionReserve * this.scale : 0;
    if (f.caption && captionReservePx > 0) {
      const cap = document.createElement('div');
      cap.textContent = f.caption;
      cap.style.position = 'absolute';
      cap.style.left = '0';
      cap.style.top = '0';
      cap.style.width = `${captionReservePx}px`;
      cap.style.height = '100%';
      cap.style.display = 'flex';
      const isStatic = f.type === 'staticText';
      // Resolve caption-specific styling from XFA <caption><font>/<para>;
      // fall back to field-level styling when caption doesn't specify
      // its own. Captions usually have their OWN font (often smaller)
      // and their OWN para alignment (typically vAlign="bottom",
      // hAlign="right" for field labels) — applying the data-side font
      // here would make labels too big and mis-positioned.
      const capFontSizePt = f.captionFontSizePt ?? f.fontSizePt;
      const capTypeface = f.captionTypeface ?? f.typeface;
      const capWeight = f.captionFontWeight ?? f.fontWeight;
      const capColor = f.captionColor ?? f.fontColor ?? '#000';
      // Field captions default to right-aligned (label sits next to the
      // input). Static text (XFA <draw> headings, where the entire field
      // IS the caption) defaults to left-aligned, which matches how
      // Acrobat draws section headers like "Requesting Person".
      const defaultCapHAlign = isStatic ? 'left' : 'right';
      const capHAlign = f.captionHAlign ?? f.hAlign ?? defaultCapHAlign;
      const capVAlign = f.captionVAlign ?? f.vAlign ?? 'middle';
      const capMarginRightPx = (f.captionMarginRightPt ?? 0) * this.scale;
      if (capVAlign === 'top') cap.style.alignItems = 'flex-start';
      else if (capVAlign === 'bottom') cap.style.alignItems = 'flex-end';
      else cap.style.alignItems = 'center';
      // `text-align` aligns each wrapped line (so "Response\nComment:"
      // both right-align), while `justify-content` aligns the flex
      // child's block. Set both so single- and multi-line captions
      // align consistently.
      if (capHAlign === 'center') {
        cap.style.justifyContent = 'center';
        cap.style.textAlign = 'center';
      } else if (capHAlign === 'right') {
        cap.style.justifyContent = 'flex-end';
        cap.style.textAlign = 'right';
      } else {
        cap.style.justifyContent = 'flex-start';
        cap.style.textAlign = 'left';
      }
      // Right-padding (caption's marginRight): gap between caption and input
      cap.style.padding = isStatic ? '0 4px' : `0 ${capMarginRightPx || 4}px 0 0`;
      // Caption font size — fall back to small heuristic when nothing
      // is specified. Static text uses field font size since the entire
      // field IS the caption.
      const fontPx = capFontSizePt
        ? capFontSizePt * this.scale
        : Math.min(isStatic ? 13 : 11, Math.max(8, h * (isStatic ? 0.55 : 0.3)));
      cap.style.fontSize = `${fontPx}px`;
      cap.style.fontWeight = capWeight === 'bold' ? 'bold'
        : (isStatic && (capFontSizePt ?? 0) >= 14 ? 'bold' : 'normal');
      cap.style.fontFamily = capTypeface
        ? `"${capTypeface}", Arial, sans-serif`
        : 'Arial, sans-serif';
      cap.style.color = capColor;
      cap.style.pointerEvents = 'none';
      cap.style.boxSizing = 'border-box';
      // Static text from XFA <draw> uses `pre` so explicit newlines (from
      // multi-<p> exData footers) become line breaks while a long single
      // heading like "Change Request" never soft-wraps. Field captions
      // wrap normally so labels like "Response Comment:" go on two lines
      // like Acrobat does.
      if (isStatic) {
        cap.style.whiteSpace = 'pre';
      } else {
        cap.style.whiteSpace = 'normal';
        cap.style.wordBreak = 'normal';
        cap.style.lineHeight = '1.15';
      }
      cap.style.overflow = 'visible';
      wrap.appendChild(cap);
    }
    // Wrap the input(s) in a sub-div positioned past the caption reserve.
    // Apply a small visual inset around interactive inputs (text/select/
    // textarea) so the blue field doesn't span edge-to-edge of its row,
    // matching Acrobat's airier appearance. Skip for table cells (already
    // outlined by cellBorder) and non-interactive types.
    const isInteractive = f.type === 'text' || f.type === 'textArea'
      || f.type === 'dropdown' || f.type === 'listbox';
    const insetPx = isInteractive && !f.cellBorder ? 2 * this.scale : 0;
    const inputArea = document.createElement('div');
    inputArea.style.position = 'absolute';
    inputArea.style.left = `${captionReservePx + insetPx}px`;
    inputArea.style.top = `${insetPx}px`;
    inputArea.style.width = `${w - captionReservePx - 2 * insetPx}px`;
    inputArea.style.height = `${h - 2 * insetPx}px`;

    let input: HTMLElement;
    switch (f.type) {
      case 'text': {
        // Comb fields (/Ff bit 25 + /MaxLen): the page content stream
        // already drew N cell dividers across the field's rect. Render
        // a row of N transparent single-character inputs so each glyph
        // lands centred inside its cell, and the dividers stay visible
        // through the input. Auto-advance + backspace-back wire the
        // cells together so typing feels like one continuous field.
        if (f.comb && f.maxLength && f.maxLength > 0) {
          const container = document.createElement('div');
          container.style.display = 'flex';
          container.style.width = '100%';
          container.style.height = '100%';
          container.style.background = 'transparent';
          const fontPx = f.fontSizePt ? f.fontSizePt * this.scale : Math.min(18, h * 0.65);
          const family = f.typeface ? `"${f.typeface}", Arial, sans-serif` : 'Arial, sans-serif';
          const valStr = String(f.value ?? '');
          const cells: HTMLInputElement[] = [];
          for (let i = 0; i < f.maxLength; i++) {
            const cell = document.createElement('input');
            cell.type = 'text';
            cell.maxLength = 1;
            cell.value = valStr.charAt(i);
            cell.disabled = f.readOnly;
            cell.style.flex = '1';
            cell.style.minWidth = '0';
            cell.style.height = '100%';
            cell.style.boxSizing = 'border-box';
            cell.style.background = 'transparent';
            cell.style.border = 'none';
            cell.style.outline = 'none';
            cell.style.padding = '0';
            cell.style.textAlign = 'center';
            cell.style.font = `${fontPx}px ${family}`;
            cell.style.color = f.fontColor ?? '#000';
            cells.push(cell);
            container.appendChild(cell);
          }
          for (let i = 0; i < cells.length; i++) {
            const idx = i;
            const cell = cells[idx];
            cell.addEventListener('input', () => {
              if (cell.value.length > 0 && idx < cells.length - 1) {
                cells[idx + 1].focus();
                cells[idx + 1].select();
              }
              const val = cells.map((c) => c.value).join('');
              this.onChange?.(f.name, val);
            });
            cell.addEventListener('keydown', (e) => {
              if (e.key === 'Backspace' && cell.value === '' && idx > 0) {
                e.preventDefault();
                cells[idx - 1].focus();
                cells[idx - 1].select();
              } else if (e.key === 'ArrowLeft' && cell.selectionStart === 0 && idx > 0) {
                e.preventDefault();
                cells[idx - 1].focus();
              } else if (e.key === 'ArrowRight'
                  && cell.selectionStart === cell.value.length
                  && idx < cells.length - 1) {
                e.preventDefault();
                cells[idx + 1].focus();
              }
            });
            cell.addEventListener('paste', (e) => {
              const txt = e.clipboardData?.getData('text') ?? '';
              if (!txt) return;
              e.preventDefault();
              for (let j = 0; j < txt.length && idx + j < cells.length; j++) {
                cells[idx + j].value = txt.charAt(j);
              }
              const last = Math.min(idx + txt.length, cells.length - 1);
              cells[last].focus();
              cells[last].select();
              const val = cells.map((c) => c.value).join('');
              this.onChange?.(f.name, val);
            });
          }
          input = container;
          break;
        }
        const inp = document.createElement('input');
        // /Ff bit 14 — render glyphs as bullets instead of plaintext.
        inp.type = f.password ? 'password' : 'text';
        inp.value = String(f.value ?? '');
        inp.disabled = f.readOnly;
        if (f.maxLength) inp.maxLength = f.maxLength;
        // /Ff bit 23 — DoNotSpellCheck. Browsers default to spell-check
        // on; only opt out when the form author explicitly disabled it.
        if (f.spellCheck === false) inp.spellcheck = false;
        // /Ff bit 24 — DoNotScroll. Clip overflow instead of letting
        // the text scroll horizontally past the visible cell.
        if (f.noScroll) inp.style.overflow = 'hidden';
        // Pin the input to fill the wrap exactly. Without absolute
        // positioning, the input's implicit min-content height (driven
        // by the font's line-height) can be larger than the wrap, and
        // it then extends below the wrap into the gap before the
        // following row — at fit-page scale the AcroForm widget rect
        // is only ~11px tall and the input would visually overflow
        // by 6-7px, dropping the typed value into the next cell.
        inp.style.position = 'absolute';
        inp.style.inset = '0';
        inp.style.boxSizing = 'border-box';
        inp.style.border = 'none';
        inp.style.outline = 'none';
        // Wrap must establish a positioning context so `inset: 0`
        // resolves against it.
        wrap.style.position ||= 'absolute';
        // Passive view shows pdfjs-rendered /AP through a transparent
        // input; focus switches to /MK /BG (or our default light-blue).
        this.wireAppearancePassthrough(inp, f.mkBackground ?? '#e7eef9', f);
        // XFA <margin> insets become input padding. Table cells get
        // tighter horizontal padding because column widths are usually
        // sized for the embedded font; system fonts run wider and clip
        // values like "21002221-DRW" otherwise.
        const padTop = (f.marginPt?.top ?? 0) * this.scale;
        const padBottom = (f.marginPt?.bottom ?? 0) * this.scale;
        const horizScale = f.cellBorder ? 0.4 : 1;
        const padRight = (f.marginPt?.right ?? 0) * this.scale * horizScale;
        const padLeft = (f.marginPt?.left ?? 0) * this.scale * horizScale;
        inp.style.padding = `${padTop}px ${padRight}px ${padBottom}px ${padLeft}px`;
        // Font: typeface + size from XFA. Default to 10pt (XFA spec
        // default) rather than a h-based heuristic — the heuristic
        // produces 12-13pt for tall cells, which overflows narrow
        // table columns.
        // Cap the font size so the default 1.2x line-height stays
        // within the input's actual pixel height. At fit-page scale
        // (~1.0) the AcroForm widget rect can be only ~10pt tall and
        // an 8pt font with 1.2x line-height (~12px box) overflows the
        // input downward, leaking the typed value into the cell
        // below. Pin line-height to the input height so the value
        // stays inside its row at every zoom level.
        const reqFontPx = (f.fontSizePt ?? 10) * this.scale;
        const fontPx = Math.min(reqFontPx, Math.max(6, h * 0.85));
        const family = f.typeface ? `"${f.typeface}", Arial, sans-serif` : 'Arial, sans-serif';
        const weight = f.fontWeight === 'bold' ? 'bold' : 'normal';
        inp.style.font = `${weight} ${fontPx}px ${family}`;
        inp.style.lineHeight = `${h}px`;
        inp.style.color = f.fontColor ?? '#000';
        // Paragraph alignment
        if (f.hAlign === 'right') inp.style.textAlign = 'right';
        else if (f.hAlign === 'center') inp.style.textAlign = 'center';
        else inp.style.textAlign = 'left';
        // /AA /K (Keystroke) — block non-numeric input as the user
        // types when the script is AFNumber_Keystroke. We don't run
        // arbitrary JS; we just match the canonical builtin and
        // enforce digits + optional leading minus + decimal point.
        if (f.keystrokeAction?.type === 'JavaScript'
            && /AFNumber_Keystroke/.test(f.keystrokeAction.code)) {
          inp.addEventListener('beforeinput', (e: any) => {
            const insertion = e.data ?? '';
            const start = inp.selectionStart ?? inp.value.length;
            const end = inp.selectionEnd ?? inp.value.length;
            const next = inp.value.slice(0, start) + insertion + inp.value.slice(end);
            // Allow empty / leading minus / digits / single decimal.
            if (next === '' || /^-?\d*\.?\d*$/.test(next)) return;
            e.preventDefault();
          });
        }
        inp.addEventListener('change', async () => {
          // Run /AA /V validation first — if it fails we still report
          // the change so the renderer-side state stays in sync, but
          // surface the failure to the user via an inline error
          // pinned to the field. Electron drops native window.alert
          // dialogs from the renderer, so we render our own.
          if (f.validateAction) {
            try {
              const result = await this.onValidate?.(f.name, inp.value, f.validateAction);
              if (result && result.ok === false) {
                this.showFieldError(wrap, result.message ?? 'Invalid value');
                inp.style.background = '#ffe5e5';
                inp.style.outline = '1px solid #c0392b';
              } else {
                this.clearFieldError(wrap);
                inp.style.background = '#e7eef9';
                inp.style.outline = 'none';
              }
            } catch (e) { console.warn('Validate handler failed:', e); }
          }
          // Apply /AA /F formatting (AFNumber_Format etc.) before
          // surfacing the change so the displayed + persisted value
          // are both the formatted form.
          if (f.formatAction) {
            try {
              const formatted = this.onFormat?.(f.name, inp.value, f.formatAction);
              if (formatted !== undefined && formatted !== inp.value) {
                inp.value = formatted;
              }
            } catch (e) { console.warn('Format handler failed:', e); }
          }
          this.onChange?.(f.name, inp.value);
        });
        // Clear the error as the user starts typing again.
        inp.addEventListener('input', () => {
          if (wrap.querySelector('.form-field-error')) {
            this.clearFieldError(wrap);
            inp.style.background = '#e7eef9';
            inp.style.outline = 'none';
          }
        });
        input = inp;
        break;
      }
      case 'textArea': {
        // Rich-text multiline (/Ff bit 26): render as contenteditable
        // so the XHTML stored in /RV survives round-trips. Bare text
        // values still fall through to the styled <textarea>.
        if (f.richText) {
          const div = document.createElement('div');
          div.contentEditable = f.readOnly ? 'false' : 'true';
          div.style.width = '100%';
          div.style.height = '100%';
          div.style.boxSizing = 'border-box';
          div.style.background = f.mkBackground ?? '#e7eef9';
          div.style.padding = '4px';
          div.style.overflow = 'auto';
          div.style.outline = 'none';
          if (f.richValue) div.innerHTML = f.richValue;
          else div.textContent = String(f.value ?? '');
          div.addEventListener('blur', () =>
            this.onChange?.(f.name, div.textContent ?? ''));
          input = div;
          break;
        }
        const ta = document.createElement('textarea');
        ta.value = String(f.value ?? '');
        ta.disabled = f.readOnly;
        if (f.maxLength) ta.maxLength = f.maxLength;
        if (f.spellCheck === false) ta.spellcheck = false;
        ta.style.width = '100%';
        ta.style.height = '100%';
        ta.style.boxSizing = 'border-box';
        ta.style.border = 'none';
        ta.style.outline = 'none';
        ta.style.resize = 'none';
        this.wireAppearancePassthrough(ta, f.mkBackground ?? '#e7eef9', f);
        // Browser default for <textarea> is top-aligned text, but
        // some user-agent stylesheets pick it up as `vertical-align:
        // baseline`, which makes typed text appear vertically centred
        // when the textarea is tall and empty. Pin it to top.
        ta.style.verticalAlign = 'top';
        const padTop = (f.marginPt?.top ?? 0) * this.scale;
        const padRight = (f.marginPt?.right ?? 0) * this.scale;
        const padBottom = (f.marginPt?.bottom ?? 0) * this.scale;
        const padLeft = (f.marginPt?.left ?? 0) * this.scale;
        ta.style.padding = `${padTop}px ${padRight}px ${padBottom}px ${padLeft}px`;
        const fontPx = f.fontSizePt ? f.fontSizePt * this.scale : 11;
        const family = f.typeface ? `"${f.typeface}", Arial, sans-serif` : 'Arial, sans-serif';
        ta.style.font = `${fontPx}px ${family}`;
        ta.style.color = f.fontColor ?? '#000';
        if (f.hAlign === 'right') ta.style.textAlign = 'right';
        else if (f.hAlign === 'center') ta.style.textAlign = 'center';
        ta.addEventListener('change', () => this.onChange?.(f.name, ta.value));
        input = ta;
        break;
      }
      case 'checkbox': {
        const inp = document.createElement('input');
        inp.type = 'checkbox';
        inp.checked = !!f.value;
        inp.disabled = f.readOnly;
        // Anchor the checkbox absolutely so it fills the wrap exactly.
        // Native <input type="checkbox"> defaults to inline display with
        // baseline alignment, which leaves a 2-4px gap at the top of
        // the wrap; the checkbox visually drifts below the page-drawn
        // box outline (most visible at fit-page zoom).
        inp.style.position = 'absolute';
        inp.style.inset = '0';
        inp.style.margin = '0';
        inp.style.cursor = f.readOnly ? 'default' : 'pointer';
        wrap.style.position ||= 'absolute';
        inp.addEventListener('change', () => this.onChange?.(f.name, inp.checked));
        input = inp;
        break;
      }
      case 'radio': {
        const container = document.createElement('div');
        container.style.display = 'flex';
        container.style.flexWrap = 'wrap';
        container.style.gap = '2px';
        container.style.alignItems = 'center';
        container.style.height = '100%';
        const opts = f.options ?? [];
        if (opts.length > 0) {
          for (const opt of opts) {
            const label = document.createElement('label');
            label.style.display = 'flex';
            label.style.alignItems = 'center';
            label.style.gap = '2px';
            label.style.cursor = f.readOnly ? 'default' : 'pointer';
            label.style.fontSize = `${Math.max(10, h * 0.5)}px`;
            const inp = document.createElement('input');
            inp.type = 'radio';
            inp.name = f.name;
            inp.value = opt;
            inp.checked = f.value === opt;
            inp.disabled = f.readOnly;
            // Click-to-deselect — see makeRadioWidget for rationale.
            if (!f.noToggleToOff) {
              let wasChecked = inp.checked;
              inp.addEventListener('mousedown', () => { wasChecked = inp.checked; });
              inp.addEventListener('click', () => {
                // Mask any stale /AP fill with an opaque container —
                // see makeRadioWidget for the same rationale.
                container.style.background = f.mkBackground ?? '#fff';
                if (wasChecked && !inp.disabled) {
                  inp.checked = false;
                  wasChecked = false;
                  this.onChange?.(f.name, '');
                }
              });
            }
            inp.addEventListener('change', () => this.onChange?.(f.name, opt));
            label.appendChild(inp);
            label.appendChild(document.createTextNode(opt));
            container.appendChild(label);
          }
        } else {
          const inp = document.createElement('input');
          inp.type = 'radio';
          inp.name = f.name;
          inp.checked = !!f.value;
          inp.disabled = f.readOnly;
          inp.addEventListener('change', () => this.onChange?.(f.name, f.name));
          container.appendChild(inp);
        }
        input = container;
        break;
      }
      case 'dropdown':
      case 'listbox': {
        // Editable combo (/Ff bit 19, dropdown only): render as <input>
        // backed by a <datalist> so the user can type free-text values
        // outside the option list, like Acrobat lets them.
        if (f.type === 'dropdown' && f.editable) {
          const container = document.createElement('div');
          container.style.width = '100%';
          container.style.height = '100%';
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.value = String(f.value ?? '');
          inp.disabled = f.readOnly;
          if (f.spellCheck === false) inp.spellcheck = false;
          if (f.tooltip) inp.title = f.tooltip;
          inp.style.width = '100%';
          inp.style.height = '100%';
          inp.style.boxSizing = 'border-box';
          inp.style.color = f.fontColor ?? '#000';
          inp.style.border = 'none';
          inp.style.outline = 'none';
          this.wireAppearancePassthrough(inp, f.mkBackground ?? '#e7eef9', f);
          const listId = `dl-${f.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
          inp.setAttribute('list', listId);
          const dl = document.createElement('datalist');
          dl.id = listId;
          for (const opt of f.options ?? []) {
            const o = document.createElement('option');
            o.value = opt;
            dl.appendChild(o);
          }
          // Combo /Ff bit 27 CommitOnSelChange: fire change as soon as
          // the user picks an option, instead of waiting for blur.
          if (f.commitOnSelChange) {
            inp.addEventListener('input', () => this.onChange?.(f.name, inp.value));
          } else {
            inp.addEventListener('change', () => this.onChange?.(f.name, inp.value));
          }
          container.appendChild(inp);
          container.appendChild(dl);
          input = container;
          break;
        }
        const sel = document.createElement('select');
        sel.disabled = f.readOnly;
        if (f.type === 'listbox') sel.multiple = true;
        if (f.spellCheck === false) sel.spellcheck = false;
        sel.style.width = '100%';
        sel.style.height = '100%';
        sel.style.boxSizing = 'border-box';
        sel.style.background = f.mkBackground ?? '#e7eef9';
        sel.style.color = f.fontColor ?? '#000';
        sel.style.border = 'none';
        sel.style.outline = 'none';
        const fontPx = f.fontSizePt ? f.fontSizePt * this.scale : Math.min(18, Math.max(10, h * 0.5));
        const family = f.typeface ? `"${f.typeface}", Arial, sans-serif` : 'Arial, sans-serif';
        sel.style.font = `${fontPx}px ${family}`;
        const padLeft = (f.marginPt?.left ?? 0) * this.scale;
        sel.style.paddingLeft = `${padLeft}px`;
        // Add an empty placeholder when value is unset, so the dropdown
        // doesn't auto-display the first option as if selected.
        const isEmptyValue = f.value === '' || f.value === null || f.value === undefined ||
          (Array.isArray(f.value) && f.value.length === 0);
        if (isEmptyValue) {
          const blank = document.createElement('option');
          blank.value = '';
          blank.textContent = '';
          blank.selected = true;
          sel.appendChild(blank);
        }
        for (const opt of f.options ?? []) {
          const o = document.createElement('option');
          o.value = opt;
          o.textContent = opt;
          if (Array.isArray(f.value) ? f.value.includes(opt) : f.value === opt) o.selected = true;
          sel.appendChild(o);
        }
        sel.addEventListener('change', () => {
          const selected = Array.from(sel.selectedOptions).map((o) => o.value);
          this.onChange?.(f.name, selected.length === 1 && f.type === 'dropdown' ? selected[0] : selected);
        });
        input = sel;
        break;
      }
      case 'signature': {
        const sig = document.createElement('div');
        sig.style.width = '100%';
        sig.style.height = '100%';
        sig.style.boxSizing = 'border-box';
        sig.style.background = '#e7eef9';
        sig.style.position = 'relative';
        sig.style.display = 'flex';
        sig.style.alignItems = 'center';
        sig.style.padding = '0 6px';
        if (f.signedBy) {
          // Signed appearance — Acrobat shows a stylized signer name
          // alongside "Digitally signed by …" and the signing date.
          // Mirror that layout but lighter weight (no script font).
          sig.style.cursor = 'default';
          sig.title = `Digitally signed by ${f.signedBy.name}`;
          const left = document.createElement('div');
          left.style.flex = '0 0 auto';
          left.style.fontSize = `${Math.max(14, h * 0.55)}px`;
          left.style.fontFamily = '"Brush Script MT", "Snell Roundhand", cursive';
          left.style.color = '#0c0c4a';
          left.style.marginRight = '10px';
          left.style.pointerEvents = 'none';
          left.textContent = f.signedBy.name;
          const right = document.createElement('div');
          right.style.flex = '1 1 auto';
          right.style.lineHeight = '1.2';
          right.style.fontSize = `${Math.max(8, h * 0.22)}px`;
          right.style.color = '#222';
          right.style.pointerEvents = 'none';
          right.style.whiteSpace = 'pre-line';
          const lines = [`Digitally signed by ${f.signedBy.name}`];
          if (f.signedBy.date) lines.push(`Date: ${formatPdfDate(f.signedBy.date)}`);
          right.textContent = lines.join('\n');
          sig.appendChild(left);
          sig.appendChild(right);
        } else {
          // Unsigned: red flag + "Sign…" placeholder; clicking opens
          // the sign dialog.
          sig.style.cursor = 'pointer';
          sig.title = 'Click to sign';
          sig.addEventListener('click', () => this.onSignClick?.(f.name));
          const flag = document.createElement('span');
          flag.textContent = '⚑';
          flag.style.color = '#c0392b';
          flag.style.fontSize = `${Math.max(10, h * 0.6)}px`;
          flag.style.marginRight = '6px';
          flag.style.lineHeight = '1';
          flag.style.pointerEvents = 'none';
          const hint = document.createElement('span');
          hint.textContent = 'Sign…';
          hint.style.color = '#888';
          hint.style.fontSize = `${Math.max(9, h * 0.4)}px`;
          hint.style.pointerEvents = 'none';
          sig.appendChild(flag);
          sig.appendChild(hint);
        }
        input = sig;
        break;
      }
      case 'button': {
        const btn = document.createElement('button');
        let captionText = '';
        {
          const cap = (f as any).caption as string | undefined;
          // /MK /CA "normal caption" wins over our derived label —
          // PDF authors set this explicitly to override the field
          // name (e.g. "Submit Application" instead of "btnSubmit").
          if (f.mkCaption !== undefined) {
            captionText = f.mkCaption;
          } else if (cap !== undefined) {
            captionText = cap;
          } else {
            const isXfaPath = /\bdata\[\d+\]\.|\.[A-Za-z_][A-Za-z0-9_]*\[\d+\]/.test(f.name);
            if (!isXfaPath) {
              const m = f.name.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
              captionText = m ? m[1] : '';
            }
          }
        }
        btn.textContent = captionText;
        // /MK /RC + /AC — swap captions on hover/press to mirror Acrobat.
        if (f.mkRolloverCaption) {
          btn.addEventListener('mouseenter', () => { btn.textContent = f.mkRolloverCaption!; });
          btn.addEventListener('mouseleave', () => { btn.textContent = captionText; });
        }
        if (f.mkDownCaption) {
          btn.addEventListener('mousedown', () => { btn.textContent = f.mkDownCaption!; });
          btn.addEventListener('mouseup', () => { btn.textContent = captionText; });
        }
        btn.style.width = '100%';
        btn.style.height = '100%';
        btn.style.boxSizing = 'border-box';
        btn.style.cursor = 'default';
        btn.style.color = '#000';
        // AcroForm buttons are almost always pre-painted into the page
        // content stream (the file author bakes the button background,
        // border and caption into the page so it looks identical when
        // printed). Drawing our own opaque button on top duplicates
        // that visual — at any zoom but especially at smaller scales
        // the two stack with a slight offset and the page-painted
        // caption reads through our overlay's caption (e.g. "HIDE
        // FIE..." over "HIDE FIELD"). Always render the HTML <button>
        // as a transparent click target so the page artwork is the
        // single source of visual truth.
        btn.style.background = 'transparent';
        btn.style.border = 'none';
        btn.style.color = 'transparent';
        // XFA row-attachment paperclip: clicking opens the bound file
        // from the PDF's embedded-files name tree.
        if (f.attachmentFilename) {
          btn.style.cursor = 'pointer';
          btn.title = `Open ${f.attachmentFilename}`;
          btn.addEventListener('click', (e) => {
            e.preventDefault();
            this.onAttachmentOpen?.(f.attachmentFilename!);
          });
        }
        // XFA <submit> action: typically a mailto: target that opens
        // the email composer pre-filled with the PDF as attachment.
        if (f.submitAction) {
          btn.style.cursor = 'pointer';
          btn.title = `Submit to ${f.submitAction.target}`;
          btn.addEventListener('click', (e) => {
            e.preventDefault();
            this.onSubmit?.(f.submitAction!.target, f.submitAction!.format);
          });
        }
        // AcroForm widget action — Reset / Submit / URI / Named / JS.
        if (f.widgetAction) {
          btn.style.cursor = 'pointer';
          btn.disabled = false;
          btn.addEventListener('click', (e) => {
            e.preventDefault();
            this.onWidgetAction?.(f.name, f.widgetAction!);
          });
        } else if (/^(clear|reset)/i.test(f.name)
                   || (f.mkCaption && /^(clear|reset)\b/i.test(f.mkCaption))) {
          // Heuristic: many tax forms (CRA TD1 etc.) ship a "Clear
          // Data" button whose behavior is implemented in Acrobat's
          // built-in JavaScript engine rather than as a /A action.
          // When the name or caption clearly indicates a reset, fire
          // a ResetForm to clear every field. Empty `fields` array
          // means "all fields".
          btn.style.cursor = 'pointer';
          btn.disabled = false;
          btn.addEventListener('click', (e) => {
            e.preventDefault();
            this.onWidgetAction?.(f.name, {
              type: 'ResetForm', fields: [], exclude: false,
            });
          });
        }
        // Smaller font so the caption fits the typical 25mm × 6mm button
        // at the natural zoom (Acrobat hard-codes 8pt for unconfigured
        // button captions). XFA-specified font size still overrides.
        const fontPx = f.fontSizePt ? f.fontSizePt * this.scale : 8 * this.scale;
        const family = f.typeface ? `"${f.typeface}", sans-serif` : 'Arial, sans-serif';
        btn.style.font = `${fontPx}px ${family}`;
        btn.style.padding = '0 4px';
        btn.style.overflow = 'hidden';
        btn.style.whiteSpace = 'nowrap';
        btn.style.textOverflow = 'ellipsis';
        input = btn;
        break;
      }
      case 'staticText': {
        // XFA <draw> labels: render as plain text with no input. Caption
        // already populated; no separate input element.
        // The caption-rendering branch above handled the visible text;
        // return wrap as-is.
        return wrap;
      }
      case 'image': {
        // XFA <draw> with embedded base64 image. The caption holds the
        // data URI (built in xfa-flow-layout.extractDrawImage).
        const img = document.createElement('img');
        img.src = String(f.caption ?? '');
        img.style.position = 'absolute';
        img.style.inset = '0';
        img.style.width = '100%';
        img.style.height = '100%';
        img.style.objectFit = 'fill';
        img.style.pointerEvents = 'none';
        // Make the WRAP transparent to clicks so any underlying clickable
        // overlay (e.g. an XFA row-attachment button stamped at the same
        // coordinates as the paperclip icon) catches the user's click.
        wrap.style.pointerEvents = 'none';
        // Remove the caption text overlay (it's the data URI, not display text).
        wrap.querySelectorAll('div').forEach((d) => d.remove());
        wrap.appendChild(img);
        return wrap;
      }
      case 'rect': {
        // XFA <draw> with a fill colour. Render as a coloured div.
        wrap.style.background = String(f.caption ?? 'transparent');
        wrap.querySelectorAll('div').forEach((d) => d.remove());
        return wrap;
      }
      case 'sectionBox': {
        // XFA subform with <border>. Render as a thin black-bordered div.
        wrap.style.background = 'transparent';
        wrap.style.border = '0.5px solid #000';
        wrap.style.boxSizing = 'border-box';
        wrap.style.pointerEvents = 'none';
        wrap.querySelectorAll('div').forEach((d) => d.remove());
        return wrap;
      }
      default:
        return null;
    }
    if (captionReservePx > 0) {
      inputArea.appendChild(input);
      wrap.appendChild(inputArea);
    } else if (isInteractive && insetPx > 0) {
      // No caption: still apply the same inset so a bare input field
      // gets the same airier appearance as one with a caption.
      const inset = document.createElement('div');
      inset.style.position = 'absolute';
      inset.style.left = `${insetPx}px`;
      inset.style.top = `${insetPx}px`;
      inset.style.width = `${w - 2 * insetPx}px`;
      inset.style.height = `${h - 2 * insetPx}px`;
      inset.appendChild(input);
      wrap.appendChild(inset);
    } else {
      wrap.appendChild(input);
    }
    return wrap;
  }
}
