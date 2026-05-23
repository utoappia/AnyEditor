import type { Annotation } from '@anyeditor/core';

export interface LinkAction {
  type: 'URI' | 'GoTo' | string;
  uri?: string;
  dest?: any;
  raw?: any;
}

export type LinkClickHandler = (action: LinkAction, annotation: Annotation) => void;
export type AnnotationSelectHandler = (annotationId: string | null) => void;
export type AnnotationGeometryChangeHandler = (
  annotationId: string,
  rect: { x: number; y: number; width: number; height: number },
  extra?: { lineCoordinates?: { x1: number; y1: number; x2: number; y2: number } },
) => void;

/**
 * Renders annotations as positioned DOM/SVG overlays on top of a page canvas.
 * PDF coords have origin at bottom-left; CSS coords have origin at top-left,
 * so y is flipped. All inputs are in PDF user-space units.
 */
export class AnnotationLayer {
  onLinkClick?: LinkClickHandler;
  onSelect?: AnnotationSelectHandler;
  onGeometryChange?: AnnotationGeometryChangeHandler;
  onNoteClick?: (annotationId: string) => void;
  onNoteDblClick?: (annotationId: string) => void;
  onFreeTextClick?: (annotationId: string) => void;
  onAnnotationDblClick?: (annotationId: string, type: string) => void;

  private overlay: HTMLDivElement;
  private svg: SVGSVGElement;
  private pageWidth: number;
  private pageHeight: number;
  private scale: number;
  private rotation: number;
  private selectedId: string | null = null;
  private annotations: Annotation[] = [];

  constructor(
    overlay: HTMLDivElement,
    pageWidth: number,
    pageHeight: number,
    scale: number,
    rotation: number,
  ) {
    this.overlay = overlay;
    this.pageWidth = pageWidth;
    this.pageHeight = pageHeight;
    this.scale = scale;
    this.rotation = rotation;
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('class', 'annotation-svg');
    this.svg.style.position = 'absolute';
    this.svg.style.inset = '0';
    this.svg.style.width = '100%';
    this.svg.style.height = '100%';
    this.svg.style.pointerEvents = 'none';
  }

  attach(): void {
    this.overlay.innerHTML = '';
    this.overlay.appendChild(this.svg);
  }

  setTransform(scale: number, rotation: number): void {
    this.scale = scale;
    this.rotation = rotation;
  }

  render(annotations: Annotation[]): void {
    while (this.svg.firstChild) this.svg.removeChild(this.svg.firstChild);
    this.overlay.querySelectorAll('.annotation-html').forEach((n) => n.remove());
    this.overlay.querySelectorAll('.selection-frame').forEach((n) => n.remove());

    this.annotations = annotations;
    for (const a of annotations) {
      this.renderAnnotation(a);
    }
    this.renderSelectionFrame();
  }

  setSelected(id: string | null): void {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.overlay.querySelectorAll('.selection-frame').forEach((n) => n.remove());
    this.renderSelectionFrame();
  }

  getSelected(): string | null {
    return this.selectedId;
  }

  /** Annotation types whose position is tied to text content and should not be moved/resized. */
  private static readonly NON_MOVABLE = new Set(['highlight', 'underline', 'strikethrough', 'squiggly']);

  private renderSelectionFrame(): void {
    if (!this.selectedId) return;
    const a = this.annotations.find((x) => x.id === this.selectedId);
    if (!a) return;
    if ((a as any)._imported) {
      // Read-only annotation; don't show edit handles
      return;
    }

    // Lines get two endpoint handles + a transparent drag track instead of a bounding frame.
    if (a.type === 'line' && a.lineCoordinates) {
      this.renderLineSelection(a);
      return;
    }

    const movable = !AnnotationLayer.NON_MOVABLE.has(a.type);

    const frame = document.createElement('div');
    frame.className = 'selection-frame annotation-html';
    const tl = this.toCss(a.rect.x, a.rect.y + a.rect.height);
    const br = this.toCss(a.rect.x + a.rect.width, a.rect.y);
    const left = Math.min(tl.x, br.x);
    const top = Math.min(tl.y, br.y);
    const w = Math.abs(br.x - tl.x);
    const h = Math.abs(br.y - tl.y);
    frame.style.position = 'absolute';
    frame.style.left = `${left - 2}px`;
    frame.style.top = `${top - 2}px`;
    frame.style.width = `${w + 4}px`;
    frame.style.height = `${h + 4}px`;
    frame.style.border = '1px dashed rgba(124,109,240,0.9)';
    frame.style.background = 'rgba(124,109,240,0.05)';
    frame.style.cursor = movable ? 'move' : 'default';
    frame.style.pointerEvents = 'auto';
    frame.dataset.annotationId = a.id;

    if (movable) {
      // Drag-to-move
      let drag: { startX: number; startY: number; origRect: typeof a.rect } | null = null;
      let hasMoved = false;
      frame.addEventListener('mousedown', (e) => {
        const tgt = e.target as HTMLElement;
        if (tgt.classList.contains('selection-handle')) return;
        // Modifier-click on an "openable" annotation (fileattachment / link)
        // opens it instead of starting a drag. The frame overlays the icon
        // after auto-select so this handler is needed in addition to the
        // icon's own mousedown branch.
        if ((a.type === 'fileattachment' || a.type === 'link')
            && (e.ctrlKey || e.metaKey || e.shiftKey)) {
          e.preventDefault();
          e.stopPropagation();
          if (a.type === 'fileattachment') {
            this.onAnnotationDblClick?.(a.id, 'fileattachment');
          } else {
            const action = (a as any)._action as LinkAction | undefined;
            if (action && this.onLinkClick) this.onLinkClick(action, a);
          }
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        hasMoved = false;
        drag = { startX: e.clientX, startY: e.clientY, origRect: { ...a.rect } };
      });
      const onMove = (e: MouseEvent) => {
        if (!drag) return;
        hasMoved = true;
        const dxCss = e.clientX - drag.startX;
        const dyCss = e.clientY - drag.startY;
        const { dx, dy } = this.cssDeltaToPdf(dxCss, dyCss);
        const newRect = {
          x: drag.origRect.x + dx,
          y: drag.origRect.y + dy,
          width: drag.origRect.width,
          height: drag.origRect.height,
        };
        this.onGeometryChange?.(a.id, newRect);
      };
      const onUp = () => { drag = null; };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);

      // Click handler: reset hasMoved flag
      frame.addEventListener('click', (e) => {
        e.stopPropagation();
        if (hasMoved) { hasMoved = false; }
      });
    } else {
      // Non-movable: just prevent click from deselecting
      frame.addEventListener('click', (e) => { e.stopPropagation(); });
    }

    // Double-click opens an editor (notes / freetext), the embedded file
    // (fileattachment), or follows the link (link). Link is now movable
    // so the dblclick has to live in the same gate as the others rather
    // than under the non-movable branch.
    if (a.type === 'note' || a.type === 'freetext' || a.type === 'fileattachment') {
      frame.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this.onAnnotationDblClick?.(a.id, a.type);
      });
    } else if (a.type === 'link') {
      frame.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        const action = (a as any)._action as LinkAction | undefined;
        if (action && this.onLinkClick) this.onLinkClick(action, a);
      });
    }

    this.overlay.appendChild(frame);

    // 4 corner resize handles (only for movable annotations)
    if (movable) {
      const corners: Array<['nw' | 'ne' | 'sw' | 'se', number, number]> = [
        ['nw', -3, -3],
        ['ne', w - 1, -3],
        ['sw', -3, h - 1],
        ['se', w - 1, h - 1],
      ];
      for (const [pos, hx, hy] of corners) {
        const handle = document.createElement('div');
        handle.className = `selection-handle handle-${pos}`;
        handle.style.position = 'absolute';
        handle.style.left = `${hx}px`;
        handle.style.top = `${hy}px`;
        handle.style.width = '8px';
        handle.style.height = '8px';
        handle.style.background = 'var(--accent, #7c6df0)';
        handle.style.border = '1px solid white';
        handle.style.borderRadius = '2px';
        handle.style.cursor = `${pos}-resize`;
        handle.style.pointerEvents = 'auto';

        let resize: { startX: number; startY: number; origRect: typeof a.rect } | null = null;
        handle.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          resize = { startX: e.clientX, startY: e.clientY, origRect: { ...a.rect } };
        });
        const resizeMove = (e: MouseEvent) => {
          if (!resize) return;
          const dxCss = e.clientX - resize.startX;
          const dyCss = e.clientY - resize.startY;
          const { dx, dy } = this.cssDeltaToPdf(dxCss, dyCss);
          let { x, y, width, height } = resize.origRect;
          if (pos === 'nw' || pos === 'sw') { x += dx; width -= dx; }
          if (pos === 'ne' || pos === 'se') { width += dx; }
          if (pos === 'sw' || pos === 'se') { y += dy; height -= dy; }
          if (pos === 'nw' || pos === 'ne') { height += dy; }
          if (width < 4 || height < 4) return;
          this.onGeometryChange?.(a.id, { x, y, width, height });
        };
        const resizeUp = () => { resize = null; };
        window.addEventListener('mousemove', resizeMove);
        window.addEventListener('mouseup', resizeUp);
        frame.appendChild(handle);
      }
    }
  }

  private renderLineSelection(a: Annotation): void {
    const lc = a.lineCoordinates!;
    const p1 = this.toCss(lc.x1, lc.y1);
    const p2 = this.toCss(lc.x2, lc.y2);

    const rectFromLc = (newLc: { x1: number; y1: number; x2: number; y2: number }) => ({
      x: Math.min(newLc.x1, newLc.x2),
      y: Math.min(newLc.y1, newLc.y2),
      width: Math.abs(newLc.x2 - newLc.x1),
      height: Math.abs(newLc.y2 - newLc.y1),
    });

    // Invisible drag track along the line — drag to translate both endpoints together.
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const length = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx);
    const trackThickness = 14;
    const track = document.createElement('div');
    track.className = 'selection-frame annotation-html line-selection-track';
    track.style.position = 'absolute';
    track.style.left = `${p1.x}px`;
    track.style.top = `${p1.y - trackThickness / 2}px`;
    track.style.width = `${length}px`;
    track.style.height = `${trackThickness}px`;
    track.style.transformOrigin = `0 ${trackThickness / 2}px`;
    track.style.transform = `rotate(${angle}rad)`;
    track.style.cursor = 'move';
    track.style.pointerEvents = 'auto';
    track.style.background = 'transparent';
    track.dataset.annotationId = a.id;

    let trackDrag: { startX: number; startY: number; origLc: typeof lc; origRect: typeof a.rect } | null = null;
    track.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      trackDrag = { startX: e.clientX, startY: e.clientY, origLc: { ...lc }, origRect: { ...a.rect } };
    });
    const trackMove = (e: MouseEvent) => {
      if (!trackDrag) return;
      const { dx: pdx, dy: pdy } = this.cssDeltaToPdf(e.clientX - trackDrag.startX, e.clientY - trackDrag.startY);
      const newLc = {
        x1: trackDrag.origLc.x1 + pdx,
        y1: trackDrag.origLc.y1 + pdy,
        x2: trackDrag.origLc.x2 + pdx,
        y2: trackDrag.origLc.y2 + pdy,
      };
      const newRect = {
        x: trackDrag.origRect.x + pdx,
        y: trackDrag.origRect.y + pdy,
        width: trackDrag.origRect.width,
        height: trackDrag.origRect.height,
      };
      this.onGeometryChange?.(a.id, newRect, { lineCoordinates: newLc });
    };
    const trackUp = () => { trackDrag = null; };
    window.addEventListener('mousemove', trackMove);
    window.addEventListener('mouseup', trackUp);
    track.addEventListener('click', (e) => e.stopPropagation());
    this.overlay.appendChild(track);

    // Two endpoint dots — drag to reshape that endpoint.
    const makeEndpoint = (which: 1 | 2, cx: number, cy: number) => {
      const size = 10;
      const dot = document.createElement('div');
      dot.className = 'selection-frame annotation-html selection-handle line-endpoint-handle';
      dot.style.position = 'absolute';
      dot.style.left = `${cx - size / 2}px`;
      dot.style.top = `${cy - size / 2}px`;
      dot.style.width = `${size}px`;
      dot.style.height = `${size}px`;
      dot.style.background = 'var(--accent, #7c6df0)';
      dot.style.border = '2px solid white';
      dot.style.borderRadius = '50%';
      dot.style.cursor = 'crosshair';
      dot.style.pointerEvents = 'auto';
      dot.style.boxShadow = '0 1px 3px rgba(0,0,0,0.4)';

      let resize: { startX: number; startY: number; origLc: typeof lc } | null = null;
      dot.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        resize = { startX: e.clientX, startY: e.clientY, origLc: { ...lc } };
      });
      const onMove = (e: MouseEvent) => {
        if (!resize) return;
        const { dx: pdx, dy: pdy } = this.cssDeltaToPdf(e.clientX - resize.startX, e.clientY - resize.startY);
        const newLc = { ...resize.origLc };
        if (which === 1) {
          newLc.x1 = resize.origLc.x1 + pdx;
          newLc.y1 = resize.origLc.y1 + pdy;
        } else {
          newLc.x2 = resize.origLc.x2 + pdx;
          newLc.y2 = resize.origLc.y2 + pdy;
        }
        this.onGeometryChange?.(a.id, rectFromLc(newLc), { lineCoordinates: newLc });
      };
      const onUp = () => { resize = null; };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      dot.addEventListener('click', (e) => e.stopPropagation());
      return dot;
    };

    this.overlay.appendChild(makeEndpoint(1, p1.x, p1.y));
    this.overlay.appendChild(makeEndpoint(2, p2.x, p2.y));
  }

  /** Convert CSS pixel delta to PDF user-space delta, accounting for rotation. */
  private cssDeltaToPdf(dxCss: number, dyCss: number): { dx: number; dy: number } {
    const s = this.scale;
    switch (((this.rotation % 360) + 360) % 360) {
      case 90:  return { dx: dyCss / s, dy: dxCss / s };
      case 180: return { dx: -dxCss / s, dy: dyCss / s };
      case 270: return { dx: -dyCss / s, dy: -dxCss / s };
      default:  return { dx: dxCss / s, dy: -dyCss / s };
    }
  }

  /** Hit-test PDF user-space point against annotations; returns the topmost id or null. */
  hitTest(pdfX: number, pdfY: number): string | null {
    // Iterate in reverse so the most-recently-drawn (topmost) wins
    for (let i = this.annotations.length - 1; i >= 0; i--) {
      const a = this.annotations[i];
      if ((a as any)._imported) continue;
      if (
        pdfX >= a.rect.x &&
        pdfX <= a.rect.x + a.rect.width &&
        pdfY >= a.rect.y &&
        pdfY <= a.rect.y + a.rect.height
      ) {
        return a.id;
      }
    }
    return null;
  }

  private renderAnnotation(a: Annotation): void {
    switch (a.type) {
      case 'highlight':
        this.drawTextMarkup(a, 'highlight');
        break;
      case 'underline':
        this.drawTextMarkup(a, 'underline');
        break;
      case 'strikethrough':
        this.drawTextMarkup(a, 'strikethrough');
        break;
      case 'squiggly':
        this.drawTextMarkup(a, 'squiggly');
        break;
      case 'square':
        this.drawRect(a);
        break;
      case 'circle':
        this.drawEllipse(a);
        break;
      case 'line':
        this.drawLine(a);
        break;
      case 'polygon':
        this.drawPolygon(a);
        break;
      case 'polyline':
        this.drawPolyline(a);
        break;
      case 'redact':
        this.drawRect(a, true);
        break;
      case 'ink':
        this.drawInk(a);
        break;
      case 'freetext':
        this.drawFreeText(a);
        break;
      case 'note':
        this.drawNote(a);
        break;
      case 'link':
        this.drawLink(a);
        break;
      case 'stamp':
        this.drawStampPlaceholder(a);
        break;
      case 'caret':
        this.drawCaret(a);
        break;
      case 'fileattachment':
        this.drawFileAttachment(a);
        break;
    }
  }

  /** Platform-friendly modifier key name for tooltips. */
  private modKeyHint(): string {
    return /Mac|iPhone|iPad/i.test(navigator.platform) ? 'Cmd' : 'Ctrl';
  }

  /**
   * Draw an invisible clickable hot-spot over a FileAttachment
   * annotation. The PDF's own /AP appearance (or pdfjs's default
   * paperclip rendering for /Name=/Paperclip) is already drawn into
   * the page canvas — overlaying our own glyph would stack two icons.
   * We just need a transparent click target with the correct cursor
   * + tooltip; clicking opens the file via the OS save dialog.
   */
  private drawFileAttachment(a: Annotation): void {
    const tl = this.toCss(a.rect.x, a.rect.y + a.rect.height);
    const w = a.rect.width * this.scale;
    const h = a.rect.height * this.scale;
    const fileName = (a as any).attachmentFileName as string | undefined;
    const div = document.createElement('div');
    div.className = 'annotation-html attachment-annotation';
    div.style.position = 'absolute';
    div.style.left = `${tl.x}px`;
    div.style.top = `${tl.y}px`;
    div.style.width = `${w}px`;
    div.style.height = `${h}px`;
    div.style.background = 'transparent';
    div.style.cursor = 'pointer';
    div.style.pointerEvents = 'auto';
    div.dataset.annotationId = a.id;
    div.title = fileName
      ? `Click to download ${fileName}`
      : 'Click to download attachment';
    // Use mousedown + stopImmediatePropagation so the open flow fires
    // before the annotation-layer's "select annotation" handler picks
    // up the click and replaces our overlay with a selection frame.
    // Once the selection frame appears it stacks on top of our div
    // and absorbs the next click, leaving the user with a non-
    // responsive paperclip — the mousedown fast-path avoids that.
    let firing = false;
    div.addEventListener('mousedown', (e) => {
      if (firing) return;
      firing = true;
      e.preventDefault();
      e.stopImmediatePropagation();
      e.stopPropagation();
      this.onAnnotationDblClick?.(a.id, 'fileattachment');
      // Reset shortly so the user can click again later.
      setTimeout(() => { firing = false; }, 500);
    });
    // Suppress the follow-up click so the page wrapper doesn't try to
    // deselect or re-select.
    div.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      e.stopPropagation();
    });
    this.overlay.appendChild(div);
  }

  /** Visual placeholder for 3D / RichMedia / unknown annotations. */
  private drawStampPlaceholder(a: Annotation): void {
    const tl = this.toCss(a.rect.x, a.rect.y + a.rect.height);
    const w = a.rect.width * this.scale;
    const h = a.rect.height * this.scale;
    // For file attachments, prefer a paperclip glyph and surface the filename
    // (kept on the annotation as `attachmentFileName`) so the tooltip reads
    // something useful instead of the literal type name.
    const fileName = (a as any).attachmentFileName as string | undefined;
    // For attachments, the user-facing label comes from `/Contents`
    // (editable via the Edit panel); fall back to the filename so the
    // icon is never blank for newly-attached files.
    const name = a.type === 'fileattachment'
      ? ((a.contents && a.contents.trim()) || fileName || '📎')
      : ((a as any).stampName || a.contents || a.type);
    const color = a.color || '#CC0000';

    const div = document.createElement('div');
    div.className = 'annotation-html stamp-annotation';
    div.style.position = 'absolute';
    div.style.left = `${tl.x}px`;
    div.style.top = `${tl.y}px`;
    div.style.width = `${w}px`;
    div.style.height = `${h}px`;
    div.style.border = `2px solid ${color}`;
    div.style.borderRadius = '3px';
    div.style.display = 'flex';
    div.style.alignItems = 'center';
    div.style.justifyContent = 'center';
    div.style.color = color;
    div.style.fontSize = `${Math.max(10, Math.min(h * 0.4, 28))}px`;
    div.style.fontWeight = 'bold';
    div.style.fontFamily = 'sans-serif';
    div.style.textTransform = 'uppercase';
    div.style.letterSpacing = '1px';
    div.style.background = `${color}11`;
    div.style.opacity = String(a.opacity);
    div.textContent = name;

    // Make file attachments openable in-place: double-click the on-page
    // icon to open the embedded file with the OS default app.
    if (a.type === 'fileattachment') {
      div.title = `Attachment: ${fileName ?? 'embedded file'} — double-click or ${this.modKeyHint()}-click to open`;
      div.style.cursor = 'pointer';
      div.style.pointerEvents = 'auto';
      div.dataset.annotationId = a.id;
      div.addEventListener('mousedown', (e) => {
        // Cmd/Ctrl/Shift-click → open the file directly (no select). This
        // matches Acrobat-style modifier-click behaviour and saves the
        // user a round-trip through "select then double-click".
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          this.onAnnotationDblClick?.(a.id, 'fileattachment');
          return;
        }
        // Allow selection but stop the page wrapper from creating a new
        // attachment when the fileattachment tool is still active.
        if (document.querySelector('.edit-tool-btn[data-tool="fileattachment"]')?.classList.contains('active')) {
          e.stopPropagation();
        }
      });
      div.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this.onAnnotationDblClick?.(a.id, 'fileattachment');
      });
    } else {
      div.title = `Stamp: ${name}`;
    }
    this.overlay.appendChild(div);
  }

  private drawLink(a: Annotation): void {
    const tl = this.toCss(a.rect.x, a.rect.y + a.rect.height);
    const link = document.createElement('a');
    link.className = 'annotation-html link-annotation';
    link.style.position = 'absolute';
    link.style.left = `${tl.x}px`;
    link.style.top = `${tl.y}px`;
    link.style.width = `${a.rect.width * this.scale}px`;
    link.style.height = `${a.rect.height * this.scale}px`;
    link.style.cursor = 'pointer';
    link.style.pointerEvents = 'auto';
    link.style.background = 'rgba(124,109,240,0.05)';
    link.style.borderBottom = '1px solid rgba(124,109,240,0.4)';
    const action = (a as any)._action as LinkAction | undefined;
    // Acrobat-style: link annotations are INVISIBLE clickable overlays
    // sitting on top of the underlying page text that already draws
    // the URL (e.g. CRA TD1 "canada.ca/..." links). Drawing the URI
    // again as visible text doubles the label. Only show explicit
    // /Contents (the author's chosen label); for URI-only links, the
    // click target + tooltip carry the meaning.
    if (a.contents && a.contents.trim()) {
      link.textContent = a.contents.trim();
      link.style.color = a.color || 'rgba(124,109,240,1)';
      link.style.textDecoration = 'underline';
      link.style.fontSize = `${Math.max(10, Math.min(a.rect.height * this.scale * 0.55, 14))}px`;
      link.style.fontFamily = 'sans-serif';
      link.style.padding = '0 4px';
      link.style.display = 'flex';
      link.style.alignItems = 'center';
      link.style.whiteSpace = 'nowrap';
      link.style.overflow = 'hidden';
      link.style.textOverflow = 'ellipsis';
    }
    link.style.opacity = String(a.opacity);
    link.title = `${action?.uri ?? 'link'} — double-click or ${this.modKeyHint()}-click to open`;
    link.href = '#';
    link.addEventListener('mousedown', (e) => {
      // Cmd/Ctrl/Shift-click → open the link directly (matches the
      // fileattachment UX). Otherwise let the event bubble so the page
      // wrapper's select-handler can select the annotation.
      if (e.ctrlKey || e.metaKey || e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        if (action && this.onLinkClick) this.onLinkClick(action, a);
      }
    });
    link.addEventListener('click', (e) => {
      // Always stop the anchor's default navigation. We never auto-follow
      // on plain click — selection is the default; opening is reserved
      // for modifier-click / double-click.
      e.preventDefault();
    });
    link.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      if (action && this.onLinkClick) this.onLinkClick(action, a);
    });
    this.overlay.appendChild(link);
  }

  /**
   * Convert PDF user-space coords to CSS pixels, mirroring pdfjs's
   * `getViewport({scale, rotation})` transform so annotations track the
   * rotated canvas exactly.
   */
  private toCss(x: number, y: number): { x: number; y: number } {
    const w = this.pageWidth;
    const h = this.pageHeight;
    const s = this.scale;
    switch (((this.rotation % 360) + 360) % 360) {
      case 90:
        return { x: y * s, y: x * s };
      case 180:
        return { x: (w - x) * s, y: y * s };
      case 270:
        return { x: (h - y) * s, y: (w - x) * s };
      default:
        return { x: x * s, y: (h - y) * s };
    }
  }

  private drawTextMarkup(a: Annotation, kind: string): void {
    if (a.quadPoints) {
      // quadPoints is an array of quads. Each quad can be either:
      // - flat: [x1,y1, x2,y2, x3,y3, x4,y4] (PDF spec, 8 numbers)
      // - points: [[x1,y1], [x2,y2], [x3,y3], [x4,y4]] (4 point-pairs)
      // Or the top-level array itself can be flat (legacy format).
      const allQuads = a.quadPoints;

      if (typeof allQuads[0] === 'number') {
        // Entire array is flat: [x1,y1, x2,y2, ..., x8,y8, x1,y1, ...]
        const flat = allQuads as unknown as number[];
        for (let q = 0; q + 8 <= flat.length; q += 8) {
          const pts = [
            { x: flat[q], y: flat[q + 1] },
            { x: flat[q + 2], y: flat[q + 3] },
            { x: flat[q + 4], y: flat[q + 5] },
            { x: flat[q + 6], y: flat[q + 7] },
          ];
          this.appendQuadPoly(pts, kind, a);
        }
      } else {
        // Array of quads, each quad being 4 [x,y] point-pairs
        for (const quad of allQuads) {
          const pairs = quad as unknown as number[][];
          if (pairs.length < 4) continue;
          const pts = pairs.slice(0, 4).map(p => ({ x: p[0], y: p[1] }));
          this.appendQuadPoly(pts, kind, a);
        }
      }
    } else {
      // Fallback: use the rect
      const tl = this.toCss(a.rect.x, a.rect.y + a.rect.height);
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', String(tl.x));
      rect.setAttribute('y', String(tl.y));
      rect.setAttribute('width', String(a.rect.width * this.scale));
      rect.setAttribute('height', String(a.rect.height * this.scale));
      rect.setAttribute('fill', a.color);
      rect.setAttribute('fill-opacity', String(a.opacity));
      this.svg.appendChild(rect);
    }
  }

  private appendQuadPoly(pts: Array<{ x: number; y: number }>, kind: string, a: Annotation): void {
    // PDF spec §12.5.6.10 QuadPoints order: 0=TL, 1=TR, 2=BL, 3=BR.
    if (pts.length < 4) return;

    // Compute CSS coords for the four corners
    const tl = this.toCss(pts[0].x, pts[0].y); // top-left
    const tr = this.toCss(pts[1].x, pts[1].y); // top-right
    const bl = this.toCss(pts[2].x, pts[2].y); // bottom-left
    const br = this.toCss(pts[3].x, pts[3].y); // bottom-right

    if (kind === 'highlight') {
      const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
      poly.setAttribute('points', `${tl.x},${tl.y} ${tr.x},${tr.y} ${br.x},${br.y} ${bl.x},${bl.y}`);
      poly.setAttribute('fill', a.color);
      poly.setAttribute('fill-opacity', String(a.opacity));
      this.svg.appendChild(poly);
    } else if (kind === 'underline') {
      // Line just below the text baseline (at bottom of the quad)
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', String(bl.x));
      line.setAttribute('y1', String(bl.y));
      line.setAttribute('x2', String(br.x));
      line.setAttribute('y2', String(br.y));
      line.setAttribute('stroke', a.color);
      line.setAttribute('stroke-width', String(this.scale));
      this.svg.appendChild(line);
    } else if (kind === 'strikethrough') {
      // Line through the vertical middle of the text
      const midY = (tl.y + bl.y) / 2;
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', String(Math.min(tl.x, bl.x)));
      line.setAttribute('y1', String(midY));
      line.setAttribute('x2', String(Math.max(tr.x, br.x)));
      line.setAttribute('y2', String(midY));
      line.setAttribute('stroke', a.color);
      line.setAttribute('stroke-width', String(this.scale));
      this.svg.appendChild(line);
    } else if (kind === 'squiggly') {
      // Wavy line along the baseline (bottom of the quad)
      const amplitude = 1.5 * this.scale;
      const wavelength = 4 * this.scale;
      const startX = bl.x;
      const endX = br.x;
      const baseY = bl.y + amplitude;
      let d = `M ${startX} ${baseY}`;
      for (let x = startX; x < endX; x += wavelength / 2) {
        const nextX = Math.min(x + wavelength / 2, endX);
        const midX = (x + nextX) / 2;
        const dir = ((x - startX) / (wavelength / 2)) % 2 < 1 ? -1 : 1;
        d += ` Q ${midX} ${baseY + dir * amplitude} ${nextX} ${baseY}`;
      }
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', a.color);
      path.setAttribute('stroke-width', String(this.scale));
      this.svg.appendChild(path);
    } else {
      // fallback: stroke the polygon outline
      const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
      poly.setAttribute('points', `${tl.x},${tl.y} ${tr.x},${tr.y} ${br.x},${br.y} ${bl.x},${bl.y}`);
      poly.setAttribute('fill', 'none');
      poly.setAttribute('stroke', a.color);
      poly.setAttribute('stroke-width', '1');
      this.svg.appendChild(poly);
    }
  }

  /**
   * Apply dash-pattern + linecap to an SVG stroke based on borderStyle.
   * For our 'dashed' / 'dotted' styles we derive the pattern from the
   * current stroke width so it scales with width (Acrobat-like
   * behaviour). For PDFs imported with a custom /D array we honour it
   * literally (in PDF user-space units, scaled by viewer zoom).
   */
  private applyStrokeStyle(el: SVGElement, a: Annotation): void {
    const style = a.borderStyle?.style;
    const w = a.borderStyle?.width ?? 1;
    const customDash = a.borderStyle?.dashArray;
    const s = this.scale;

    if (style === 'dotted') {
      // 0-length dash + round caps = circular dots of stroke-width diameter.
      el.setAttribute('stroke-dasharray', `0 ${2 * w * s}`);
      el.setAttribute('stroke-linecap', 'round');
      return;
    }
    if (style === 'dashed') {
      if (customDash && customDash.length > 0) {
        // Imported custom pattern — render in user-space units.
        const scaled = customDash.map((n) => Math.max(0.5, n * s)).join(' ');
        el.setAttribute('stroke-dasharray', scaled);
        if (customDash[0] <= 1) el.setAttribute('stroke-linecap', 'round');
      } else {
        // Width-relative default.
        el.setAttribute('stroke-dasharray', `${3 * w * s} ${3 * w * s}`);
      }
    }
  }

  private drawRect(a: Annotation, filled = false): void {
    const tl = this.toCss(a.rect.x, a.rect.y + a.rect.height);
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', String(tl.x));
    rect.setAttribute('y', String(tl.y));
    rect.setAttribute('width', String(a.rect.width * this.scale));
    rect.setAttribute('height', String(a.rect.height * this.scale));
    rect.setAttribute('fill', filled ? (a.interiorColor || '#000000') : 'none');
    rect.setAttribute('stroke', a.color);
    rect.setAttribute('stroke-width', String((a.borderStyle?.width ?? 1) * this.scale));
    rect.setAttribute('opacity', String(a.opacity));
    this.applyStrokeStyle(rect, a);
    this.svg.appendChild(rect);
  }

  private drawEllipse(a: Annotation): void {
    const center = this.toCss(a.rect.x + a.rect.width / 2, a.rect.y + a.rect.height / 2);
    const ellipse = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse');
    ellipse.setAttribute('cx', String(center.x));
    ellipse.setAttribute('cy', String(center.y));
    ellipse.setAttribute('rx', String((a.rect.width / 2) * this.scale));
    ellipse.setAttribute('ry', String((a.rect.height / 2) * this.scale));
    ellipse.setAttribute('fill', 'none');
    ellipse.setAttribute('stroke', a.color);
    ellipse.setAttribute('stroke-width', String((a.borderStyle?.width ?? 1) * this.scale));
    ellipse.setAttribute('opacity', String(a.opacity));
    this.applyStrokeStyle(ellipse, a);
    this.svg.appendChild(ellipse);
  }

  private drawLine(a: Annotation): void {
    const lc = a.lineCoordinates;
    const start = lc
      ? this.toCss(lc.x1, lc.y1)
      : this.toCss(a.rect.x, a.rect.y + a.rect.height);
    const end = lc
      ? this.toCss(lc.x2, lc.y2)
      : this.toCss(a.rect.x + a.rect.width, a.rect.y);
    const strokeW = (a.borderStyle?.width ?? 1) * this.scale;
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', String(start.x));
    line.setAttribute('y1', String(start.y));
    line.setAttribute('x2', String(end.x));
    line.setAttribute('y2', String(end.y));
    line.setAttribute('stroke', a.color);
    line.setAttribute('stroke-width', String(strokeW));
    line.setAttribute('opacity', String(a.opacity));
    this.applyStrokeStyle(line, a);
    this.svg.appendChild(line);

    // ISO 32000-2 §12.5.6.7 /LE — draw markers at p1 and p2.
    const endings = a.lineEndings;
    if (endings) {
      const [startStyle, endStyle] = endings;
      if (startStyle && startStyle !== 'None') this.drawLineEnding(start, end, startStyle, strokeW, a);
      if (endStyle && endStyle !== 'None') this.drawLineEnding(end, start, endStyle, strokeW, a);
    }
  }

  /**
   * Render one of the 10 standard PDF line-ending styles at point `at`,
   * with the line coming from `toward`. Marker size scales with stroke
   * width (Adobe convention: ~9 × line width, with a sensible minimum).
   */
  private drawLineEnding(
    at: { x: number; y: number },
    toward: { x: number; y: number },
    style: string,
    strokeW: number,
    a: Annotation,
  ): void {
    const ns = 'http://www.w3.org/2000/svg';
    const size = Math.max(8, strokeW * 4);
    const dx = at.x - toward.x;
    const dy = at.y - toward.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;       // unit vector pointing AWAY from the other end
    const uy = dy / len;
    const px = -uy;            // perpendicular
    const py = ux;
    const halfW = size * 0.5;
    const setCommon = (el: SVGElement, fill: string) => {
      el.setAttribute('fill', fill);
      el.setAttribute('stroke', a.color);
      el.setAttribute('stroke-width', String(Math.max(1, strokeW)));
      el.setAttribute('stroke-linejoin', 'miter');
      el.setAttribute('opacity', String(a.opacity));
    };

    switch (style) {
      case 'OpenArrow':
      case 'ClosedArrow':
      case 'ROpenArrow':
      case 'RClosedArrow': {
        const reverse = style.startsWith('R');
        // Non-reverse: tip at `at`, base set back toward the line center.
        // Reverse: base at `at`, tip extends past `at` outward.
        const tipX = reverse ? at.x + ux * size : at.x;
        const tipY = reverse ? at.y + uy * size : at.y;
        const baseX = reverse ? at.x : at.x - ux * size;
        const baseY = reverse ? at.y : at.y - uy * size;
        const b1x = baseX + px * halfW, b1y = baseY + py * halfW;
        const b2x = baseX - px * halfW, b2y = baseY - py * halfW;
        const closed = style.endsWith('ClosedArrow');
        if (closed) {
          const poly = document.createElementNS(ns, 'polygon');
          poly.setAttribute('points', `${tipX},${tipY} ${b1x},${b1y} ${b2x},${b2y}`);
          setCommon(poly, a.color);
          this.svg.appendChild(poly);
        } else {
          const path = document.createElementNS(ns, 'path');
          path.setAttribute('d', `M ${b1x} ${b1y} L ${tipX} ${tipY} L ${b2x} ${b2y}`);
          setCommon(path, 'none');
          this.svg.appendChild(path);
        }
        break;
      }
      case 'Square': {
        const rect = document.createElementNS(ns, 'rect');
        rect.setAttribute('x', String(at.x - halfW));
        rect.setAttribute('y', String(at.y - halfW));
        rect.setAttribute('width', String(size));
        rect.setAttribute('height', String(size));
        setCommon(rect, a.color);
        this.svg.appendChild(rect);
        break;
      }
      case 'Circle': {
        const c = document.createElementNS(ns, 'circle');
        c.setAttribute('cx', String(at.x));
        c.setAttribute('cy', String(at.y));
        c.setAttribute('r', String(halfW));
        setCommon(c, a.color);
        this.svg.appendChild(c);
        break;
      }
      case 'Diamond': {
        const poly = document.createElementNS(ns, 'polygon');
        poly.setAttribute('points',
          `${at.x},${at.y - halfW} ${at.x + halfW},${at.y} ${at.x},${at.y + halfW} ${at.x - halfW},${at.y}`);
        setCommon(poly, a.color);
        this.svg.appendChild(poly);
        break;
      }
      case 'Butt':
      case 'Slash': {
        // Butt: 90° tick across the line. Slash: 60° tick (30° from line tangent per §12.5.6.7).
        const angle = style === 'Slash' ? Math.PI / 3 : Math.PI / 2;
        const cos = Math.cos(angle), sin = Math.sin(angle);
        // Rotate the outward unit vector by `angle` to get the tick direction.
        const tx = ux * cos - uy * sin;
        const ty = ux * sin + uy * cos;
        const line2 = document.createElementNS(ns, 'line');
        line2.setAttribute('x1', String(at.x - tx * halfW));
        line2.setAttribute('y1', String(at.y - ty * halfW));
        line2.setAttribute('x2', String(at.x + tx * halfW));
        line2.setAttribute('y2', String(at.y + ty * halfW));
        line2.setAttribute('stroke', a.color);
        line2.setAttribute('stroke-width', String(Math.max(1, strokeW)));
        line2.setAttribute('stroke-linecap', 'butt');
        line2.setAttribute('opacity', String(a.opacity));
        this.svg.appendChild(line2);
        break;
      }
    }
  }

  private drawPolygon(a: Annotation): void {
    if (!a.vertices || a.vertices.length < 2) return;
    const d = a.vertices
      .map((pt, i) => {
        const css = this.toCss(pt.x, pt.y);
        return `${i === 0 ? 'M' : 'L'}${css.x} ${css.y}`;
      })
      .join(' ') + ' Z';
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    path.setAttribute('points', a.vertices.map(v => {
      const css = this.toCss(v.x, v.y);
      return `${css.x},${css.y}`;
    }).join(' '));
    path.setAttribute('fill', a.interiorColor || 'none');
    path.setAttribute('stroke', a.color);
    path.setAttribute('stroke-width', String((a.borderStyle?.width ?? 1) * this.scale));
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('opacity', String(a.opacity));
    this.applyStrokeStyle(path, a);
    this.svg.appendChild(path);
  }

  private drawPolyline(a: Annotation): void {
    if (!a.vertices || a.vertices.length < 2) return;
    const d = a.vertices
      .map((pt, i) => {
        const css = this.toCss(pt.x, pt.y);
        return `${i === 0 ? 'M' : 'L'}${css.x} ${css.y}`;
      })
      .join(' ');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', a.color);
    path.setAttribute('stroke-width', String((a.borderStyle?.width ?? 1) * this.scale));
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('opacity', String(a.opacity));
    this.applyStrokeStyle(path, a);
    this.svg.appendChild(path);
  }

  private drawInk(a: Annotation): void {
    if (!a.inkPaths) return;
    for (const path of a.inkPaths) {
      if (path.length < 2) continue;
      const d = path
        .map((p, i) => {
          const css = this.toCss(p.x, p.y);
          return `${i === 0 ? 'M' : 'L'}${css.x} ${css.y}`;
        })
        .join(' ');
      const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      el.setAttribute('d', d);
      el.setAttribute('fill', 'none');
      el.setAttribute('stroke', a.color);
      el.setAttribute('stroke-width', String((a.borderStyle?.width ?? 2) * this.scale));
      el.setAttribute('stroke-linecap', 'round');
      el.setAttribute('stroke-linejoin', 'round');
      el.setAttribute('opacity', String(a.opacity));
      this.applyStrokeStyle(el, a);
      this.svg.appendChild(el);
    }
  }

  private drawFreeText(a: Annotation): void {
    const tl = this.toCss(a.rect.x, a.rect.y + a.rect.height);
    const div = document.createElement('div');
    div.className = 'annotation-html freetext';
    div.style.position = 'absolute';
    div.style.left = `${tl.x}px`;
    div.style.top = `${tl.y}px`;
    div.style.minWidth = `${a.rect.width * this.scale}px`;
    div.style.color = a.color;
    div.style.fontSize = `${12 * this.scale}px`;
    div.style.fontFamily = 'sans-serif';
    div.style.opacity = String(a.opacity);
    div.style.pointerEvents = 'auto';
    div.style.cursor = 'text';
    div.textContent = a.contents;
    div.dataset.annotationId = a.id;
    div.addEventListener('mousedown', (e) => {
      if (document.querySelector('.edit-tool-btn[data-tool="freetext"]')?.classList.contains('active')) {
        e.stopPropagation();
      }
    });
    div.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onFreeTextClick?.(a.id);
    });
    this.overlay.appendChild(div);
  }

  /**
   * Caret annotation (ISO 32000-2 §12.5.6.11). The drawn glyph fits inside
   * the annotation rect — resizing the rect resizes the visible symbol.
   * `/Sy /P` renders the paragraph mark (¶); default `/None` renders an
   * upward-pointing triangle (the conventional "insert here" caret).
   */
  private drawCaret(a: Annotation): void {
    const tl = this.toCss(a.rect.x, a.rect.y + a.rect.height);
    const br = this.toCss(a.rect.x + a.rect.width, a.rect.y);
    const minX = Math.min(tl.x, br.x);
    const maxX = Math.max(tl.x, br.x);
    const minY = Math.min(tl.y, br.y);
    const maxY = Math.max(tl.y, br.y);
    const midX = (minX + maxX) / 2;
    const ns = 'http://www.w3.org/2000/svg';

    if ((a as any).caretSymbol === 'P') {
      const text = document.createElementNS(ns, 'text');
      const fontSize = (maxY - minY) * 0.9;
      text.setAttribute('x', String(midX));
      text.setAttribute('y', String(maxY - (maxY - minY) * 0.1));
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('font-size', String(fontSize));
      text.setAttribute('font-family', 'serif');
      text.setAttribute('fill', a.color);
      text.setAttribute('opacity', String(a.opacity));
      text.textContent = '¶';
      this.svg.appendChild(text);
      return;
    }

    // Default symbol — upward-pointing triangle filling the rect.
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', `M ${midX} ${minY} L ${maxX} ${maxY} L ${minX} ${maxY} Z`);
    path.setAttribute('fill', a.color);
    path.setAttribute('stroke', a.color);
    path.setAttribute('stroke-width', String(Math.max(1, this.scale)));
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('opacity', String(a.opacity));
    this.svg.appendChild(path);
  }

  private drawNote(a: Annotation): void {
    const tl = this.toCss(a.rect.x, a.rect.y + a.rect.height);
    const note = document.createElement('div');
    note.className = 'annotation-html sticky-note';
    note.style.position = 'absolute';
    note.style.left = `${tl.x}px`;
    note.style.top = `${tl.y}px`;
    note.style.width = `${24 * this.scale}px`;
    note.style.height = `${24 * this.scale}px`;
    note.style.background = a.color;
    note.style.borderRadius = '50%';
    note.style.boxShadow = '0 1px 3px rgba(0,0,0,0.4)';
    note.style.cursor = 'pointer';
    note.style.pointerEvents = 'auto';
    note.title = a.contents || '(empty note)';
    note.textContent = '✎';
    note.style.display = 'flex';
    note.style.alignItems = 'center';
    note.style.justifyContent = 'center';
    note.style.fontSize = `${14 * this.scale}px`;
    note.style.color = '#000';
    note.dataset.annotationId = a.id;
    note.addEventListener('mousedown', (e) => {
      // Stop propagation in Note tool mode to prevent new note creation.
      // In Select mode, let it bubble so the selection frame handles drag/double-click.
      if (document.querySelector('.edit-tool-btn[data-tool="note"]')?.classList.contains('active')) {
        e.stopPropagation();
      }
    });
    note.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onNoteClick?.(a.id);
    });
    this.overlay.appendChild(note);
  }
}
