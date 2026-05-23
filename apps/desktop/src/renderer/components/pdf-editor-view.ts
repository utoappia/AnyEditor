import { Sidebar } from './sidebar';
import { PDFViewer } from './pdf-viewer';
import { StatusBar, PageNavBar } from './status-bar';
import { SearchBar } from './search-bar';
import { History } from '../history';
import type { EditorView } from './editor-view';
import { PDFDocumentModel } from '@anyeditor/core';
import type {
  AnnotationManager,
  FormManager,
  XfaManager,
  AttachmentManager,
  PageLabels,
  SearchResult,
} from '@anyeditor/core';

/**
 * The PDF-shaped {@link EditorView}: assembles the sidebar, viewer,
 * status bar, page-nav bar, and search bar into one root element and
 * routes per-tab state through them.
 *
 * Today this is a fairly thin assembler — the heavy PDF lifting still
 * lives in the App class. The fields {@link bytes} / {@link dirty} /
 * {@link snapshot} are written by the App as it loads + edits the
 * document, and the {@link EditorView} accessors read them back out.
 * Future phases will pull more state in.
 */

/** Per-PDF state ferried across windows on tab tear-out. */
export interface PDFSnapshot {
  currentPage?: number;
  scale?: number;
  formFieldValues?: Record<string, string | boolean | string[]>;
  xfaFieldValues?: Record<string, string>;
  annotations?: any[];
  isDirty?: boolean;
}

export interface PDFEditorViewCallbacks {
  sidebar: ConstructorParameters<typeof Sidebar>[0];
  viewer: ConstructorParameters<typeof PDFViewer>[0];
  searchBar: ConstructorParameters<typeof SearchBar>[0];
  pageNavBar: ConstructorParameters<typeof PageNavBar>[0];
  /** Called once with the sidebar resize handle so the App can attach
   *  its pointermove-based drag-resize logic to it. */
  onResizeHandle?(handle: HTMLElement): void;
  /** Called when the view is asked to load fresh bytes. The App owns
   *  the parse + render pipeline today, so the view just forwards. */
  onLoad?(view: PDFEditorView, bytes: Uint8Array): Promise<void>;
  /** Called when a snapshot from another window's tab arrives. The
   *  App applies it against its document/managers. */
  onApplySnapshot?(view: PDFEditorView, snapshot: PDFSnapshot): Promise<void>;
  /** Called when the App wants to read the live snapshot for detach.
   *  Returns the current per-document state without mutating it. */
  onBuildSnapshot?(view: PDFEditorView): PDFSnapshot;
  /** Viewer-level command callbacks. App provides the implementations;
   *  the EditorView interface methods on PDFEditorView call back here.
   *  Phase 3 boundary — eventually these move onto the view too. */
  commands?: {
    zoomIn?(): void;
    zoomOut?(): void;
    setZoom?(scale: number): void;
    fitWidth?(): void;
    fitPage?(): void;
    goToPage?(pageIndex: number): void;
    prevPage?(): void;
    nextPage?(): void;
    firstPage?(): void;
    lastPage?(): void;
    save?(): Promise<void>;
    saveAs?(): Promise<void>;
    print?(): Promise<void>;
    toggleSearch?(): void;
    setTool?(tool: string): void;
    rotateCW?(): void;
    rotateCCW?(): void;
  };
}

export class PDFEditorView implements EditorView {
  element: HTMLElement;
  viewer: PDFViewer;
  sidebar: Sidebar;
  statusBar: StatusBar;
  pageNavBar: PageNavBar;
  searchBar: SearchBar;

  /** Set by the App when the file is loaded — used for the tab strip
   *  and inter-window dedupe. */
  fileName: string = '';
  filePath?: string;
  /** Friendly label — PDF `/Info /Title` if present, else fileName. */
  displayName: string = '';
  /** Original on-disk bytes. For PDFs we always send these verbatim
   *  across windows (encryption + XFA fidelity); edits ride alongside
   *  in the snapshot. */
  bytes: Uint8Array = new Uint8Array(0);
  /** Whether the user has made edits since load. */
  dirty: boolean = false;

  // ---- Per-document state (Phase 2: moved off App) ----
  /** pdf-lib document model — parses/serializes the PDF byte layout. */
  documentModel: PDFDocumentModel = new PDFDocumentModel();
  /** pdfjs document — rendering + text extraction. */
  pdfjsDoc: any = null;
  annotationManager: AnnotationManager | null = null;
  formManager: FormManager | null = null;
  xfaManager: XfaManager | null = null;
  attachmentManager: AttachmentManager | null = null;
  pageLabels: PageLabels | null = null;
  /** Bytes most recently passed to the renderer/security layer
   *  (post-decrypt, in some flows). Distinct from {@link bytes}
   *  which always holds the original on-disk file. */
  currentPdfBytes: Uint8Array | null = null;
  /** Path to the file on disk, if loaded from one. Mirrors
   *  {@link filePath} but kept separate to preserve the previous
   *  App-side semantics around save target. */
  currentFilePath: string | null = null;
  pageCount: number = 0;
  currentPage: number = 0;
  scale: number = 1.0;

  // Per-document interaction state
  selectedAnnotationId: string | null = null;
  searchResults: SearchResult[] = [];
  currentSearchIndex: number = 0;
  formFieldVisibilityOverrides: Map<string, boolean> = new Map();
  pendingAttachmentRect: { x: number; y: number; width: number; height: number } | null = null;
  /** Per-document undo/redo stack. Each tab has its own — Cmd+Z in
   *  one PDF doesn't undo changes in another. */
  history: History = new History();

  private callbacks: PDFEditorViewCallbacks;
  private disposed = false;

  constructor(callbacks: PDFEditorViewCallbacks) {
    this.callbacks = callbacks;
    this.element = document.createElement('div');
    this.element.className = 'pdf-editor-view';

    this.searchBar = new SearchBar(callbacks.searchBar);

    const mainArea = document.createElement('div');
    mainArea.className = 'main-area';

    this.sidebar = new Sidebar(callbacks.sidebar);
    mainArea.appendChild(this.sidebar.element);

    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'sidebar-resize-handle';
    mainArea.appendChild(resizeHandle);
    callbacks.onResizeHandle?.(resizeHandle);

    this.viewer = new PDFViewer(callbacks.viewer);
    mainArea.appendChild(this.viewer.element);

    const firstScroll = this.viewer.element.querySelector('.viewer-scroll');
    if (firstScroll) {
      this.viewer.element.insertBefore(this.searchBar.element, firstScroll);
    } else {
      this.viewer.element.appendChild(this.searchBar.element);
    }

    this.element.appendChild(mainArea);

    this.statusBar = new StatusBar();
    this.sidebar.element.appendChild(this.statusBar.element);

    this.pageNavBar = new PageNavBar(callbacks.pageNavBar);
    this.viewer.element.appendChild(this.pageNavBar.element);
  }

  // ---- EditorView interface ----

  getDisplayName(): string {
    return this.displayName || this.fileName;
  }

  getBytes(): Uint8Array {
    return this.bytes;
  }

  isDirty(): boolean {
    return this.dirty;
  }

  getSnapshot(): PDFSnapshot {
    return this.callbacks.onBuildSnapshot?.(this) ?? {};
  }

  async applySnapshot(snapshot: unknown): Promise<void> {
    if (!snapshot || typeof snapshot !== 'object') return;
    await this.callbacks.onApplySnapshot?.(this, snapshot as PDFSnapshot);
  }

  async load(bytes: Uint8Array): Promise<void> {
    this.bytes = bytes;
    await this.callbacks.onLoad?.(this, bytes);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.element.remove();
  }

  // ---- Optional EditorView commands (delegated to App via callbacks) ----

  zoomIn(): void { this.callbacks.commands?.zoomIn?.(); }
  zoomOut(): void { this.callbacks.commands?.zoomOut?.(); }
  setZoom(scale: number): void { this.callbacks.commands?.setZoom?.(scale); }
  fitWidth(): void { this.callbacks.commands?.fitWidth?.(); }
  fitPage(): void { this.callbacks.commands?.fitPage?.(); }
  goToPage(pageIndex: number): void { this.callbacks.commands?.goToPage?.(pageIndex); }
  prevPage(): void { this.callbacks.commands?.prevPage?.(); }
  nextPage(): void { this.callbacks.commands?.nextPage?.(); }
  firstPage(): void { this.callbacks.commands?.firstPage?.(); }
  lastPage(): void { this.callbacks.commands?.lastPage?.(); }
  async save(): Promise<void> { await this.callbacks.commands?.save?.(); }
  async saveAs(): Promise<void> { await this.callbacks.commands?.saveAs?.(); }
  async print(): Promise<void> { await this.callbacks.commands?.print?.(); }
  toggleSearch(): void { this.callbacks.commands?.toggleSearch?.(); }
  setTool(tool: string): void { this.callbacks.commands?.setTool?.(tool); }
  rotateCW(): void { this.callbacks.commands?.rotateCW?.(); }
  rotateCCW(): void { this.callbacks.commands?.rotateCCW?.(); }
}
