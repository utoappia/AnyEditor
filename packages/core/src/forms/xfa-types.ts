/**
 * XFA type definitions — the central type system for the XFA subsystem.
 *
 * Every other XFA module imports from here. The types model the XFA 3.3
 * specification (Adobe XFA 3.3, Jan 09 2012) at the level of abstraction
 * needed for read + edit + display of XFA forms in a PDF editor.
 */

// ---------------------------------------------------------------------------
// §1.1 — XFA version
// ---------------------------------------------------------------------------

/** Known XFA template-schema version identifiers. */
export type XfaVersion = '2.5' | '2.8' | '3.0' | '3.1' | '3.2' | '3.3';

/** Current implementation target. */
export const XFA_VERSION: XfaVersion = '3.3';

// ---------------------------------------------------------------------------
// §1.8 — Form classification
// ---------------------------------------------------------------------------

/**
 * Form classification per §1.8 and §9.
 *
 * - `dynamic`    — template contains at least one growable subform
 *                  (`occur/@max != 1`) or uses flowed layout.
 * - `static`     — fixed layout, no growable subforms.
 * - `interactive` — static XFAF (XFA widgets over PDF background).
 * - `print-only` — template has no interactive fields.
 */
export type XfaFormKind = 'dynamic' | 'static' | 'interactive' | 'print-only';

// ---------------------------------------------------------------------------
// §2.3 — Content types
// ---------------------------------------------------------------------------

/**
 * XFA content type identifiers per §2.3.
 * Used in `<value><contentType>`, `<bind>`, and data-type validation.
 */
export type XfaContentType =
  | 'text' | 'integer' | 'decimal' | 'float'
  | 'date' | 'time' | 'dateTime'
  | 'boolean' | 'exData' | 'image'
  | 'overflow' | 'positioned';

// ---------------------------------------------------------------------------
// §2.2 — Measurements
// ---------------------------------------------------------------------------

/** Absolute measurement units per §2.2.3. */
export type XfaMeasurementUnit = 'in' | 'pt' | 'cm' | 'mm' | 'px' | 'em';

/**
 * Parsed measurement value. The `pt` field is the canonical form — all
 * layout calculations use points internally.
 */
export interface XfaMeasurement {
  /** Raw numeric value from the attribute (e.g. 1.5 for `"1.5in"`). */
  value: number;
  /** Unit suffix (e.g. 'in'). */
  unit: XfaMeasurementUnit;
  /** Canonical value in points (1 pt = 1/72 inch). */
  pt: number;
}

// ---------------------------------------------------------------------------
// Universal properties (§2.1.2)
// ---------------------------------------------------------------------------

/** Visibility / presence per §2.7.17. */
export type XfaPresence = 'visible' | 'hidden' | 'invisible' | 'inactive';

/** Access restriction per §2.6. */
export type XfaAccess = 'open' | 'readOnly' | 'protected' | 'nonInteractive';

/** Traversal control per §14 (§2.1.2.3). */
export type XfaTraverse = 'false' | 'true' | 'next' | 'prev';

/**
 * Universal container properties per §2.1.2 — applicable to every
 * template node (`subform`, `field`, `draw`, `area`, etc.).
 */
export interface XfaUniversalProps {
  name?: string;
  locale?: string;
  relevant?: string[];
  use?: string;
  usehref?: string;
  presence?: XfaPresence;
  access?: XfaAccess;
  traverse?: XfaTraverse;
}

// ---------------------------------------------------------------------------
// §3 — DOM types (template element identifiers)
// ---------------------------------------------------------------------------

/**
 * XFA template element tags mapped to SOM DOM types per §3.5.
 * Covers all 60+ element types from §17.
 */
export type XfaDomType =
  | 'template' | 'subform' | 'subformSet' | 'field' | 'draw' | 'exclGroup'
  | 'area' | 'pageArea' | 'pageSet' | 'contentArea'
  | 'variables' | 'scripts' | 'proto'
  | 'occur' | 'keep' | 'break' | 'breakBefore' | 'breakAfter'
  | 'bookend' | 'overflow' | 'leader' | 'trailer'
  | 'bind' | 'bindItems' | 'calculate' | 'validate' | 'format' | 'message'
  | 'assist' | 'caption' | 'items' | 'value' | 'ui'
  | 'border' | 'edge' | 'margin' | 'padding' | 'para' | 'font'
  | 'submit' | 'print' | 'reset' | 'signData'
  | 'connect' | 'execute' | 'script' | 'event'
  | 'extras' | 'desc' | 'setProperty'
  | 'line' | 'rectangle' | 'arc' | 'text'
  | 'image' | 'imageEdit' | 'textEdit' | 'dateTimeEdit'
  | 'numericEdit' | 'passwordEdit' | 'choiceList'
  | 'checkButton' | 'button' | 'barcode' | 'signature'
  | 'position' | 'medium' | 'manifest' | 'traversal' | 'lock'
  | 'exObject' | 'defaultUi' | 'imageEdit'
  | 'unknown';

// ---------------------------------------------------------------------------
// §17 — Template DOM tree
// ---------------------------------------------------------------------------

/**
 * A single node in the parsed XFA template DOM.
 *
 * Properties are split into `universal` (common to all elements) and
 * `properties` (element-specific, populated by per-type parsers).
 */
export interface XfaTemplateNode {
  /** SOM DOM type identifier. */
  domType: XfaDomType;
  /** Original XML tag name (namespace prefix stripped). */
  tagName: string;
  /** All XML attributes from the element. */
  attributes: Record<string, string>;
  /** Ordered child nodes. */
  children: XfaTemplateNode[];
  /** Parent node (null for root). */
  parent: XfaTemplateNode | null;
  /** Resolved universal properties. */
  universal: XfaUniversalProps;
  /** Element-specific properties (populated by per-type parsers). */
  properties: Record<string, any>;
  /** Source offset in the original template XML (for error reporting). */
  sourceOffset: number;
  /** Source length in the original template XML. */
  sourceLength: number;
}

/**
 * The full parsed XFA template DOM.
 */
export interface XfaTemplateDom {
  /** XFA version detected from the template namespace. */
  version: XfaVersion | null;
  /** Root `<template>` node. */
  root: XfaTemplateNode;
  /** Fast name → nodes lookup for SOM resolution. */
  nameIndex: Map<string, XfaTemplateNode[]>;
}

// ---------------------------------------------------------------------------
// Border / color types (§2.2.7)
// ---------------------------------------------------------------------------

export type XfaColorSpace = 'SRGB' | 'RGB' | 'CMYK' | 'GRAY';

export interface XfaColor {
  value: number;
  cSpace?: XfaColorSpace;
}

export type XfaStroke =
  | 'solid' | 'dashed' | 'dotted' | 'dash-dot' | 'dash-dot-dot'
  | 'embossed' | 'etched' | 'lowered' | 'raised' | 'thin' | 'thick' | 'none';

export interface XfaEdge {
  presence?: XfaPresence;
  stroke?: XfaStroke;
  color?: XfaColor;
  thickness?: XfaMeasurement;
  radius?: XfaMeasurement;
  cap?: 'butt' | 'round' | 'square';
  join?: 'miter' | 'round' | 'bevel';
}

export interface XfaCorner {
  presence?: XfaPresence;
  radius?: XfaMeasurement;
  color?: XfaColor;
}

export interface XfaBorderProps {
  edges?: XfaEdge[];
  corners?: XfaCorner[];
  fill?: XfaColor;
  presence?: XfaPresence;
  hand?: 'right' | 'left' | 'even' | 'odd';
}

// ---------------------------------------------------------------------------
// Font / para types (§2.4)
// ---------------------------------------------------------------------------

export type XfaTextAlign = 'left' | 'center' | 'right' | 'justify' | 'justifyAll' | 'radix';
export type XfaVerticalAlign = 'top' | 'middle' | 'bottom';

export interface XfaFontProps {
  typeface?: string;
  fontFamily?: string;
  size?: XfaMeasurement;
  baselineShift?: XfaMeasurement;
  letterSpacing?: XfaMeasurement;
  lineThrough?: number;
  overline?: number;
  underline?: number;
  weight?: string | number;
  posture?: 'normal' | 'italic';
}

export interface XfaParaProps {
  hAlign?: XfaTextAlign;
  vAlign?: XfaVerticalAlign;
  spaceAbove?: XfaMeasurement;
  spaceBelow?: XfaMeasurement;
  textIndent?: XfaMeasurement;
  marginLeft?: XfaMeasurement;
  marginRight?: XfaMeasurement;
  tabStops?: string;
  lineHeight?: XfaMeasurement;
  widows?: number;
  orphans?: number;
  hyphenate?: boolean;
}

// ---------------------------------------------------------------------------
// Layout types (§2.1.4, §7, §8)
// ---------------------------------------------------------------------------

export type XfaLayout =
  | 'position' | 'lr-tb' | 'rl-tb' | 'tb' | 'rl-row' | 'row' | 'table';

export interface XfaContainerProps {
  layout?: XfaLayout;
  h?: XfaMeasurement;
  w?: XfaMeasurement;
  x?: XfaMeasurement;
  y?: XfaMeasurement;
  minH?: XfaMeasurement;
  maxH?: XfaMeasurement;
  minW?: XfaMeasurement;
  maxW?: XfaMeasurement;
  columnWidths?: string;
  columnCount?: number;
  allowPageBreaks?: boolean;
  mergeMode?: 'consumeData' | 'matchTemplate';
  restoreState?: 'auto' | 'manual';
}

// ---------------------------------------------------------------------------
// Field types (§2.1.3)
// ---------------------------------------------------------------------------

export interface XfaFieldProps {
  contentType?: XfaContentType;
  maxChars?: number;
  multiLine?: boolean;
  hScrollPolicy?: 'auto' | 'off' | 'on';
  vScrollPolicy?: 'auto' | 'off' | 'on';
}

// ---------------------------------------------------------------------------
// Occur types (§6)
// ---------------------------------------------------------------------------

export interface XfaOccurProps {
  initial?: number;
  min?: number;
  max?: number; // -1 = unbounded
}

// ---------------------------------------------------------------------------
// Bind types (§4.4)
// ---------------------------------------------------------------------------

export type XfaBindMatch = 'dataRef' | 'globalRef' | 'none' | 'picture';

export interface XfaBindProps {
  ref?: string;
  match?: XfaBindMatch;
  picture?: string;
  dataType?: string;
}

// ---------------------------------------------------------------------------
// Event types (§10, §11)
// ---------------------------------------------------------------------------

export type XfaEventType =
  | 'initialize' | 'ready' | 'docReady' | 'indexChange'
  | 'calculate' | 'validate' | 'format'
  | 'mouseEnter' | 'mouseLeave' | 'mouseDown' | 'mouseUp'
  | 'click' | 'enter' | 'exit' | 'change' | 'focus' | 'blur';

export type XfaScriptLanguage = 'formcalc' | 'javascript';

// ---------------------------------------------------------------------------
// Submit types (§13)
// ---------------------------------------------------------------------------

export type XfaSubmitFormat = 'xfa' | 'xml' | 'xdp' | 'pdf' | 'formdata';
export type XfaSubmitMethod = 'post' | 'get';
export type XfaSubmitEncoding = 'UTF-8' | 'UTF-16' | 'ISO-8859-1';

// ---------------------------------------------------------------------------
// Connection types (§20)
// ---------------------------------------------------------------------------

export type XfaConnectionType = 'soap' | 'http' | 'webservice';

// ---------------------------------------------------------------------------
// Layout box (§8)
// ---------------------------------------------------------------------------

export interface XfaLayoutBox {
  node: XfaTemplateNode;
  x: number;
  y: number;
  width: number;
  height: number;
  margin: { top: number; right: number; bottom: number; left: number };
  padding: { top: number; right: number; bottom: number; left: number };
  border: { top: number; right: number; bottom: number; left: number };
  children: XfaLayoutBox[];
  overflowed: boolean;
  pageBreak: boolean;
}

// ---------------------------------------------------------------------------
// Data DOM (§4.1)
// ---------------------------------------------------------------------------

export interface XfaDataNode {
  tagName: string;
  attributes: Record<string, string>;
  textContent: string;
  children: XfaDataNode[];
  parent: XfaDataNode | null;
  sourceStart: number;
  sourceEnd: number;
  modified: boolean;
}

// ---------------------------------------------------------------------------
// Validation / calculation results
// ---------------------------------------------------------------------------

export interface XfaValidationResult {
  valid: boolean;
  message?: string;
  severity?: 'error' | 'warning';
}

// ---------------------------------------------------------------------------
// Config (§18)
// ---------------------------------------------------------------------------

export interface XfaPresentConfig {
  defaultLocale?: string;
  fonts?: Array<{ name: string; src: string }>;
  messageCatalog?: string;
  window?: { type?: string; x?: number; y?: number; w?: number; h?: number; title?: string };
}

export interface XfaPdfConfig {
  version?: string;
  adobeExtensionLevel?: number;
  linearized?: boolean;
  tagged?: boolean;
  compress?: boolean;
  xdc?: string;
}

export interface XfaAgentConfig {
  scriptTimeout?: number;
  maxMemory?: number;
  warningMode?: 'messageBox' | 'console' | 'silent';
}

// ---------------------------------------------------------------------------
// Signature (§16)
// ---------------------------------------------------------------------------

export interface XfaSignatureSpec {
  name: string;
  targetType?: 'data' | 'template' | 'form' | 'datasets';
  lock?: string;
  ref?: string;
}
