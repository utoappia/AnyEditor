export interface PDFDocumentInfo {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
  creationDate: Date | null;
  modificationDate: Date | null;
  pageCount: number;
  pdfVersion: string;
  isEncrypted: boolean;
  isLinearized: boolean;
  fileSize: number;
}

export interface PDFPageInfo {
  index: number;
  width: number;
  height: number;
  rotation: number;
  label: string | null;
}

export type AnnotationType =
  | 'highlight'
  | 'underline'
  | 'strikethrough'
  | 'squiggly'
  | 'freetext'
  | 'note'
  | 'ink'
  | 'stamp'
  | 'square'
  | 'circle'
  | 'line'
  | 'polygon'
  | 'polyline'
  | 'redact'
  | 'link'
  | 'popup'
  | 'caret'
  | 'fileattachment';

export interface Annotation {
  id: string;
  type: AnnotationType;
  pageIndex: number;
  rect: { x: number; y: number; width: number; height: number };
  color: string;
  opacity: number;
  contents: string;
  author: string;
  createdAt: Date;
  modifiedAt: Date;
  quadPoints?: number[][];
  inkPaths?: Array<Array<{ x: number; y: number }>>;
  /**
   * /BS Border Style dictionary (ISO 32000-2 §12.5.4 Table 167).
   * `'dotted'` is our internal extension (PDF spec has no /S name for it);
   * it's persisted as /S /D with a width-derived dash array.
   * `dashArray` carries the literal /D entry for *custom* dashed patterns
   * (e.g. from imported PDFs); for our own `'dashed'` and `'dotted'`
   * defaults the renderer/writer derives the pattern from `width` so
   * changing width keeps the visual proportions intact.
   */
  borderStyle?: { width: number; style: 'solid' | 'dashed' | 'dotted' | 'beveled' | 'inset' | 'underline'; dashArray?: number[] };
  interiorColor?: string;
  vertices?: Array<{ x: number; y: number }>;
  /** Line annotation /L entry — actual start and end points in PDF user-space */
  lineCoordinates?: { x1: number; y1: number; x2: number; y2: number };
  lineEndings?: [string, string];
  /** Stamp annotation /Name entry (e.g. "Approved", "Draft", "Confidential") */
  stampName?: string;
  /** Caret annotation /Sy entry: "P" = paragraph, "None" = no caret symbol */
  caretSymbol?: 'P' | 'None';
  /** FileAttachment /FS — indirect reference (PDFRef) to a file specification dict */
  fileSpec?: any;
  /** FileAttachment /Name — icon: "Graph", "PushPin", "Paperclip", "Tag" */
  attachmentIcon?: 'Graph' | 'PushPin' | 'Paperclip' | 'Tag';
  /**
   * Renderer-side hint: the filename of the attached file. Mirrored from the
   * underlying /FS Filespec /F so the on-page icon and tooltip can show a
   * meaningful label without needing to resolve the file-spec ref each draw.
   */
  attachmentFileName?: string;
  /** Markup annotation /CreationDate (§12.5.6.2 Table 172) */
  creationDate?: Date;
  /** Markup annotation /Subj subject string (§12.5.6.2) */
  subject?: string;
  /** Markup annotation /IRT in-reply-to annotation id (§12.5.6.2) */
  inReplyTo?: string;
  /** Markup annotation /RT reply type: 'R' (reply) or 'Group' (§12.5.6.2) */
  replyType?: 'R' | 'Group';
  /** Text annotation /State + /StateModel for Marked/Review state model (§12.5.6.3) */
  state?: 'Marked' | 'Unmarked' | 'Accepted' | 'Rejected' | 'Cancelled' | 'Completed' | 'None';
  stateModel?: 'Marked' | 'Review';
}

export type FormFieldType =
  | 'text'
  | 'textArea'
  | 'checkbox'
  | 'radio'
  | 'dropdown'
  | 'listbox'
  | 'button'
  | 'signature'
  | 'staticText'
  | 'image'
  | 'rect'
  | 'sectionBox';

export interface FormField {
  id: string;
  name: string;
  type: FormFieldType;
  value: string | boolean | string[];
  pageIndex: number;
  rect: { x: number; y: number; width: number; height: number };
  required: boolean;
  readOnly: boolean;
  options?: string[];
  maxLength?: number;
  /** AcroForm /Ff bit 25 (Comb) — when true with maxLength set, the field
   *  is divided into MaxLen equally-spaced character cells (each cell holds
   *  one glyph). The page draws the dividing lines; the renderer must keep
   *  the input transparent and use letter-spacing so typed glyphs land in
   *  the cell centres. ISO 32000-2 §12.7.5.3, Table 230. */
  comb?: boolean;
  defaultValue?: string | boolean | string[];
  /**
   * For radio groups: per-option widget rectangles (one per /Kids widget).
   * Aligned with `options[]` by index. When present, the renderer should
   * draw one input per widget at its specific rect rather than packing all
   * options into the field's primary rect.
   */
  radioWidgetRects?: Array<{ x: number; y: number; width: number; height: number }>;
  /** Optional caption to draw to the left of the input (XFA fields). */
  caption?: string;
  /** Caption reserve width in PDF points (XFA fields). */
  captionReserve?: number;
  /** CSS color string for caption/text (XFA fields). */
  fontColor?: string;
  /** Font size in PDF points (XFA fields). */
  fontSizePt?: number;
  /** XFA-specific: render with table-cell-style borders (1px black). */
  cellBorder?: boolean;
  /**
   * Per-edge visibility from XFA <border><edge presence="..."/>. Order:
   * top, right, bottom, left. When set, FormLayer applies border-{side}
   * for each visible edge (others are border-{side}: none).
   */
  edges?: { top: boolean; right: boolean; bottom: boolean; left: boolean };
  /** Font typeface from XFA <font typeface="...">. */
  typeface?: string;
  /** Font weight from XFA <font weight="bold">. */
  fontWeight?: string;
  /** Paragraph horizontal align (left|center|right|justify). */
  hAlign?: string;
  /** Paragraph vertical align (top|middle|bottom). */
  vAlign?: string;
  /** Per-side margin insets in PDF points. */
  marginPt?: { top: number; right: number; bottom: number; left: number };
  /** Caption-specific font size (XFA caption can be smaller than data). */
  captionFontSizePt?: number;
  captionTypeface?: string;
  captionFontWeight?: string;
  captionColor?: string;
  captionHAlign?: string;
  captionVAlign?: string;
  captionMarginRightPt?: number;
  /** When set on a button, clicking it opens this embedded-file attachment.
   *  Used for XFA row-attachment buttons whose `<event>` script reads the
   *  bound dataset's Filename and looks it up in the PDF's /Names tree. */
  attachmentFilename?: string;
  /** XFA <submit> click action — when set on a button, clicking should
   *  trigger the corresponding submission flow (e.g. mailto: opens an
   *  email composer with the PDF attached). */
  submitAction?: { target: string; format: string };
  /** Action attached to the field's widget (/A) — fires on click for
   *  button widgets. Used for AcroForm Reset / Submit / URI / JS. */
  widgetAction?: FormFieldAction;
  /** Validate script (/AA /V) that fires when the field's value
   *  changes. Captured here so the renderer can run it client-side. */
  validateAction?: FormFieldAction;
  /** Format script (/AA /F) — formats the field's display value. */
  formatAction?: FormFieldAction;
  /** Keystroke script (/AA /K) — filters input as the user types. */
  keystrokeAction?: FormFieldAction;
  /** Calculate script (/AA /C) — re-computes when other fields change. */
  calculateAction?: FormFieldAction;
  /** True when a /Hide action has hidden this field. The renderer
   *  skips drawing hidden fields. */
  hidden?: boolean;
  /** Hybrid XFA: keep the input background transparent always so the
   *  pdfjs-rendered page artwork (cell labels drawn INSIDE the field
   *  rect — e.g. CRA TD1 "Last name" header) stays visible behind the
   *  typed value. Without this, our opaque-on-focus background hides
   *  the labels. */
  transparentBg?: boolean;
  /** /Ff bit 14 — text only, mask glyphs as bullets. ISO 32000-2 §12.7.5.3. */
  password?: boolean;
  /** /Ff bit 19 — combo only; permit free-text entry not in /Opt list. */
  editable?: boolean;
  /** /Ff bit 15 — radio only; suppress click-to-deselect on the
   *  currently-selected button. ISO 32000-2 §12.7.5.2.3. */
  noToggleToOff?: boolean;
  /** /Ff bit 26 (button) — sibling radio widgets sharing an export
   *  value should toggle together as a unit. */
  radiosInUnison?: boolean;
  /** /TU — alternate field name shown by viewers as a tooltip
   *  (also exposed to AT/screen-readers). ISO 32000-2 §12.7.4.2. */
  tooltip?: string;
  /** Widget /MK Appearance Characteristics dict. Each colour is a
   *  CSS string parsed from the spec's [g], [r,g,b], or [c,m,y,k]
   *  arrays. Captions belong on push-button widgets only. */
  mkBackground?: string;
  mkBorder?: string;
  mkCaption?: string;
  mkRolloverCaption?: string;
  mkDownCaption?: string;
  /** /Ff bit 23 (text or choice) — when true, browsers must NOT
   *  underline misspellings inside this field. */
  spellCheck?: boolean;
  /** /Ff bit 24 (text only) — clip overflow instead of allowing
   *  the user to scroll/wrap past the visible area. */
  noScroll?: boolean;
  /** /Ff bit 26 (text only) — value is XHTML rich text held in /RV
   *  rather than plain text in /V. */
  richText?: boolean;
  /** /RV rich text value (XHTML fragment) when richText is set. */
  richValue?: string;
  /** /Ff bit 20 (choice) — option list arrives sorted alphabetically
   *  in the file. The renderer should not re-sort. */
  sortOptions?: boolean;
  /** /Ff bit 27 (choice) — Calculate scripts run on every option
   *  selection, not just on commit. */
  commitOnSelChange?: boolean;
  /** Widget /BS border style. Width in points; style codes per
   *  ISO 32000-2 §12.5.4 Table 167:
   *    'S' solid, 'D' dashed, 'B' beveled, 'I' inset, 'U' underline. */
  widgetBorder?: { width: number; style: 'S' | 'D' | 'B' | 'I' | 'U'; dash?: number[] };
  /** When set on a signature field, indicates that the document has been
   *  signed and shows the signer info inline instead of the "Click to
   *  sign" placeholder. Filled by app code after reading the catalog's
   *  /AcroForm signature dictionary. */
  signedBy?: {
    name: string;
    date?: string;
    reason?: string;
  };
}

export type FormFieldAction =
  | { type: 'ResetForm'; fields: string[]; exclude: boolean }
  | { type: 'SubmitForm'; url: string; flags: number }
  | { type: 'URI'; uri: string }
  | { type: 'Named'; name: string }
  | { type: 'JavaScript'; code: string }
  | { type: 'GoTo'; dest: any; pageIndex?: number; x?: number; y?: number; zoom?: number }
  | { type: 'Hide'; targets: string[]; hide: boolean }
  | { type: 'Unknown'; subtype: string };

export interface Bookmark {
  id: string;
  title: string;
  pageIndex: number;
  children: Bookmark[];
  isOpen: boolean;
  dest?: { x: number; y: number; zoom: number | null };
}

export interface TextSelection {
  pageIndex: number;
  text: string;
  rects: Array<{ x: number; y: number; width: number; height: number }>;
}

export interface SearchResult {
  pageIndex: number;
  matchIndex: number;
  text: string;
  rects: Array<{ x: number; y: number; width: number; height: number }>;
}

export interface ViewportSize {
  width: number;
  height: number;
  scale: number;
}

export interface PageRenderOptions {
  scale: number;
  rotation: number;
  background?: string;
  renderAnnotations?: boolean;
  renderForms?: boolean;
}

export interface SecurityPermissions {
  printing: boolean;
  modifying: boolean;
  copying: boolean;
  annotating: boolean;
  fillingForms: boolean;
  contentAccessibility: boolean;
  documentAssembly: boolean;
  highQualityPrint: boolean;
}
