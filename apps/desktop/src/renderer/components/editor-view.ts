/**
 * Per-tab editor contract. The application's tab strip, content host,
 * and cross-window detach all talk to tabs through this interface —
 * anything format-specific lives behind it.
 *
 * To add a new file format:
 *   1. Implement this interface (own DOM, own state, own bytes).
 *   2. Register your view in {@link createEditorViewForFile} (app.ts).
 *
 * Existing implementations: {@link PDFEditorView}, {@link ImageEditorView}.
 */
export interface EditorView {
  /** Root element. Add this to a host to mount the view; remove it to unmount. */
  readonly element: HTMLElement;

  /** Original filename basename (e.g. "report.pdf"). Used for tab dedupe. */
  readonly fileName: string;

  /** Absolute path on disk, if the source had one. */
  readonly filePath?: string;

  /**
   * Friendly tab label. May differ from {@link fileName} — e.g. a PDF
   * with `/Info /Title` will return the title rather than the bare
   * filename.
   */
  getDisplayName(): string;

  /**
   * Bytes representing the current document state. For pristine tabs
   * this is the on-disk file; for views that bake edits into the
   * file format (e.g. images cropped client-side), it's the edited
   * version. PDF views always return the original encrypted bytes
   * verbatim — pdf-lib's `save()` mangles XFA + encryption — and
   * carry user edits separately in the snapshot.
   */
  getBytes(): Uint8Array;

  /** Whether the user has made edits not reflected in the on-disk file. */
  isDirty(): boolean;

  /**
   * Capture per-view state to ship across windows on tab tear-out.
   * For PDFs: form values, XFA values, annotations, viewport.
   * For images: maybe zoom / pan / rotation.
   * Trivial views can return `null`.
   *
   * The receiver must be the same view type — snapshots are not
   * portable across formats.
   */
  getSnapshot(): unknown;

  /**
   * Apply a snapshot received from a detached tab. Called after
   * {@link load} so the view is fully constructed. Implementations
   * should silently ignore snapshots of the wrong shape.
   */
  applySnapshot(snapshot: unknown): Promise<void> | void;

  /**
   * Initial load of file bytes. Called once after construction. The
   * view is responsible for getting itself into a renderable state
   * (parsing, decoding, rendering first frame, etc.).
   */
  load(bytes: Uint8Array): Promise<void>;

  /**
   * Cleanup before the tab is closed and the view is dropped.
   * Detach the element if it's mounted, cancel any in-flight async,
   * release rendered canvases, etc. Idempotent.
   */
  dispose(): void;

  // ---- Optional viewer commands ----
  // These are wired to menus + keyboard shortcuts at the App level.
  // A view that doesn't make sense for a given command just omits
  // it; the App's dispatch logic checks `view.cmd?.()`.

  /** Zoom controls. Image views map these to image scale; PDFs map
   *  them to viewer scale. */
  zoomIn?(): void;
  zoomOut?(): void;
  setZoom?(scale: number): void;
  fitWidth?(): void;
  fitPage?(): void;

  /** Page navigation (PDFs and other paginated formats). Implementations
   *  may interpret `pageIndex` as 0-based; ImageEditorView omits these. */
  goToPage?(pageIndex: number): void;
  prevPage?(): void;
  nextPage?(): void;
  firstPage?(): void;
  lastPage?(): void;

  /** File I/O at the viewer level. `save` overwrites the source file
   *  when possible; `saveAs` prompts. */
  save?(): Promise<void>;
  saveAs?(): Promise<void>;
  print?(): Promise<void>;

  /** Search affordance (in-document find). Toggle the search bar, etc. */
  toggleSearch?(): void;

  /** Annotation/markup tool selection (PDF-only today). */
  setTool?(tool: string): void;

  /** Rotation (PDF page-level rotate; image global rotate). */
  rotateCW?(): void;
  rotateCCW?(): void;
}

/**
 * Nullary commands an {@link EditorView} may expose. Keyed on the
 * subset of {@link EditorView} methods that take no arguments, so the
 * App can dispatch a string-named menu/keyboard event to the active
 * view without resorting to `any` casts.
 */
export type ViewCommand =
  | 'zoomIn'
  | 'zoomOut'
  | 'fitWidth'
  | 'fitPage'
  | 'prevPage'
  | 'nextPage'
  | 'firstPage'
  | 'lastPage'
  | 'save'
  | 'saveAs'
  | 'print'
  | 'toggleSearch'
  | 'rotateCW'
  | 'rotateCCW';
