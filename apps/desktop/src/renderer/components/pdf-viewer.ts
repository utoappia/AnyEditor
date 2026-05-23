import type { Tool } from '../app';
import type { Annotation, FormField } from '@anyeditor/core';
import { AnnotationLayer } from './annotation-layer';
import { FormLayer } from './form-layer';
import { TextLayer } from 'pdfjs-dist';

interface ViewerCallbacks {
  onPageChange(index: number): void;
  onScaleChange(scale: number): void;
  onAnnotationDraw?(action: AnnotationDrawAction): void;
  onTextSelect?(action: { tool: Tool; pageIndex: number; rects: Array<{ x: number; y: number; width: number; height: number }> }): void;
  onLinkClick?(action: { type: string; uri?: string; dest?: any; raw?: any }, annotation: Annotation): void;
  onFormChange?(fieldName: string, value: string | boolean | string[]): void;
  onAnnotationSelect?(annotationId: string | null): void;
  onAnnotationGeometryChange?(annotationId: string, rect: { x: number; y: number; width: number; height: number }, extra?: { lineCoordinates?: { x1: number; y1: number; x2: number; y2: number } }): void;
  onNoteEdit?(annotationId: string, pageIndex: number): void;
  onFreeTextEdit?(annotationId: string, pageIndex: number): void;
  onFileAttachmentOpen?(annotationId: string): void;
  /** Fired when an XFA row-attachment paperclip button is clicked. */
  onXfaAttachmentOpen?(filename: string): void;
  /** Fired when an XFA signature field is clicked — open the sign dialog. */
  onXfaSignClick?(fieldName: string): void;
  /** Fired when an XFA submit button is clicked — opens email/web submit flow. */
  onXfaSubmit?(target: string, format: string): void;
  /** Fired when an AcroForm button widget triggers a /A action. */
  onFormAction?(fieldName: string, action: import('@anyeditor/core').FormFieldAction): void;
  /** Fired when a text field's /AA /V Validate script needs to run.
   *  Handler returns ok=false (with message) when validation fails. */
  onFormValidate?(fieldName: string, value: string, action: import('@anyeditor/core').FormFieldAction):
    Promise<{ ok: boolean; message?: string }> | { ok: boolean; message?: string };
  /** Format-script handler — returns the display string for /AA /F. */
  onFormFormat?(fieldName: string, value: string, action: import('@anyeditor/core').FormFieldAction): string;
  /**
   * Fired when the user clicks a /3D annotation placeholder on the page.
   * The app should open the existing 3D viewer with the model bytes.
   */
  onView3DModel?(model: { pageIndex: number; modelKind: 'U3D' | 'PRC' | 'unknown'; bytes: Uint8Array; suggestedName: string }): void;
  /** Save / Print / Zoom / Find live in the viewer's own top bar
   *  (above the PDF content) rather than the global toolbar — they
   *  act on the open document and feel native there. */
  onSave?(): void;
  onPrint?(): void;
  onZoomIn?(): void;
  onZoomOut?(): void;
  onZoomSet?(scale: number): void;
  onFitWidth?(): void;
  onFitPage?(): void;
  onSearch?(): void;
}

/** Opaque per-document state captured by `PDFViewer.snapshotState()`
 *  and replayed by `restoreState()` so switching tabs preserves the
 *  rendered canvases instead of re-rendering from scratch. */
export interface ViewerSnapshot {
  pdfjsDoc: any;
  scale: number;
  pageCanvases: HTMLCanvasElement[];
  pageRotations: number[];
  pageDimensions: Array<{ width: number; height: number }>;
  annotationLayers: any[];
  formLayers: any[];
  textLayerDivs: HTMLDivElement[];
  annotations: any[];
  formFields: any[];
  renderedPages: Set<number>;
  optionalContentConfig: any;
  coverPageForXfa: boolean;
  xfaPageOverridePt: { width: number; height: number } | null;
  pagesContainer: HTMLElement;
  scrollTop: number;
  selectedAnnotationId: string | null;
}

export interface AnnotationDrawAction {
  tool: Tool;
  pageIndex: number;
  rect: { x: number; y: number; width: number; height: number };
  inkPath?: Array<{ x: number; y: number }>;
  vertices?: Array<{ x: number; y: number }>;
  lineCoordinates?: { x1: number; y1: number; x2: number; y2: number };
}

export class PDFViewer {
  element: HTMLElement;
  private scrollContainer!: HTMLElement;
  private pagesContainer!: HTMLElement;
  private pdfjsDoc: any = null;
  private scale = 1.0;
  private pageCanvases: HTMLCanvasElement[] = [];
  private pageRotations: number[] = [];
  private pageDimensions: Array<{ width: number; height: number }> = [];
  private annotationLayers: AnnotationLayer[] = [];
  private selectionHighlightLayer: HTMLDivElement;
  private annotations: Annotation[] = [];
  private formLayers: FormLayer[] = [];
  formFields: FormField[] = [];
  private textLayerDivs: HTMLDivElement[] = [];
  private selectedAnnotationId: string | null = null;
  private optionalContentConfig: any = null;
  private currentTool: Tool = 'select';
  /** Zoom-percentage <select> in the viewer toolbar. The app calls
   *  setZoomDisplay() after any scale change so the dropdown reflects
   *  the active zoom. */
  private zoomSelect!: HTMLSelectElement;
  /** Live-draw stroke style for the ink tool. Updated by app.ts
   *  whenever the user changes the colour/width in the sidebar so
   *  the live SVG preview matches the final committed annotation. */
  private inkStrokeStyle: { color: string; width: number } = { color: '#FF0000', width: 2 };
  private isRendering = false;
  private renderedPages = new Set<number>();
  private observer!: IntersectionObserver;
  private programmaticScrollUntil = 0;

  constructor(private callbacks: ViewerCallbacks) {
    this.element = document.createElement('div');
    this.element.className = 'pdf-viewer';
    this.selectionHighlightLayer = document.createElement('div');
    this.selectionHighlightLayer.className = 'selection-highlight-layer';
    this.build();
    this.attachTextSelectionHandler();
    this.setupSelectionHighlights();
  }

  private build(): void {
    // Viewer-local top bar: Save / Print / Zoom controls live here,
    // directly above the PDF content. The global toolbar at the top
    // of the window keeps Open + Search.
    const viewerToolbar = document.createElement('div');
    viewerToolbar.className = 'viewer-toolbar';
    const mkBtn = (title: string, icon: string, onClick: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.className = 'viewer-toolbar-btn';
      b.title = title;
      b.textContent = icon;
      b.addEventListener('click', onClick);
      return b;
    };
    const mkSep = () => {
      const s = document.createElement('div');
      s.className = 'viewer-toolbar-sep';
      return s;
    };
    viewerToolbar.appendChild(mkBtn('Save', '💾', () => this.callbacks.onSave?.()));
    viewerToolbar.appendChild(mkBtn('Print', '🖨️', () => this.callbacks.onPrint?.()));
    viewerToolbar.appendChild(mkSep());
    viewerToolbar.appendChild(mkBtn('Zoom Out', '−', () => this.callbacks.onZoomOut?.()));
    this.zoomSelect = document.createElement('select');
    this.zoomSelect.className = 'viewer-zoom-select';
    [50, 75, 100, 125, 150, 200, 300, 400].forEach((z) => {
      const opt = document.createElement('option');
      opt.value = (z / 100).toString();
      opt.textContent = `${z}%`;
      this.zoomSelect.appendChild(opt);
    });
    this.zoomSelect.value = '1';
    this.zoomSelect.addEventListener('change', () => {
      this.callbacks.onZoomSet?.(parseFloat(this.zoomSelect.value));
    });
    viewerToolbar.appendChild(this.zoomSelect);
    viewerToolbar.appendChild(mkBtn('Zoom In', '+', () => this.callbacks.onZoomIn?.()));
    // Fit Width / Fit Page live at the bottom-right of the window
    // (page-nav-bar) next to the zoom-readout, so the zoom-related
    // controls are clustered together.

    // Right-aligned spacer pushes the Search button to the far right
    // of the viewer toolbar, matching how desktop PDF readers place
    // search away from the file/zoom controls.
    const spacer = document.createElement('div');
    spacer.className = 'viewer-toolbar-spacer';
    viewerToolbar.appendChild(spacer);
    viewerToolbar.appendChild(mkBtn('Find', '🔍', () => this.callbacks.onSearch?.()));
    this.element.appendChild(viewerToolbar);

    this.scrollContainer = document.createElement('div');
    this.scrollContainer.className = 'viewer-scroll';

    this.pagesContainer = document.createElement('div');
    this.pagesContainer.className = 'viewer-pages';

    this.scrollContainer.appendChild(this.pagesContainer);
    this.element.appendChild(this.scrollContainer);
    this.element.appendChild(this.selectionHighlightLayer);

    // Track visible pages via IntersectionObserver
    this.observer = new IntersectionObserver(
      (entries) => {
        // Render any intersecting page (lazy rendering trigger)
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const pageIndex = parseInt((entry.target as HTMLElement).dataset.pageIndex ?? '0');
            this.renderPage(pageIndex);
          }
        }
        // Suppress observer-driven page changes during programmatic scroll
        if (Date.now() < this.programmaticScrollUntil) return;
        // Active page = the topmost intersecting page (matches what user reads first)
        const visible = entries.filter((e) => e.isIntersecting);
        if (visible.length > 0) {
          const topmost = visible.reduce((a, b) =>
            a.boundingClientRect.top <= b.boundingClientRect.top ? a : b
          );
          const pageIndex = parseInt((topmost.target as HTMLElement).dataset.pageIndex ?? '0');
          this.callbacks.onPageChange(pageIndex);
        }
      },
      { root: this.scrollContainer, threshold: [0, 0.25, 0.5, 0.75, 1] },
    );

    // Handle scroll for lazy rendering
    this.scrollContainer.addEventListener('scroll', () => {
      this.renderVisiblePages();
    });

    // Handle Ctrl+scroll for zoom
    this.scrollContainer.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const delta = e.deltaY > 0 ? -0.1 : 0.1;
        const newScale = Math.max(0.25, Math.min(5.0, this.scale + delta));
        this.setScale(newScale);
        this.callbacks.onScaleChange(newScale);
      }
    }, { passive: false });
  }

  showWelcome(): void {
    this.pagesContainer.innerHTML = `
      <div class="welcome">
        <div class="welcome-icon">📄</div>
        <h2>AnyEditor</h2>
        <p>Open a PDF file to get started</p>
        <p class="shortcut-hint">Ctrl/Cmd + O to open</p>
      </div>
    `;
  }

  /** Snapshot the viewer's per-document state so the caller can stash
   *  it and restore later (used for tab caching — switching back to a
   *  tab reuses the already-rendered canvases instead of re-rendering
   *  from scratch). The pagesContainer is *removed* from the DOM so
   *  the next loadDocument can install a fresh empty one. */
  snapshotState(): ViewerSnapshot {
    const snap: ViewerSnapshot = {
      pdfjsDoc: this.pdfjsDoc,
      scale: this.scale,
      pageCanvases: this.pageCanvases,
      pageRotations: this.pageRotations,
      pageDimensions: this.pageDimensions,
      annotationLayers: this.annotationLayers,
      formLayers: this.formLayers,
      textLayerDivs: this.textLayerDivs,
      annotations: this.annotations,
      formFields: this.formFields,
      renderedPages: new Set(this.renderedPages),
      optionalContentConfig: this.optionalContentConfig,
      coverPageForXfa: this.coverPageForXfa,
      xfaPageOverridePt: this.xfaPageOverridePt,
      pagesContainer: this.pagesContainer,
      scrollTop: this.scrollContainer?.scrollTop ?? 0,
      selectedAnnotationId: this.selectedAnnotationId,
    };
    // Swap the live pagesContainer for a fresh empty one so the next
    // loadDocument operates on a clean slate while the rendered DOM
    // for the outgoing tab stays parked in the snapshot.
    if (this.pagesContainer?.parentNode === this.scrollContainer) {
      this.scrollContainer.removeChild(this.pagesContainer);
    }
    this.pagesContainer = document.createElement('div');
    this.pagesContainer.className = 'viewer-pages';
    this.scrollContainer.appendChild(this.pagesContainer);
    return snap;
  }

  /** Re-attach a previous snapshot. Restores every per-document field
   *  AND re-inserts the cached pagesContainer back into the scroll
   *  container so the user sees the prior render instantly. */
  restoreState(snap: ViewerSnapshot): void {
    this.pdfjsDoc = snap.pdfjsDoc;
    this.scale = snap.scale;
    this.pageCanvases = snap.pageCanvases;
    this.pageRotations = snap.pageRotations;
    this.pageDimensions = snap.pageDimensions;
    this.annotationLayers = snap.annotationLayers;
    this.formLayers = snap.formLayers;
    this.textLayerDivs = snap.textLayerDivs;
    this.annotations = snap.annotations;
    this.formFields = snap.formFields;
    this.renderedPages = snap.renderedPages;
    this.optionalContentConfig = snap.optionalContentConfig;
    this.coverPageForXfa = snap.coverPageForXfa;
    this.xfaPageOverridePt = snap.xfaPageOverridePt;
    this.selectedAnnotationId = snap.selectedAnnotationId;
    // Swap the pages container back in. The old empty one (from any
    // intervening loadDocument call that bailed) is discarded.
    if (this.pagesContainer && this.pagesContainer !== snap.pagesContainer) {
      this.pagesContainer.remove();
    }
    this.pagesContainer = snap.pagesContainer;
    this.scrollContainer.appendChild(this.pagesContainer);
    this.scrollContainer.scrollTop = snap.scrollTop;
    // Re-observe the page wrappers so the IntersectionObserver keeps
    // firing for the restored DOM.
    if (this.observer) {
      Array.from(this.pagesContainer.children).forEach((c) =>
        this.observer.observe(c as Element));
    }
  }

  async loadDocument(pdfjsDoc: any, scale: number): Promise<void> {
    this.pdfjsDoc = pdfjsDoc;
    this.scale = scale;
    this.pageCanvases = [];
    this.textLayerDivs = [];
    this.pageRotations = [];
    this.pageDimensions = [];
    this.annotationLayers = [];
    this.formLayers = [];
    this.renderedPages.clear();
    this.xfaPageOverridePt = null;
    this.pagesContainer.innerHTML = '';

    const numPages = pdfjsDoc.numPages;

    for (let i = 0; i < numPages; i++) {
      const page = await pdfjsDoc.getPage(i + 1);
      const viewport = page.getViewport({ scale });
      const baseViewport = page.getViewport({ scale: 1 });

      const pageWrapper = document.createElement('div');
      pageWrapper.className = 'page-wrapper';
      pageWrapper.dataset.pageIndex = i.toString();
      pageWrapper.style.width = `${viewport.width}px`;
      pageWrapper.style.height = `${viewport.height}px`;

      const canvas = document.createElement('canvas');
      canvas.className = 'page-canvas';
      canvas.width = viewport.width;
      canvas.height = viewport.height;

      // Annotation overlay
      const overlay = document.createElement('div');
      overlay.className = 'annotation-overlay';

      // Text selection layer
      const textLayerDiv = document.createElement('div');
      textLayerDiv.className = 'textLayer';

      pageWrapper.appendChild(canvas);
      pageWrapper.appendChild(textLayerDiv);
      pageWrapper.appendChild(overlay);
      this.pagesContainer.appendChild(pageWrapper);

      const layer = new AnnotationLayer(
        overlay as HTMLDivElement,
        baseViewport.width,
        baseViewport.height,
        scale,
        0,
      );
      layer.onLinkClick = (action, ann) => this.callbacks.onLinkClick?.(action, ann);
      layer.onGeometryChange = (id, rect, extra) => this.callbacks.onAnnotationGeometryChange?.(id, rect, extra);
      layer.onNoteClick = (id) => {
        this.selectAnnotation(id);
        if (this.currentTool === 'note') {
          const idx = this.annotationLayers.indexOf(layer);
          if (idx >= 0) this.callbacks.onNoteEdit?.(id, idx);
        }
      };
      layer.onNoteDblClick = (id) => {
        const idx = this.annotationLayers.indexOf(layer);
        if (idx >= 0) this.callbacks.onNoteEdit?.(id, idx);
      };
      layer.onFreeTextClick = (id) => {
        const idx = this.annotationLayers.indexOf(layer);
        if (idx >= 0) this.callbacks.onFreeTextEdit?.(id, idx);
      };
      layer.onAnnotationDblClick = (id, type) => {
        const idx = this.annotationLayers.indexOf(layer);
        if (idx < 0) return;
        if (type === 'note') {
          this.callbacks.onNoteEdit?.(id, idx);
        } else if (type === 'freetext') {
          this.callbacks.onFreeTextEdit?.(id, idx);
        } else if (type === 'fileattachment') {
          this.callbacks.onFileAttachmentOpen?.(id);
        }
      };
      layer.attach();

      const formLayer = new FormLayer(
        overlay as HTMLDivElement,
        baseViewport.width,
        baseViewport.height,
        scale,
        0,
      );
      formLayer.onChange = (name, value) => this.callbacks.onFormChange?.(name, value);
      formLayer.onAttachmentOpen = (filename) => this.callbacks.onXfaAttachmentOpen?.(filename);
      formLayer.onSignClick = (name) => this.callbacks.onXfaSignClick?.(name);
      formLayer.onSubmit = (target, format) => this.callbacks.onXfaSubmit?.(target, format);
      formLayer.onWidgetAction = (name, action) => this.callbacks.onFormAction?.(name, action);
      formLayer.onValidate = async (name, value, action) =>
        (await this.callbacks.onFormValidate?.(name, value, action)) ?? { ok: true };
      formLayer.onFormat = (name, value, action) =>
        this.callbacks.onFormFormat?.(name, value, action) ?? value;

      this.pageCanvases.push(canvas);
      this.textLayerDivs.push(textLayerDiv);
      this.pageRotations.push(0);
      this.pageDimensions.push({ width: baseViewport.width, height: baseViewport.height });
      this.annotationLayers.push(layer);
      this.formLayers.push(formLayer);
      this.observer.observe(pageWrapper);
      this.attachDrawHandlers(pageWrapper, i);
    }

    // Render first few pages immediately
    for (let i = 0; i < Math.min(3, numPages); i++) {
      await this.renderPage(i);
    }
  }

  setAnnotations(annotations: Annotation[]): void {
    this.annotations = annotations;
    this.refreshAnnotations();
  }

  invalidateRendered(): void {
    this.renderedPages.clear();
  }

  setOptionalContentConfig(config: any): void {
    this.optionalContentConfig = config;
  }

  /** Re-render currently-visible pages (e.g. after toggling an OCG). */
  async refresh(): Promise<void> {
    if (!this.pdfjsDoc) return;
    const scrollTop = this.scrollContainer.scrollTop;
    const scrollHeight = this.scrollContainer.clientHeight;
    for (let i = 0; i < this.pdfjsDoc.numPages; i++) {
      const wrapper = this.pagesContainer.children[i] as HTMLElement;
      if (!wrapper) continue;
      const top = wrapper.offsetTop;
      const bottom = top + wrapper.offsetHeight;
      if (bottom > scrollTop && top < scrollTop + scrollHeight) {
        await this.renderPage(i);
      }
    }
    this.refreshAnnotations();
  }

  selectAnnotation(id: string | null): void {
    this.selectedAnnotationId = id;
    for (const layer of this.annotationLayers) layer.setSelected(id);
    this.callbacks.onAnnotationSelect?.(id);
  }

  getSelectedAnnotationId(): string | null {
    return this.selectedAnnotationId;
  }

  setFormFields(
    fields: FormField[],
    opts?: { coverPageBackground?: boolean; xfaPageSizePt?: { width: number; height: number } },
  ): void {
    this.formFields = fields;
    this.coverPageForXfa = opts?.coverPageBackground ?? false;
    if (opts?.xfaPageSizePt) {
      this.applyXfaPageOverride(opts.xfaPageSizePt);
    }
    this.refreshForms();
  }
  private coverPageForXfa = false;
  /** Page size from XFA <medium> in PDF points; overrides MediaBox for dynamic
   *  XFA so footer/header positioned at the bottom of the medium land within
   *  the visible page. Affects only page index 0. */
  private xfaPageOverridePt: { width: number; height: number } | null = null;

  private applyXfaPageOverride(sizePt: { width: number; height: number }): void {
    this.xfaPageOverridePt = sizePt;
    if (this.pageDimensions.length === 0) return;
    // Override page 0's recorded dimensions so y-flip math, hit-tests, and
    // wrapper sizing all use the XFA medium instead of the embedded stub.
    this.pageDimensions[0] = { width: sizePt.width, height: sizePt.height };
    const wrapper = this.pagesContainer.children[0] as HTMLElement | undefined;
    if (wrapper) {
      const w = sizePt.width * this.scale;
      const h = sizePt.height * this.scale;
      wrapper.style.width = `${w}px`;
      wrapper.style.height = `${h}px`;
      const canvas = this.pageCanvases[0];
      if (canvas) {
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
        }
      }
    }
    // Rebuild form layer with new pageHeight so toCss() y-flip is correct.
    const overlay = this.pagesContainer.children[0]?.querySelector('.annotation-overlay') as HTMLDivElement | null;
    if (overlay) {
      const old = this.formLayers[0];
      const fresh = new FormLayer(overlay, sizePt.width, sizePt.height, this.scale, 0);
      if (old?.onChange) fresh.onChange = old.onChange;
      if (old?.onAttachmentOpen) fresh.onAttachmentOpen = old.onAttachmentOpen;
      if (old?.onSignClick) fresh.onSignClick = old.onSignClick;
      if (old?.onSubmit) fresh.onSubmit = old.onSubmit;
      this.formLayers[0] = fresh;
    }
  }

  /**
   * Mount an inline 3D viewer at each /3D annotation's rect on its page,
   * matching how Acrobat renders 3D content directly inside the page.
   * Each viewer is its own Three.js scene with OrbitControls.
   */
  async setThreeDModels(models: Array<{ pageIndex: number; rect: { x: number; y: number; width: number; height: number }; modelKind: 'U3D' | 'PRC' | 'unknown'; bytes: Uint8Array; suggestedName: string; u3d?: any; prc?: any }>): Promise<void> {
    // Tear down previous viewers and remove their host divs.
    for (const v of this.threeDViewers) {
      try { v.close(); } catch {}
    }
    this.threeDViewers = [];
    this.pagesContainer.querySelectorAll('.three-d-host').forEach((n) => n.remove());
    if (!models || models.length === 0) return;

    const { Viewer3D } = await import('./viewer-3d');
    for (const m of models) {
      const wrapper = this.pagesContainer.children[m.pageIndex] as HTMLElement | undefined;
      if (!wrapper) continue;
      const overlay = wrapper.querySelector('.annotation-overlay') as HTMLElement | null;
      if (!overlay) continue;
      const dim = this.pageDimensions[m.pageIndex];
      if (!dim) continue;

      // Host div: occupies the annotation's CSS rect, hosts the WebGL canvas.
      const host = document.createElement('div');
      host.className = 'three-d-host';
      host.dataset.pageIndex = String(m.pageIndex);
      host.style.position = 'absolute';
      host.style.left = `${m.rect.x * this.scale}px`;
      host.style.top = `${(dim.height - m.rect.y - m.rect.height) * this.scale}px`;
      host.style.width = `${m.rect.width * this.scale}px`;
      host.style.height = `${m.rect.height * this.scale}px`;
      host.style.pointerEvents = 'auto';
      // Transparent host — let the underlying page canvas (with its /AP
      // poster image) show through, then overlay decoded 3D geometry
      // on top. Acrobat-style behaviour for files we can render; for
      // files we can't, the poster alone shows through, which is at
      // least as good as Chrome's behaviour.
      host.style.background = 'transparent';
      overlay.appendChild(host);

      // Always suppress decoded geometry in inline mode. PRC compressed-tess
      // reconstruction is partial (correct triangle count, wrong
      // connectivity) and produces visually broken spiky shapes that
      // distract from page content (BOM forms, /AP posters, etc.).
      // The "PRC model" badge in the corner tells users there's 3D content
      // in this area; modal mode is available for diagnostic geometry view.
      const viewer = new Viewer3D({
        title: `${m.modelKind} model — ${m.suggestedName}`,
        u3d: m.u3d ?? null,
        prc: m.prc ?? null,
        bytes: m.bytes,
        suggestedName: m.suggestedName,
        mode: 'inline',
        suppressDecodedGeometry: true,
      }, () => {});
      viewer.attach(host);
      this.threeDViewers.push(viewer);
      // Cache for re-layout on zoom
      this.threeDModelLayout.push({ host, model: m });
    }
  }

  /** Rect/scale layout cache for inline 3D viewers. */
  private threeDViewers: Array<{ close(): void }> = [];
  private threeDModelLayout: Array<{ host: HTMLElement; model: { pageIndex: number; rect: { x: number; y: number; width: number; height: number } } }> = [];

  /**
   * Sample the page canvas at the 3D annotation's rect to determine whether
   * pdfjs rendered an /AP poster image there. Returns TRUE if any pixel
   * in a 5×5 grid sample is non-near-white (i.e. the poster has color).
   */
  private detectPosterAtRect(
    pageIndex: number,
    rect: { x: number; y: number; width: number; height: number },
    dim: { width: number; height: number },
  ): boolean {
    const wrapper = this.pagesContainer.children[pageIndex] as HTMLElement | undefined;
    if (!wrapper) return false;
    const canvas = wrapper.querySelector('canvas.page-canvas, canvas') as HTMLCanvasElement | null;
    if (!canvas) return false;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    // Convert PDF user-space rect to canvas pixels.
    const cssLeft = rect.x * this.scale;
    const cssTop = (dim.height - rect.y - rect.height) * this.scale;
    const cssW = rect.width * this.scale;
    const cssH = rect.height * this.scale;
    const cssToCanvasX = canvas.width / parseFloat(canvas.style.width || `${canvas.width}`);
    const cssToCanvasY = canvas.height / parseFloat(canvas.style.height || `${canvas.height}`);
    const px = Math.max(0, Math.floor(cssLeft * cssToCanvasX));
    const py = Math.max(0, Math.floor(cssTop * cssToCanvasY));
    const pw = Math.min(canvas.width - px, Math.floor(cssW * cssToCanvasX));
    const ph = Math.min(canvas.height - py, Math.floor(cssH * cssToCanvasY));
    if (pw <= 0 || ph <= 0) return false;
    try {
      // 5×5 grid sample, skipping borders.
      for (let i = 1; i <= 5; i++) {
        for (let j = 1; j <= 5; j++) {
          const sx = px + Math.floor((i / 6) * pw);
          const sy = py + Math.floor((j / 6) * ph);
          const data = ctx.getImageData(sx, sy, 1, 1).data;
          // Near-white = all RGB > 240. Anything darker = poster pixel.
          if (data[0] < 240 || data[1] < 240 || data[2] < 240) return true;
        }
      }
    } catch { /* CORS or empty canvas — assume no poster */ }
    return false;
  }

  private relayoutThreeDViewers(): void {
    for (const { host, model } of this.threeDModelLayout) {
      const dim = this.pageDimensions[model.pageIndex];
      if (!dim) continue;
      host.style.left = `${model.rect.x * this.scale}px`;
      host.style.top = `${(dim.height - model.rect.y - model.rect.height) * this.scale}px`;
      host.style.width = `${model.rect.width * this.scale}px`;
      host.style.height = `${model.rect.height * this.scale}px`;
    }
  }

  private refreshForms(): void {
    // Snapshot the CURRENTLY-FOCUSED input back into the cached
    // FormField list so mid-typing values survive a re-render (e.g.
    // zoom change before blur). Limiting the snapshot to the focused
    // field keeps it from overwriting other fields whose `f.value`
    // was just updated programmatically (e.g. a Calculate script
    // that wrote a fresh result the renderer hasn't shown yet).
    const active = document.activeElement as HTMLElement | null;
    const wrap = active?.closest?.('.form-field') as HTMLElement | null;
    const name = wrap?.dataset?.fieldName;
    if (active && wrap && name) {
      const f = this.formFields.find((x) => x.name === name);
      if (f) {
        const tag = active.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') {
          const inp = active as HTMLInputElement;
          if (inp.type === 'checkbox') f.value = inp.checked;
          else if (inp.type === 'radio') {
            if (inp.checked) f.value = inp.value;
          } else if (f.comb) {
            // Comb cells: stitch every cell's value across the wrap.
            const cells = wrap.querySelectorAll('input');
            f.value = Array.from(cells).map((c) => (c as HTMLInputElement).value).join('');
          } else {
            f.value = inp.value;
          }
        }
      }
    }
    for (let i = 0; i < this.formLayers.length; i++) {
      const pageFields = this.formFields.filter((f) => f.pageIndex === i);
      this.formLayers[i].setTransform(this.scale, this.pageRotations[i] || 0);
      this.formLayers[i].render(pageFields);
    }
    // Optional white overlay that hides pdfjs's static page rendering for
    // dynamic XFA forms (where the page is just the "Please wait..." stub).
    this.pagesContainer.querySelectorAll('.xfa-page-cover').forEach((n) => n.remove());
    if (this.coverPageForXfa && this.formFields.length > 0) {
      for (let i = 0; i < this.formLayers.length; i++) {
        const wrapper = this.pagesContainer.children[i] as HTMLElement | undefined;
        if (!wrapper) continue;
        const overlay = wrapper.querySelector('.annotation-overlay') as HTMLElement | null;
        if (!overlay) continue;
        const cover = document.createElement('div');
        cover.className = 'xfa-page-cover';
        cover.style.position = 'absolute';
        cover.style.inset = '0';
        cover.style.background = '#fff';
        cover.style.pointerEvents = 'none';
        cover.style.zIndex = '0';
        overlay.insertBefore(cover, overlay.firstChild);
      }
    }
  }

  /**
   * Show transient search highlights. Each entry is a list of PDF-space rects
   * to draw on the given page. Set to [] or call without args to clear.
   */
  setSearchHighlights(matches: Array<{ pageIndex: number; rects: Array<{ x: number; y: number; width: number; height: number }>; current?: boolean }>): void {
    // Remove old highlight overlays first
    this.pagesContainer.querySelectorAll('.search-highlight').forEach((el) => el.remove());
    if (!matches || matches.length === 0) return;

    for (const match of matches) {
      const wrapper = this.pagesContainer.children[match.pageIndex] as HTMLElement;
      if (!wrapper) continue;
      const dim = this.pageDimensions[match.pageIndex];
      if (!dim) continue;
      const overlay = wrapper.querySelector('.annotation-overlay') as HTMLElement;
      if (!overlay) continue;

      for (const r of match.rects) {
        const div = document.createElement('div');
        div.className = 'search-highlight' + (match.current ? ' current' : '');
        div.style.position = 'absolute';
        div.style.left = `${r.x * this.scale}px`;
        // PDF y is bottom-left; flip to CSS top-left
        div.style.top = `${(dim.height - r.y - r.height) * this.scale}px`;
        div.style.width = `${r.width * this.scale}px`;
        div.style.height = `${r.height * this.scale}px`;
        div.style.background = match.current ? 'rgba(255,165,0,0.5)' : 'rgba(255,255,0,0.4)';
        div.style.pointerEvents = 'none';
        overlay.appendChild(div);
      }
    }
  }

  private refreshAnnotations(): void {
    for (let i = 0; i < this.annotationLayers.length; i++) {
      const pageAnnos = this.annotations.filter((a) => a.pageIndex === i);
      this.annotationLayers[i].setTransform(this.scale, this.pageRotations[i] || 0);
      this.annotationLayers[i].render(pageAnnos);
    }
  }

  async renderPage(index: number): Promise<void> {
    if (!this.pdfjsDoc || this.renderedPages.has(index) || this.isRendering) return;
    if (index < 0 || index >= this.pdfjsDoc.numPages) return;

    this.isRendering = true;
    try {
      const page = await this.pdfjsDoc.getPage(index + 1);
      const rotation = this.pageRotations[index] || 0;
      const useXfaSize = index === 0 && this.xfaPageOverridePt != null;
      const viewport = useXfaSize
        ? {
            width: this.xfaPageOverridePt!.width * this.scale,
            height: this.xfaPageOverridePt!.height * this.scale,
            scale: this.scale,
          }
        : page.getViewport({ scale: this.scale, rotation });
      const canvas = this.pageCanvases[index];

      if (!canvas) return;

      canvas.width = viewport.width;
      canvas.height = viewport.height;

      const wrapper = canvas.parentElement!;
      wrapper.style.width = `${viewport.width}px`;
      wrapper.style.height = `${viewport.height}px`;

      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Skip pdfjs render for dynamic XFA: the embedded MediaBox holds a
      // "Please open in Acrobat" stub at a different size from the XFA
      // medium, so rendering it would smear the wrong content under the
      // XFA overlay. Coverage is provided by the white fill above.
      if (!useXfaSize) {
        const renderArgs: any = {
          canvasContext: ctx,
          viewport,
          // annotationMode=2 (ENABLE_FORMS) — pdfjs paints non-form
          // annotations onto the page canvas but skips form widget
          // appearances. Our FormLayer renders the editable widgets
          // (text/checkbox/radio) interactively on top; without this
          // flag pdfjs would draw the widget's /BS border too, which
          // shows up as a square enclosing radio circles.
          annotationMode: 2,
        };
        if (this.optionalContentConfig) {
          renderArgs.optionalContentConfigPromise = Promise.resolve(this.optionalContentConfig);
        }
        await page.render(renderArgs).promise;
      }

      // Render text layer for text selection. Skip when in XFA override
      // mode — the stub textContent would lay out against the wrong
      // viewport and would not correspond to the XFA-rendered content.
      const textLayerDiv = this.textLayerDivs[index];
      if (textLayerDiv && !useXfaSize) {
        textLayerDiv.innerHTML = '';
        try {
          textLayerDiv.style.setProperty('--scale-factor', `${viewport.scale}`);
          const textContent = await page.getTextContent();
          if (textContent.items && textContent.items.length > 0) {
            const textLayer = new TextLayer({
              textContentSource: textContent,
              container: textLayerDiv,
              viewport,
            });
            await textLayer.render();
            textLayerDiv.style.position = 'absolute';
            textLayerDiv.style.top = '0';
            textLayerDiv.style.left = '0';
          }
        } catch (e) {
          console.warn('TextLayer render error:', e);
        }
      }

      this.renderedPages.add(index);
    } finally {
      this.isRendering = false;
    }
  }

  private async renderVisiblePages(): Promise<void> {
    // The IntersectionObserver handles this
  }

  async setScale(scale: number): Promise<void> {
    this.scale = scale;
    this.renderedPages.clear();

    // Re-render all visible pages
    if (this.pdfjsDoc) {
      for (let i = 0; i < this.pdfjsDoc.numPages; i++) {
        const wrapper = this.pagesContainer.children[i] as HTMLElement;
        if (!wrapper) continue;
        const page = await this.pdfjsDoc.getPage(i + 1);
        const rotation = this.pageRotations[i] || 0;
        const useXfaSize = i === 0 && this.xfaPageOverridePt != null;
        const viewport = useXfaSize
          ? {
              width: this.xfaPageOverridePt!.width * scale,
              height: this.xfaPageOverridePt!.height * scale,
              scale,
            }
          : page.getViewport({ scale, rotation });
        wrapper.style.width = `${viewport.width}px`;
        wrapper.style.height = `${viewport.height}px`;
        const canvas = this.pageCanvases[i];
        canvas.width = viewport.width;
        canvas.height = viewport.height;
      }

      // Re-render currently visible pages
      const scrollTop = this.scrollContainer.scrollTop;
      const scrollHeight = this.scrollContainer.clientHeight;

      for (let i = 0; i < this.pdfjsDoc.numPages; i++) {
        const wrapper = this.pagesContainer.children[i] as HTMLElement;
        if (!wrapper) continue;
        const top = wrapper.offsetTop;
        const bottom = top + wrapper.offsetHeight;
        if (bottom > scrollTop && top < scrollTop + scrollHeight) {
          await this.renderPage(i);
        }
      }
      this.refreshAnnotations();
      this.refreshForms();
      // Inline 3D hosts are sized in CSS units; keep them in sync with zoom.
      this.relayoutThreeDViewers();
    }
  }

  scrollToPage(index: number): void {
    const wrapper = this.pagesContainer.children[index] as HTMLElement;
    if (wrapper) {
      this.programmaticScrollUntil = Date.now() + 400;
      // Use scrollTop directly instead of scrollIntoView to avoid scrolling
      // the whole window when the target page can't reach the viewport top.
      this.scrollContainer.scrollTop = wrapper.offsetTop - 20;
    }
  }

  rotateCurrentPage(delta: number): void {
    const index = this.getCurrentPageIndex();
    this.pageRotations[index] = ((this.pageRotations[index] || 0) + delta + 360) % 360;
    this.renderedPages.delete(index);
    this.renderPage(index).then(() => this.refreshAnnotations());
  }

  setRotation(pageIndex: number, degrees: number): void {
    this.pageRotations[pageIndex] = ((degrees % 360) + 360) % 360;
    this.renderedPages.delete(pageIndex);
    this.renderPage(pageIndex).then(() => this.refreshAnnotations());
  }

  getRotation(pageIndex: number): number {
    return this.pageRotations[pageIndex] || 0;
  }

  /** Attach mouse handlers for interactive annotation creation on a page. */
  private attachDrawHandlers(wrapper: HTMLElement, pageIndex: number): void {
    let drawing = false;
    let inkPath: Array<{ x: number; y: number }> = [];
    let startPdf: { x: number; y: number } | null = null;
    let preview: HTMLElement | null = null;
    let polyVertices: Array<{ x: number; y: number }> = [];
    let polyPreviewSvg: SVGSVGElement | null = null;
    let linePreview: { svg: SVGSVGElement; line: SVGLineElement } | null = null;
    const dim = this.pageDimensions[pageIndex];

    const eventToPdf = (ev: MouseEvent) => {
      const rect = wrapper.getBoundingClientRect();
      const cssX = ev.clientX - rect.left;
      const cssY = ev.clientY - rect.top;
      // Reverse: pdf x = cssX / scale, pdf y = (pageHeight*scale - cssY) / scale
      return { x: cssX / this.scale, y: (dim.height * this.scale - cssY) / this.scale, cssX, cssY };
    };

    const isDrawingTool = () =>
      ['ink', 'square', 'circle', 'line', 'polygon', 'polyline', 'redact', 'note', 'freetext', 'link', 'fileattachment', 'caret'].includes(this.currentTool);

    const isMultiClickTool = () =>
      this.currentTool === 'polygon' || this.currentTool === 'polyline';

    // Hand-tool panning state
    let handPanning = false;
    let handStartX = 0;
    let handStartY = 0;
    let handScrollLeft = 0;
    let handScrollTop = 0;

    wrapper.addEventListener('mousedown', (ev) => {
      // 'hand' tool: drag to pan the scroll container
      if (this.currentTool === 'hand') {
        // Cancel any in-progress polygon/polyline
        if (polyVertices.length > 0) {
          polyVertices = [];
          wrapper.querySelectorAll('.draw-preview-svg').forEach((n) => n.remove());
          polyPreviewSvg = null;
        }
        ev.preventDefault();
        handPanning = true;
        handStartX = ev.clientX;
        handStartY = ev.clientY;
        handScrollLeft = this.scrollContainer.scrollLeft;
        handScrollTop = this.scrollContainer.scrollTop;
        this.scrollContainer.style.cursor = 'grabbing';
        return;
      }
      // 'select' tool: click an annotation to select, click empty space to clear
      if (this.currentTool === 'select') {
        const p = eventToPdf(ev);
        const id = this.annotationLayers[pageIndex]?.hitTest(p.x, p.y);
        if (id) {
          ev.preventDefault();
          this.selectAnnotation(id);
        } else if (this.selectedAnnotationId) {
          this.selectAnnotation(null);
        }
        return;
      }
      if (!isDrawingTool()) return;
      ev.preventDefault();
      const p = eventToPdf(ev);

      // Polygon/PolyLine: click adds a vertex, double-click finalizes
      if (isMultiClickTool()) {
        polyVertices.push({ x: p.x, y: p.y });
        // Draw preview
        const overlay = wrapper.querySelector('.annotation-overlay') as HTMLElement;
        if (!polyPreviewSvg) {
          polyPreviewSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement;
          polyPreviewSvg.classList.add('draw-preview-svg');
          polyPreviewSvg.style.position = 'absolute';
          polyPreviewSvg.style.inset = '0';
          polyPreviewSvg.style.width = '100%';
          polyPreviewSvg.style.height = '100%';
          polyPreviewSvg.style.pointerEvents = 'none';
          overlay.appendChild(polyPreviewSvg);
        }
        this.drawPolyPreview(polyPreviewSvg, polyVertices, dim, this.currentTool === 'polygon');
        return;
      }

      drawing = true;
      startPdf = { x: p.x, y: p.y };
      inkPath = [{ x: p.x, y: p.y }];

      if (this.currentTool === 'note' || this.currentTool === 'caret' || this.currentTool === 'fileattachment') {
        // Click-to-place; emit immediately and stop drag
        drawing = false;
        this.callbacks.onAnnotationDraw?.({
          tool: this.currentTool,
          pageIndex,
          rect: { x: p.x, y: p.y - 24, width: 24, height: 24 },
        });
        return;
      }
      if (this.currentTool === 'freetext') {
        // For freetext we still allow drag to define a rect; mousedown sets origin.
      }
      // Build a preview element shown during the drag.
      // Line tool: preview the line itself, not its bounding rect.
      const overlay = wrapper.querySelector('.annotation-overlay') as HTMLElement;
      if (this.currentTool === 'line') {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement;
        svg.classList.add('draw-preview-svg');
        svg.style.position = 'absolute';
        svg.style.inset = '0';
        svg.style.width = '100%';
        svg.style.height = '100%';
        svg.style.pointerEvents = 'none';
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', String(p.cssX));
        line.setAttribute('y1', String(p.cssY));
        line.setAttribute('x2', String(p.cssX));
        line.setAttribute('y2', String(p.cssY));
        line.setAttribute('stroke', 'rgba(124,109,240,0.9)');
        line.setAttribute('stroke-width', '2');
        line.setAttribute('stroke-dasharray', '4 3');
        line.setAttribute('stroke-linecap', 'round');
        svg.appendChild(line);
        overlay.appendChild(svg);
        linePreview = { svg, line };
      } else {
        preview = document.createElement('div');
        preview.className = 'draw-preview';
        preview.style.position = 'absolute';
        preview.style.pointerEvents = 'none';
        preview.style.left = `${p.cssX}px`;
        preview.style.top = `${p.cssY}px`;
        preview.style.width = '0';
        preview.style.height = '0';
        preview.style.border = '1px dashed rgba(124,109,240,0.9)';
        overlay.appendChild(preview);
      }
    });

    wrapper.addEventListener('mousemove', (ev) => {
      if (handPanning) {
        ev.preventDefault();
        this.scrollContainer.scrollLeft = handScrollLeft - (ev.clientX - handStartX);
        this.scrollContainer.scrollTop = handScrollTop - (ev.clientY - handStartY);
        return;
      }
      // Polygon/PolyLine: update preview with cursor position as next vertex
      if (isMultiClickTool() && polyVertices.length > 0) {
        const p = eventToPdf(ev);
        if (polyPreviewSvg) {
          this.drawPolyPreview(polyPreviewSvg, [...polyVertices, { x: p.x, y: p.y }], dim, this.currentTool === 'polygon');
        }
        return;
      }
      if (!drawing || !startPdf) return;
      const p = eventToPdf(ev);

      if (this.currentTool === 'ink') {
        inkPath.push({ x: p.x, y: p.y });
        // Draw incremental preview using SVG path on the overlay
        const overlay = wrapper.querySelector('.annotation-overlay') as HTMLElement;
        let svg = overlay.querySelector('svg.draw-preview-svg') as SVGSVGElement | null;
        if (!svg) {
          svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement;
          svg.classList.add('draw-preview-svg');
          svg.style.position = 'absolute';
          svg.style.inset = '0';
          svg.style.width = '100%';
          svg.style.height = '100%';
          svg.style.pointerEvents = 'none';
          overlay.appendChild(svg);
        }
        while (svg.firstChild) svg.removeChild(svg.firstChild);
        const d = inkPath
          .map((pt, i) => {
            const cssX = pt.x * this.scale;
            const cssY = (dim.height - pt.y) * this.scale;
            return `${i === 0 ? 'M' : 'L'}${cssX} ${cssY}`;
          })
          .join(' ');
        const pathEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        pathEl.setAttribute('d', d);
        pathEl.setAttribute('fill', 'none');
        pathEl.setAttribute('stroke', this.inkStrokeStyle.color);
        pathEl.setAttribute('stroke-width', String(this.inkStrokeStyle.width));
        pathEl.setAttribute('stroke-linecap', 'round');
        svg.appendChild(pathEl);
      } else if (linePreview) {
        // Line tool: redraw the actual line preview to the cursor.
        linePreview.line.setAttribute('x2', String(p.cssX));
        linePreview.line.setAttribute('y2', String(p.cssY));
      } else if (preview) {
        // Update rect-style preview for square/circle/freetext/redact
        const startCssX = startPdf.x * this.scale;
        const startCssY = (dim.height - startPdf.y) * this.scale;
        const x = Math.min(startCssX, p.cssX);
        const y = Math.min(startCssY, p.cssY);
        const w = Math.abs(p.cssX - startCssX);
        const h = Math.abs(p.cssY - startCssY);
        preview.style.left = `${x}px`;
        preview.style.top = `${y}px`;
        preview.style.width = `${w}px`;
        preview.style.height = `${h}px`;
      }
    });

    // Double-click finalizes polygon/polyline
    wrapper.addEventListener('dblclick', (ev) => {
      if (!isMultiClickTool() || polyVertices.length < 2) return;
      ev.preventDefault();
      ev.stopPropagation();
      // Remove the extra vertex added by the second click of the double-click
      if (polyVertices.length > 2) polyVertices.pop();
      const overlay = wrapper.querySelector('.annotation-overlay') as HTMLElement;
      overlay.querySelectorAll('.draw-preview-svg').forEach((n) => n.remove());
      polyPreviewSvg = null;
      this.callbacks.onAnnotationDraw?.({
        tool: this.currentTool,
        pageIndex,
        rect: this.boundsOfPath(polyVertices),
        vertices: [...polyVertices],
      });
      polyVertices = [];
    });

    // Escape key cancels polygon/polyline
    const cancelPoly = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && polyVertices.length > 0 && isMultiClickTool()) {
        const overlay = wrapper.querySelector('.annotation-overlay') as HTMLElement;
        overlay.querySelectorAll('.draw-preview-svg').forEach((n) => n.remove());
        polyPreviewSvg = null;
        polyVertices = [];
      }
    };
    window.addEventListener('keydown', cancelPoly);

    const finalize = (ev: MouseEvent) => {
      if (!drawing || !startPdf) return;
      const p = eventToPdf(ev);

      // Clean up previews
      wrapper.querySelectorAll('.draw-preview, .draw-preview-svg').forEach((n) => n.remove());

      if (this.currentTool === 'ink') {
        if (inkPath.length >= 2) {
          this.callbacks.onAnnotationDraw?.({
            tool: 'ink',
            pageIndex,
            rect: this.boundsOfPath(inkPath),
            inkPath,
          });
        }
      } else {
        // square/circle/line/freetext use a rect from start -> end
        const x = Math.min(startPdf.x, p.x);
        const y = Math.min(startPdf.y, p.y);
        const w = Math.abs(p.x - startPdf.x);
        const h = Math.abs(p.y - startPdf.y);
        if (w > 2 && h > 2) {
          const action: AnnotationDrawAction = {
            tool: this.currentTool,
            pageIndex,
            rect: { x, y, width: w, height: h },
          };
          if (this.currentTool === 'line') {
            action.lineCoordinates = { x1: startPdf.x, y1: startPdf.y, x2: p.x, y2: p.y };
          }
          this.callbacks.onAnnotationDraw?.(action);
        }
      }
      drawing = false;
      startPdf = null;
      inkPath = [];
      preview = null;
      linePreview = null;
    };

    wrapper.addEventListener('mouseup', (ev) => {
      if (handPanning) {
        handPanning = false;
        if (this.currentTool === 'hand') this.scrollContainer.style.cursor = 'grab';
        return;
      }
      finalize(ev);
    });
    wrapper.addEventListener('mouseleave', (ev) => {
      if (handPanning) {
        handPanning = false;
        if (this.currentTool === 'hand') this.scrollContainer.style.cursor = 'grab';
        return;
      }
      if (drawing) finalize(ev);
    });
  }

  private boundsOfPath(path: Array<{ x: number; y: number }>) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of path) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  private drawPolyPreview(svg: SVGSVGElement, vertices: Array<{ x: number; y: number }>, dim: { width: number; height: number }, closed: boolean): void {
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    if (vertices.length < 1) return;
    const d = vertices
      .map((pt, i) => {
        const cssX = pt.x * this.scale;
        const cssY = (dim.height - pt.y) * this.scale;
        return `${i === 0 ? 'M' : 'L'}${cssX} ${cssY}`;
      })
      .join(' ');
    const pathEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    pathEl.setAttribute('d', d + (closed ? 'Z' : ''));
    pathEl.setAttribute('fill', closed ? 'rgba(124,109,240,0.15)' : 'none');
    pathEl.setAttribute('stroke', '#7c6df0');
    pathEl.setAttribute('stroke-width', '1.5');
    pathEl.setAttribute('stroke-dasharray', '4 2');
    pathEl.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(pathEl);
    // Draw vertex dots
    for (const pt of vertices) {
      const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      circle.setAttribute('cx', String(pt.x * this.scale));
      circle.setAttribute('cy', String((dim.height - pt.y) * this.scale));
      circle.setAttribute('r', '3');
      circle.setAttribute('fill', '#7c6df0');
      svg.appendChild(circle);
    }
  }

  /** Listen for text selections and convert them to annotations when a markup tool is active. */
  private attachTextSelectionHandler(): void {
    let selectionDone = false;
    this.scrollContainer.addEventListener('mouseup', () => {
      const tool = this.currentTool;
      if (tool !== 'highlight' && tool !== 'underline' && tool !== 'strikethrough' && tool !== 'squiggly') {
        selectionDone = false;
        return;
      }
      selectionDone = true;
      // Use a short delay so the browser finalizes the selection range
      setTimeout(() => {
        if (!selectionDone) return;
        selectionDone = false;
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;

        const range = sel.getRangeAt(0);
        const textLayerEl = range.commonAncestorContainer instanceof HTMLElement
          ? range.commonAncestorContainer.closest('.textLayer')
          : (range.commonAncestorContainer.parentElement?.closest('.textLayer') ?? null);
        if (!textLayerEl) return;

        const pageWrapper = textLayerEl.closest('.page-wrapper') as HTMLElement;
        if (!pageWrapper) return;
        const pageIndex = parseInt(pageWrapper.dataset.pageIndex ?? '0');
        const dim = this.pageDimensions[pageIndex];
        if (!dim) return;

        // Get per-line rects from the selection range, converting to PDF coords.
        // The browser often returns 2 rects per line (font metrics vs ink bounds);
        // merge overlapping rects into one per line.
        const wrapperRect = pageWrapper.getBoundingClientRect();
        const rangeRects = range.getClientRects();
        const raw: Array<{ x: number; y: number; width: number; height: number }> = [];
        for (let i = 0; i < rangeRects.length; i++) {
          const r = rangeRects[i];
          if (r.width < 2) continue;
          const pxX = (r.left - wrapperRect.left) / this.scale;
          const pxY = (dim.height - (r.top - wrapperRect.top) / this.scale);
          const pxW = r.width / this.scale;
          const pxH = r.height / this.scale;
          raw.push({ x: pxX, y: pxY - pxH, width: pxW, height: pxH });
        }
        // Merge rects that overlap vertically (same line)
        const pdfRects: typeof raw = [];
        for (const r of raw) {
          const prev = pdfRects[pdfRects.length - 1];
          if (prev && Math.abs((prev.y + prev.height / 2) - (r.y + r.height / 2)) < prev.height * 0.8) {
            prev.x = Math.min(prev.x, r.x);
            prev.width = Math.max(prev.x + prev.width, r.x + r.width) - prev.x;
            prev.y = Math.min(prev.y, r.y);
            prev.height = Math.max(prev.y + prev.height, r.y + r.height) - prev.y;
          } else {
            pdfRects.push({ ...r });
          }
        }
        if (pdfRects.length === 0) return;

        this.callbacks.onTextSelect?.({
          tool,
          pageIndex,
          rects: pdfRects,
        });
        sel.removeAllRanges();
      }, 50);
    });
  }

  private setupSelectionHighlights(): void {
    document.addEventListener('selectionchange', () => this.updateSelectionHighlights());
    this.scrollContainer.addEventListener('scroll', () => this.updateSelectionHighlights());
  }

  private updateSelectionHighlights(): void {
    const layer = this.selectionHighlightLayer;
    layer.innerHTML = '';
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;

    const range = sel.getRangeAt(0);
    const ancestor = range.commonAncestorContainer instanceof HTMLElement
      ? range.commonAncestorContainer.closest('.textLayer')
      : range.commonAncestorContainer.parentElement?.closest('.textLayer');
    if (!ancestor) return;

    const rects = range.getClientRects();
    for (let i = 0; i < rects.length; i++) {
      const rc = rects[i];
      if (rc.width < 2) continue; // Skip phantom rects at container origin
      const div = document.createElement('div');
      div.className = 'selection-highlight';
      div.style.left = `${rc.left}px`;
      div.style.top = `${rc.top}px`;
      div.style.width = `${rc.width}px`;
      div.style.height = `${rc.height}px`;
      layer.appendChild(div);
    }
  }

  /** Push the current ink-tool color + width into the viewer so the
   *  in-progress SVG preview uses the same stroke as the committed
   *  annotation. Called by app.ts after the user changes the sidebar
   *  colour swatch / width slider. */
  setInkStrokeStyle(color: string, width: number): void {
    this.inkStrokeStyle = { color, width: Math.max(0.5, width) };
  }

  /** Sync the viewer toolbar's zoom-percentage <select> to the
   *  current scale. Called by app.ts after every setZoom/fit*. */
  setZoomDisplay(scale: number): void {
    if (!this.zoomSelect) return;
    const options = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
    const closest = options.reduce((prev, curr) =>
      Math.abs(curr - scale) < Math.abs(prev - scale) ? curr : prev,
    );
    this.zoomSelect.value = closest.toString();
  }

  setTool(tool: Tool): void {
    this.currentTool = tool;
    this.scrollContainer.dataset.tool = tool;

    // Show text layer only for tools that need text selection
    const textSelectable = tool === 'select' || tool === 'highlight' || tool === 'underline' || tool === 'strikethrough' || tool === 'squiggly';
    for (const div of this.textLayerDivs) {
      div.style.pointerEvents = textSelectable ? 'auto' : 'none';
      div.style.userSelect = textSelectable ? 'text' : 'none';
    }

    const cursorMap: Record<Tool, string> = {
      select: 'default',
      hand: 'grab',
      highlight: 'text',
      underline: 'text',
      strikethrough: 'text',
      squiggly: 'text',
      note: 'crosshair',
      freetext: 'text',
      ink: 'crosshair',
      eraser: 'crosshair',
      square: 'crosshair',
      circle: 'crosshair',
      line: 'crosshair',
      polygon: 'crosshair',
      polyline: 'crosshair',
      redact: 'crosshair',
      fileattachment: 'crosshair',
      caret: 'crosshair',
      stamp: 'crosshair',
      link: 'crosshair',
      sign: 'default',
    };
    this.scrollContainer.style.cursor = cursorMap[tool] || 'default';
  }

  getContainerWidth(): number {
    return this.scrollContainer.clientWidth;
  }

  getPageDimensions(pageIndex: number): { width: number; height: number } {
    return this.pageDimensions[pageIndex] || { width: 612, height: 792 };
  }

  getContainerSize(): { width: number; height: number } {
    return {
      width: this.scrollContainer.clientWidth,
      height: this.scrollContainer.clientHeight,
    };
  }

  getCurrentPageIndex(): number {
    const scrollTop = this.scrollContainer.scrollTop;
    for (let i = 0; i < this.pagesContainer.children.length; i++) {
      const wrapper = this.pagesContainer.children[i] as HTMLElement;
      if (wrapper.offsetTop + wrapper.offsetHeight / 2 > scrollTop) {
        return i;
      }
    }
    return 0;
  }
}
