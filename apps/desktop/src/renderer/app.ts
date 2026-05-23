import * as pdfjsLib from 'pdfjs-dist';
import { PDFName, PDFDict } from 'pdf-lib';
import { PDFDocumentModel, AnnotationManager, TextExtractor, FormManager, XfaManager, AttachmentManager, StructureManager, SignatureManager, OcgManager, FeatureDetector, PageLabels, ImageExtractor, U3DParser, PRCParser, flowLayoutTemplate, xfaToFormFields } from '@anyeditor/core';
import type { SearchResult, EmbeddedFile, DocumentStructure, SignatureInfo, OcgLayer, FormField } from '@anyeditor/core';
import { Toolbar } from './components/toolbar';
import { PDFEditorView } from './components/pdf-editor-view';
import { ImageEditorView, IMAGE_EXTENSIONS } from './components/image-editor-view';
import { TextEditorView, TEXT_EXTENSIONS } from './components/text-editor-view';
import type { EditorView, ViewCommand } from './components/editor-view';
import { History } from './history';
import type { Command } from './history';
import { Sidebar } from './components/sidebar';
import { PDFViewer } from './components/pdf-viewer';
import { StatusBar, PageNavBar } from './components/status-bar';
import { SearchBar } from './components/search-bar';

// Configure pdf.js worker
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.mjs',
  import.meta.url,
).toString();

export type Tool = 'select' | 'hand' | 'highlight' | 'underline' | 'strikethrough' | 'squiggly' | 'note' | 'freetext' | 'ink' | 'eraser' | 'square' | 'circle' | 'line' | 'polygon' | 'polyline' | 'stamp' | 'link' | 'sign' | 'fileattachment' | 'redact' | 'caret';

export class App {
  private container!: HTMLElement;
  private toolbar!: Toolbar;
  private sidebar!: Sidebar;
  private viewer!: PDFViewer;
  private statusBar!: StatusBar;
  private pageNavBar!: PageNavBar;
  private searchBar!: SearchBar;

  // Per-document state (documentModel, pdfjsDoc, managers, page,
  // scale, isDirty, search, selection, etc.) now lives on the active
  // PDFEditorView. The accessors below proxy through to it so the
  // hundreds of existing `this.X` references in this file keep
  // working without a mechanical rewrite.
  //
  // For reads: if no PDF view is active, accessors return safe
  // defaults (null, 0, empty arrays). For writes: if no PDF view is
  // active, the write is silently ignored — these fields only mean
  // something in the context of a loaded PDF.

  get documentModel(): PDFDocumentModel {
    return this.activeViewAsPdf?.documentModel ?? this.scratchDocumentModel;
  }
  set documentModel(v: PDFDocumentModel) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.documentModel = v;
  }
  /** Fallback when no PDF tab is open — keeps the type non-null
   *  and prevents the rare callsite that touches `documentModel`
   *  outside an active doc from crashing. */
  private scratchDocumentModel = new PDFDocumentModel();

  get selectedAnnotationId(): string | null {
    return this.activeViewAsPdf?.selectedAnnotationId ?? null;
  }
  set selectedAnnotationId(v: string | null) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.selectedAnnotationId = v;
  }

  get annotationManager(): AnnotationManager | null {
    return this.activeViewAsPdf?.annotationManager ?? null;
  }
  set annotationManager(v: AnnotationManager | null) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.annotationManager = v;
  }

  get formManager(): FormManager | null {
    return this.activeViewAsPdf?.formManager ?? null;
  }
  set formManager(v: FormManager | null) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.formManager = v;
  }

  get xfaManager(): XfaManager | null {
    return this.activeViewAsPdf?.xfaManager ?? null;
  }
  set xfaManager(v: XfaManager | null) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.xfaManager = v;
  }

  get attachmentManager(): AttachmentManager | null {
    return this.activeViewAsPdf?.attachmentManager ?? null;
  }
  set attachmentManager(v: AttachmentManager | null) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.attachmentManager = v;
  }

  ocgManager = new OcgManager();

  get pageLabels(): PageLabels | null {
    return this.activeViewAsPdf?.pageLabels ?? null;
  }
  set pageLabels(v: PageLabels | null) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.pageLabels = v;
  }

  private structureManager = new StructureManager();
  private textExtractor = new TextExtractor();

  get searchResults(): SearchResult[] {
    return this.activeViewAsPdf?.searchResults ?? [];
  }
  set searchResults(v: SearchResult[]) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.searchResults = v;
  }

  get currentSearchIndex(): number {
    return this.activeViewAsPdf?.currentSearchIndex ?? 0;
  }
  set currentSearchIndex(v: number) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.currentSearchIndex = v;
  }

  /** Undo/redo stack. Per-PDF-tab — each PDF document has its own
   *  history; switching tabs preserves each one independently. When
   *  no PDF tab is active, returns a stub that no-ops. */
  get history(): History {
    return this.activeViewAsPdf?.history ?? this.scratchHistory;
  }
  private scratchHistory = new History();

  get pdfjsDoc(): any {
    return this.activeViewAsPdf?.pdfjsDoc ?? null;
  }
  set pdfjsDoc(v: any) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.pdfjsDoc = v;
  }

  get currentFilePath(): string | null {
    return this.activeViewAsPdf?.currentFilePath ?? null;
  }
  set currentFilePath(v: string | null) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.currentFilePath = v;
  }
  /** Host element where the active tab's PDFEditorView is mounted.
   *  Sits below the global toolbar. */
  private contentHost!: HTMLElement;
  /** Welcome screen shown when no tab is open. */
  private welcomeView: HTMLElement | null = null;
  /** All open files in the session. Each entry holds the raw bytes
   *  plus a per-tab {@link EditorView} (its own DOM + components) —
   *  tab switching is a pure wrapper swap, no internal state
   *  mutation. PDF-specific managers ride along on the record for
   *  PDF tabs only; views for other formats simply leave them unset. */
  private fileTabs: Array<{
    id: string;
    name: string;
    displayName: string;
    path?: string;
    bytes: Uint8Array;
    /** Per-tab UI wrapper. For PDFs this is a {@link PDFEditorView};
     *  for images, an {@link ImageEditorView}; etc. Tab strip / detach
     *  / mount-swap all talk to it through the {@link EditorView}
     *  interface — they don't care about the format. All document
     *  state (managers, page, scale, etc.) lives on the view itself
     *  in Phase 2 — the tab record is just identity + bytes.
     *
     *  Out-of-process tabs leave this undefined — the EditorView
     *  lives in the tab's own WebContentsView renderer process. */
    view?: EditorView;
    /** True if this tab is backed by a WebContentsView (own renderer
     *  process) rather than an in-process EditorView. */
    outOfProcess?: boolean;
  }> = [];
  private activeTabId: string | null = null;
  private nextTabId = 1;

  get currentPage(): number {
    return this.activeViewAsPdf?.currentPage ?? 0;
  }
  set currentPage(v: number) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.currentPage = v;
  }

  get pageCount(): number {
    return this.activeViewAsPdf?.pageCount ?? 0;
  }
  set pageCount(v: number) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.pageCount = v;
  }

  get scale(): number {
    return this.activeViewAsPdf?.scale ?? 1.0;
  }
  set scale(v: number) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.scale = v;
  }

  private sidebarVisible = true;
  private currentTool: Tool = 'select';
  private toolStyles: Record<string, {
    color: string;
    opacity: number;
    width: number;
    fontSize: number;
    lineEndings?: [string, string];
    strokeStyle?: 'solid' | 'dashed' | 'dotted';
    caretSymbol?: 'None' | 'P';
  }> = {
    highlight: { color: '#FFFF00', opacity: 0.4, width: 1, fontSize: 0 },
    underline: { color: '#00FF00', opacity: 1, width: 1, fontSize: 0 },
    strikethrough: { color: '#FF0000', opacity: 1, width: 1, fontSize: 0 },
    squiggly: { color: '#00FF00', opacity: 1, width: 1, fontSize: 0 },
    note: { color: '#FFCC00', opacity: 1, width: 0, fontSize: 0 },
    freetext: { color: '#000080', opacity: 1, width: 0, fontSize: 14 },
    ink: { color: '#FF0000', opacity: 1, width: 2, fontSize: 0 },
    square: { color: '#FF0000', opacity: 1, width: 2, fontSize: 0 },
    circle: { color: '#FF0000', opacity: 1, width: 2, fontSize: 0 },
    line: { color: '#FF0000', opacity: 1, width: 2, fontSize: 0, lineEndings: ['None', 'None'] },
    link: { color: '#7c6df0', opacity: 1, width: 1, fontSize: 0 },
    polygon: { color: '#FF0000', opacity: 1, width: 2, fontSize: 0 },
    polyline: { color: '#FF0000', opacity: 1, width: 2, fontSize: 0 },
    redact: { color: '#000000', opacity: 1, width: 0, fontSize: 0 },
    fileattachment: { color: '#7c6df0', opacity: 1, width: 0, fontSize: 0 },
    caret: { color: '#00FF00', opacity: 1, width: 0, fontSize: 0, caretSymbol: 'None' },
  };
  get isDirty(): boolean {
    return this.activeViewAsPdf?.dirty ?? false;
  }
  set isDirty(v: boolean) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.dirty = v;
    this.onDirtyChange?.(v);
  }

  /** Field names whose visibility was flipped at runtime by a /Hide
   *  click action. Persisted across `refreshFormOverlay` so re-fetches
   *  from `formManager.getFields()` don't reset the user's choice. */
  get formFieldVisibilityOverrides(): Map<string, boolean> {
    if (this.activeViewAsPdf) return this.activeViewAsPdf.formFieldVisibilityOverrides;
    if (!this.scratchOverrides) this.scratchOverrides = new Map();
    return this.scratchOverrides;
  }
  private scratchOverrides: Map<string, boolean> | undefined;

  get pendingAttachmentRect(): { x: number; y: number; width: number; height: number } | null {
    return this.activeViewAsPdf?.pendingAttachmentRect ?? null;
  }
  set pendingAttachmentRect(v: { x: number; y: number; width: number; height: number } | null) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.pendingAttachmentRect = v;
  }

  get currentPdfBytes(): Uint8Array | null {
    return this.activeViewAsPdf?.currentPdfBytes ?? null;
  }
  set currentPdfBytes(v: Uint8Array | null) {
    if (this.activeViewAsPdf) this.activeViewAsPdf.currentPdfBytes = v;
  }

  private preferences = { defaultZoom: 1.0, theme: 'dark' as 'dark' | 'light', showSidebar: true };

  /** Active view, narrowed to PDFEditorView. Single source of truth
   *  for the proxy getters above — they all read from / write to
   *  this. */
  private get activeViewAsPdf(): PDFEditorView | undefined {
    if (!this.activeTabId) return undefined;
    const view = this.fileTabs.find((t) => t.id === this.activeTabId)?.view;
    return view instanceof PDFEditorView ? view : undefined;
  }

  /** Set to true when this App is hosted inside a WebContentsView
   *  tab (one document per renderer process). Suppresses the global
   *  tab strip, menu binding, drag-drop receiver, and welcome view. */
  tabMode: boolean = false;

  /** Set by the tab renderer to relay dirty-state changes up to main
   *  → frame's tab strip. Fires every time `this.isDirty` is set. */
  onDirtyChange?: (dirty: boolean) => void;

  /** Hook the tab renderer can install to be notified once
   *  loadDocument finishes (after parse + render). Used to push the
   *  loaded document's title up to the frame. */
  onDocumentLoaded?: () => void;

  mount(el: HTMLElement, opts?: { tabMode?: boolean }): void {
    this.container = el;
    this.tabMode = !!opts?.tabMode;
    this.render();
    if (!this.tabMode) {
      this.bindMenuEvents();
      this.bindDragDrop();
      this.bindFrameTabEvents();
    }
    this.bindKeyboard();
    this.setTool('select');
    if (!this.tabMode) this.showWelcome();
    // The old snapshot-based cross-window receiver (`app:open-bytes`)
    // is gone — tabs arriving from other windows now come through
    // the WebContentsView reparent path (`frame:tab-arrived`,
    // handled by bindFrameTabEvents).
  }

  private bindKeyboard(): void {
    window.addEventListener('keydown', (e) => {
      const meta = e.metaKey || e.ctrlKey;
      // Delete / Backspace removes the selected annotation
      if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedAnnotationId) {
        // Avoid hijacking text input deletion
        const t = e.target as HTMLElement;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        e.preventDefault();
        this.deleteSelectedAnnotation();
        return;
      }
      if (e.key === 'Escape') {
        if (this.selectedAnnotationId) {
          this.selectedAnnotationId = null;
          this.viewer.selectAnnotation(null);
        }
        return;
      }
      if (!meta) return;
      // Cmd/Ctrl+Z and Cmd/Ctrl+Shift+Z/Cmd+Y: undo/redo via the
      // App's command history. Skip when the user is editing inside
      // a text field so the browser's native undo handles it
      // (TextEditorView relies on this for the textarea), and skip
      // when no PDF tab is active so we don't swallow Cmd+Z on
      // empty/welcome/image/text tabs.
      if (e.key === 'z' || e.key === 'y') {
        const t = e.target as HTMLElement;
        const inTextField = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
        if (inTextField) return;
        if (!this.activeViewAsPdf) return;
        if (e.key === 'z' && !e.shiftKey) {
          e.preventDefault();
          this.undo();
        } else if ((e.key === 'z' && e.shiftKey) || e.key === 'y') {
          e.preventDefault();
          this.redo();
        }
      }
    });
  }

  private bindDragDrop(): void {
    const onOver = (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      this.container.classList.add('drag-over');
    };
    const onLeave = (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      // Only clear when leaving the container itself, not a child
      if (e.target === this.container) this.container.classList.remove('drag-over');
    };
    const onDrop = async (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      this.container.classList.remove('drag-over');
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      const supported = ext === 'pdf' || IMAGE_EXTENSIONS.has(ext) || TEXT_EXTENSIONS.has(ext);
      if (!supported) {
        this.statusBar.setStatus(`Unsupported file type: ${file.name}`);
        return;
      }
      const buf = await file.arrayBuffer();
      // Modern Electron strips file.path on drop for security;
      // webUtils.getPathForFile is the supported replacement.
      let path: string | undefined = (file as any).path as string | undefined;
      if (!path) {
        try {
          const resolved = (window as any).electronAPI?.getPathForFile?.(file);
          if (resolved) path = resolved;
        } catch {}
      }
      // If the dragged file is already open in a tab, just switch to
      // that tab rather than creating a duplicate. Modern Electron
      // strips file.path on drop for security, so we also match on
      // (filename + byte length) as a fallback.
      const existing = this.findExistingTab(path, file.name, buf.byteLength);
      if (existing) {
        await this.selectTab(existing.id);
        return;
      }
      // Every supported file type now routes through the
      // WebContentsView pipeline. The tab renderer instantiates its
      // own App in tabMode so the full parse pipeline (PDF / text /
      // image) runs in its own renderer process.
      this.activeTabId = null;
      await this.openOutOfProcessTab(new Uint8Array(buf), file.name, path);
    };
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
  }

  private render(): void {
    this.container.innerHTML = '';
    this.container.className = this.tabMode ? 'app-container tab-mode' : 'app-container';

    if (!this.tabMode) {
      // Frame mode: render the global toolbar + tab strip.
      this.toolbar = new Toolbar({
        onOpen: () => this.openFile(),
        onSelectTab: (id) => this.selectTab(id),
        onCloseTab: (id) => this.closeTab(id),
        onReorderTabs: (fromId, toId) => this.reorderTabs(fromId, toId),
        onDetachTab: (id, x, y) => this.detachTab(id, x, y),
      });
      this.container.appendChild(this.toolbar.element);
    } else {
      // Tab mode: stub toolbar so any code that touches it (mostly
      // setTabs calls from tab-strip plumbing that's irrelevant
      // here) doesn't crash. No DOM gets mounted.
      this.toolbar = { element: document.createElement('div'), setTabs: () => {} } as any;
    }

    // Per-document view host. In frame mode each tab's PDFEditorView
    // mounts here (and gets swapped on tab switch). In tab mode the
    // host IS the entire body — there's exactly one document.
    this.contentHost = document.createElement('div');
    this.contentHost.className = 'tab-content-host';
    this.container.appendChild(this.contentHost);
  }

  /** Build a fresh PDFEditorView with all callbacks bound to this
   *  App. Returns the new view; caller is responsible for attaching
   *  view.element to the DOM. */
  private createEditorView(): PDFEditorView {
    return new PDFEditorView({
      sidebar: {
        onPageClick: (i) => this.goToPage(i),
        onBookmarkClick: (b) => this.goToBookmark(b as any),
        onAttachmentExtract: (file) => this.extractAttachment(file),
        onAttachmentOpen: (file) => this.openAttachment(file),
        onLayerToggle: (id, visible) => this.toggleLayer(id, visible),
        onMultimediaPlay: (item) => this.playMultimedia(item),
        onModelExtract: (model) => this.extract3dModel(model),
        onModelView: (model) => this.view3dModel(model),
        onPageReorder: (from, to) => this.reorderPages(from, to),
        onPageRotate: (i, delta) => this.rotatePageBy(i, delta),
        onPageInsert: (at) => this.insertPage(at),
        onPageDelete: (i) => this.deletePage(i),
        onXfaFieldEdit: (path, value) => this.handleXfaFieldEdit(path, value),
        onArticleStart: (thread) => this.startArticleReading(thread),
        onCheckConformance: () => this.runConformanceCheck(),
        onToolChange: (tool) => this.setTool(tool),
        onUserPickedDrawTool: () => {
          if (this.selectedAnnotationId) this.viewer.selectAnnotation(null);
        },
        onToolStyleChange: (tool: Tool, color: string, opacity: number, width: number, fontSize: number) => {
          const prev = this.toolStyles[tool] ?? { color, opacity, width, fontSize };
          this.toolStyles[tool] = { ...prev, color, opacity, width, fontSize };
          if (tool === 'ink') this.viewer.setInkStrokeStyle(color, width);
        },
        onToolEndingsChange: (tool, endings) => {
          if (this.toolStyles[tool]) this.toolStyles[tool].lineEndings = endings;
        },
        onToolStrokeKindChange: (tool, style) => {
          if (!this.toolStyles[tool]) return;
          this.toolStyles[tool].strokeStyle = style;
        },
        onToolSymbolChange: (tool, symbol) => {
          if (!this.toolStyles[tool]) return;
          this.toolStyles[tool].caretSymbol = symbol;
        },
        onSelectedAnnotationStyleChange: (patch) => this.applySelectedAnnotationStylePatch(patch),
        onSelectedAnnotationLabelChange: (label) => this.applySelectedAnnotationLabel(label),
        onImageSave: (img) => this.saveImage(img),
        onStamp: () => this.pickStamp(),
        onSign: () => this.showSignDialog(),
      },
      viewer: {
        onPageChange: (i) => this.onPageChanged(i),
        onScaleChange: (s) => this.onScaleChanged(s),
        onAnnotationDraw: (action) => this.handleAnnotationDraw(action),
        onTextSelect: (action) => this.handleAnnotationDraw(action),
        onLinkClick: (action) => this.handleLinkClick(action),
        onFormChange: (name, value) => this.handleFormChange(name, value),
        onAnnotationSelect: (id) => this.handleAnnotationSelect(id),
        onAnnotationGeometryChange: (id, rect, extra) => this.handleAnnotationGeometryChange(id, rect, extra),
        onNoteEdit: (id, pageIndex) => this.openNotePopup(id, pageIndex),
        onFreeTextEdit: (id, pageIndex) => this.openFreeTextEditor(id, pageIndex),
        onFileAttachmentOpen: (id) => this.openFileAttachmentByAnnotationId(id),
        onXfaAttachmentOpen: (filename) => this.openXfaRowAttachment(filename),
        onXfaSignClick: () => this.showSignDialog(),
        onXfaSubmit: (target, format) => this.handleXfaSubmit(target, format),
        onFormAction: (name, action) => this.handleFormAction(name, action),
        onFormValidate: (name, value, action) => this.handleFormValidate(name, value, action),
        onFormFormat: (name, value, action) => this.handleFormFormat(name, value, action),
        onView3DModel: (model) => this.view3dModel(model),
        onSave: () => this.saveFile(),
        onPrint: () => this.print(),
        onZoomIn: () => this.zoomIn(),
        onZoomOut: () => this.zoomOut(),
        onZoomSet: (z) => this.setZoom(z),
        onFitWidth: () => this.fitWidth(),
        onFitPage: () => this.fitPage(),
        onSearch: () => this.toggleSearch(),
      },
      searchBar: {
        onSearch: (query, opts) => this.search(query, opts),
        onNextResult: () => this.jumpToSearchResult(1),
        onPrevResult: () => this.jumpToSearchResult(-1),
        onClose: () => {
          this.searchResults = [];
          this.currentSearchIndex = 0;
          this.viewer.setSearchHighlights([]);
        },
      },
      pageNavBar: {
        onFirstPage: () => this.goToPage(0),
        onPrevPage: () => this.prevPage(),
        onNextPage: () => this.nextPage(),
        onLastPage: () => this.goToPage(this.pageCount - 1),
        onPageInput: (p) => this.goToPage(p - 1),
        onFitWidth: () => this.fitWidth(),
        onFitPage: () => this.fitPage(),
      },
      onResizeHandle: (h) => this.initSidebarResize(h),
      // Viewer-level commands. Menu + keyboard dispatch routes
      // through these by way of the EditorView interface; the
      // implementations are App methods.
      commands: {
        zoomIn: () => this.zoomIn(),
        zoomOut: () => this.zoomOut(),
        setZoom: (s) => this.setZoom(s),
        fitWidth: () => this.fitWidth(),
        fitPage: () => this.fitPage(),
        goToPage: (i) => this.goToPage(i),
        prevPage: () => this.prevPage(),
        nextPage: () => this.nextPage(),
        firstPage: () => this.goToPage(0),
        lastPage: () => this.goToPage(this.pageCount - 1),
        save: () => this.saveFile(),
        saveAs: () => this.saveFileAs(),
        print: () => this.print(),
        toggleSearch: () => this.toggleSearch(),
        setTool: (t) => this.setTool(t as Tool),
        rotateCW: () => this.rotateCW(),
        rotateCCW: () => this.rotateCCW(),
      },
    });
  }

  /** Mount the given view as the active tab's view: detach
   *  whatever's currently in contentHost, attach the new wrapper, and
   *  for PDF views repoint this.viewer / sidebar / etc. to the new
   *  instances so the rest of App keeps working against the active
   *  tab unchanged. Non-PDF views just take over the content host. */
  private activateEditorView(view: EditorView): void {
    if (this.welcomeView) {
      this.welcomeView.remove();
      this.welcomeView = null;
    }
    // Activating an in-process view: make sure any out-of-process tab
    // is hidden and the contentHost is visible so the view actually
    // shows. The previous active tab could have been out-of-process,
    // which left both flipped. Tab-mode Apps must NOT call this —
    // they're hosted INSIDE a WebContentsView, and main would resolve
    // BrowserWindow.fromWebContents to this very tab's frame and
    // deactivate the tab against itself.
    if (!this.tabMode) (window as any).frameAPI?.activateTab(null);
    this.contentHost.style.visibility = '';
    Array.from(this.contentHost.children).forEach((c) => {
      if (c !== view.element) (c as HTMLElement).remove();
    });
    if (view.element.parentNode !== this.contentHost) {
      this.contentHost.appendChild(view.element);
    }
    if (view instanceof PDFEditorView) {
      this.viewer = view.viewer;
      this.sidebar = view.sidebar;
      this.statusBar = view.statusBar;
      this.pageNavBar = view.pageNavBar;
      this.searchBar = view.searchBar;
    }
  }

  /** Active view (any format) for the currently selected tab. */
  private getActiveView(): EditorView | undefined {
    if (!this.activeTabId) return undefined;
    return this.fileTabs.find((t) => t.id === this.activeTabId)?.view;
  }

  /** Active view narrowed to PDF, or undefined if the active tab
   *  holds another format (or no tab is open). PDF-specific menu
   *  / toolbar actions guard on this. */
  private getActivePdfView(): PDFEditorView | undefined {
    return this.activeViewAsPdf;
  }

  /** Dispatch on filename extension to pick the right view type for
   *  a freshly-opened file. PDFs go through {@link createEditorView}
   *  (with the full sidebar / form / annotation pipeline); images
   *  through {@link ImageEditorView}; text/markdown/code through
   *  {@link TextEditorView}. New formats register here. */
  private createEditorViewForFile(name: string, filePath?: string): EditorView {
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    if (IMAGE_EXTENSIONS.has(ext)) {
      return new ImageEditorView({ fileName: name, filePath });
    }
    if (TEXT_EXTENSIONS.has(ext)) {
      return new TextEditorView({ fileName: name, filePath });
    }
    // Default: PDF view (also a reasonable fallback for unknown
    // binary blobs — pdfjs reports a clear parse error instead of
    // silently rendering garbage).
    return this.createEditorView();
  }

  private bindMenuEvents(): void {
    const api = window.electronAPI;
    // Open/preferences/sidebar are app-level — every view supports them.
    api.onMenuOpen(() => this.openFile());
    api.onMenuToggleSidebar(() => this.toggleSidebar());
    api.onMenuPreferences(() => this.showPreferencesDialog());
    api.onFileOpened((_event, data) => this.loadDocument(data.data, data.path));
    // PDF-only menus — guard on active view type.
    api.onMenuExportEncrypted(() => this.exportEncrypted());
    api.onMenuExportFlat(() => this.exportFlat());
    api.onMenuUpgradeLTV(() => this.upgradeToLTV());
    api.onMenuAddTimestamp(() => this.addDocumentTimestamp());
    // Viewer commands — route through the active view's EditorView
    // interface. Each call resolves at firing time to whichever view
    // is mounted (PDF, image, or future formats), and optional
    // methods that the view doesn't implement are no-ops.
    api.onMenuSave(() => this.runViewCommand('save'));
    api.onMenuSaveAs(() => this.runViewCommand('saveAs'));
    api.onMenuPrint(() => this.runViewCommand('print'));
    api.onMenuFind(() => this.runViewCommand('toggleSearch'));
    api.onMenuZoomIn(() => this.runViewCommand('zoomIn'));
    api.onMenuZoomOut(() => this.runViewCommand('zoomOut'));
    api.onMenuFitWidth(() => this.runViewCommand('fitWidth'));
    api.onMenuFitPage(() => this.runViewCommand('fitPage'));
    api.onMenuRotateCW(() => this.runViewCommand('rotateCW'));
    api.onMenuRotateCCW(() => this.runViewCommand('rotateCCW'));
    api.onMenuFirstPage(() => this.runViewCommand('firstPage'));
    api.onMenuLastPage(() => this.runViewCommand('lastPage'));
    api.onMenuPrevPage(() => this.runViewCommand('prevPage'));
    api.onMenuNextPage(() => this.runViewCommand('nextPage'));
  }

  /** Invoke an optional command on the active view. For in-process
   *  tabs the command runs locally; for out-of-process tabs it's
   *  forwarded through main to the tab's renderer. No-op if no tab
   *  is active or the view doesn't implement the command. */
  /** Public for tab-renderer dispatch — main forwards menu
   *  accelerators to the tab's App instance through this. */
  runViewCommand(name: ViewCommand): void {
    if (!this.activeTabId) return;
    const tab = this.fileTabs.find((t) => t.id === this.activeTabId);
    if (!tab) return;
    if (tab.outOfProcess) {
      (window as any).frameAPI?.runCommandOnTab(tab.id, name);
      return;
    }
    const view = tab.view;
    if (!view) return;
    const fn = view[name];
    if (typeof fn !== 'function') return;
    fn.call(view);
  }

  private initSidebarResize(handle: HTMLElement): void {
    const MIN_WIDTH = 160;
    const MAX_WIDTH = 500;
    const saved = localStorage.getItem('sidebar-width');
    if (saved) {
      const w = parseInt(saved, 10);
      if (w >= MIN_WIDTH && w <= MAX_WIDTH) {
        document.documentElement.style.setProperty('--sidebar-width', `${w}px`);
      }
    }
    let startX = 0;
    let startWidth = 0;
    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      startX = e.clientX;
      startWidth = this.sidebar.element.offsetWidth;
      const onMove = (e: MouseEvent) => {
        const delta = e.clientX - startX;
        const w = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, startWidth + delta));
        document.documentElement.style.setProperty('--sidebar-width', `${w}px`);
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        localStorage.setItem('sidebar-width', document.documentElement.style.getPropertyValue('--sidebar-width'));
      };
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }

  private showWelcome(): void {
    // No tabs open — render a standalone welcome panel into the
    // content host. (Different from PDFViewer.showWelcome because
    // there might be no PDFViewer instance yet.)
    if (this.welcomeView) return;
    // Welcome lives inside contentHost — make sure that's visible
    // and any out-of-process tab is hidden first. Skip the IPC in
    // tabMode (a tab renderer never owns a tab strip and shouldn't
    // try to deactivate sibling tabs).
    if (!this.tabMode) (window as any).frameAPI?.activateTab(null);
    this.contentHost.style.visibility = '';
    const div = document.createElement('div');
    div.className = 'welcome-host';
    div.innerHTML = `
      <div class="welcome">
        <div class="welcome-icon">📄</div>
        <h2>AnyEditor</h2>
        <p>Open a PDF file to get started</p>
        <p class="shortcut-hint">Ctrl/Cmd + O to open</p>
      </div>
    `;
    this.welcomeView = div;
    this.contentHost.appendChild(div);
  }

  /** Close the current document — drops every tab and shows the
   *  welcome screen. */
  closeFile(): void {
    this.pdfjsDoc = null;
    this.currentFilePath = null;
    this.pageCount = 0;
    this.currentPage = 0;
    this.isDirty = false;
    this.searchResults = [];
    // Detach every per-tab wrapper. The PDFEditorView instances are
    // dropped along with the fileTabs array — GC'd once there are no
    // more references.
    for (const t of this.fileTabs) {
      t.view?.dispose();
    }
    this.fileTabs = [];
    this.activeTabId = null;
    this.toolbar.setTabs([], null);
    this.contentHost.innerHTML = '';
    this.showWelcome();
    document.title = 'AnyEditor';
  }

  /**
   * Load a PDF with pdfjs, prompting for a password when the document is encrypted.
   * Returns null if the user cancels.
   */
  private async loadPdfjsWithPassword(data: Uint8Array): Promise<any> {
    let password: string | undefined;
    while (true) {
      try {
        const task = pdfjsLib.getDocument({ data: new Uint8Array(data), password });
        // pdfjs requests a password by calling onPassword
        task.onPassword = (cb: (pwd: string) => void, reason: number) => {
          // reason 1 = NEED_PASSWORD, 2 = INCORRECT_PASSWORD
          const promptText =
            reason === 2
              ? 'Incorrect password. Please try again:'
              : 'This PDF is encrypted. Enter password:';
          const entered = window.prompt(promptText, '');
          if (entered === null) {
            // Throwing forces the promise to reject so the loop can exit
            cb('');
          } else {
            cb(entered);
          }
        };
        return await task.promise;
      } catch (e: any) {
        const name = e?.name ?? '';
        if (name === 'PasswordException') {
          // Codes: 1=NEED_PASSWORD, 2=INCORRECT_PASSWORD
          const entered = window.prompt(
            e.code === 2
              ? 'Incorrect password. Please try again:'
              : 'This PDF is encrypted. Enter password:',
            '',
          );
          if (entered === null) return null;
          password = entered;
          continue;
        }
        throw e;
      }
    }
  }

  async openFile(): Promise<void> {
    const result = await window.electronAPI.openFile();
    if (result) {
      // If the same file is already open in a tab, just switch to it
      // (matches Chrome's behavior for already-open URLs). Otherwise
      // add a new tab.
      const fileName = result.path ? result.path.split('/').pop() : undefined;
      const existing = this.findExistingTab(result.path, fileName, result.data.byteLength);
      if (existing) {
        await this.selectTab(existing.id);
        return;
      }
      this.activeTabId = null;
      // Every file opens out-of-process now.
      await this.openOutOfProcessTab(result.data, fileName ?? 'file', result.path);
    }
  }

  /** Look up an existing tab matching the given file. Prefers the
   *  absolute path; falls back to (basename + byte length) when no
   *  path is exposed (newer Electron versions strip File.path on
   *  drag-drop for security). */
  private findExistingTab(
    path: string | undefined,
    fileName: string | undefined,
    byteLen: number,
  ): { id: string; name: string; displayName: string; path?: string; bytes: Uint8Array } | null {
    if (path) {
      const byPath = this.fileTabs.find((t) => t.path === path);
      if (byPath) return byPath;
    }
    if (fileName) {
      const byName = this.fileTabs.find((t) =>
        t.displayName === fileName && t.bytes.byteLength === byteLen,
      );
      if (byName) return byName;
    }
    return null;
  }

  /** Switch to a previously opened tab. Per-document state lives on
   *  the view (Phase 2), so switching is just: mount the new view's
   *  element. The App's proxy getters automatically point at the
   *  new active view's data. */
  async selectTab(id: string): Promise<void> {
    if (id === this.activeTabId) return;
    const target = this.fileTabs.find((t) => t.id === id);
    if (!target) return;
    this.activeTabId = id;
    const fapi = (window as any).frameAPI;
    // Out-of-process tab: ask main to swap which WebContentsView is
    // visible. The frame's contentHost has nothing to mount.
    if (target.outOfProcess) {
      fapi?.activateTab(target.id);
      this.contentHost.style.visibility = 'hidden';
      this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);
      document.title = target.name;
      return;
    }
    // Switching to an in-process tab: tell main to hide all
    // out-of-process tabs so the frame's content area is unobstructed.
    fapi?.activateTab(null);
    this.contentHost.style.visibility = '';
    // Image / non-PDF tab — just swap the mounted view. No managers
    // to repoint; the view is self-contained.
    if (target.view && !(target.view instanceof PDFEditorView)) {
      this.activateEditorView(target.view);
      this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);
      document.title = target.name;
      return;
    }
    // PDF tab with parsed state available — fast swap. The view owns
    // documentModel / pdfjsDoc / managers / page / scale, so the App's
    // proxy getters resolve to the right values once activeTabId
    // flips.
    if (target.view instanceof PDFEditorView && target.view.pdfjsDoc) {
      this.activateEditorView(target.view);
      this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);
      this.pageNavBar.update({ pageCount: this.pageCount, currentPage: this.currentPage + 1, scale: this.scale });
      this.viewer.setZoomDisplay(this.scale);
      document.title = target.name;
      return;
    }
    // No cached state yet (tab was created but the load never
    // succeeded) — fall through to a full load. Make sure this tab's
    // view is the mounted one before loading, otherwise loadDocument
    // would render into the previously-active tab's sidebar/viewer.
    if (target.view) this.activateEditorView(target.view);
    await this.loadDocument(target.bytes, target.path, target.displayName);
  }

  /** Reorder: place `fromId` immediately before `toId` in the tab
   *  strip. Active tab stays active. */
  reorderTabs(fromId: string, toId: string): void {
    const fromIdx = this.fileTabs.findIndex((t) => t.id === fromId);
    const toIdx = this.fileTabs.findIndex((t) => t.id === toId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const [moved] = this.fileTabs.splice(fromIdx, 1);
    // After the splice the destination index can shift by one if the
    // source was earlier than the target.
    const insertAt = fromIdx < toIdx ? toIdx - 1 : toIdx;
    this.fileTabs.splice(insertAt, 0, moved);
    this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);
  }

  /** Open a non-PDF file as a new tab. The factory picks the view
   *  type; this method handles the tab record + mount + load.
   *  PDF opens still go through {@link loadDocument} because of the
   *  parse pipeline that lives on App. */
  async openInTab(bytes: Uint8Array, fileName: string, filePath?: string): Promise<EditorView> {
    const view = this.createEditorViewForFile(fileName, filePath);
    const id = `tab-${this.nextTabId++}`;
    this.fileTabs.push({
      id, name: fileName, displayName: fileName, path: filePath,
      bytes, view,
    });
    this.activeTabId = id;
    this.activateEditorView(view);
    this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);
    document.title = fileName;
    try {
      await view.load(bytes);
    } catch (e: any) {
      console.warn(`Load failed for ${fileName}:`, e);
    }
    return view;
  }

  /** Open a file in an out-of-process tab — main spawns a fresh
   *  WebContentsView, the tab renderer mounts its own EditorView and
   *  loads the bytes. The frame just tracks the tab in its strip. */
  async openOutOfProcessTab(bytes: Uint8Array, fileName: string, filePath?: string): Promise<void> {
    const fapi = (window as any).frameAPI;
    if (!fapi) {
      console.warn('frameAPI not available — falling back to in-process tab');
      await this.openInTab(bytes, fileName, filePath);
      return;
    }
    const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
    const result = await fapi.createTab({
      fileType: ext,
      fileName,
      path: filePath,
      bytes,
    });
    if (result?.error) {
      console.warn('createTab failed:', result.error);
      return;
    }
    const id = result.id as string;
    this.fileTabs.push({
      id, name: fileName, displayName: fileName, path: filePath,
      bytes, view: undefined,
      outOfProcess: true,
    });
    this.activeTabId = id;
    // Hide any in-process view so the WebContentsView is unobstructed.
    if (this.welcomeView) {
      this.welcomeView.remove();
      this.welcomeView = null;
    }
    this.contentHost.style.visibility = 'hidden';
    this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);
    document.title = fileName;
  }

  /** Wire title + dirty updates from the tab strip when an
   *  out-of-process tab's renderer pushes them up, plus arrival /
   *  removal events when tabs migrate across windows. */
  private bindFrameTabEvents(): void {
    const fapi = (window as any).frameAPI;
    if (!fapi) return;
    fapi.onTabRenamed?.((_e: any, payload: { id: string; name: string }) => {
      const tab = this.fileTabs.find((t) => t.id === payload.id);
      if (!tab) return;
      tab.name = payload.name;
      tab.displayName = payload.name;
      this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);
      if (payload.id === this.activeTabId) document.title = payload.name;
    });
    fapi.onTabDirty?.((_e: any, payload: { id: string; dirty: boolean }) => {
      const tab = this.fileTabs.find((t) => t.id === payload.id);
      if (!tab) return;
      (tab as any)._dirty = payload.dirty;
    });
    // Tab dragged out to another window — drop it from our strip.
    fapi.onTabRemoved?.((_e: any, payload: { id: string }) => {
      const idx = this.fileTabs.findIndex((t) => t.id === payload.id);
      if (idx < 0) return;
      this.fileTabs.splice(idx, 1);
      if (this.activeTabId === payload.id) {
        this.activeTabId = null;
        const fallback = this.fileTabs[idx] ?? this.fileTabs[idx - 1];
        if (fallback) void this.selectTab(fallback.id);
        else this.closeFile();
      }
      this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);
    });
    // Tab dragged in from another window — add it to our strip and
    // make it the active tab. Bytes already live in the tab's
    // WebContentsView; we just track identity.
    fapi.onTabArrived?.((_e: any, payload: { id: string; fileName: string; fileType: string; path?: string }) => {
      this.fileTabs.push({
        id: payload.id,
        name: payload.fileName,
        displayName: payload.fileName,
        path: payload.path,
        bytes: new Uint8Array(0),
        outOfProcess: true,
      });
      this.activeTabId = payload.id;
      if (this.welcomeView) {
        this.welcomeView.remove();
        this.welcomeView = null;
      }
      this.contentHost.style.visibility = 'hidden';
      this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);
      document.title = payload.fileName;
    });
  }

  /** Detach a tab into a new window (Chrome-style tear-off). Main
   *  reparents the WebContentsView between frames — the renderer
   *  process keeps running, so DOM, scroll, undo, in-flight async
   *  all survive automatically. The source-frame's tab-strip update
   *  comes back through `frame:tab-removed`. */
  async detachTab(id: string, screenX: number, screenY: number): Promise<void> {
    const tab = this.fileTabs.find((t) => t.id === id);
    if (!tab) return;
    const fapi = (window as any).frameAPI;
    if (!fapi) return;
    try {
      await fapi.detachTabToWindow({ tabId: id, screenX, screenY });
    } catch (e: any) {
      this.statusBar?.setStatus(`Detach failed: ${e?.message ?? e}`);
    }
  }

  /** Close one tab. If it was the active one, switch to the next; if
   *  no tabs remain, return to the welcome screen. */
  async closeTab(id: string): Promise<void> {
    const idx = this.fileTabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const removed = this.fileTabs[idx];
    if (removed.outOfProcess) {
      // Ask main to destroy the WebContentsView + its renderer.
      (window as any).frameAPI?.closeTab(id);
    } else {
      // Release per-view resources (objectURLs, canvases, etc.) and
      // detach the wrapper from the DOM so it can be GC'd.
      removed.view?.dispose();
    }
    this.fileTabs.splice(idx, 1);
    if (this.activeTabId !== id) {
      this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);
      return;
    }
    // Closed the active tab — pick a neighbour (right then left) to
    // become active, or fall back to welcome if no tabs are left.
    this.activeTabId = null;
    const fallback = this.fileTabs[idx] ?? this.fileTabs[idx - 1];
    if (fallback) {
      await this.selectTab(fallback.id);
    } else {
      this.closeFile();
    }
  }

  async loadDocument(
    data: Uint8Array,
    filePath?: string,
    fileName?: string,
    opts?: {
      initialPage?: number;
      initialScale?: number;
      formFieldValues?: Record<string, string | boolean | string[]>;
      xfaFieldValues?: Record<string, string>;
      annotations?: any[];
      isDirty?: boolean;
    },
  ): Promise<void> {
    try {
      // Make sure a tab + its PDFEditorView exist BEFORE we touch any
      // per-tab UI (statusBar etc.) — for the very first file open
      // this.viewer / this.statusBar are unset until activateEditorView
      // runs. We name the tab provisionally with the basename; the
      // proper name (PDF /Info /Title if present) is applied later.
      if (!this.activeTabId) {
        const provisional = filePath ? filePath.split('/').pop()! : (fileName ?? 'Loading…');
        const id = `tab-${this.nextTabId++}`;
        const view = this.createEditorView();
        // Seed the view's EditorView fields so getBytes() / getDisplayName()
        // return the right thing even before the parsed name lands.
        view.fileName = provisional;
        view.displayName = provisional;
        view.filePath = filePath;
        view.bytes = new Uint8Array(data);
        this.fileTabs.push({ id, name: provisional, displayName: provisional, path: filePath, bytes: new Uint8Array(data), view });
        this.activeTabId = id;
        this.activateEditorView(view);
        this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);
      }
      this.statusBar.setStatus('Loading...');
      this.currentPdfBytes = new Uint8Array(data);
      // Reset per-document runtime state so a different PDF doesn't
      // inherit the prior one's hide/show overrides.
      this.formFieldVisibilityOverrides.clear();
      // pdf-lib doesn't support reading encrypted PDFs natively; if it
      // fails AND the file is encrypted, fall back to our own decryption
      // module (handles RC4 + AES variants). The plaintext bytes are
      // then fed back into pdf-lib so form-fill / annotation features
      // keep working on owner-password-only files (e.g. CRA TD1).
      let pdfLibFailed = false;
      let pdfLibBytes = new Uint8Array(data);
      // Pre-check: pdf-lib's parser is forgiving and will silently
      // load encrypted files leaving /Encrypt in the trailer. If we
      // later call save() the output keeps that /Encrypt reference,
      // so readers think the file is still encrypted but the streams
      // are plaintext — i.e. the file appears broken. Detect /Encrypt
      // up front and route encrypted files through the native decrypt
      // path so pdf-lib only ever sees genuinely-plaintext bytes.
      const looksEncryptedUpFront = /\/Encrypt\b/.test(
        new TextDecoder('latin1').decode(data.subarray(Math.max(0, data.length - 8192))),
      );
      const tryDecryptFirst = async (): Promise<boolean> => {
        try {
          const res = await window.electronAPI.decryptPdf(new Uint8Array(data), '');
          if ('error' in res) throw new Error(res.error);
          pdfLibBytes = new Uint8Array(res.plaintext);
          await this.documentModel.load(pdfLibBytes);
          this.documentModel.getInfo();
          this.documentModel.getDocument().getPages();
          console.info(`Decrypted via native ${res.cipherMode} for pdf-lib load`);
          return true;
        } catch (e: any) {
          console.warn('Pre-decrypt failed:', e.message);
          return false;
        }
      };
      try {
        if (looksEncryptedUpFront && (await tryDecryptFirst())) {
          // pdf-lib now has the decrypted document.
        } else {
          await this.documentModel.load(pdfLibBytes);
          this.documentModel.getInfo();
          this.documentModel.getDocument().getPages();
        }
      } catch (e: any) {
        const looksEncrypted = /Encrypt|encrypted|PDFDict/i.test(e.message ?? '');
        if (looksEncrypted) {
          if (!(await tryDecryptFirst())) {
            pdfLibFailed = true;
            console.warn('pdf-lib load failed even after native decrypt');
          }
        } else {
          pdfLibFailed = true;
          console.warn('pdf-lib load failed:', e.message);
        }
      }
      let pdfjsData = new Uint8Array(data);
      try {
        this.pdfjsDoc = await this.loadPdfjsWithPassword(pdfjsData);
      } catch (e: any) {
        if (!pdfLibFailed) {
          // pdfjs can't parse the file but pdf-lib could — normalize by re-saving
          console.warn('pdfjs failed to parse; re-saving via pdf-lib to normalize structure');
          try {
            const normalized = await this.documentModel.save();
            this.currentPdfBytes = new Uint8Array(normalized);
            this.pdfjsDoc = await this.loadPdfjsWithPassword(new Uint8Array(normalized));
          } catch (e2: any) {
            console.error('Failed to normalize PDF:', e2.message);
          }
        }
      }
      if (!this.pdfjsDoc) {
        this.statusBar.setStatus('Cancelled (password required)');
        return;
      }
      this.annotationManager = pdfLibFailed ? null : new AnnotationManager(this.documentModel);
      if (this.annotationManager) await this.annotationManager.importFromPdfjs(this.pdfjsDoc);
      this.formManager = pdfLibFailed ? null : new FormManager(this.documentModel);
      this.xfaManager = pdfLibFailed ? null : new XfaManager(this.documentModel);
      this.attachmentManager = pdfLibFailed ? null : new AttachmentManager(this.documentModel);
      this.pageLabels = pdfLibFailed ? null : new PageLabels(this.documentModel);
      this.history.clear();
      this.textExtractor.setPdfjsDoc(this.pdfjsDoc);
      this.searchResults = [];
      this.currentFilePath = filePath ?? null;
      this.pageCount = this.pdfjsDoc.numPages;
      this.currentPage = 0;
      this.isDirty = false;

      const info = pdfLibFailed
        ? null
        : this.documentModel.getInfo();
      // displayName = basename for tab identity / dedupe; tabName =
      // human-friendly label (PDF /Info /Title if present, else basename).
      const baseName = filePath
        ? filePath.split('/').pop()!
        : (fileName ?? 'AnyEditor');
      const tabName = info?.title || baseName;
      document.title = tabName;
      // The active tab was provisionally created at the top with a
      // basename label; now that we have the parsed /Info we can
      // upgrade its name + cache all the per-document managers on the
      // tab record so a future selectTab can swap back without
      // re-parsing.
      if (this.activeTabId) {
        const t = this.fileTabs.find((x) => x.id === this.activeTabId);
        if (t) {
          t.name = tabName;
          t.displayName = baseName;
          t.path = filePath;
          t.bytes = new Uint8Array(data);
          // Mirror identity fields onto the view too — the tab strip
          // reads from t.name but cross-window dedupe / future view
          // APIs read from view.fileName.
          if (t.view instanceof PDFEditorView) {
            t.view.fileName = baseName;
            t.view.displayName = tabName;
            t.view.filePath = filePath;
            t.view.bytes = t.bytes;
          }
          // All other per-document state (managers, page, scale,
          // isDirty, etc.) was written directly to the active view
          // via the App's proxy getters during the load — nothing
          // more to do here.
        }
      }
      this.toolbar.setTabs(this.fileTabs.map((t) => ({ id: t.id, name: t.name })), this.activeTabId);

      this.viewer.setZoomDisplay(this.scale);
      this.pageNavBar.update({ pageCount: this.pageCount, currentPage: 1 });
      await this.viewer.loadDocument(this.pdfjsDoc, this.scale);
      // When the caller is restoring viewport state (e.g. a tab moved
      // across windows), skip fitWidth so the explicit scale wins.
      if (typeof opts?.initialScale !== 'number') {
        this.fitWidth();
      } else {
        await this.viewer.setScale(opts.initialScale);
        this.scale = opts.initialScale;
        this.viewer.setZoomDisplay(opts.initialScale);
        this.pageNavBar.update({ scale: opts.initialScale });
      }
      if (typeof opts?.initialPage === 'number' && opts.initialPage >= 0 && opts.initialPage < this.pageCount) {
        this.goToPage(opts.initialPage);
      }
      this.viewer.setTool(this.currentTool);
      // Replay a state snapshot handed off from another window (tab
      // tear-out). We apply this BEFORE the form/annotation overlay
      // refreshes so the overlay sees the user's edits in their
      // restored state.
      if (opts?.formFieldValues && this.formManager) {
        for (const [name, value] of Object.entries(opts.formFieldValues)) {
          try { this.formManager.setFieldValue(name, value); } catch (e) { console.warn(`Restore form field "${name}":`, e); }
        }
      }
      if (opts?.xfaFieldValues && this.xfaManager) {
        const updates = Object.entries(opts.xfaFieldValues).map(([bindingPath, value]) => ({ bindingPath, value }));
        try { this.xfaManager.writeFieldValuesBatch(updates); } catch (e) { console.warn('Restore XFA fields:', e); }
      }
      if (opts?.annotations && this.annotationManager) {
        this.annotationManager.clearAnnotations();
        for (const a of opts.annotations) {
          try {
            this.annotationManager.addAnnotation({
              ...a,
              createdAt: typeof a.createdAt === 'string' ? new Date(a.createdAt) : a.createdAt,
              modifiedAt: typeof a.modifiedAt === 'string' ? new Date(a.modifiedAt) : a.modifiedAt,
            });
          } catch (e) { console.warn('Restore annotation:', e); }
        }
      }
      if (opts?.isDirty) this.isDirty = true;
      this.refreshAnnotationOverlay();
      this.refreshFormOverlay();
      if (this.formManager && this.formManager.getFields().length > 0) {
        this.sidebar.showFormTab();
      }
      this.refreshAttachments();
      this.refreshImages();
      this.ocgManager.setPdfjsDoc(this.pdfjsDoc);
      const layers = await this.ocgManager.list();
      this.sidebar.loadLayers(layers);
      this.viewer.setOptionalContentConfig(this.ocgManager.getCurrentConfig());
      this.structureManager.setPdfjsDoc(this.pdfjsDoc);
      this.structureManager.setDocumentModel(pdfLibFailed ? null : this.documentModel);
      const structure = await this.structureManager.getStructure();
      this.sidebar.loadStructure(structure);
      await this.sidebar.loadThumbnails(this.pdfjsDoc);

      // Load bookmarks
      const outline = await this.pdfjsDoc.getOutline();
      if (outline) {
        this.sidebar.loadBookmarks(outline);
      }

      const annoCount = this.annotationManager?.getAllAnnotations().length ?? 0;
      // Signature inspection
      let sigSuffix = '';
      if (!pdfLibFailed) {
        try {
          const sigs = new SignatureManager(this.documentModel).list();
          if (sigs.length > 0) {
            const valid = sigs.filter((s) => s.appearsValid).length;
            const signer = sigs[0].name || sigs[0].fieldName;
            sigSuffix = `, signed by ${signer}` + (valid !== sigs.length ? ` (${sigs.length - valid} unverified)` : '');
          }
        } catch (e) {
          console.warn('Signature inspection failed:', e);
        }
      }
      // Detect specialized features (3D / Rich Media / Geospatial / Prepress / Web Capture)
      let specialized = '';
      if (!pdfLibFailed) {
        try {
          const summary = new FeatureDetector(this.documentModel).detect();
          this.sidebar.loadSpecialized(summary);
          // Render on-page placeholders for /3D annotations so the user
          // has a clickable affordance even when the page has no 2D
          // content stream (common in 3D-only sample PDFs).
          // Pre-parse the U3D / PRC summaries so the inline viewer can
          // populate immediately without each viewer re-doing the work.
          const enriched = summary.threeD.map((m) => {
            let u3d: any = null;
            let prc: any = null;
            try {
              if (m.modelKind === 'U3D') u3d = new U3DParser().parse(m.bytes);
              else if (m.modelKind === 'PRC') prc = new PRCParser().parse(m.bytes);
              else {
                const u = new U3DParser().parse(m.bytes);
                if (u.ok) u3d = u; else prc = new PRCParser().parse(m.bytes);
              }
            } catch (e) {
              console.warn('3D pre-parse failed:', e);
            }
            return { ...m, u3d, prc };
          });
          this.viewer.setThreeDModels(enriched);
          (window as any).__threeDDebug = { models: enriched };
          const warns = FeatureDetector.warningsFromSummary(summary);
          if (warns.length > 0) {
            console.warn('[PDFEditor] specialized features detected:', warns);
            specialized = ` ⚠ ${warns.length} feature${warns.length > 1 ? 's' : ''}`;
          }
        } catch (e) {
          console.warn('FeatureDetector failed:', e);
        }
      } else {
        // empty
        try {
          this.sidebar.loadSpecialized({
            threeD: [], multimedia: [], capturedUrls: [], geospatial: [],
            prepress: { outputIntents: [], separationColorants: [], trapNetPages: [], hasOPI: false },
            postScriptXObjects: 0,
            alternatePresentations: { present: false, count: 0, items: [] },
          } as any);
        } catch {}
      }

      // XFA detection: PDF 2.0 deprecated XFA forms. When the catalog
      // /AcroForm has /XFA but no /Fields the file is "dynamic XFA" and
      // its real UI only renders in Adobe Reader. We surface this in the
      // status so users understand why fields aren't visible.
      let xfaSuffix = '';
      try {
        const xfa = this.formManager?.getXfaInfo();
        if (!xfa) throw new Error('no formManager');
        if (xfa.kind !== 'static-only' && this.xfaManager) {
          // Populate the Form sidebar tab with the editable field list.
          const xfaFields = this.xfaManager.getFields();
          this.sidebar.loadXfa(xfaFields);
          if (xfa.kind === 'dynamic') {
            xfaSuffix = ` · ⚠ XFA form (${xfaFields.length} fields, edit via Form panel — PDF 2.0 deprecated)`;
          } else {
            xfaSuffix = ` · ${xfa.acroFieldCount} AcroForm field${xfa.acroFieldCount === 1 ? '' : 's'} (+ ${xfaFields.length} XFA fields)`;
          }
        } else {
          this.sidebar.loadXfa([]);
        }
      } catch (e) {
        console.warn('XFA detection failed', e);
        this.sidebar.loadXfa([]);
      }

      this.statusBar.setStatus(
        `Loaded: ${this.pageCount} pages` +
          (annoCount > 0 ? `, ${annoCount} annotations` : '') +
          sigSuffix +
          specialized +
          xfaSuffix +
          (pdfLibFailed ? ' (read-only — encrypted)' : '')
      );
      if (info) this.pageNavBar.update({ fileSize: info.fileSize });
      else this.pageNavBar.update({ fileSize: data.length });

      // Fetch and display security info
      this.loadSecurityInfo(this.currentPdfBytes!);
    } catch (err: any) {
      this.statusBar.setStatus(`Error: ${err.message}`);
      console.error('Failed to load PDF:', err);
    }
  }

  async saveFile(): Promise<void> {
    if (!this.documentModel.isLoaded()) return;
    // Commit any in-flight form input. The form-layer's <input>s only
    // fire onChange (→ formManager.setFieldValue) on blur. If the user
    // hits Cmd+S while still typing in a field, the field's latest
    // value hasn't reached the FormManager yet. Blurring the active
    // element triggers change → commit, then we wait a microtask so
    // the event handler runs before pdf-lib serializes.
    const active = document.activeElement as HTMLElement | null;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
      active.blur();
      await Promise.resolve();
    }
    if (!this.currentFilePath) {
      return this.saveFileAs();
    }
    // Serialize annotations as proper /Annots dicts before save. Also tag each
    // annotation in /StructTreeRoot for accessibility.
    this.annotationManager?.serializeToDocument({
      tagged: true,
      structureManager: this.structureManager,
    });

    // Regenerate form-field appearance streams from current /V. Without
    // this, viewers like Adobe Acrobat display the on-disk /AP stream
    // (rendered against the prior value) until the user clicks into
    // the field — even with /NeedAppearances=true. pdf-lib's full save()
    // does this automatically; our incremental save path bypasses it,
    // so we call it explicitly.
    try {
      const form = this.documentModel.getDocument().getForm();
      form.updateFieldAppearances();
    } catch (e) {
      console.warn('updateFieldAppearances failed (continuing with stale /AP):', e);
    }

    // Prefer incremental save when we still have the original bytes:
    //   * preserves digital signatures
    //   * leaves original layout untouched
    //   * fast for large documents with small edits
    let bytes: Uint8Array;
    try {
      const doc = this.documentModel.getDocument();
      // Refs whose dicts may have been mutated since load:
      //   * each page's dict (may have a new /Annots, /Trans, /Tabs, etc.)
      //   * the document catalog (may have new /AcroForm, /StructTreeRoot,
      //     /MarkInfo, /Lang, /Metadata, /OCProperties)
      //   * every form field's widget annotation + the field dict itself
      //     (whose /V changed when the user filled the form)
      //   * the AcroForm root dict (NeedAppearances flag, field list)
      const modifiedRefs: any[] = doc.getPages().map((p) => p.ref);
      const catalogRef = (doc.context as any).trailerInfo?.Root ??
        (() => {
          for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
            if ((obj as any).entries?.().some((e: any[]) => e[0].toString() === '/Type' && String(e[1]) === '/Catalog')) {
              return ref;
            }
          }
          return null;
        })();
      if (catalogRef) modifiedRefs.push(catalogRef);
      // Pull every form field's ref + the AcroForm root ref. Form
      // fields are indirect objects referenced from /AcroForm /Fields;
      // their /V updates won't appear in the incremental output
      // unless we list them.
      try {
        const form = doc.getForm();
        const acroFormRef = (form as any).acroForm?.ref ?? (form as any).ref;
        if (acroFormRef) modifiedRefs.push(acroFormRef);
        for (const f of form.getFields()) {
          const ref = (f as any).ref ?? (f as any).acroField?.ref;
          if (ref) modifiedRefs.push(ref);
          // Each field may have widget annotations as kids; include them
          // so the appearance update / parent ref change rides along.
          const widgets = (f as any).acroField?.getWidgets?.() ?? [];
          for (const w of widgets) {
            const wref = (w as any).ref;
            if (wref) modifiedRefs.push(wref);
          }
        }
      } catch (e) { console.warn('Could not collect form-field refs for incremental save:', e); }
      bytes = await this.documentModel.saveIncremental(modifiedRefs);
      this.statusBar.setStatus('Saved');
    } catch (e) {
      console.warn('Incremental save failed; falling back to full save:', e);
      bytes = await this.documentModel.save();
      this.statusBar.setStatus('Saved');
    }
    await window.electronAPI.saveFile(this.currentFilePath, bytes);
    this.isDirty = false;
  }

  async saveFileAs(): Promise<void> {
    if (!this.documentModel.isLoaded()) return;
    const path = await window.electronAPI.saveFileDialog(this.currentFilePath ?? undefined);
    if (!path) return;
    this.currentFilePath = path;
    await this.saveFile();
  }

  async exportEncrypted(): Promise<void> {
    if (!this.documentModel.isLoaded()) return;
    const userPwd = window.prompt('Enter user password (required to open):', '');
    if (userPwd === null) return;
    const ownerPwd = window.prompt('Enter owner password (full-access; leave blank to reuse user password):', '') ?? userPwd;
    const dest = await window.electronAPI.saveFileDialog(this.currentFilePath ?? undefined);
    if (!dest) return;
    this.annotationManager?.serializeToDocument();
    const bytes = await this.documentModel.save();
    this.statusBar.setStatus('Encrypting…');
    const result = await window.electronAPI.encryptPdf(bytes, dest, userPwd, ownerPwd, 256);
    if (result.ok) this.statusBar.setStatus(`Encrypted PDF saved: ${dest.split('/').pop()}`);
    else this.statusBar.setStatus(`Encryption failed: ${result.error}`);
  }

  /**
   * Save the rendered viewer state as a static, portable PDF (with
   * row attachments embedded). Same pipeline the Send back / XFA
   * submit flow uses, but writes the result to a user-picked path
   * instead of attaching it to an email.
   */
  async exportFlat(): Promise<void> {
    if (!this.documentModel.isLoaded()) {
      this.statusBar.setStatus('No document loaded');
      return;
    }
    // Pre-flatten reset to scale 1.0 so the captured page is A4 1:1.
    const prevScale = this.scale;
    if (Math.abs(prevScale - 1.0) > 0.01) {
      await this.viewer.setScale(1.0);
      this.scale = 1.0;
      await new Promise((r) => setTimeout(r, 600));
    }
    let saved = false;
    try {
      this.statusBar.setStatus('Flattening…');
      const flat = await window.electronAPI.flattenViewToPdf();
      if (!flat.ok || !flat.pdfBytes) {
        this.statusBar.setStatus(`Flatten failed: ${flat.error ?? 'unknown'}`);
        return;
      }
      let bytes = flat.pdfBytes;
      const embedded = await this.embedRowAttachmentsInFlatPdf(bytes);
      if (embedded) bytes = embedded;
      const baseName = this.currentFilePath
        ? this.currentFilePath.split('/').pop()?.replace(/\.pdf$/i, '') ?? 'document'
        : 'document';
      const dest = await window.electronAPI.saveFileDialog(`${baseName}-flat.pdf`);
      if (!dest) return;
      await window.electronAPI.saveFile(dest, bytes);
      saved = true;
      this.statusBar.setStatus(`Flat PDF saved: ${dest.split('/').pop()}`);
    } finally {
      if (Math.abs(prevScale - 1.0) > 0.01) {
        await this.viewer.setScale(prevScale);
        this.scale = prevScale;
      }
      if (!saved) {
        // No-op — status set by branches above.
      }
    }
  }

  /**
   * Run OCR on the current page via Tesseract.js. The library is lazy-imported
   * because it pulls in ~30 MB of WASM + language data; we only pay that cost
   * when the user explicitly asks for OCR.
   */
  async runOcrCurrentPage(): Promise<void> {
    if (!this.pdfjsDoc) return;
    this.statusBar.setStatus('Loading OCR engine…');
    let Tesseract: any;
    try {
      Tesseract = (await import('tesseract.js')).default ?? (await import('tesseract.js'));
    } catch (e: any) {
      this.statusBar.setStatus(`OCR unavailable: ${e.message}`);
      return;
    }
    const pageIndex = this.currentPage;
    const page = await this.pdfjsDoc.getPage(pageIndex + 1);
    // Render at 2× scale for OCR accuracy
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;

    this.statusBar.setStatus(`Running OCR on page ${pageIndex + 1}…`);
    let result: any;
    try {
      result = await Tesseract.recognize(canvas, 'eng', {
        logger: (m: any) => {
          if (m.status === 'recognizing text') {
            this.statusBar.setStatus(`OCR: ${Math.round(m.progress * 100)}%`);
          }
        },
      });
    } catch (e: any) {
      this.statusBar.setStatus(`OCR failed: ${e.message}`);
      return;
    }
    const text = (result?.data?.text ?? '').trim();
    if (!text) {
      this.statusBar.setStatus(`OCR: no text recognized on page ${pageIndex + 1}`);
      return;
    }
    // Surface the extracted text via a freetext annotation in the bottom margin
    if (this.annotationManager) {
      const dim = this.documentModel.getPageInfo(pageIndex);
      this.annotationManager.addTextAnnotation(
        pageIndex,
        { x: 20, y: 20, width: dim.width - 40, height: 60 },
        text.length > 200 ? text.substring(0, 200) + '…' : text,
        '#444444',
        9,
      );
      this.refreshAnnotationOverlay();
    }
    this.statusBar.setStatus(`OCR complete: ${text.split(/\s+/).length} words on page ${pageIndex + 1}`);
  }

  async print(): Promise<void> {
    if (!this.documentModel.isLoaded()) return;
    // Commit any in-flight typing the same way Save does, then ship
    // the serialized PDF bytes to main, which opens the system print
    // dialog against a clean Chromium PDF viewer — that prints the
    // actual document pages, not our HTML viewer. window.print()
    // would print whatever's on screen (sidebar / toolbar / clipped
    // page canvases), which loses fidelity and clips content.
    const active = document.activeElement as HTMLElement | null;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
      active.blur();
      await Promise.resolve();
    }
    try {
      this.annotationManager?.serializeToDocument();
    } catch {}
    const bytes = await this.documentModel.save();
    await window.electronAPI.print(bytes);
    this.statusBar?.setStatus('Sent to printer');
  }

  zoomIn(): void {
    this.setZoom(Math.min(this.scale + 0.25, 5.0));
  }

  zoomOut(): void {
    this.setZoom(Math.max(this.scale - 0.25, 0.25));
  }

  setZoom(scale: number): void {
    this.scale = scale;
    this.viewer.setScale(scale);
    this.viewer.setZoomDisplay(scale);
    this.pageNavBar.update({ scale });
  }

  fitWidth(): void {
    const width = this.viewer.getContainerWidth();
    if (this.pdfjsDoc && width > 0) {
      this.pdfjsDoc.getPage(this.currentPage + 1).then((page: any) => {
        const viewport = page.getViewport({ scale: 1 });
        const fitScale = (width - 40) / viewport.width;
        this.setZoom(fitScale);
      });
    }
  }

  fitPage(): void {
    const { width, height } = this.viewer.getContainerSize();
    if (this.pdfjsDoc && width > 0 && height > 0) {
      this.pdfjsDoc.getPage(this.currentPage + 1).then((page: any) => {
        const viewport = page.getViewport({ scale: 1 });
        const scaleW = (width - 40) / viewport.width;
        const scaleH = (height - 20) / viewport.height;
        this.setZoom(Math.min(scaleW, scaleH));
      });
    }
  }

  rotateCW(): void {
    const idx = this.viewer.getCurrentPageIndex();
    const before = this.viewer.getRotation(idx);
    this.history.push({
      label: 'Rotate CW',
      do: () => this.viewer.rotateCurrentPage(90),
      undo: () => this.viewer.setRotation(idx, before),
    });
  }

  rotateCCW(): void {
    const idx = this.viewer.getCurrentPageIndex();
    const before = this.viewer.getRotation(idx);
    this.history.push({
      label: 'Rotate CCW',
      do: () => this.viewer.rotateCurrentPage(-90),
      undo: () => this.viewer.setRotation(idx, before),
    });
  }

  setTool(tool: Tool): void {
    this.currentTool = tool;
    // Tool state lives on the per-tab view; until a tab is open there's
    // no viewer/sidebar to update, so just record the choice and exit.
    if (!this.viewer) return;
    this.viewer.setTool(tool);
    this.sidebar.setActiveTool(tool);
    if (this.toolStyles[tool]) {
      const style = this.toolStyles[tool];
      this.sidebar.updateStyleOptions(tool, style.color, style.opacity, style.width, style.fontSize, style.lineEndings, style.strokeStyle, style.caretSymbol);
    }
    const ink = this.toolStyles.ink;
    if (ink) this.viewer.setInkStrokeStyle(ink.color, ink.width);
  }

  goToPage(index: number): void {
    if (index < 0 || index >= this.pageCount) return;
    this.currentPage = index;
    this.viewer.scrollToPage(index);
    this.pageNavBar.update({ currentPage: index + 1 });
    this.sidebar.setActivePage(index);
  }

  /** Push the current annotations into the viewer overlay. Call after add/remove/update. */
  refreshAnnotationOverlay(): void {
    if (!this.annotationManager) return;
    this.viewer.setAnnotations(this.annotationManager.getAllAnnotations());
  }

  refreshAttachments(): void {
    if (!this.attachmentManager) {
      this.sidebar.loadAttachments([]);
      return;
    }
    try {
      this.sidebar.loadAttachments(this.attachmentManager.list());
    } catch (e: any) {
      console.warn('Failed to list attachments:', e.message);
      this.sidebar.loadAttachments([]);
    }
  }

  refreshImages(): void {
    if (!this.documentModel.isLoaded()) {
      this.sidebar.loadImages([]);
      return;
    }
    try {
      const extractor = new ImageExtractor(this.documentModel);
      this.sidebar.loadImages(extractor.list());
    } catch (e: any) {
      console.warn('Failed to list images:', e.message);
      this.sidebar.loadImages([]);
    }
  }

  private async saveImage(img: { bytes: Uint8Array; suggestedName: string }): Promise<void> {
    try {
      const filePath = await window.electronAPI.saveFileDialog(img.suggestedName);
      if (filePath) {
        await window.electronAPI.saveFile(filePath, img.bytes);
        this.statusBar.setStatus(`Saved: ${img.suggestedName}`);
      }
    } catch (e: any) {
      this.statusBar.setStatus(`Save failed: ${e.message}`);
    }
  }

  private async toggleLayer(id: string, visible: boolean): Promise<void> {
    await this.ocgManager.setVisible(id, visible);
    this.viewer.setOptionalContentConfig(this.ocgManager.getCurrentConfig());
    this.viewer.invalidateRendered();
    await this.viewer.refresh();
  }

  private async reorderPages(fromIndex: number, toIndex: number): Promise<void> {
    if (!this.documentModel.isLoaded()) return;
    const PMod = await import('@anyeditor/core');
    const pm = new PMod.PDFPageManager(this.documentModel);
    pm.movePage(fromIndex, toIndex);
    // Reload pdfjs to pick up the new page order
    const bytes = await this.documentModel.save();
    this.pdfjsDoc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    this.pageCount = this.pdfjsDoc.numPages;
    await this.viewer.loadDocument(this.pdfjsDoc, this.scale);
    this.sidebar.loadThumbnails(this.pdfjsDoc);
    this.pageNavBar.update({ pageCount: this.pageCount, currentPage: 1 });
    this.currentPage = 0;
    this.isDirty = true;
    this.statusBar.setStatus(`Moved page ${fromIndex + 1} to position ${toIndex + 1}`);
  }

  async addPage(insertAt?: number): Promise<void> {
    if (!this.documentModel.isLoaded()) return;
    const targetIdx = insertAt ?? this.pageCount;
    this.history.push({
      label: 'Add Page',
      do: () => this.doAddPage(targetIdx),
      undo: () => this.doDeletePage(targetIdx),
    });
  }

  async deletePage(index: number): Promise<void> {
    if (!this.documentModel.isLoaded() || this.pageCount <= 1) return;
    this.history.push({
      label: 'Delete Page',
      do: () => this.doDeletePage(index),
      undo: () => this.doAddPage(index),
    });
  }

  async insertPage(insertAt: number): Promise<void> {
    if (!this.documentModel.isLoaded()) return;
    this.history.push({
      label: 'Insert Page',
      do: () => this.doAddPage(insertAt),
      undo: () => this.doDeletePage(insertAt),
    });
  }

  async rotatePageBy(index: number, delta: 90 | -90): Promise<void> {
    if (!this.documentModel.isLoaded()) return;
    const PMod = await import('@anyeditor/core');
    const apply = async (d: 90 | -90) => {
      const pm = new PMod.PDFPageManager(this.documentModel);
      pm.rotatePageBy(index, d);
      await this.reloadViewer();
      this.isDirty = true;
      this.statusBar.setStatus(`Rotated page ${index + 1}`);
    };
    this.history.push({
      label: 'Rotate Page',
      do: () => apply(delta),
      undo: () => apply((-delta) as 90 | -90),
    });
  }

  private async doAddPage(insertAt?: number): Promise<void> {
    const PMod = await import('@anyeditor/core');
    const pm = new PMod.PDFPageManager(this.documentModel);
    await pm.addBlankPage(612, 792, insertAt);
    await this.reloadViewer();
    this.goToPage(insertAt ?? this.pageCount - 1);
    this.isDirty = true;
    this.statusBar.setStatus(`Added page`);
  }

  private async doDeletePage(index: number): Promise<void> {
    if (this.pageCount <= 1) return;
    const PMod = await import('@anyeditor/core');
    const pm = new PMod.PDFPageManager(this.documentModel);
    pm.removePage(index);
    await this.reloadViewer();
    if (this.currentPage >= this.pageCount) this.currentPage = this.pageCount - 1;
    this.goToPage(this.currentPage);
    this.isDirty = true;
    this.statusBar.setStatus(`Deleted page ${index + 1}`);
  }

  private async reloadViewer(): Promise<void> {
    const bytes = await this.documentModel.save();
    this.pdfjsDoc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    this.pageCount = this.pdfjsDoc.numPages;
    await this.viewer.loadDocument(this.pdfjsDoc, this.scale);
    this.sidebar.loadThumbnails(this.pdfjsDoc);
    this.pageNavBar.update({ pageCount: this.pageCount });
  }

  private async view3dModel(model: { suggestedName: string; bytes: Uint8Array; modelKind: string; pageIndex: number }): Promise<void> {
    const { Viewer3D } = await import('./components/viewer-3d');
    const { U3DParser, PRCParser, decodeU3DMesh } = await import('@anyeditor/core');
    let u3d = null;
    let prc = null;
    if (model.modelKind === 'U3D') {
      u3d = new U3DParser().parse(model.bytes);
    } else if (model.modelKind === 'PRC') {
      prc = new PRCParser().parse(model.bytes);
    } else {
      // Try both
      const u = new U3DParser().parse(model.bytes);
      if (u.ok) u3d = u;
      else prc = new PRCParser().parse(model.bytes);
    }
    // Debug stash for CDP introspection during 3D decode work.
    try {
      (window as any).__threeDDebug = {
        ...(window as any).__threeDDebug,
        u3d, prc,
        decoded: u3d ? decodeU3DMesh(model.bytes) : null,
      };
    } catch (e) {
      (window as any).__threeDDebug = { ...(window as any).__threeDDebug, decodeError: String(e) };
    }
    const viewer = new Viewer3D(
      {
        title: `${model.modelKind} model — ${model.suggestedName}`,
        u3d,
        prc,
        bytes: model.bytes,
        suggestedName: model.suggestedName,
      },
      () => { /* closed */ },
    );
    viewer.attach(this.container);
  }

  private async extract3dModel(model: { suggestedName: string; bytes: Uint8Array }): Promise<void> {
    const dest = await window.electronAPI.saveFileDialog(model.suggestedName);
    if (!dest) return;
    await window.electronAPI.saveFile(dest, model.bytes);
    this.statusBar.setStatus(`Saved 3D model: ${model.suggestedName}`);
  }

  private async playMultimedia(item: { pageIndex: number; kind: string; bytes: Uint8Array | null; contentType: string | null }): Promise<void> {
    if (!item.bytes) {
      this.statusBar.setStatus('No stream data for this item');
      return;
    }
    const blob = new Blob([item.bytes], { type: item.contentType ?? 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    // In-app modal with HTML5 <video>/<audio>. Sound annots that can't be
    // decoded by the browser (raw PCM) fall back to WebAudio decode-and-play.
    const isMovie = item.kind === 'Movie' || (item.contentType ?? '').startsWith('video/');
    const isSound = item.kind === 'Sound' || (item.contentType ?? '').startsWith('audio/');
    if (!isMovie && !isSound) {
      this.statusBar.setStatus(`Multimedia type ${item.kind} not playable in-app`);
      URL.revokeObjectURL(url);
      return;
    }
    const modal = document.createElement('div');
    modal.className = 'media-modal';
    modal.innerHTML = `
      <div class="media-backdrop"></div>
      <div class="media-frame">
        <div class="media-header">
          <span class="media-title">${item.kind} — page ${item.pageIndex + 1}${item.contentType ? ` (${item.contentType})` : ''}</span>
          <button class="media-close" title="Close">✕</button>
        </div>
        <div class="media-body"></div>
      </div>`;
    const body = modal.querySelector('.media-body') as HTMLElement;
    let mediaEl: HTMLMediaElement | null = null;
    if (isMovie) {
      mediaEl = document.createElement('video');
    } else {
      mediaEl = document.createElement('audio');
    }
    mediaEl.controls = true;
    mediaEl.src = url;
    mediaEl.style.maxWidth = '100%';
    mediaEl.style.maxHeight = '70vh';
    body.appendChild(mediaEl);
    document.body.appendChild(modal);

    const close = (): void => {
      modal.remove();
      URL.revokeObjectURL(url);
      mediaEl?.pause();
    };
    modal.querySelector('.media-close')?.addEventListener('click', close);
    modal.querySelector('.media-backdrop')?.addEventListener('click', close);

    mediaEl.play().catch(async () => {
      // Browser couldn't decode (e.g. raw PCM for legacy Sound annots).
      // Try WebAudio path.
      if (!isSound || !item.bytes) return;
      try {
        const ctx = new AudioContext();
        const decoded = await ctx.decodeAudioData(item.bytes.slice().buffer as ArrayBuffer).catch(() => null);
        if (decoded) {
          mediaEl?.remove();
          const playBtn = document.createElement('button');
          playBtn.className = 'attachment-extract-btn';
          playBtn.textContent = `▶ Play (${decoded.duration.toFixed(1)}s, raw PCM)`;
          playBtn.addEventListener('click', () => {
            const src = ctx.createBufferSource();
            src.buffer = decoded;
            src.connect(ctx.destination);
            src.start();
            this.statusBar.setStatus(`Playing sound (${decoded.duration.toFixed(1)}s)…`);
          });
          body.appendChild(playBtn);
          return;
        }
        const note = document.createElement('p');
        note.className = 'media-note';
        note.textContent = `Browser cannot decode this ${item.kind.toLowerCase()} (codec: ${item.contentType ?? 'unknown'}). The bytes are extractable via the Attachments / 3D panel for use in a native player.`;
        body.appendChild(note);
      } catch {}
    });
    this.statusBar.setStatus(`Playing ${item.kind.toLowerCase()}…`);
  }

  private async extractAttachment(file: EmbeddedFile): Promise<void> {
    const dest = await window.electronAPI.saveFileDialog(file.fileName);
    if (!dest) return;
    await window.electronAPI.saveFile(dest, file.bytes);
    this.statusBar.setStatus(`Saved attachment: ${file.fileName}`);
  }

  private async openAttachment(file: EmbeddedFile): Promise<void> {
    const result = await window.electronAPI.openAttachment(file.fileName, file.bytes);
    if (result?.ok) {
      this.statusBar.setStatus(`Opened attachment: ${file.fileName}`);
    } else {
      this.statusBar.setStatus(`Open failed: ${result?.error ?? 'unknown error'}`);
    }
  }

  /**
   * AcroForm widget click action. Resolves /S subtype to a real
   * behaviour:
   *   - ResetForm: clears values on the included/excluded set
   *   - SubmitForm: routes through the same Send Email flow when the
   *     /F target is mailto:; otherwise reports as unsupported
   *   - URI: opens the URL externally
   *   - Named: dispatches a small subset (NextPage, PrevPage, FirstPage,
   *     LastPage, Print)
   *   - JavaScript: best-effort — if the script's a recognisable
   *     pattern (e.g. Reset/Submit) we map it; arbitrary code is
   *     surfaced via the status bar but not executed.
   */
  private async handleFormAction(fieldName: string, action: import('@anyeditor/core').FormFieldAction): Promise<void> {
    if (!this.formManager) return;
    switch (action.type) {
      case 'ResetForm': {
        const all = this.formManager.getFields();
        // /Flags bit 1 (Include/Exclude): set => Fields list is the
        // EXCLUDE list (reset everything else); clear => Fields is
        // the INCLUDE list (only reset those).
        const set = new Set(action.fields);
        const targets = action.fields.length === 0
          ? all // empty list with either flag = reset all
          : action.exclude
            ? all.filter((f) => !set.has(f.name))
            : all.filter((f) => set.has(f.name));
        let resetCount = 0;
        for (const f of targets) {
          if (f.type === 'button' || f.type === 'signature') continue;
          try {
            // Per ISO 32000-2 §12.7.5.3, ResetForm restores each
            // field's value to /DV (default value); when /DV is absent
            // the field reverts to its blank/unset state.
            const fallback: string | boolean | string[] =
              f.type === 'checkbox' ? false
                : f.type === 'listbox' ? []
                  : f.type === 'radio' ? ''
                    : '';
            const target: string | boolean | string[] = f.defaultValue !== undefined
              ? f.defaultValue
              : fallback;
            this.formManager.setFieldValue(f.name, target);
            resetCount++;
          } catch (e) {
            console.warn(`Reset failed for ${f.name}:`, e);
          }
        }
        this.refreshFormOverlay();
        this.statusBar.setStatus(`Reset ${resetCount} field${resetCount === 1 ? '' : 's'}`);
        return;
      }
      case 'SubmitForm': {
        if (!this.validateRequiredFields()) {
          this.statusBar.setStatus('Submit blocked — fill the required fields highlighted above');
          return;
        }
        if (action.url.toLowerCase().startsWith('mailto:')) {
          this.handleXfaSubmit(action.url, 'pdf');
        } else {
          // Web submit — open the URL externally so the user at
          // least sees the destination. A real HTTP POST with FDF
          // body would need URL-content allowance + CORS handling
          // and is out of scope for this iteration.
          await window.electronAPI.openExternal(action.url);
          this.statusBar.setStatus(`Opened submit URL ${action.url}`);
        }
        return;
      }
      case 'URI': {
        await window.electronAPI.openExternal(action.uri);
        this.statusBar.setStatus(`Opened ${action.uri}`);
        return;
      }
      case 'Named': {
        switch (action.name) {
          case 'NextPage': this.nextPage(); break;
          case 'PrevPage': this.prevPage(); break;
          case 'FirstPage': this.goToPage(0); break;
          case 'LastPage': this.goToPage(this.pageCount - 1); break;
          case 'Print': this.print(); break;
          default: this.statusBar.setStatus(`Named action ${action.name} not supported`);
        }
        return;
      }
      case 'JavaScript': {
        // Try to recognise common Acrobat patterns. We don't run
        // arbitrary JS — that's a security minefield — but several
        // canonical scripts have well-known shapes.
        if (/this\.resetForm/.test(action.code)) {
          await this.handleFormAction(fieldName, { type: 'ResetForm', fields: [], exclude: false });
        } else if (/this\.submitForm/.test(action.code)) {
          this.statusBar.setStatus('JavaScript submit not supported');
        } else {
          this.statusBar.setStatus(`Button JS not run (${action.code.length} chars) — limited support`);
        }
        return;
      }
      case 'GoTo': {
        if (action.pageIndex !== undefined) {
          this.goToPage(action.pageIndex);
        } else {
          this.statusBar.setStatus('GoTo destination unresolved');
        }
        return;
      }
      case 'Hide': {
        for (const t of action.targets) {
          this.formFieldVisibilityOverrides.set(t, action.hide);
        }
        const fields = this.viewer.formFields ?? [];
        let count = 0;
        const targetSet = new Set(action.targets);
        const updated = fields.map((f) => {
          if (targetSet.has(f.name)) {
            count++;
            return { ...f, hidden: action.hide };
          }
          return f;
        });
        this.viewer.setFormFields(updated);
        this.statusBar.setStatus(`${action.hide ? 'Hid' : 'Showed'} ${count} field${count === 1 ? '' : 's'}`);
        return;
      }
      default:
        this.statusBar.setStatus(`Action ${action.type} not supported`);
    }
  }

  /**
   * Run the field's Validate script against the new value. We don't
   * sandbox Acrobat JS; instead we extract the regex literal(s) from
   * the script and reproduce the standard "alert + restore" behaviour.
   * Returns false when validation fails.
   */
  private async handleFormValidate(
    fieldName: string,
    value: string,
    action: import('@anyeditor/core').FormFieldAction,
  ): Promise<{ ok: boolean; message?: string }> {
    if (action.type !== 'JavaScript') return { ok: true };
    if (!value) return { ok: true }; // empty is always allowed pre-submit
    const reMatch = action.code.match(/\/((?:\\.|[^/\\])+)\/([gimsuy]*)/);
    const re = reMatch ? new RegExp(reMatch[1], reMatch[2]) : null;
    if (!re) return { ok: true };
    if (re.test(value)) return { ok: true };
    const message = this.extractAlertMessage(action.code, value)
      ?? `"${value}" failed the field's validation.`;
    return { ok: false, message };
  }

  /**
   * Validate that every required field has a non-empty value before
   * we let SubmitForm fire. Empty required fields get an inline red
   * error pinned beneath them. Returns false if any field fails.
   */
  private validateRequiredFields(): boolean {
    const fields = this.viewer.formFields ?? [];
    let allOk = true;
    for (const f of fields) {
      if (!f.required || f.readOnly || f.hidden) continue;
      if (f.type === 'button' || f.type === 'signature') continue;
      const isEmpty = f.value === '' || f.value === undefined || f.value === null
        || (Array.isArray(f.value) && f.value.length === 0)
        || (f.type === 'checkbox' && f.value === false);
      if (!isEmpty) continue;
      allOk = false;
      // Find the on-screen wrap for this field and pin the error.
      const wrap = Array.from(document.querySelectorAll('.form-field'))
        .find((el) => (el as HTMLElement).dataset.fieldName === f.name) as HTMLDivElement | undefined;
      if (wrap) this.flagFieldRequired(wrap);
    }
    return allOk;
  }

  /** Highlight a field as required-but-empty. Mirrors what the
   *  validate path does so users see the same error UI. */
  private flagFieldRequired(wrap: HTMLDivElement): void {
    wrap.querySelectorAll('.form-field-error').forEach((n) => n.remove());
    const err = document.createElement('div');
    err.className = 'form-field-error';
    err.textContent = 'This field is required';
    err.style.position = 'absolute';
    err.style.left = '0';
    err.style.top = '100%';
    err.style.marginTop = '2px';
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
    wrap.appendChild(err);
    const inp = wrap.querySelector('input,textarea,select') as HTMLElement | null;
    if (inp) {
      (inp as any).style.background = '#ffe5e5';
      (inp as any).style.outline = '1px solid #c0392b';
    }
  }

  /** Run a field's /AA /F format script over the supplied value.
   *  Recognises AFNumber_Format; otherwise returns the value as-is. */
  private handleFormFormat(_fieldName: string, value: string, action: import('@anyeditor/core').FormFieldAction): string {
    if (action.type !== 'JavaScript') return value;
    if (!value.trim()) return value;
    const m = /AFNumber_Format\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*"([^"]*)"\s*,\s*(true|false)\s*\)/.exec(action.code);
    if (!m) return value;
    const num = parseFloat(value.replace(/[$,\s]/g, ''));
    if (!Number.isFinite(num)) return value;
    return this.applyAFNumberFormat(
      num,
      parseInt(m[1], 10),
      parseInt(m[2], 10),
      parseInt(m[3], 10),
      m[5],
      m[6] === 'true',
    );
  }

  /** Pull the message string out of an Acrobat `app.alert(...)` call.
   *  Handles concatenated string literals and `event.value` refs. */
  private extractAlertMessage(code: string, eventValue: string): string | null {
    const start = code.search(/app\.alert\s*\(/);
    if (start < 0) return null;
    let i = code.indexOf('(', start) + 1;
    let depth = 1;
    let buf = '';
    while (i < code.length && depth > 0) {
      const c = code[i];
      if (c === '"' || c === "'") {
        // Read string literal
        const quote = c;
        i++;
        let s = '';
        while (i < code.length && code[i] !== quote) {
          if (code[i] === '\\' && i + 1 < code.length) {
            const nxt = code[i + 1];
            s += nxt === 'n' ? '\n' : nxt === 't' ? '\t' : nxt;
            i += 2;
          } else {
            s += code[i];
            i++;
          }
        }
        i++; // closing quote
        buf += s;
      } else if (c === '(') { depth++; i++; }
      else if (c === ')') { depth--; i++; }
      else if (c === ',' && depth === 1) {
        // Acrobat alert allows additional args (icon/title) — stop at
        // the first top-level comma to keep just the message.
        break;
      } else if (code.startsWith('event.value', i)) {
        buf += eventValue;
        i += 'event.value'.length;
      } else {
        i++;
      }
    }
    return buf.trim() ? buf : null;
  }

  /**
   * Handle an XFA <submit> button click. For mailto: targets, show a
   * "Send Email" chooser like Acrobat's, then open the OS email
   * application (or webmail) with the PDF attached and pre-filled
   * recipient/subject.
   */
  private handleXfaSubmit(target: string, format: string): void {
    if (!target.startsWith('mailto:')) {
      this.statusBar.setStatus(`Submit target not supported: ${target}`);
      return;
    }
    // Parse mailto: URL — recipient before "?" then key=value parameters.
    const url = new URL(target);
    const recipient = decodeURIComponent(url.pathname);
    const subject = url.searchParams.get('subject') ?? '';
    const body = url.searchParams.get('body') ?? 'The attached file is the filled-out form. Please open it to review the data.';
    this.showSendEmailDialog(recipient, subject, body, format);
  }

  /**
   * Acrobat-style "Send Email" chooser: Default email app vs Webmail.
   * On Continue, save the current PDF to a temp file and ask the OS
   * to open the email app with the PDF attached.
   */
  private showSendEmailDialog(to: string, subject: string, body: string, format: string): void {
    const modal = document.createElement('div');
    modal.className = 'editor-modal';
    modal.innerHTML = `
      <div class="modal-backdrop"></div>
      <div class="modal-frame">
        <div class="modal-header">
          <span class="modal-title">Send Email</span>
          <button class="modal-close" title="Close">✕</button>
        </div>
        <div class="modal-body">
          <p style="margin:0 0 8px 0; font-size:13px;">Send Using</p>
          <label style="display:block; padding:6px 4px; cursor:pointer;">
            <input type="radio" name="email-send" value="default" checked style="margin-right:6px;"/>
            Default email application (Mail)
          </label>
          <label style="display:block; padding:6px 4px; cursor:pointer; opacity:0.5;">
            <input type="radio" name="email-send" value="webmail" disabled style="margin-right:6px;"/>
            Use Webmail (not configured)
          </label>
          <div style="margin-top:14px; font-size:12px; opacity:0.8;">
            <div><strong>To:</strong> ${this.escapeHtml(to)}</div>
            <div><strong>Subject:</strong> ${this.escapeHtml(subject)}</div>
          </div>
          <div class="modal-error" style="display:none; color:#c0392b; margin-top:10px; font-size:12px;"></div>
        </div>
        <div class="modal-footer">
          <button class="modal-btn modal-cancel">Cancel</button>
          <button class="modal-btn modal-primary modal-email-continue">Continue</button>
        </div>
      </div>`;
    document.body.appendChild(modal);
    const close = (): void => modal.remove();
    modal.querySelector('.modal-close')?.addEventListener('click', close);
    modal.querySelector('.modal-cancel')?.addEventListener('click', close);
    modal.querySelector('.modal-backdrop')?.addEventListener('click', close);
    const continueBtn = modal.querySelector('.modal-email-continue') as HTMLButtonElement;
    const errorDiv = modal.querySelector('.modal-error') as HTMLDivElement;
    continueBtn.addEventListener('click', async () => {
      if (!this.currentPdfBytes) {
        errorDiv.textContent = 'No document loaded.';
        errorDiv.style.display = 'block';
        return;
      }
      continueBtn.disabled = true;
      continueBtn.textContent = 'Opening…';
      try {
        // Flatten the rendered view to a static PDF so the recipient
        // sees the form data — the original PDF holds only the
        // "Please open in Acrobat" stub for dynamic XFA forms.
        const flat = await window.electronAPI.flattenViewToPdf();
        let attachmentBytes = flat.ok && flat.pdfBytes ? flat.pdfBytes : this.currentPdfBytes;
        // Make the rendered paperclips clickable in the recipient's
        // viewer by embedding the original row attachments into the
        // flat PDF as /FileAttachment annotations at the icon rects.
        if (flat.ok && flat.pdfBytes) {
          const embedded = await this.embedRowAttachmentsInFlatPdf(flat.pdfBytes);
          if (embedded) attachmentBytes = embedded;
        }
        const baseName = this.currentFilePath
          ? this.currentFilePath.split('/').pop() ?? 'document.pdf'
          : 'document.pdf';
        const result = await window.electronAPI.sendMailWithAttachment({
          to,
          subject,
          body,
          attachmentBytes,
          attachmentFileName: baseName,
        });
        if (!result.ok) {
          errorDiv.textContent = result.error ?? 'Failed to open email composer.';
          errorDiv.style.display = 'block';
          continueBtn.disabled = false;
          continueBtn.textContent = 'Continue';
          return;
        }
        this.statusBar.setStatus(`Opened email to ${to}`);
        close();
      } catch (e: any) {
        errorDiv.textContent = e?.message ?? String(e);
        errorDiv.style.display = 'block';
        continueBtn.disabled = false;
        continueBtn.textContent = 'Continue';
      }
    });
  }

  /**
   * Open an XFA row-attachment (the paperclip icon in the Related
   * Documents table). The XFA dataset stores a Filename per row; the
   * PDF's embedded-files name tree provides the bytes. Match by name
   * prefix because some forms append timestamps to the stored name
   * (e.g. "3DData.pdf__20120217"). Shows a save dialog so the user
   * picks where to download the attachment.
   */
  private async openXfaRowAttachment(filename: string): Promise<void> {
    if (!this.attachmentManager) return;
    const all = this.attachmentManager.list();
    const target = filename.toLowerCase();
    const file =
      all.find((f) => f.fileName.toLowerCase() === target) ??
      all.find((f) => f.fileName.toLowerCase().startsWith(target)) ??
      all.find((f) => target.startsWith(f.fileName.toLowerCase()));
    if (!file) {
      this.statusBar.setStatus(`Attachment not found: ${filename}`);
      return;
    }
    await this.extractAttachment(file);
  }

  /**
   * Open the file embedded in a FileAttachment annotation, given the
   * annotation id. Triggered by double-click on the on-page icon.
   */
  private async openFileAttachmentByAnnotationId(id: string): Promise<void> {
    if (!this.annotationManager || !this.attachmentManager) return;
    const ann = this.annotationManager.getAnnotation(id);
    if (!ann || ann.type !== 'fileattachment') {
      this.statusBar.setStatus('Attachment unavailable');
      return;
    }
    // Prefer resolving via the stored FileSpec ref when we have it. For
    // imported-from-pdfjs annotations we only get a parsed filename
    // back, so fall back to looking up the AttachmentManager's list by
    // name.
    let file = ann.fileSpec ? this.attachmentManager.resolveFileSpec(ann.fileSpec) : null;
    if (!file && ann.attachmentFileName) {
      const target = ann.attachmentFileName.toLowerCase();
      const all = this.attachmentManager.list();
      file = all.find((a) => a.fileName.toLowerCase() === target)
        ?? all.find((a) => a.fileName.toLowerCase().startsWith(target))
        ?? all.find((a) => target.startsWith(a.fileName.toLowerCase()))
        ?? null;
    }
    if (!file) {
      this.statusBar.setStatus('Attachment file not found');
      return;
    }
    // Send back goes through extractAttachment so the user gets a save
    // dialog (mirroring the XFA paperclip behaviour); generic file-
    // attachment annotations also get the save dialog so the flow is
    // consistent.
    await this.extractAttachment(file);
  }

  refreshFormOverlay(): void {
    if (!this.formManager) {
      this.viewer.setFormFields([]);
      return;
    }
    const fields = this.formManager.getFields();
    // For XFA-bound PDFs, pdfjs already renders the form visually as part
    // of the page content (text labels, button captions, table outlines).
    // Overlaying our HTML widgets on top duplicates and obscures that
    // rendering, since the XFA fields have machine-readable names like
    // "data[0].Page1[0].A3DR_3DFrame[0]" and empty values we can't read.
    // Detect via either the explicit XFA flag OR field-name heuristic:
    // when most field names look like XFA paths (contain bracket-indexed
    // segments), the AcroForm side is just a binding shadow of XFA.
    let suppressOverlay = false;
    let xfaKind: 'dynamic' | 'hybrid' | 'static-only' = 'static-only';
    try {
      const xfa = this.formManager.getXfaInfo();
      xfaKind = xfa.kind;
      if (xfa.kind === 'hybrid') suppressOverlay = true;
    } catch {}
    if (!suppressOverlay && fields.length > 0) {
      const xfaPathPattern = /\bdata\[\d+\]\.|\.[A-Za-z_][A-Za-z0-9_]*\[\d+\]/;
      const xfaCount = fields.filter((f) => xfaPathPattern.test(f.name)).length;
      if (xfaCount / fields.length > 0.5) suppressOverlay = true;
    }
    // Hybrid XFA: the AcroForm side carries the authoritative widget
    // positions + the page-2 checkboxes/radios that the XFA template
    // alone doesn't expose. Strip the XFA path prefix from each field
    // name (e.g. "form1[0].Page1[0].Subform1[0].Identification[0].Last_name[0]"
    // → "Last_name") so the overlay's data attributes stay usable and
    // the user-visible labels match Acrobat. Augment with XFA-derived
    // comb metadata + the transparent-bg flag so the page artwork
    // (cell labels + divider lines) stays visible behind the input.
    let originalXfaKind = xfaKind;
    if (xfaKind === 'hybrid') {
      const xfaTmpl = this.xfaManager?.templateDom;
      const ni = xfaTmpl?.nameIndex;
      const findSiblingLines = (shortName: string): number => {
        if (!ni) return 0;
        const arr = ni.get(shortName);
        const node = Array.isArray(arr) ? arr[0] : arr;
        const parent = (node as any)?.parent;
        if (!parent) return 0;
        return (parent.children ?? []).filter((c: any) =>
          c.tagName === 'draw' && /_Line\d+$/i.test(c.attributes?.name ?? '')
        ).length;
      };
      for (const f of fields) {
        // "form1[0].Page1[0]...Last_name[0]" → "Last_name"
        const m = /([A-Za-z_][A-Za-z0-9_]*)\[\d+\]$/.exec(f.name);
        if (m) f.name = m[1];
        f.transparentBg = true;
        f.caption = undefined;
        f.captionReserve = undefined;
        if (f.type === 'text' && !f.maxLength) {
          const lines = findSiblingLines(f.name);
          if (lines > 0) {
            f.maxLength = lines + 1;
            f.comb = true;
          }
        }
      }
      suppressOverlay = false;
    } else if (suppressOverlay) {
      this.viewer.setFormFields([]);
      return;
    }
    // Re-apply any user-runtime visibility overrides (from /Hide
    // click actions) so re-fetching the field list doesn't flip
    // hidden fields back on.
    if (this.formFieldVisibilityOverrides.size > 0) {
      for (const f of fields) {
        const override = this.formFieldVisibilityOverrides.get(f.name);
        if (override !== undefined) f.hidden = override;
      }
    }
    // Dynamic XFA: no AcroForm fields exist (just the "Please wait..." stub).
    // Build positioned fields from the XFA template + datasets so the user
    // sees the actual form contents instead of the stub message.
    if (xfaKind === 'dynamic' && this.xfaManager) {
      try {
        let xfaWidgets = this.buildXfaPositionedFields();
        if (xfaWidgets.length > 0) {
          // Hybrid XFA: pdfjs already painted the labels, table borders
          // and section headings (it's a real AcroForm-shaped page). Our
          // staticText / image / __draw__ entries from the XFA template
          // would draw the same content on top — and our flow layout
          // doesn't reproduce the authored multi-column table positions
          // exactly, so the duplicates appear jumbled. Keep only the
          // editable widgets in this case.
          if (originalXfaKind === 'hybrid') {
            xfaWidgets = xfaWidgets
              .filter((f) =>
                f.type !== 'staticText' && f.type !== 'image' && f.type !== 'rect'
                && f.type !== 'sectionBox')
              .map((f) => {
                // Buttons display their caption AS the button label —
                // dropping it would leave the user with a raw field
                // name like "ClearData_EN". Only strip the caption for
                // input-type fields where the page content stream
                // already prints the same label next to the widget.
                if (f.type === 'button') return f;
                return {
                  ...f,
                  caption: undefined,
                  captionReserve: undefined,
                  // The pdfjs-drawn page artwork places the cell label
                  // INSIDE our overlay's bounds. Keep the input
                  // background transparent so the label stays visible.
                  transparentBg: true,
                };
              });
          }
          // Read XFA <medium> page size and apply it as the page-size
          // override only for true dynamic XFA (where the embedded
          // MediaBox points at a "Please open in Acrobat" stub at a
          // different size). Hybrid forms have a valid MediaBox + page
          // content — overriding the size would skip pdfjs's page
          // render and leave the canvas blank under our overlay.
          const mediumPt = originalXfaKind === 'hybrid'
            ? null
            : this.readXfaMediumPagePt();
          this.viewer.setFormFields(xfaWidgets, {
            coverPageBackground: originalXfaKind !== 'hybrid',
            xfaPageSizePt: mediumPt ?? undefined,
          });
          // pdfjs-rendered thumbnails for *true* dynamic XFA show the
          // "Please open in Acrobat" stub, not the form. Capture the
          // rendered viewer in that case. Hybrid forms have valid
          // page artwork — pdfjs's standard thumbnail is correct;
          // capturing our viewer at scale=1 would produce a blank or
          // stale frame because the form overlay hasn't laid out yet.
          if (originalXfaKind !== 'hybrid') this.refreshXfaThumbnail(0);
          return;
        }
      } catch (e) {
        console.warn('XFA dynamic-form rendering failed:', e);
      }
    }
    this.viewer.setFormFields(fields);
  }

  /**
   * Build a FormField[] for dynamic XFA forms by walking the XFA template's
   * subform/field tree (flow layout: tb / lr-tb) to compute positions, then
   * looking up values from the XFA datasets via XfaManager.getFields(). The
   * result is a positioned field list that FormLayer can render exactly the
   * same way it renders AcroForm widgets.
   */
  /**
   * Parse the XFA template's <medium short=".." long=".." stock=".."> to
   * derive the dynamic-XFA page size in PDF points. Returns null if
   * unavailable (caller falls back to PDF MediaBox).
   */
  private readXfaMediumPagePt(): { width: number; height: number } | null {
    if (!this.xfaManager) return null;
    const tpl = this.xfaManager.readPackets().find((p) => p.name === 'template');
    if (!tpl) return null;
    const m = /<medium\b([^>]*?)\/?>/.exec(tpl.xml);
    if (!m) return null;
    const tag = m[0];
    const short = /\bshort="([^"]+)"/.exec(tag)?.[1];
    const long = /\blong="([^"]+)"/.exec(tag)?.[1];
    const orient = /\borientation="([^"]+)"/.exec(tag)?.[1] ?? 'portrait';
    if (!short || !long) return null;
    const toPt = (s: string) => {
      const num = parseFloat(s);
      if (isNaN(num)) return 0;
      if (s.endsWith('mm')) return num * 2.83465;
      if (s.endsWith('in')) return num * 72;
      if (s.endsWith('pt')) return num;
      return num;
    };
    const shortPt = toPt(short);
    const longPt = toPt(long);
    if (shortPt <= 0 || longPt <= 0) return null;
    if (orient === 'landscape') return { width: longPt, height: shortPt };
    return { width: shortPt, height: longPt };
  }

  private buildXfaPositionedFields(): FormField[] {
    if (!this.xfaManager || !this.documentModel.isLoaded()) return [];
    const packets = this.xfaManager.readPackets();
    const tpl = packets.find((p) => p.name === 'template');
    if (!tpl) return [];
    // Parse the XFA <contentArea x y w h> — defines the inset on the
    // medium where the form's flow content lives. We need the x/y to
    // give the form a left/top page margin; without them the form runs
    // flush against the canvas edge.
    const caMatch = /<contentArea\b([^>]*?)\/?>/.exec(tpl.xml);
    const caAttr = caMatch ? caMatch[1] : '';
    const parseMm = (s: string | undefined, fallback: number) => {
      if (!s) return fallback;
      const num = parseFloat(s);
      if (isNaN(num)) return fallback;
      if (s.endsWith('mm')) return num * 2.83465;
      if (s.endsWith('in')) return num * 72;
      if (s.endsWith('pt')) return num;
      return num;
    };
    const xPt = parseMm(/\bx="([^"]+)"/.exec(caAttr)?.[1], 7 * 2.83465);
    const yPt = parseMm(/\by="([^"]+)"/.exec(caAttr)?.[1], 30 * 2.83465);
    const widthPt = parseMm(/\bw="([^"]+)"/.exec(caAttr)?.[1], 196 * 2.83465);
    const heightPt = parseMm(/\bh="([^"]+)"/.exec(caAttr)?.[1], 255 * 2.83465);

    let positioned = flowLayoutTemplate(tpl.xml, widthPt, heightPt, xPt, yPt);
    // Expand table rows: find subforms whose binding path contains "/Row*"
    // and replicate them once per matching data instance. The XFA template
    // declares the row layout once with <occur max="-1">; the data binding
    // produces N row instances to match N records.
    positioned = this.expandXfaRows(positioned);
    // Build a map of template field name → ordered value list. Multi-
    // instance fields (txtName / txCompany appear once per subform
    // occurrence) are matched to positioned fields by occurrence index.
    const xfaFields = this.xfaManager.getFields();
    const valueListByName = new Map<string, Array<{ value: unknown; options?: string[] }>>();
    for (const xf of xfaFields) {
      const v = (xf as any).displayValue ?? xf.value ?? '';
      const arr = valueListByName.get(xf.name) ?? [];
      arr.push({ value: v, options: xf.options });
      valueListByName.set(xf.name, arr);
    }
    // Per-name occurrence counter: each call to xfaToFormFields wraps a
    // single-occurrence Map<name, value>, so we resolve indices here.
    const indexCounter = new Map<string, number>();
    const valueMap = new Map<string, { value: unknown; options?: string[] }>();
    // We need a per-positioned-field lookup, so do it inline rather than
    // pre-fill the map. Build a NAME→[ordered values] then xfaToFormFields
    // looks up by name + occurrence.
    const occMap = new Map<string, { value: unknown; options?: string[] }>();
    // Use a small wrapper Map that supports per-call occurrence lookup.
    const wrappedLookup: Map<string, { value: unknown; options?: string[] }> = {
      get: (key: string) => {
        const list = valueListByName.get(key);
        if (!list) return undefined;
        const idx = indexCounter.get(key) ?? 0;
        indexCounter.set(key, idx + 1);
        return list[Math.min(idx, list.length - 1)];
      },
    } as any;

    // Use the XFA medium height for the y-axis flip when available; the
    // PDF MediaBox usually points at a "Please open in Acrobat" stub at
    // a smaller size, which would push absolute-positioned footer/header
    // elements outside the visible page area.
    const mediumPt = this.readXfaMediumPagePt();
    const pdfPageH = mediumPt?.height ?? this.viewer.pageDimensions?.[0]?.height ?? heightPt;
    const fields = xfaToFormFields(positioned, wrappedLookup, pdfPageH);
    // Detect comb-style fields: when the XFA author drew the cell
    // dividers as sibling <draw> elements (e.g. SIN_Line1..8 next to
    // SIN_Comb), the field is a single text input rendered over a row
    // of N cells where N = lineCount + 1. Apply maxLength + comb so
    // the renderer caps typed characters and keeps the bg transparent.
    const tmplIdx = this.xfaManager?.templateDom?.nameIndex;
    if (tmplIdx) {
      for (const f of fields) {
        if (f.type !== 'text' || f.maxLength) continue;
        const arr = tmplIdx.get(f.name);
        const node = Array.isArray(arr) ? arr[0] : arr;
        const parent = (node as any)?.parent;
        if (!parent) continue;
        // Any sibling <draw name="*_Line1..N"> in the same area counts
        // as a divider — don't require the prefix to match the field
        // name exactly (e.g. SIN_Comb's siblings are SIN_Line1..8, not
        // SIN_Comb_Line*).
        const lineCount = (parent.children ?? []).filter((c: any) =>
          c.tagName === 'draw'
          && typeof c.attributes?.name === 'string'
          && /_Line\d+$/i.test(c.attributes.name)
        ).length;
        if (lineCount > 0) {
          f.maxLength = lineCount + 1;
          f.comb = true;
        }
      }
    }
    // Bind row-attachment buttons (XFA btOpenRowAttachment) to their
    // bound row's Filename from the dataset, so a click can open the
    // matching embedded file. The original XFA wiring is a JS event
    // that reads `this.parent.parent.dataNode.Filename` and looks it up
    // in `pdfDoc.dataObjects` — we approximate it statically.
    const rowFilenames = this.collectAffObjectFilenames();
    let attachIdx = 0;
    for (const f of fields) {
      if (f.name === 'btOpenRowAttachment' && attachIdx < rowFilenames.length) {
        f.attachmentFilename = rowFilenames[attachIdx++];
      }
    }
    // If the document has any document-content signatures, mark the
    // first signature widget as signed so it renders the signer name
    // and timestamp instead of the empty "Click to sign" placeholder.
    // Our PAdES signing path adds a *new* AcroForm Sig field rather
    // than filling in the XFA-declared SignatureField, so we project
    // its info onto the visible XFA signature widget.
    try {
      const allSigs = new SignatureManager(this.documentModel).list();
      const sigs = allSigs.filter((s) => !s.isDocumentTimestamp);
      if (sigs.length > 0) {
        const sig = sigs[sigs.length - 1];
        // pdf-lib's parser can't handle the 8KB+ hex /Contents in a
        // signature dict and returns PDFInvalidObject — so name/date
        // come back null even though the dict is well-formed. Fall
        // back to a raw-byte scan of the most recent /Type /Sig dict
        // for /Name and /M when SignatureManager couldn't extract them.
        let signerName = sig.name ?? null;
        let signerDate = sig.date ?? null;
        let signerReason = sig.reason ?? null;
        if (!signerName || !signerDate) {
          const fallback = this.scanLastSignatureFromRawBytes();
          signerName ??= fallback.name;
          signerDate ??= fallback.date;
          signerReason ??= fallback.reason;
        }
        const sigField = fields.find((f) => f.type === 'signature');
        if (sigField) {
          sigField.signedBy = {
            name: signerName ?? sig.fieldName ?? 'Signed',
            date: signerDate ?? undefined,
            reason: signerReason ?? undefined,
          };
        }
      }
    } catch (e) {
      console.warn('Failed to read signature info for form rendering:', e);
    }
    return fields;
  }

  /**
   * Walk the current FormField list, find row-attachment paperclips
   * (set by buildXfaPositionedFields), and produce a list of
   * { filename, bytes, rect } records suitable for the
   * embedAttachmentsInPdf IPC. The rect uses PDF user-space (origin
   * bottom-left) — the FormField's rect.y is already y-flipped.
   */
  private async embedRowAttachmentsInFlatPdf(flatPdfBytes: Uint8Array): Promise<Uint8Array | null> {
    if (!this.attachmentManager) return null;
    const fields = this.viewer.formFields ?? [];
    const all = this.attachmentManager.list();
    const items: Array<{
      filename: string;
      bytes: Uint8Array;
      rect: { x: number; y: number; width: number; height: number };
    }> = [];
    for (const f of fields) {
      if (!f.attachmentFilename) continue;
      const fn = f.attachmentFilename.toLowerCase();
      const file = all.find((a) => a.fileName.toLowerCase() === fn)
        ?? all.find((a) => a.fileName.toLowerCase().startsWith(fn))
        ?? all.find((a) => fn.startsWith(a.fileName.toLowerCase()));
      if (!file) continue;
      items.push({
        filename: file.fileName,
        bytes: file.bytes,
        rect: { x: f.rect.x, y: f.rect.y, width: f.rect.width, height: f.rect.height },
      });
    }
    if (items.length === 0) return null;
    const result = await window.electronAPI.embedAttachmentsInPdf(flatPdfBytes, items);
    return result.ok && result.pdfBytes ? result.pdfBytes : null;
  }

  /**
   * Capture the rendered XFA page from the viewer and use it as the
   * sidebar thumbnail. Temporarily resets the viewer to 100% scale so
   * the captured PDF page fits A4 without overflowing the right edge.
   */
  private refreshXfaThumbnail(pageIndex: number): void {
    requestAnimationFrame(() => requestAnimationFrame(async () => {
      const wrapper = this.viewer.element.querySelector(
        `.page-wrapper[data-page-index="${pageIndex}"]`,
      ) as HTMLElement | null;
      if (!wrapper) return;
      const prevScale = this.scale;
      const prevScrollTop = this.viewer.element.querySelector('.viewer-scroll')?.scrollTop ?? 0;
      try {
        // Reset to 100% before the capture so the page-wrapper is
        // exactly A4 (595×842 px at 1pt:1px) and printToPDF doesn't
        // need to scale or crop. Restore the user's zoom + scroll
        // afterwards.
        if (Math.abs(prevScale - 1.0) > 0.01) {
          await this.viewer.setScale(1.0);
          this.scale = 1.0;
        }
        // Wait for layout to settle: setScale re-renders pdfjs canvases
        // asynchronously plus form-overlay positions need a couple of
        // animation frames to apply. 600 ms is empirically enough on
        // a fast machine — fewer frames produce captures with stale
        // (still-zoomed) field rects that spill past the right edge.
        await new Promise((r) => setTimeout(r, 600));
        await this.sidebar.refreshThumbnailFromCapture(pageIndex, wrapper);
      } catch (e) {
        console.warn('Failed to refresh XFA thumbnail:', e);
      } finally {
        if (Math.abs(prevScale - 1.0) > 0.01) {
          await this.viewer.setScale(prevScale);
          this.scale = prevScale;
        }
        const scroll = this.viewer.element.querySelector('.viewer-scroll') as HTMLElement | null;
        if (scroll) scroll.scrollTop = prevScrollTop;
      }
    }));
  }

  /**
   * Pull the most-recently-written /Type /Sig dict's /Name, /M, and
   * /Reason out of the raw PDF bytes. We need this because pdf-lib
   * fails to parse signature dicts (their 8KB+ hex /Contents value
   * trips its lexer), so SignatureManager can't extract the signer
   * info even when the dict is well-formed.
   */
  private scanLastSignatureFromRawBytes(): { name: string | null; date: string | null; reason: string | null } {
    const bytes = this.currentPdfBytes;
    if (!bytes) return { name: null, date: null, reason: null };
    // Decode as latin1 — PDF strings are byte-safe in this encoding.
    const text = new TextDecoder('latin1').decode(bytes);
    // Find every "/Type /Sig" position and pick the LAST one (most
    // recent incremental update wins).
    const sigRe = /\/Type\s*\/Sig\b/g;
    let lastIdx = -1;
    let m;
    while ((m = sigRe.exec(text)) !== null) lastIdx = m.index;
    if (lastIdx < 0) return { name: null, date: null, reason: null };
    // The dict ends at the next ">>" that isn't inside a hex string.
    // Approximation: search forward up to 80KB which covers a 64KB
    // signature placeholder + ~16KB of metadata.
    const tail = text.slice(lastIdx, lastIdx + 80_000);
    const parens = (key: string): string | null => {
      // Handles `/Key (value)` with simple escape support.
      const re = new RegExp(`\\/${key}\\s*\\(((?:\\\\\\)|\\\\\\(|[^)])*)\\)`);
      const r = re.exec(tail);
      return r ? r[1].replace(/\\([()\\])/g, '$1') : null;
    };
    return {
      name: parens('Name'),
      date: parens('M'),
      reason: parens('Reason'),
    };
  }

  /** Read AffObject Filename values from the XFA datasets, in document order.
   *  Returns one entry per actual data row (the leading template row from
   *  dataDescription is filtered out by skipping empty filenames). */
  private collectAffObjectFilenames(): string[] {
    if (!this.xfaManager) return [];
    const ds = this.xfaManager.readPackets().find((p) => p.name === 'datasets')?.xml ?? '';
    if (!ds) return [];
    const out: string[] = [];
    const re = /<AffObject\b[^>]*>([\s\S]*?)<\/AffObject\s*>/g;
    let m;
    while ((m = re.exec(ds)) !== null) {
      const fn = /<Filename[^>]*>([\s\S]*?)<\/Filename\s*>/.exec(m[1])?.[1]?.trim() ?? '';
      if (fn) out.push(fn);
    }
    return out;
  }

  /**
   * Replicate XFA rows so dynamic tables show all data instances. The
   * template declares each row once (e.g. "Table1/Row1"); when the
   * dataset has N matching AffObject records, we emit N positioned rows.
   *
   * Detection: group positioned fields whose subformPath contains "/Row" -
   * each such group is one row template. Replicate by counting how many
   * XFA dataset values exist for the row's first field name (anything
   * with multiple occurrences indicates a repeating data structure).
   */
  private expandXfaRows(positioned: import('@anyeditor/core').XfaPositionedField[]): import('@anyeditor/core').XfaPositionedField[] {
    if (!this.xfaManager) return positioned;
    const xfaFields = this.xfaManager.getFields();
    // Count value instances per template name in the XFA dataset.
    const valueCount = new Map<string, number>();
    for (const xf of xfaFields) {
      valueCount.set(xf.name, (valueCount.get(xf.name) ?? 0) + 1);
    }

    // Group positioned fields by their immediate subform path (last
    // non-empty segment). Then emit the same group N times if its first
    // data-bearing field has N values in the dataset.
    // Group ALL fields under each "/Row*/" subform (including descendants
    // like Row1/frmRowAttachment) by the ROW root. Then replicate the
    // whole group N times where N is the data instance count.
    const rowRootKeyOf = (sp: string): string | null => {
      // Extract everything up to and including "/RowN" — that's the row root.
      const m = /^(.*?\/Row\d*)(?:\/|$)/.exec(sp);
      return m ? m[1] : null;
    };
    const groups = new Map<string, typeof positioned>();
    const passThroughIndices: number[] = [];
    for (let i = 0; i < positioned.length; i++) {
      const f = positioned[i];
      const rowKey = rowRootKeyOf(f.subformPath);
      if (!rowKey) { passThroughIndices.push(i); continue; }
      const arr = groups.get(rowKey) ?? [];
      arr.push(f);
      groups.set(rowKey, arr);
    }
    // Skip 'HeaderRow' — it's the static header, not a data row.
    const out: import('@anyeditor/core').XfaPositionedField[] = [];
    let groupOutputAdded = new Set<string>();
    for (let i = 0; i < positioned.length; i++) {
      const f = positioned[i];
      const rowKey = rowRootKeyOf(f.subformPath);
      if (!rowKey) { out.push(f); continue; }
      if (groupOutputAdded.has(rowKey)) continue;
      groupOutputAdded.add(rowKey);
      const group = groups.get(rowKey)!;
      // HeaderRow groups have all-unique data names — instanceCount stays 1.
      let instances = 1;
      for (const g of group) {
        const c = valueCount.get(g.name);
        if (c && c > instances) instances = c;
      }
      const minY = group.reduce((m, g) => Math.min(m, g.y), Infinity);
      const maxBottom = group.reduce((m, g) => Math.max(m, g.y + g.h), 0);
      const rowH = maxBottom - minY;
      for (let inst = 0; inst < instances; inst++) {
        for (const g of group) {
          out.push({
            ...g,
            y: g.y + inst * rowH,
            bindingPath: g.bindingPath + (instances > 1 ? `[${inst}]` : ''),
          });
        }
      }
    }
    return out;
  }

  private handleFormChange(fieldName: string, value: string | boolean | string[]): void {
    if (!this.formManager) return;
    try {
      // In hybrid XFA forms we display the field with its short name
      // (e.g. "Last_name") but pdf-lib's AcroForm keeps the full XFA
      // path ("form1[0].Page1[0]...Last_name[0]"). Look up the cached
      // field so we can pass the original id to setFieldValue —
      // otherwise pdf-lib throws "no form field with the name X" and
      // the value never persists, vanishing on the next refresh
      // (zoom change, page re-render, etc.).
      const fields = this.viewer.formFields ?? [];
      const f = fields.find((x) => x.name === fieldName);
      const lookupName = f?.id ?? fieldName;
      this.formManager.setFieldValue(lookupName, value);
      this.isDirty = true;
      // Mirror the change into the cached FormField list so calc
      // formulas resolve against fresh values without a full reload.
      if (f) f.value = value;
      // Acrobat-spec: after a value change, run all calculate scripts
      // in /AcroForm /CO order. Most form authors stash AFSimple_Calculate
      // / AFNumber_Format / arbitrary expressions there.
      this.runCalculations();
      this.statusBar.setStatus(`Set ${fieldName}`);
    } catch (e: any) {
      this.statusBar.setStatus(`Form error: ${e.message}`);
    }
  }

  /**
   * Walk all fields whose `calculateAction` is set and run the
   * recognized Acrobat builtins. AFSimple_Calculate("OP", [names])
   * is the most common form by far; arbitrary JS calculate scripts
   * are out of scope.
   */
  private runCalculations(): void {
    if (!this.formManager) return;
    const fields = this.viewer.formFields ?? [];
    let changed = false;
    for (const f of fields) {
      const calc = f.calculateAction;
      if (!calc || calc.type !== 'JavaScript') continue;
      const result = this.runAFSimpleCalculate(calc.code, fields);
      if (result === null) continue;
      try {
        const display = this.formatNumberForField(f, result);
        // Skip the update when the value already matches — re-running
        // setFieldValue + setFormFields here would re-render the
        // overlay and wipe transient UI state (validation tooltips,
        // focus, selection range).
        if (String(f.value ?? '') === display) continue;
        this.formManager.setFieldValue(f.name, display);
        f.value = display;
        changed = true;
      } catch (e) {
        console.warn(`Calculate failed for ${f.name}:`, e);
      }
    }
    if (changed) {
      // Re-render so the updated calcsum is visible.
      this.viewer.setFormFields(fields);
    }
  }

  /** Detect and run an AFSimple_Calculate("OP", [names]) script. */
  private runAFSimpleCalculate(code: string, fields: import('@anyeditor/core').FormField[]): number | null {
    const m = /AFSimple_Calculate\s*\(\s*"(SUM|AVG|PRD|MIN|MAX)"\s*,\s*(?:new\s+Array\s*)?\(?\s*\[?([^\]\)]*)\]?\s*\)?\s*\)/.exec(code);
    if (!m) return null;
    const op = m[1];
    const names = m[2]
      .split(/\s*,\s*/)
      .map((s) => s.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean);
    const numbers: number[] = [];
    for (const n of names) {
      const f = fields.find((x) => x.name === n);
      if (!f) continue;
      const raw = String(f.value ?? '').replace(/[$,]/g, '').trim();
      const num = parseFloat(raw);
      if (Number.isFinite(num)) numbers.push(num);
    }
    if (numbers.length === 0) return 0;
    switch (op) {
      case 'SUM': return numbers.reduce((a, b) => a + b, 0);
      case 'AVG': return numbers.reduce((a, b) => a + b, 0) / numbers.length;
      case 'PRD': return numbers.reduce((a, b) => a * b, 1);
      case 'MIN': return Math.min(...numbers);
      case 'MAX': return Math.max(...numbers);
    }
    return null;
  }

  /** Format a number per a field's AFNumber_Format script, if any. */
  private formatNumberForField(f: import('@anyeditor/core').FormField, value: number): string {
    if (!f.formatAction || f.formatAction.type !== 'JavaScript') {
      return String(value);
    }
    const m = /AFNumber_Format\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*"([^"]*)"\s*,\s*(true|false)\s*\)/.exec(f.formatAction.code);
    if (!m) return String(value);
    const decimals = parseInt(m[1], 10);
    const sepStyle = parseInt(m[2], 10); // 0 = 1,234.56; 1 = 1234.56; 2 = 1.234,56; 3 = 1234,56
    const negStyle = parseInt(m[3], 10);
    const currString = m[5];
    const currPrepend = m[6] === 'true';
    return this.applyAFNumberFormat(value, decimals, sepStyle, negStyle, currString, currPrepend);
  }

  /** Implementation of Acrobat's AFNumber_Format builtin. */
  private applyAFNumberFormat(
    value: number,
    decimals: number,
    sepStyle: number,
    negStyle: number,
    currString: string,
    currPrepend: boolean,
  ): string {
    const isNeg = value < 0;
    const abs = Math.abs(value);
    const fixed = abs.toFixed(decimals);
    let intPart = fixed;
    let fracPart = '';
    const dot = fixed.indexOf('.');
    if (dot >= 0) { intPart = fixed.slice(0, dot); fracPart = fixed.slice(dot + 1); }
    // Group separator: comma for sepStyle 0, dot for 2, none for 1/3.
    const grouped = (sepStyle === 0 || sepStyle === 2)
      ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, sepStyle === 0 ? ',' : '.')
      : intPart;
    const decSep = (sepStyle === 0 || sepStyle === 1) ? '.' : ',';
    let body = fracPart ? grouped + decSep + fracPart : grouped;
    if (currString) body = currPrepend ? currString + body : body + currString;
    if (!isNeg) return body;
    switch (negStyle) {
      case 0: return '-' + body;          // -7.50
      case 1: return body;                // 7.50 (color-only, no glyph change)
      case 2: return '(' + body + ')';    // (7.50)
      case 3: return '(' + body + ')';    // same as 2 but red
    }
    return '-' + body;
  }

  private handleXfaFieldEdit(bindingPath: string, value: string): void {
    if (!this.xfaManager) return;
    try {
      const ok = this.xfaManager.writeFieldValue(bindingPath, value);
      if (!ok) {
        this.statusBar.setStatus(`XFA: couldn't write to ${bindingPath}`);
        return;
      }
      this.isDirty = true;
      this.statusBar.setStatus(`XFA: set ${bindingPath} = ${value || '(empty)'}`);
    } catch (e: any) {
      this.statusBar.setStatus(`XFA error: ${e.message}`);
    }
  }

  /**
   * Enter "article reading" mode for the given thread. Shows a floating
   * toolbar with Prev/Next/Exit and walks through the bead chain — each
   * Next scrolls to the next bead's page and highlights its rect.
   *
   * Article threads are an ISO 32000-1 §12.4.3 / 32000-2 §12.4.3 feature
   * heavily used in magazine-style PDFs; the reader follows column-by-
   * column flows that span pages without losing reading order.
   */
  private startArticleReading(thread: {
    title: string | null;
    beads: Array<{ pageIndex: number; rect: [number, number, number, number] }>;
  }): void {
    if (thread.beads.length === 0) return;
    let cursor = 0;
    // Tear down any prior session first.
    document.querySelector('.article-toolbar')?.remove();
    document.querySelector('.article-bead-highlight')?.remove();

    const tb = document.createElement('div');
    tb.className = 'article-toolbar';
    tb.innerHTML = `
      <span class="article-title">📖 ${thread.title ? this.escapeHtml(thread.title) : 'Article'}</span>
      <button class="article-prev" title="Previous bead">◀</button>
      <span class="article-counter">1 / ${thread.beads.length}</span>
      <button class="article-next" title="Next bead">▶</button>
      <button class="article-exit" title="Exit article">✕</button>`;
    document.body.appendChild(tb);
    const counter = tb.querySelector('.article-counter') as HTMLElement;
    const updateCounter = (): void => { counter.textContent = `${cursor + 1} / ${thread.beads.length}`; };
    const goToBead = (i: number): void => {
      const bead = thread.beads[i];
      if (!bead) return;
      this.goToPage(bead.pageIndex);
      // After the page renders, draw a highlight over the bead rect.
      // Defer briefly so the canvas is in place.
      setTimeout(() => this.drawArticleBeadHighlight(bead.pageIndex, bead.rect), 200);
    };
    tb.querySelector('.article-prev')?.addEventListener('click', () => {
      cursor = (cursor - 1 + thread.beads.length) % thread.beads.length;
      updateCounter();
      goToBead(cursor);
    });
    tb.querySelector('.article-next')?.addEventListener('click', () => {
      cursor = (cursor + 1) % thread.beads.length;
      updateCounter();
      goToBead(cursor);
    });
    tb.querySelector('.article-exit')?.addEventListener('click', () => {
      tb.remove();
      document.querySelector('.article-bead-highlight')?.remove();
    });
    goToBead(0);
  }

  /** Draw a temporary highlight rectangle over a bead's user-space rect. */
  private drawArticleBeadHighlight(pageIndex: number, rect: [number, number, number, number]): void {
    document.querySelector('.article-bead-highlight')?.remove();
    // Find the page wrapper and overlay canvas.
    const wrappers = document.querySelectorAll('.page-wrapper');
    const wrapper = wrappers[pageIndex] as HTMLElement | undefined;
    if (!wrapper) return;
    const canvas = wrapper.querySelector('canvas') as HTMLCanvasElement | undefined;
    if (!canvas) return;
    // Convert user-space rect (origin bottom-left) to canvas pixels (origin top-left).
    const z = this.scale ?? 1;
    const pageHeightPts = canvas.height / z;
    const [llx, lly, urx, ury] = rect;
    const x = llx * z;
    const y = (pageHeightPts - ury) * z;
    const w = (urx - llx) * z;
    const h = (ury - lly) * z;
    const hl = document.createElement('div');
    hl.className = 'article-bead-highlight';
    Object.assign(hl.style, {
      position: 'absolute',
      left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`,
      pointerEvents: 'none',
      border: '2px solid #f59e0b',
      background: 'rgba(245, 158, 11, 0.12)',
      borderRadius: '3px',
      zIndex: '10',
      transition: 'opacity 0.4s ease-out',
    } as CSSStyleDeclaration);
    wrapper.style.position = wrapper.style.position || 'relative';
    wrapper.appendChild(hl);
    // Scroll into view.
    hl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    // Fade after a moment.
    setTimeout(() => { hl.style.opacity = '0.3'; }, 1500);
  }

  private escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]!));
  }

  private async handleLinkClick(action: { type: string; uri?: string; dest?: any }): Promise<void> {
    if (action.type === 'URI' && action.uri) {
      await window.electronAPI.openExternal(action.uri);
    } else if (action.type === 'GoTo' && action.dest != null) {
      let dest = action.dest;
      if (typeof dest === 'string') dest = await this.pdfjsDoc.getDestination(dest);
      if (Array.isArray(dest) && dest[0] != null) {
        try {
          const idx = await this.pdfjsDoc.getPageIndex(dest[0]);
          this.goToPage(idx);
        } catch (e) {
          console.warn('Cannot resolve link destination', e);
        }
      }
    }
  }

  private handleAnnotationDraw(action: { tool: Tool; pageIndex: number; rect?: { x: number; y: number; width: number; height: number }; rects?: Array<{ x: number; y: number; width: number; height: number }>; inkPath?: Array<{ x: number; y: number }>; vertices?: Array<{ x: number; y: number }>; lineCoordinates?: { x1: number; y1: number; x2: number; y2: number } }): void {
    if (!this.annotationManager) return;
    const am = this.annotationManager;
    const { tool, pageIndex, rects: lineRects, inkPath, lineCoordinates } = action;
    const rect = action.rect ?? lineRects?.[0];

    // Link tool needs a custom dialog (window.prompt is unsupported in Electron).
    // Handle it asynchronously and return early.
    if (tool === 'link' && rect) {
      this.showLinkDialog(pageIndex, rect);
      return;
    }

    /** Build a borderStyle object from a stroked tool's current toolStyles entry. */
    const borderFor = (t: Tool): { width: number; style: 'solid' | 'dashed' | 'dotted' } => {
      const ts = this.toolStyles[t];
      return { width: ts.width, style: ts.strokeStyle ?? 'solid' };
    };

    let createdId: string | null = null;
    const create = (): string | null => {
      let added: ReturnType<typeof am.addAnnotation> | undefined;
      switch (tool) {
        case 'ink':
          if (inkPath) {
            const bs = borderFor('ink');
            added = am.addAnnotation({
              type: 'ink', pageIndex, rect: rect!,
              color: this.toolStyles.ink.color, opacity: this.toolStyles.ink.opacity,
              contents: '', author: '',
              inkPaths: [inkPath],
              borderStyle: bs,
            });
          }
          break;
        case 'square':
          added = am.addAnnotation({
            type: 'square', pageIndex, rect: rect!,
            color: this.toolStyles.square.color, opacity: this.toolStyles.square.opacity,
            contents: '', author: '',
            borderStyle: borderFor('square'),
          });
          break;
        case 'circle':
          added = am.addAnnotation({
            type: 'circle', pageIndex, rect: rect!,
            color: this.toolStyles.circle.color, opacity: this.toolStyles.circle.opacity,
            contents: '', author: '',
            borderStyle: borderFor('circle'),
          });
          break;
        case 'line': {
          const endings = this.toolStyles.line.lineEndings;
          const hasNonDefault = endings && (endings[0] !== 'None' || endings[1] !== 'None');
          const lineAnno = am.addAnnotation({
            type: 'line', pageIndex, rect,
            color: this.toolStyles.line.color, opacity: 1,
            contents: '', author: '',
            borderStyle: borderFor('line'),
            ...(lineCoordinates ? { lineCoordinates } : {}),
            ...(hasNonDefault ? { lineEndings: endings } : {}),
          });
          added = lineAnno;
          break;
        }
        case 'polygon': {
          const verts = action.vertices ?? [];
          if (verts.length >= 3) {
            added = am.addAnnotation({
              type: 'polygon', pageIndex, rect,
              color: this.toolStyles.polygon.color, opacity: this.toolStyles.polygon.opacity,
              contents: '', author: '',
              vertices: verts,
              borderStyle: borderFor('polygon'),
            });
          }
          break;
        }
        case 'polyline': {
          const verts = action.vertices ?? [];
          if (verts.length >= 2) {
            added = am.addAnnotation({
              type: 'polyline', pageIndex, rect,
              color: this.toolStyles.polyline.color, opacity: this.toolStyles.polyline.opacity,
              contents: '', author: '',
              vertices: verts,
              borderStyle: borderFor('polyline'),
            });
          }
          break;
        }
        case 'redact': {
          if (rect && rect.width > 2 && rect.height > 2) {
            added = am.addAnnotation({
              type: 'redact', pageIndex, rect,
              color: '#000000', opacity: 1,
              contents: '', author: '',
              interiorColor: '#000000',
            });
          }
          break;
        }
        case 'underline': {
          const quads = (lineRects ?? [rect!]).map(r => [
            [r.x, r.y + r.height] as [number, number],
            [r.x + r.width, r.y + r.height] as [number, number],
            [r.x, r.y] as [number, number],
            [r.x + r.width, r.y] as [number, number],
          ]);
          added = am.addAnnotation({
            type: 'underline', pageIndex,
            rect: this.quadsToBounds(quads),
            color: this.toolStyles.underline.color, opacity: this.toolStyles.underline.opacity, contents: '', author: '',
            quadPoints: quads,
          });
          break;
        }
        case 'strikethrough': {
          const quads = (lineRects ?? [rect!]).map(r => [
            [r.x, r.y + r.height] as [number, number],
            [r.x + r.width, r.y + r.height] as [number, number],
            [r.x, r.y] as [number, number],
            [r.x + r.width, r.y] as [number, number],
          ]);
          added = am.addAnnotation({
            type: 'strikethrough', pageIndex,
            rect: this.quadsToBounds(quads),
            color: this.toolStyles.strikethrough.color, opacity: this.toolStyles.strikethrough.opacity, contents: '', author: '',
            quadPoints: quads,
          });
          break;
        }
        case 'squiggly': {
          const quads = (lineRects ?? [rect!]).map(r => [
            [r.x, r.y + r.height] as [number, number],
            [r.x + r.width, r.y + r.height] as [number, number],
            [r.x, r.y] as [number, number],
            [r.x + r.width, r.y] as [number, number],
          ]);
          added = am.addAnnotation({
            type: 'squiggly', pageIndex,
            rect: this.quadsToBounds(quads),
            color: this.toolStyles.squiggly.color, opacity: this.toolStyles.squiggly.opacity, contents: '', author: '',
            quadPoints: quads,
          });
          break;
        }
        case 'highlight': {
          const quads = (lineRects ?? [rect!]).map(r => [
            [r.x, r.y + r.height] as [number, number],
            [r.x + r.width, r.y + r.height] as [number, number],
            [r.x, r.y] as [number, number],
            [r.x + r.width, r.y] as [number, number],
          ]);
          added = am.addHighlight(pageIndex, quads, this.toolStyles.highlight.color, this.toolStyles.highlight.opacity);
          break;
        }
        case 'note':
          added = am.addStickyNote(pageIndex, rect.x, rect.y, '', this.toolStyles.note.color);
          break;
        case 'freetext': {
          added = am.addTextAnnotation(pageIndex, rect, '', this.toolStyles.freetext.color, this.toolStyles.freetext.fontSize);
          if (added) {
            this.isDirty = true;
            this.refreshAnnotationOverlay();
            this.openFreeTextEditor(added.id, pageIndex);
          }
          break;
        }
        case 'link': {
          // window.prompt is not supported in Electron with contextIsolation.
          // Use a custom dialog instead. The link creation is handled
          // asynchronously via showLinkDialog; nothing to do here in the
          // synchronous create() path — the annotation is added inside the
          // dialog callback.
          break;
        }
        case 'caret': {
          if (rect) {
            added = am.addAnnotation({
              type: 'caret', pageIndex,
              rect: { x: rect.x, y: rect.y - 20, width: 20, height: 20 },
              color: this.toolStyles.caret.color, opacity: this.toolStyles.caret.opacity,
              contents: '', author: '',
              caretSymbol: this.toolStyles.caret.caretSymbol ?? 'None',
            });
          }
          break;
        }
        case 'fileattachment': {
          // Handled asynchronously via showAttachmentDialog.
          // The annotation is created inside the dialog callback after the
          // user picks a file. Store the target rect for later use.
          this.pendingAttachmentRect = rect ?? null;
          this.showAttachmentDialog();
          break;
        }
      }
      return added?.id ?? null;
    };

    // Capture the snapshot once so undo/redo recreate the same data
    let snapshot: any = null;
    const cmd: Command = {
      label: `Add ${tool}`,
      do: () => {
        if (snapshot) {
          // redo: re-add from snapshot
          (am as any).annotations.set(snapshot.id, { ...snapshot, modifiedAt: new Date() });
        } else {
          createdId = create();
          if (createdId) snapshot = { ...am.getAnnotation(createdId)! };
        }
        this.refreshAnnotationOverlay();
        this.isDirty = true;
        // Open note popup for newly created notes
        if (tool === 'note' && createdId) {
          const a = am.getAnnotation(createdId)!;
          this.openNotePopup(createdId, a.pageIndex);
        }
      },
      undo: () => {
        if (snapshot) {
          am.removeAnnotation(snapshot.id);
          this.refreshAnnotationOverlay();
        }
      },
    };
    this.history.push(cmd, true);
    if (createdId) this.finalizeAnnotationCreation(createdId);
  }

  /**
   * Called once after an annotation is created (drag, click-to-place, or
   * dialog-driven). Selects the new annotation so the Edit panel switches
   * to "Editing X" mode, and reverts the active tool to `select` so the
   * user can immediately tweak the result instead of accidentally
   * drawing another.
   */
  private finalizeAnnotationCreation(id: string): void {
    this.viewer.selectAnnotation(id);
    if (this.currentTool !== 'select') this.setTool('select');
  }

  private quadsToBounds(quads: number[][]): { x: number; y: number; width: number; height: number } {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const quad of quads) {
      for (const p of quad) {
        minX = Math.min(minX, p[0]);
        minY = Math.min(minY, p[1]);
        maxX = Math.max(maxX, p[0]);
        maxY = Math.max(maxY, p[1]);
      }
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  /** Show a modal dialog to collect a URL for a new link annotation. */
  private showLinkDialog(pageIndex: number, rect: { x: number; y: number; width: number; height: number }): void {
    const am = this.annotationManager;
    if (!am) return;

    const modal = document.createElement('div');
    modal.className = 'editor-modal';
    modal.innerHTML = `
      <div class="modal-backdrop"></div>
      <div class="modal-frame" style="max-width:420px">
        <div class="modal-header">
          <span class="modal-title">Add Link</span>
          <button class="modal-close" title="Close">✕</button>
        </div>
        <div class="modal-body">
          <label class="modal-label">URL</label>
          <input type="text" class="modal-input" placeholder="https://example.com" value="https://" autofocus />
        </div>
        <div class="modal-footer">
          <button class="modal-btn modal-cancel">Cancel</button>
          <button class="modal-btn modal-primary">Add Link</button>
        </div>
      </div>`;
    document.body.appendChild(modal);

    const input = modal.querySelector('.modal-input') as HTMLInputElement;
    const closeBtn = modal.querySelector('.modal-close') as HTMLButtonElement;
    const cancelBtn = modal.querySelector('.modal-cancel') as HTMLButtonElement;
    const addBtn = modal.querySelector('.modal-primary') as HTMLButtonElement;

    const close = (): void => { modal.remove(); };

    const submit = (): void => {
      const url = input.value.trim();
      close();
      if (!url || !/^(https?|mailto):/i.test(url)) return;

      const added = am.addAnnotation({
        type: 'link',
        pageIndex,
        rect,
        color: this.toolStyles.link.color,
        opacity: 1,
        contents: '',
        author: '',
      });
      if (added) {
        (added as any)._action = { type: 'URI', uri: url };
        this.refreshAnnotationOverlay();
        this.isDirty = true;
        this.finalizeAnnotationCreation(added.id);
      }
    };

    closeBtn.addEventListener('click', close);
    cancelBtn.addEventListener('click', close);
    addBtn.addEventListener('click', submit);

    // Allow Enter key to submit
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
      if (e.key === 'Escape') close();
    });

    // Select the placeholder text so user can type immediately
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  /** Show a file picker dialog for attaching a file to the PDF. */
  private showAttachmentDialog(): void {
    const am = this.annotationManager;
    const rect = this.pendingAttachmentRect;
    const pageIndex = this.viewer.getCurrentPageIndex();
    if (!am || !rect) return;

    const modal = document.createElement('div');
    modal.className = 'editor-modal';
    modal.innerHTML = `
      <div class="modal-backdrop"></div>
      <div class="modal-frame" style="max-width:420px">
        <div class="modal-header">
          <span class="modal-title">Attach File</span>
          <button class="modal-close" title="Close">✕</button>
        </div>
        <div class="modal-body">
          <p class="modal-hint">Choose a file to embed as an attachment annotation.</p>
          <button class="modal-btn modal-file-btn" style="margin-top:8px">Browse...</button>
          <p class="modal-hint" id="attachment-file-name" style="margin-top:8px;display:none"></p>
        </div>
        <div class="modal-footer">
          <button class="modal-btn modal-cancel">Cancel</button>
          <button class="modal-btn modal-primary" disabled>Attach</button>
        </div>
      </div>`;
    document.body.appendChild(modal);

    const closeBtn = modal.querySelector('.modal-close') as HTMLButtonElement;
    const cancelBtn = modal.querySelector('.modal-cancel') as HTMLButtonElement;
    const attachBtn = modal.querySelector('.modal-primary') as HTMLButtonElement;
    const browseBtn = modal.querySelector('.modal-file-btn') as HTMLButtonElement;
    const fileNameEl = modal.querySelector('#attachment-file-name') as HTMLParagraphElement;

    const close = (): void => { modal.remove(); this.pendingAttachmentRect = null; };
    let selectedFile: { path: string; data: Uint8Array } | null = null;

    closeBtn.addEventListener('click', close);
    cancelBtn.addEventListener('click', close);
    modal.querySelector('.modal-backdrop')!.addEventListener('click', close);

    browseBtn.addEventListener('click', async () => {
      try {
        // openAnyFile is the right IPC for arbitrary attachments.
        // Fall back to openFile (PDF picker) for older preload bundles
        // so the dialog at least returns something usable.
        const api: any = window.electronAPI;
        const result = typeof api.openAnyFile === 'function'
          ? await api.openAnyFile()
          : await api.openFile();
        if (result && typeof result === 'object' && 'path' in result) {
          selectedFile = { path: result.path, data: new Uint8Array(result.data) };
          const name = result.path.split(/[/\\]/).pop() || result.path;
          fileNameEl.textContent = `Selected: ${name}`;
          fileNameEl.style.display = 'block';
          attachBtn.disabled = false;
        }
      } catch (err: any) {
        console.error('Attachment browse failed:', err);
        fileNameEl.textContent = `Browse failed: ${err?.message ?? err}`;
        fileNameEl.style.display = 'block';
        fileNameEl.style.color = 'var(--danger, #d24)';
      }
    });

    attachBtn.addEventListener('click', async () => {
      if (!selectedFile || !this.attachmentManager) return;
      close();
      const fileName = selectedFile.path.split(/[/\\]/).pop() || 'attachment';
      const bytes = selectedFile.data;
      const ext = fileName.split('.').pop()?.toLowerCase();
      const mimeMap: Record<string, string> = {
        pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
        txt: 'text/plain', csv: 'text/csv', xml: 'application/xml',
      };

      // Embed via AttachmentManager so the file lands in the /EmbeddedFiles
      // name tree (and shows up in the Attachments tab).
      const { fileSpecRef } = this.attachmentManager.attach(fileName, bytes, {
        mimeType: ext && mimeMap[ext] ? mimeMap[ext] : undefined,
      });

      const added = am.addAnnotation({
        type: 'fileattachment',
        pageIndex,
        rect: { x: rect.x, y: rect.y - 24, width: 24, height: 24 },
        color: this.toolStyles.fileattachment.color,
        opacity: 1,
        contents: '',
        author: '',
        fileSpec: fileSpecRef,
        attachmentIcon: 'PushPin',
        attachmentFileName: fileName,
      });
      if (added) {
        this.refreshAnnotationOverlay();
        this.refreshAttachments();
        this.isDirty = true;
        this.finalizeAnnotationCreation(added.id);
      }
    });
  }

  async loadSecurityInfo(pdfBytes: Uint8Array): Promise<void> {
    try {
      const info = await window.electronAPI.getSecurityInfo(pdfBytes);
      this.statusBar.setSecurityInfo(info);
    } catch (e) {
      // Security info is best-effort
    }
  }

  showSignDialog(): void {
    if (!this.documentModel.isLoaded()) {
      this.statusBar.setStatus('No document loaded');
      return;
    }
    // Acrobat-style chooser: pick existing Digital ID file vs. create
    // a new one. The chooser routes to the matching follow-up modal.
    this.showDigitalIdChooser();
  }

  /** First-stage modal: pick which path the user wants — load an existing
   *  PKCS#12 file or generate a new self-signed Digital ID. */
  private showDigitalIdChooser(): void {
    const modal = document.createElement('div');
    modal.className = 'editor-modal';
    modal.innerHTML = `
      <div class="modal-backdrop"></div>
      <div class="modal-frame">
        <div class="modal-header">
          <span class="modal-title">Choose Digital ID</span>
          <button class="modal-close" title="Close">✕</button>
        </div>
        <div class="modal-body">
          <p style="margin:0 0 12px 0; font-size:13px;">A Digital ID is required to sign. How would you like to provide one?</p>
          <button class="modal-btn modal-id-device" style="display:block; width:100%; height:auto; min-height:56px; text-align:left; padding:10px 14px; margin-bottom:8px; white-space:normal; line-height:1.4; box-sizing:border-box;">
            <strong>Use a Signature Creation Device</strong><br/>
            <span style="font-size:11px; opacity:0.75;">Configure a smart card or token connected to your computer</span>
          </button>
          <button class="modal-btn modal-id-existing" style="display:block; width:100%; height:auto; min-height:56px; text-align:left; padding:10px 14px; margin-bottom:8px; white-space:normal; line-height:1.4; box-sizing:border-box;">
            <strong>Use a Digital ID from a file</strong><br/>
            <span style="font-size:11px; opacity:0.75;">Pick a .p12 / .pfx file you already have</span>
          </button>
          <button class="modal-btn modal-id-create" style="display:block; width:100%; height:auto; min-height:56px; text-align:left; padding:10px 14px; white-space:normal; line-height:1.4; box-sizing:border-box;">
            <strong>Create a new Digital ID</strong><br/>
            <span style="font-size:11px; opacity:0.75;">Generate a self-signed Digital ID</span>
          </button>
        </div>
        <div class="modal-footer">
          <button class="modal-btn modal-cancel">Cancel</button>
        </div>
      </div>`;
    document.body.appendChild(modal);
    const close = (): void => modal.remove();
    modal.querySelector('.modal-close')?.addEventListener('click', close);
    modal.querySelector('.modal-cancel')?.addEventListener('click', close);
    modal.querySelector('.modal-backdrop')?.addEventListener('click', close);
    modal.querySelector('.modal-id-existing')?.addEventListener('click', () => {
      close();
      this.showSignWithFileDialog();
    });
    modal.querySelector('.modal-id-create')?.addEventListener('click', () => {
      close();
      this.showCreateDigitalIdDialog();
    });
    modal.querySelector('.modal-id-device')?.addEventListener('click', () => {
      close();
      this.showSignatureCreationDeviceDialog();
    });
  }

  /**
   * Smart-card / hardware-token signing. The user supplies a PKCS#11
   * module path (e.g. /usr/local/lib/opensc-pkcs11.so for OpenSC). We
   * load the module, enumerate slots + certs, let the user pick a
   * cert, collect the PIN, and route the final RSA signature through
   * the device — the private key never leaves the token.
   */
  private showSignatureCreationDeviceDialog(): void {
    const defaultPath = navigator.platform.startsWith('Mac')
      ? '/opt/homebrew/lib/opensc-pkcs11.so'
      : navigator.platform.startsWith('Win')
        ? 'C:\\Windows\\System32\\opensc-pkcs11.dll'
        : '/usr/lib/x86_64-linux-gnu/opensc-pkcs11.so';
    const modal = document.createElement('div');
    modal.className = 'editor-modal';
    modal.innerHTML = `
      <div class="modal-backdrop"></div>
      <div class="modal-frame">
        <div class="modal-header">
          <span class="modal-title">Use a Signature Creation Device</span>
          <button class="modal-close" title="Close">✕</button>
        </div>
        <div class="modal-body">
          <p style="margin:0 0 10px 0; font-size:12px; opacity:0.8;">
            PKCS#11 module path (OpenSC on macOS/Linux, vendor DLL on Windows):
          </p>
          <input type="text" class="modal-input modal-pkcs11-path" value="${defaultPath}" />
          <div class="modal-pkcs11-results" style="margin-top:12px;"></div>
          <div class="modal-error" style="display:none; color:#c0392b; margin-top:10px; font-size:12px;"></div>
        </div>
        <div class="modal-footer">
          <button class="modal-btn modal-cancel">Cancel</button>
          <button class="modal-btn modal-primary modal-pkcs11-detect">Detect Devices</button>
        </div>
      </div>`;
    document.body.appendChild(modal);
    const close = (): void => modal.remove();
    modal.querySelector('.modal-close')?.addEventListener('click', close);
    modal.querySelector('.modal-cancel')?.addEventListener('click', close);
    modal.querySelector('.modal-backdrop')?.addEventListener('click', close);
    const detectBtn = modal.querySelector('.modal-pkcs11-detect') as HTMLButtonElement;
    const errorDiv = modal.querySelector('.modal-error') as HTMLDivElement;
    const resultsDiv = modal.querySelector('.modal-pkcs11-results') as HTMLDivElement;
    const pathInput = modal.querySelector('.modal-pkcs11-path') as HTMLInputElement;
    const showErr = (m: string): void => { errorDiv.textContent = m; errorDiv.style.display = 'block'; };
    const clearErr = (): void => { errorDiv.textContent = ''; errorDiv.style.display = 'none'; };

    detectBtn.addEventListener('click', async () => {
      clearErr();
      resultsDiv.innerHTML = '<em style="font-size:12px; opacity:0.7;">Loading module and listing devices…</em>';
      const detected = await window.electronAPI.pkcs11Detect(pathInput.value.trim());
      if (!detected.ok) {
        resultsDiv.innerHTML = '';
        showErr(detected.error ?? 'Failed to detect devices.');
        return;
      }
      const slots = detected.slots ?? [];
      if (slots.length === 0) {
        resultsDiv.innerHTML = '<em style="font-size:12px; opacity:0.7;">No tokens found. Insert a smart card or plug in a USB token, then click Detect again.</em>';
        return;
      }
      // Render slot/cert tree with a radio per cert.
      const lines: string[] = [];
      for (let s = 0; s < slots.length; s++) {
        const slot = slots[s];
        const label = slot.tokenLabel || slot.description || `Slot ${slot.slotId}`;
        lines.push(`<div style="margin-bottom:8px;">
          <div style="font-weight:600; font-size:12px; margin-bottom:4px;">${this.escapeHtml(label)}${slot.tokenSerial ? ` <span style="opacity:0.6;">(SN ${this.escapeHtml(slot.tokenSerial)})</span>` : ''}</div>`);
        if (slot.certs.length === 0) {
          lines.push('<div style="font-size:11px; opacity:0.6; padding-left:12px;">No certificates on this token.</div>');
        } else {
          for (let c = 0; c < slot.certs.length; c++) {
            const cert = slot.certs[c];
            lines.push(`<label style="display:block; padding:4px 8px; cursor:pointer;">
              <input type="radio" name="pkcs11-cert" data-slot="${s}" data-cert="${c}" style="margin-right:6px;"/>
              <span style="font-size:12px;">${this.escapeHtml(cert.subject || '(no subject)')}</span><br/>
              <span style="font-size:10px; opacity:0.6; padding-left:18px;">Issued by ${this.escapeHtml(cert.issuer || '(no issuer)')}</span>
            </label>`);
          }
        }
        lines.push('</div>');
      }
      lines.push(`<label class="modal-label" style="margin-top:8px;">Token PIN</label>
        <input type="password" class="modal-input modal-pkcs11-pin" placeholder="Enter PIN" />`);
      resultsDiv.innerHTML = lines.join('');

      // Auto-select the first cert if any
      const firstRadio = resultsDiv.querySelector('input[type=radio]') as HTMLInputElement | null;
      if (firstRadio) firstRadio.checked = true;

      // Swap the Detect button to Sign now that devices are listed.
      detectBtn.textContent = 'Sign';
      const newSignBtn = detectBtn.cloneNode(true) as HTMLButtonElement;
      detectBtn.replaceWith(newSignBtn);
      newSignBtn.addEventListener('click', async () => {
        clearErr();
        const radio = resultsDiv.querySelector('input[type=radio]:checked') as HTMLInputElement | null;
        if (!radio) return showErr('Pick a certificate first.');
        const pinInput = resultsDiv.querySelector('.modal-pkcs11-pin') as HTMLInputElement;
        if (!pinInput.value) return showErr('Enter the token PIN.');
        const slot = slots[parseInt(radio.dataset.slot!)];
        const cert = slot.certs[parseInt(radio.dataset.cert!)];
        if (!this.currentPdfBytes) return showErr('No document loaded.');
        newSignBtn.disabled = true;
        newSignBtn.textContent = 'Signing…';
        try {
          const result = await window.electronAPI.signPdf(
            this.currentPdfBytes,
            new Uint8Array(0), // unused when externalPkcs11 is set
            '',
            {
              externalPkcs11: {
                modulePath: pathInput.value.trim(),
                slotId: slot.slotId,
                certHandle: cert.handle,
                pin: pinInput.value,
                certDerBase64: cert.derBase64,
              },
            },
          );
          if (result.ok && result.signedBytes) {
            this.currentPdfBytes = result.signedBytes;
            await this.loadDocument(result.signedBytes, this.currentFilePath ?? undefined);
            this.statusBar.setStatus('PDF signed via hardware token');
            close();
          } else {
            showErr(`Sign failed: ${result.error ?? 'unknown error'}`);
            newSignBtn.disabled = false;
            newSignBtn.textContent = 'Sign';
          }
        } catch (e: any) {
          showErr(`Sign error: ${e.message ?? e}`);
          newSignBtn.disabled = false;
          newSignBtn.textContent = 'Sign';
        }
      });
    });
  }

  /** Second-stage modal — collect identity + password, generate the
   *  PKCS#12 in the main process, save it to disk, then forward into
   *  the signing dialog with the new bytes pre-loaded. */
  private showCreateDigitalIdDialog(): void {
    const modal = document.createElement('div');
    modal.className = 'editor-modal';
    modal.innerHTML = `
      <div class="modal-backdrop"></div>
      <div class="modal-frame">
        <div class="modal-header">
          <span class="modal-title">Create a new Digital ID</span>
          <button class="modal-close" title="Close">✕</button>
        </div>
        <div class="modal-body">
          <label class="modal-label">Name *</label>
          <input type="text" class="modal-input modal-id-name" placeholder="e.g. Jane Doe" />
          <label class="modal-label">Organization</label>
          <input type="text" class="modal-input modal-id-org" placeholder="e.g. Acme Corp" />
          <label class="modal-label">Organizational Unit</label>
          <input type="text" class="modal-input modal-id-ou" placeholder="e.g. Engineering" />
          <label class="modal-label">Email</label>
          <input type="email" class="modal-input modal-id-email" placeholder="e.g. jane@acme.com" />
          <label class="modal-label">Country</label>
          <input type="text" class="modal-input modal-id-country" placeholder="e.g. US" maxlength="2" style="width: 80px;" />
          <label class="modal-label">Password *</label>
          <input type="password" class="modal-input modal-id-pw1" placeholder="At least 6 characters" />
          <label class="modal-label">Confirm Password *</label>
          <input type="password" class="modal-input modal-id-pw2" placeholder="Re-type password" />
          <div class="modal-error" style="display:none; color:#c0392b; margin-top:10px; font-size:12px;"></div>
        </div>
        <div class="modal-footer">
          <button class="modal-btn modal-cancel">Cancel</button>
          <button class="modal-btn modal-primary modal-id-create-btn">Create</button>
        </div>
      </div>`;
    document.body.appendChild(modal);

    const $ = <T extends Element>(sel: string) => modal.querySelector(sel) as T;
    const nameI = $<HTMLInputElement>('.modal-id-name');
    const orgI = $<HTMLInputElement>('.modal-id-org');
    const ouI = $<HTMLInputElement>('.modal-id-ou');
    const emailI = $<HTMLInputElement>('.modal-id-email');
    const countryI = $<HTMLInputElement>('.modal-id-country');
    const pw1I = $<HTMLInputElement>('.modal-id-pw1');
    const pw2I = $<HTMLInputElement>('.modal-id-pw2');
    const createBtn = $<HTMLButtonElement>('.modal-id-create-btn');
    const errorDiv = $<HTMLDivElement>('.modal-error');
    const close = (): void => modal.remove();
    modal.querySelector('.modal-close')?.addEventListener('click', close);
    modal.querySelector('.modal-cancel')?.addEventListener('click', close);
    modal.querySelector('.modal-backdrop')?.addEventListener('click', close);
    const showErr = (m: string): void => { errorDiv.textContent = m; errorDiv.style.display = 'block'; };
    const clearErr = (): void => { errorDiv.textContent = ''; errorDiv.style.display = 'none'; };
    [nameI, pw1I, pw2I].forEach(i => i.addEventListener('input', clearErr));

    createBtn.addEventListener('click', async () => {
      clearErr();
      const name = nameI.value.trim();
      const pw1 = pw1I.value;
      const pw2 = pw2I.value;
      if (!name) return showErr('Name is required.');
      if (pw1.length < 6) return showErr('Password must be at least 6 characters.');
      if (pw1 !== pw2) return showErr('Passwords do not match.');
      createBtn.disabled = true;
      createBtn.textContent = 'Creating…';
      try {
        const result = await window.electronAPI.createPkcs12(
          {
            commonName: name,
            organization: orgI.value.trim() || undefined,
            organizationalUnit: ouI.value.trim() || undefined,
            emailAddress: emailI.value.trim() || undefined,
            countryName: countryI.value.trim().toUpperCase() || undefined,
          },
          pw1,
        );
        if (!result.ok || !result.p12Bytes) {
          showErr(result.error ?? 'Failed to create Digital ID.');
          createBtn.disabled = false;
          createBtn.textContent = 'Create';
          return;
        }
        // Prompt for save location so the user can reuse the .p12 later.
        // Pass the PKCS#12 filter so macOS doesn't append .pdf to the
        // default filename.
        const safeName = name.replace(/[^A-Za-z0-9]+/g, '_');
        const savePath = await window.electronAPI.saveFileDialog(
          `${safeName}.p12`,
          [{ name: 'Digital ID (PKCS#12)', extensions: ['p12', 'pfx'] }],
        );
        if (savePath) {
          await window.electronAPI.saveFile(savePath, result.p12Bytes);
        }
        close();
        // Forward the new ID into the signing dialog with cert + password
        // pre-populated so the user can sign immediately.
        this.showSignWithFileDialog({
          pkcs12Bytes: result.p12Bytes,
          pkcs12Path: savePath ?? `(unsaved) ${safeName}.p12`,
          password: pw1,
          name,
          emailAddress: emailI.value.trim() || undefined,
        });
      } catch (e: any) {
        showErr(e?.message ?? String(e));
        createBtn.disabled = false;
        createBtn.textContent = 'Create';
      }
    });
    nameI.focus();
  }

  /** The original Sign-with-file modal, now invoked from the chooser
   *  (or pre-populated after a Digital ID is freshly created). */
  private showSignWithFileDialog(prefill?: {
    pkcs12Bytes: Uint8Array;
    pkcs12Path: string;
    password: string;
    name?: string;
    emailAddress?: string;
  }): void {
    const modal = document.createElement('div');
    modal.className = 'editor-modal';
    modal.innerHTML = `
      <div class="modal-backdrop"></div>
      <div class="modal-frame">
        <div class="modal-header">
          <span class="modal-title">Sign PDF</span>
          <button class="modal-close" title="Close">✕</button>
        </div>
        <div class="modal-body">
          <label class="modal-label">PKCS#12 File (.p12 / .pfx)</label>
          <div class="modal-file-row">
            <input type="text" class="modal-file-path" placeholder="No file selected" readonly />
            <button class="modal-file-btn">Browse…</button>
          </div>
          <label class="modal-label">Password</label>
          <input type="password" class="modal-input" placeholder="PKCS#12 password" />
          <label class="modal-label">Reason (optional)</label>
          <input type="text" class="modal-input modal-reason" placeholder="e.g. Document approval" />
          <label class="modal-label">Location (optional)</label>
          <input type="text" class="modal-input modal-location" placeholder="e.g. New York, NY" />
          <label class="modal-label">Name (optional)</label>
          <input type="text" class="modal-input modal-name" placeholder="e.g. Jane Doe" />
          <label class="modal-label">Contact Info (optional)</label>
          <input type="text" class="modal-input modal-contact" placeholder="e.g. jane@example.com" />
          <div class="modal-error" style="display:none; color:#c0392b; margin-top:10px; font-size:12px;"></div>
        </div>
        <div class="modal-footer">
          <button class="modal-btn modal-cancel">Cancel</button>
          <button class="modal-btn modal-primary">Sign</button>
        </div>
      </div>`;
    document.body.appendChild(modal);

    let pkcs12Bytes: Uint8Array | null = prefill?.pkcs12Bytes ?? null;
    const fileInput = modal.querySelector('.modal-file-path') as HTMLInputElement;
    const browseBtn = modal.querySelector('.modal-file-btn') as HTMLButtonElement;
    const passwordInput = modal.querySelector('input[type="password"]') as HTMLInputElement;
    const reasonInput = modal.querySelector('.modal-reason') as HTMLInputElement;
    const locationInput = modal.querySelector('.modal-location') as HTMLInputElement;
    const nameInput = modal.querySelector('.modal-name') as HTMLInputElement;
    const contactInput = modal.querySelector('.modal-contact') as HTMLInputElement;
    const closeBtn = modal.querySelector('.modal-close') as HTMLButtonElement;
    const cancelBtn = modal.querySelector('.modal-cancel') as HTMLButtonElement;
    const signBtn = modal.querySelector('.modal-primary') as HTMLButtonElement;
    if (prefill) {
      fileInput.value = prefill.pkcs12Path;
      passwordInput.value = prefill.password;
      if (prefill.name) nameInput.value = prefill.name;
      if (prefill.emailAddress) contactInput.value = prefill.emailAddress;
    }

    browseBtn.addEventListener('click', async () => {
      // openFile is filtered to .pdf — for the PKCS#12 picker we need
      // .p12/.pfx, so use the unfiltered openAnyFile instead.
      const result = await window.electronAPI.openAnyFile();
      if (result) {
        pkcs12Bytes = result.data;
        fileInput.value = result.path;
      }
    });

    const close = (): void => { modal.remove(); };
    closeBtn.addEventListener('click', close);
    cancelBtn.addEventListener('click', close);
    modal.querySelector('.modal-backdrop')?.addEventListener('click', close);

    const errorDiv = modal.querySelector('.modal-error') as HTMLDivElement;
    const showInlineError = (msg: string): void => {
      errorDiv.textContent = msg;
      errorDiv.style.display = 'block';
    };
    const clearInlineError = (): void => {
      errorDiv.textContent = '';
      errorDiv.style.display = 'none';
    };
    // Clear the error as soon as the user edits the password — saves
    // them re-clicking through to retry.
    passwordInput.addEventListener('input', clearInlineError);

    signBtn.addEventListener('click', async () => {
      clearInlineError();
      if (!pkcs12Bytes) {
        showInlineError('Select a PKCS#12 (.p12 / .pfx) file first.');
        return;
      }
      if (!this.currentPdfBytes) {
        this.statusBar.setStatus('Sign: no document loaded');
        close();
        return;
      }
      signBtn.disabled = true;
      signBtn.textContent = 'Signing…';
      this.statusBar.setStatus('Signing PDF…');
      try {
        const result = await window.electronAPI.signPdf(
          this.currentPdfBytes,
          pkcs12Bytes,
          passwordInput.value,
          {
            reason: reasonInput.value || undefined,
            location: locationInput.value || undefined,
            name: nameInput.value || undefined,
            contactInfo: contactInput.value || undefined,
          },
        );
        if (result.ok && result.signedBytes) {
          this.currentPdfBytes = result.signedBytes;
          await this.loadDocument(result.signedBytes, this.currentFilePath ?? undefined);
          this.statusBar.setStatus('PDF signed successfully');
          close();
        } else {
          // Map known error patterns to friendlier messages and keep
          // the dialog open so the user can fix the password / file
          // and retry without restarting the flow.
          const err = result.error ?? 'unknown error';
          const friendly = /MAC could not be verified|Invalid password|wrong password/i.test(err)
            ? 'Wrong password for the PKCS#12 file. Please try again.'
            : `Sign failed: ${err}`;
          showInlineError(friendly);
          this.statusBar.setStatus(friendly);
          signBtn.disabled = false;
          signBtn.textContent = 'Sign';
          passwordInput.select();
        }
      } catch (e: any) {
        showInlineError(`Sign error: ${e.message}`);
        this.statusBar.setStatus(`Sign error: ${e.message}`);
        signBtn.disabled = false;
        signBtn.textContent = 'Sign';
      }
    });
  }

  createStamp(type: string): void {
    if (!this.annotationManager) return;
    const pageIndex = this.currentPage;
    const am = this.annotationManager;
    const dim = this.documentModel.getPageInfo(pageIndex);
    const rect = { x: dim.width / 2 - 100, y: dim.height / 2 - 25, width: 200, height: 50 };
    const added = am.addAnnotation({
      type: 'stamp',
      pageIndex,
      rect,
      color: '#CC0000',
      opacity: 1,
      contents: type,
      author: '',
      stampName: type,
    });
    this.refreshAnnotationOverlay();
    this.isDirty = true;
    this.statusBar.setStatus(`Added ${type} stamp`);
    if (added) this.finalizeAnnotationCreation(added.id);
  }

  pickStamp(): void {
    if (!this.annotationManager || !this.documentModel.isLoaded()) {
      this.statusBar.setStatus('No document loaded');
      return;
    }
    const stamps = [
      { label: 'Approved', type: 'APPROVED' },
      { label: 'Draft', type: 'DRAFT' },
      { label: 'Final', type: 'FINAL' },
      { label: 'Confidential', type: 'CONFIDENTIAL' },
      { label: 'For Review', type: 'FOR REVIEW' },
      { label: 'Not For Public Release', type: 'NOT FOR PUBLIC RELEASE' },
      { label: 'Void', type: 'VOID' },
    ];
    const modal = document.createElement('div');
    modal.className = 'editor-modal';
    const buttonsHtml = stamps.map(s =>
      `<button class="modal-btn modal-stamp-btn" data-stamp="${this.escapeHtml(s.type)}">${this.escapeHtml(s.label)}</button>`
    ).join('');
    modal.innerHTML = `
      <div class="modal-backdrop"></div>
      <div class="modal-frame">
        <div class="modal-header">
          <span class="modal-title">Add Stamp</span>
          <button class="modal-close" title="Close">✕</button>
        </div>
        <div class="modal-body">
          <p class="modal-hint">Select a stamp type to place on the current page:</p>
          <div class="modal-stamp-grid">${buttonsHtml}</div>
        </div>
      </div>`;
    document.body.appendChild(modal);

    const close = (): void => { modal.remove(); };
    modal.querySelector('.modal-close')?.addEventListener('click', close);
    modal.querySelector('.modal-backdrop')?.addEventListener('click', close);
    modal.querySelectorAll('.modal-stamp-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const type = (btn as HTMLElement).dataset.stamp!;
        this.createStamp(type);
        close();
      });
    });
  }

  async runConformanceCheck(): Promise<void> {
    if (!this.currentPdfBytes) {
      this.statusBar.setStatus('No document loaded');
      return;
    }
    this.statusBar.setStatus('Running conformance check…');
    try {
      const report = await window.electronAPI.checkConformance(this.currentPdfBytes);
      this.sidebar.loadConformance(report);
      const passCount = [...report.pdfa, ...report.pdfua, ...report.wtpdf, ...report.security].filter((r) => r.pass).length;
      const failCount = [...report.pdfa, ...report.pdfua, ...report.wtpdf, ...report.security].filter((r) => !r.pass).length;
      this.statusBar.setStatus(`Conformance: ${passCount} passed, ${failCount} failed`);
    } catch (e: any) {
      this.statusBar.setStatus(`Conformance check error: ${e.message}`);
    }
  }

  async upgradeToLTV(): Promise<void> {
    if (!this.currentPdfBytes) {
      this.statusBar.setStatus('No document loaded');
      return;
    }
    this.statusBar.setStatus('Upgrading to LTV…');
    try {
      const result = await window.electronAPI.upgradeToLTV(this.currentPdfBytes);
      if (result.ok && result.upgradedBytes) {
        this.currentPdfBytes = result.upgradedBytes;
        await this.loadDocument(result.upgradedBytes, this.currentFilePath ?? undefined);
        this.statusBar.setStatus(`LTV upgrade complete: ${result.sigCount} signatures, ${result.certCount} certs, ${result.ocspCount} OCSP, ${result.crlCount} CRL`);
      } else {
        this.statusBar.setStatus(`LTV upgrade failed: ${result.error}`);
      }
    } catch (e: any) {
      this.statusBar.setStatus(`LTV error: ${e.message}`);
    }
  }

  async addDocumentTimestamp(): Promise<void> {
    if (!this.currentPdfBytes) {
      this.statusBar.setStatus('No document loaded');
      return;
    }
    const tsaUrl = window.prompt('Enter TSA (Time Stamp Authority) URL:', '');
    if (!tsaUrl) return;
    this.statusBar.setStatus('Adding document timestamp…');
    try {
      const result = await window.electronAPI.addDocumentTimestamp(this.currentPdfBytes, { tsaUrl });
      if (result.ok && result.signedBytes) {
        this.currentPdfBytes = result.signedBytes;
        await this.loadDocument(result.signedBytes, this.currentFilePath ?? undefined);
        this.statusBar.setStatus('Document timestamp added successfully');
      } else {
        this.statusBar.setStatus(`Timestamp failed: ${result.error}`);
      }
    } catch (e: any) {
      this.statusBar.setStatus(`Timestamp error: ${e.message}`);
    }
  }

  showPreferencesDialog(): void {
    const modal = document.createElement('div');
    modal.className = 'editor-modal';
    modal.innerHTML = `
      <div class="modal-backdrop"></div>
      <div class="modal-frame">
        <div class="modal-header">
          <span class="modal-title">Preferences</span>
          <button class="modal-close" title="Close">✕</button>
        </div>
        <div class="modal-body">
          <label class="modal-label">Default Zoom Level</label>
          <select class="modal-select modal-zoom">
            <option value="0.5" ${this.preferences.defaultZoom === 0.5 ? 'selected' : ''}>50%</option>
            <option value="0.75" ${this.preferences.defaultZoom === 0.75 ? 'selected' : ''}>75%</option>
            <option value="1" ${this.preferences.defaultZoom === 1 ? 'selected' : ''}>100%</option>
            <option value="1.25" ${this.preferences.defaultZoom === 1.25 ? 'selected' : ''}>125%</option>
            <option value="1.5" ${this.preferences.defaultZoom === 1.5 ? 'selected' : ''}>150%</option>
          </select>
          <label class="modal-label">Theme</label>
          <select class="modal-select modal-theme">
            <option value="dark" ${this.preferences.theme === 'dark' ? 'selected' : ''}>Dark</option>
            <option value="light" ${this.preferences.theme === 'light' ? 'selected' : ''}>Light</option>
          </select>
          <label class="modal-checkbox-label">
            <input type="checkbox" class="modal-checkbox modal-sidebar" ${this.preferences.showSidebar ? 'checked' : ''} />
            Show sidebar by default
          </label>
        </div>
        <div class="modal-footer">
          <button class="modal-btn modal-primary">Save</button>
        </div>
      </div>`;
    document.body.appendChild(modal);

    const closeBtn = modal.querySelector('.modal-close') as HTMLButtonElement;
    const saveBtn = modal.querySelector('.modal-primary') as HTMLButtonElement;
    const themeSelect = modal.querySelector('.modal-theme') as HTMLSelectElement;
    const sidebarCheckbox = modal.querySelector('.modal-sidebar') as HTMLInputElement;
    const zoomSelect = modal.querySelector('.modal-zoom') as HTMLSelectElement;

    const close = (): void => { modal.remove(); };
    closeBtn.addEventListener('click', close);
    modal.querySelector('.modal-backdrop')?.addEventListener('click', close);

    saveBtn.addEventListener('click', () => {
      this.preferences.defaultZoom = parseFloat(zoomSelect.value);
      this.preferences.theme = themeSelect.value as 'dark' | 'light';
      this.preferences.showSidebar = sidebarCheckbox.checked;

      if (themeSelect.value === 'light') {
        document.documentElement.style.setProperty('--bg-primary', '#f5f5f5');
        document.documentElement.style.setProperty('--bg-secondary', '#ffffff');
        document.documentElement.style.setProperty('--bg-tertiary', '#e8e8e8');
        document.documentElement.style.setProperty('--bg-surface', '#f0f0f0');
        document.documentElement.style.setProperty('--text-primary', '#1a1a2e');
        document.documentElement.style.setProperty('--text-secondary', '#555570');
        document.documentElement.style.setProperty('--text-muted', '#8888a0');
        document.documentElement.style.setProperty('--border', '#d0d0e0');
        document.documentElement.style.setProperty('--border-light', '#c0c0d0');
        document.documentElement.style.setProperty('--shadow', 'rgba(0, 0, 0, 0.1)');
      } else {
        document.documentElement.style.setProperty('--bg-primary', '#1e1e2e');
        document.documentElement.style.setProperty('--bg-secondary', '#2a2a3e');
        document.documentElement.style.setProperty('--bg-tertiary', '#353550');
        document.documentElement.style.setProperty('--bg-surface', '#303045');
        document.documentElement.style.setProperty('--text-primary', '#e0e0f0');
        document.documentElement.style.setProperty('--text-secondary', '#a0a0c0');
        document.documentElement.style.setProperty('--text-muted', '#6a6a8a');
        document.documentElement.style.setProperty('--border', '#404060');
        document.documentElement.style.setProperty('--border-light', '#505070');
        document.documentElement.style.setProperty('--shadow', 'rgba(0, 0, 0, 0.3)');
      }

      this.statusBar.setStatus('Preferences saved');
      close();
    });
  }

  undo(): void {
    if (this.history.undo()) {
      this.refreshAnnotationOverlay();
      this.statusBar.setStatus('Undo');
    }
  }

  redo(): void {
    if (this.history.redo()) {
      this.refreshAnnotationOverlay();
      this.statusBar.setStatus('Redo');
    }
  }

  private handleAnnotationSelect(id: string | null): void {
    this.selectedAnnotationId = id;
    if (id && this.annotationManager) {
      const ann = this.annotationManager.getAnnotation(id);
      if (ann && !(ann as any)._imported) {
        this.sidebar.setSelectedAnnotationStyle(ann);
        return;
      }
    }
    this.sidebar.setSelectedAnnotationStyle(null);
  }

  private applySelectedAnnotationStylePatch(patch: {
    color?: string;
    opacity?: number;
    width?: number;
    lineEndings?: [string, string];
    strokeStyle?: 'solid' | 'dashed' | 'dotted';
    dashArray?: number[] | null;
    caretSymbol?: 'None' | 'P';
  }): void {
    const id = this.selectedAnnotationId;
    if (!id || !this.annotationManager) return;
    const cur = this.annotationManager.getAnnotation(id);
    if (!cur) return;
    const update: Record<string, any> = {};
    if (patch.color !== undefined) update.color = patch.color;
    if (patch.opacity !== undefined) update.opacity = patch.opacity;

    // Merge any borderStyle changes into one new object so we don't mutate cur.
    if (patch.width !== undefined || patch.strokeStyle !== undefined || patch.dashArray !== undefined) {
      const next: any = { ...(cur.borderStyle ?? { style: 'solid', width: 1 }) };
      if (patch.width !== undefined) next.width = patch.width;
      if (patch.strokeStyle !== undefined) next.style = patch.strokeStyle;
      if (patch.dashArray !== undefined) {
        if (patch.dashArray === null) delete next.dashArray;
        else next.dashArray = patch.dashArray;
      }
      update.borderStyle = next;
    }

    if (patch.lineEndings !== undefined) {
      update.lineEndings = patch.lineEndings;
    }
    if (patch.caretSymbol !== undefined) {
      update.caretSymbol = patch.caretSymbol;
    }
    if (Object.keys(update).length === 0) return;
    this.annotationManager.updateAnnotation(id, update);
    this.isDirty = true;
    this.refreshAnnotationOverlay();
  }

  /**
   * Update `annotation.contents` for the selected annotation. Used by the
   * Edit panel's Label input — primarily for the fileattachment glyph,
   * which falls back to the filename when contents is empty.
   */
  private applySelectedAnnotationLabel(label: string): void {
    const id = this.selectedAnnotationId;
    if (!id || !this.annotationManager) return;
    this.annotationManager.updateAnnotation(id, { contents: label });
    this.isDirty = true;
    this.refreshAnnotationOverlay();
  }

  private handleAnnotationGeometryChange(id: string, rect: { x: number; y: number; width: number; height: number }, extra?: { lineCoordinates?: { x1: number; y1: number; x2: number; y2: number } }): void {
    if (!this.annotationManager) return;
    const a = this.annotationManager.getAnnotation(id);
    if (!a) return;
    const update: Record<string, any> = { rect };

    // Endpoint-handle drag supplies authoritative line coords directly,
    // so honour them and skip the proportional remap below.
    if (extra?.lineCoordinates) {
      update.lineCoordinates = extra.lineCoordinates;
    } else {
      // For everything else, build an affine map from the old rect to the
      // new rect and apply it to the type-specific geometry. Pure
      // translation falls out as sx = sy = 1.
      const oldRect = a.rect;
      const sx = (oldRect.width || 0) === 0 ? 1 : rect.width / oldRect.width;
      const sy = (oldRect.height || 0) === 0 ? 1 : rect.height / oldRect.height;
      const remap = (p: { x: number; y: number }) => ({
        x: rect.x + (p.x - oldRect.x) * sx,
        y: rect.y + (p.y - oldRect.y) * sy,
      });

      if (a.type === 'line' && a.lineCoordinates) {
        const lc = a.lineCoordinates;
        const p1 = remap({ x: lc.x1, y: lc.y1 });
        const p2 = remap({ x: lc.x2, y: lc.y2 });
        update.lineCoordinates = { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
      } else if ((a.type === 'polygon' || a.type === 'polyline') && a.vertices) {
        update.vertices = a.vertices.map(remap);
      } else if (a.type === 'ink' && a.inkPaths) {
        update.inkPaths = a.inkPaths.map((path) => path.map(remap));
      }
    }

    this.annotationManager.updateAnnotation(id, update);
    this.isDirty = true;
    this.refreshAnnotationOverlay();
  }

  deleteSelectedAnnotation(): void {
    if (!this.annotationManager || !this.selectedAnnotationId) return;
    const id = this.selectedAnnotationId;
    const snapshot = { ...this.annotationManager.getAnnotation(id)! };
    const cmd = {
      label: 'Delete annotation',
      do: () => {
        this.annotationManager!.removeAnnotation(snapshot.id);
        if (this.selectedAnnotationId === snapshot.id) {
          this.selectedAnnotationId = null;
          this.viewer.selectAnnotation(null);
        }
        this.refreshAnnotationOverlay();
        this.isDirty = true;
      },
      undo: () => {
        (this.annotationManager as any).annotations.set(snapshot.id, { ...snapshot });
        this.refreshAnnotationOverlay();
      },
    };
    this.history.push(cmd, true);
  }

  private notePopup: HTMLDivElement | null = null;
  private notePopupAnnotationId: string | null = null;

  openNotePopup(annotationId: string, pageIndex: number): void {
    this.closeNotePopup();
    const am = this.annotationManager;
    if (!am) return;
    const a = am.getAnnotation(annotationId);
    if (!a || a.type !== 'note') return;

    this.notePopupAnnotationId = annotationId;
    const popup = document.createElement('div');
    popup.className = 'note-popup';

    const textarea = document.createElement('textarea');
    textarea.className = 'note-popup-textarea';
    textarea.value = a.contents || '';
    textarea.placeholder = 'Type your note...';

    const btnRow = document.createElement('div');
    btnRow.className = 'note-popup-buttons';

    const saveBtn = document.createElement('button');
    saveBtn.className = 'note-popup-btn note-popup-save';
    saveBtn.textContent = 'Save';

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'note-popup-btn note-popup-delete';
    deleteBtn.textContent = 'Delete';

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'note-popup-btn note-popup-cancel';
    cancelBtn.textContent = 'Cancel';

    btnRow.appendChild(saveBtn);
    btnRow.appendChild(deleteBtn);
    btnRow.appendChild(cancelBtn);
    popup.appendChild(textarea);
    popup.appendChild(btnRow);
    document.body.appendChild(popup);

    // Position near the note icon
    const wrappers = document.querySelectorAll('.page-wrapper');
    const wrapper = wrappers[pageIndex];
    if (wrapper) {
      const noteIcon = wrapper.querySelector(`[data-annotation-id="${annotationId}"]`);
      if (noteIcon) {
        const iconRect = noteIcon.getBoundingClientRect();
        popup.style.left = `${Math.min(iconRect.right + 4, window.innerWidth - 260)}px`;
        popup.style.top = `${iconRect.top}px`;
      }
    }

    saveBtn.addEventListener('click', () => {
      this.saveNote(popup, textarea.value);
    });
    deleteBtn.addEventListener('click', () => {
      this.deleteSelectedAnnotationById(annotationId);
      this.closeNotePopup();
    });
    cancelBtn.addEventListener('click', () => this.closeNotePopup());
    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeNotePopup();
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        this.saveNote(popup, textarea.value);
      }
    });

    this.notePopup = popup;
    textarea.focus();
  }

  private saveNote(popup: HTMLDivElement, contents: string): void {
    const id = this.notePopupAnnotationId;
    if (!id || !this.annotationManager) return;
    this.annotationManager.updateAnnotation(id, { contents });
    this.refreshAnnotationOverlay();
    this.isDirty = true;
    this.closeNotePopup();
  }

  closeNotePopup(): void {
    if (this.notePopup) {
      this.notePopup.remove();
      this.notePopup = null;
      this.notePopupAnnotationId = null;
    }
  }

  private freeTextEditor: HTMLTextAreaElement | null = null;
  private freeTextAnnotationId: string | null = null;

  openFreeTextEditor(annotationId: string, pageIndex: number): void {
    this.closeFreeTextEditor();
    const am = this.annotationManager;
    if (!am) return;
    const a = am.getAnnotation(annotationId);
    if (!a || a.type !== 'freetext') return;

    this.freeTextAnnotationId = annotationId;
    const wrappers = document.querySelectorAll('.page-wrapper');
    const wrapper = wrappers[pageIndex];
    if (!wrapper) return;

    const textarea = document.createElement('textarea');
    textarea.className = 'freetext-editor';
    textarea.value = a.contents || '';
    textarea.placeholder = 'Type text...';

    // Use the same scale and page dimensions as the annotation layer
    const scale = this.scale;
    const dim = this.viewer.getPageDimensions(pageIndex);
    const rect = a.rect;
    const cssX = rect.x * scale;
    const cssY = (dim.height - rect.y - rect.height) * scale;
    const cssW = rect.width * scale;
    const cssH = rect.height * scale;
    textarea.style.left = `${cssX}px`;
    textarea.style.top = `${cssY}px`;
    textarea.style.width = `${Math.max(cssW, 100)}px`;
    textarea.style.height = `${Math.max(cssH, 24)}px`;
    textarea.style.fontSize = `${12 * scale}px`;

    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeFreeTextEditor();
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.saveFreeText();
      }
    });
    textarea.addEventListener('blur', () => {
      // Small delay to allow click events on toolbar to fire first
      setTimeout(() => {
        if (this.freeTextEditor === textarea) this.saveFreeText();
      }, 150);
    });

    wrapper.querySelector('.annotation-overlay')?.appendChild(textarea);
    this.freeTextEditor = textarea;
    textarea.focus();
  }

  private saveFreeText(): void {
    if (!this.freeTextEditor || !this.freeTextAnnotationId || !this.annotationManager) return;
    const text = this.freeTextEditor.value.trim();
    if (!text) {
      this.annotationManager.removeAnnotation(this.freeTextAnnotationId);
    } else {
      this.annotationManager.updateAnnotation(this.freeTextAnnotationId, { contents: text });
    }
    this.isDirty = true;
    this.closeFreeTextEditor();
    this.refreshAnnotationOverlay();
  }

  closeFreeTextEditor(): void {
    if (this.freeTextEditor) {
      this.freeTextEditor.remove();
      this.freeTextEditor = null;
      this.freeTextAnnotationId = null;
    }
  }

  deleteSelectedAnnotationById(id: string): void {
    if (!this.annotationManager) return;
    const snapshot = { ...this.annotationManager.getAnnotation(id)! };
    const cmd = {
      label: 'Delete annotation',
      do: () => {
        this.annotationManager!.removeAnnotation(snapshot.id);
        if (this.selectedAnnotationId === snapshot.id) {
          this.selectedAnnotationId = null;
          this.viewer.selectAnnotation(null);
        }
        this.refreshAnnotationOverlay();
        this.isDirty = true;
      },
      undo: () => {
        (this.annotationManager as any).annotations.set(snapshot.id, { ...snapshot });
        this.refreshAnnotationOverlay();
      },
    };
    this.history.push(cmd, true);
  }

  setSelectedAnnotationColor(color: string): void {
    if (!this.annotationManager || !this.selectedAnnotationId) return;
    const a = this.annotationManager.getAnnotation(this.selectedAnnotationId);
    if (!a) return;
    const oldColor = a.color;
    const id = a.id;
    const cmd = {
      label: 'Recolor annotation',
      do: () => {
        this.annotationManager!.updateAnnotation(id, { color });
        this.refreshAnnotationOverlay();
        this.isDirty = true;
      },
      undo: () => {
        this.annotationManager!.updateAnnotation(id, { color: oldColor });
        this.refreshAnnotationOverlay();
      },
    };
    this.history.push(cmd, true);
  }

  async goToBookmark(b: { title: string; _raw?: any }): Promise<void> {
    const raw = b._raw;
    if (!raw || !this.pdfjsDoc) return;
    let dest = raw.dest;
    if (typeof dest === 'string') {
      dest = await this.pdfjsDoc.getDestination(dest);
    }
    if (!Array.isArray(dest) || dest.length === 0) return;
    try {
      const pageIndex = await this.pdfjsDoc.getPageIndex(dest[0]);
      this.goToPage(pageIndex);
    } catch (e) {
      console.error('Failed to resolve bookmark dest', e);
    }
  }

  prevPage(): void {
    this.goToPage(this.currentPage - 1);
  }

  nextPage(): void {
    this.goToPage(this.currentPage + 1);
  }

  toggleSidebar(): void {
    this.sidebarVisible = !this.sidebarVisible;
    this.sidebar.toggle(this.sidebarVisible);
  }

  toggleSearch(): void {
    this.searchBar.toggle();
  }

  async search(query: string, options?: { caseSensitive?: boolean; wholeWord?: boolean }): Promise<void> {
    if (!query) {
      this.searchResults = [];
      this.viewer.setSearchHighlights([]);
      this.searchBar.setResults([]);
      this.statusBar.setStatus('Ready');
      return;
    }
    this.searchResults = await this.textExtractor.search(query, options);
    this.currentSearchIndex = 0;
    this.searchBar.setResults(
      this.searchResults.map((r) => ({ pageIndex: r.pageIndex, text: r.text }))
    );
    this.viewer.setSearchHighlights(
      this.searchResults.map((r, i) => ({
        pageIndex: r.pageIndex,
        rects: r.rects,
        current: i === this.currentSearchIndex,
      }))
    );
    if (this.searchResults.length > 0) {
      this.goToPage(this.searchResults[0].pageIndex);
    }
    this.statusBar.setStatus(`Found ${this.searchResults.length} results`);
  }

  jumpToSearchResult(direction: 1 | -1): void {
    if (this.searchResults.length === 0) return;
    this.currentSearchIndex =
      (this.currentSearchIndex + direction + this.searchResults.length) % this.searchResults.length;
    const result = this.searchResults[this.currentSearchIndex];
    this.viewer.setSearchHighlights(
      this.searchResults.map((r, i) => ({
        pageIndex: r.pageIndex,
        rects: r.rects,
        current: i === this.currentSearchIndex,
      }))
    );
    this.goToPage(result.pageIndex);
  }

  private onPageChanged(index: number): void {
    this.currentPage = index;
    this.pageNavBar.update({ currentPage: index + 1 });
    this.sidebar.setActivePage(index);
  }

  private onScaleChanged(scale: number): void {
    this.scale = scale;
    this.viewer.setZoomDisplay(scale);
    this.pageNavBar.update({ scale });
  }
}
