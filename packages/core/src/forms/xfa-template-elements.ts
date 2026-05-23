/**
 * Typed property interfaces for XFA template elements per §17.
 *
 * Each interface corresponds to one or more template element types and
 * captures the spec-defined attributes for that element. These are used
 * as the `properties` record on `XfaTemplateNode`.
 *
 * Types that have a one-to-one mapping with a template element are
 * named directly (e.g. `BorderProps` for `<border>`). Types that apply
 * to multiple elements are prefixed with their category.
 *
 * §17 defines ~50 distinct element types; this module covers all of them
 * through ~20 interfaces grouped by category.
 */

import type { XfaMeasurement, XfaMeasurementUnit } from './xfa-types';

// ---------------------------------------------------------------------------
// §2.2.7 — Border
// ---------------------------------------------------------------------------

export interface XfaBorderProps {
  /** Edge children. When fewer than 4, last is reused for remaining sides. */
  edges?: XfaEdgeDef[];
  /** Corner children. */
  corners?: XfaCornerDef[];
  /** Background fill. */
  fill?: XfaFillDef;
  /** Hand (used for alternating-row borders). */
  hand?: 'right' | 'left' | 'even' | 'odd';
}

export interface XfaEdgeDef {
  presence?: 'visible' | 'hidden' | 'invisible' | 'inactive';
  stroke?: 'solid' | 'dashed' | 'dotted' | 'dash-dot' | 'dash-dot-dot'
    | 'embossed' | 'etched' | 'lowered' | 'raised' | 'thin' | 'thick' | 'none';
  color?: string;
  thickness?: string;
  radius?: string;
  cap?: 'butt' | 'round' | 'square';
  join?: 'miter' | 'round' | 'bevel';
}

export interface XfaCornerDef {
  presence?: 'visible' | 'hidden' | 'invisible' | 'inactive';
  radius?: string;
  color?: string;
}

export type XfaFillType = 'solid' | 'stipple' | 'linear' | 'radial' | 'none';

export interface XfaFillDef {
  type?: XfaFillType;
  color?: string;
}

// ---------------------------------------------------------------------------
// §2.2.7 — Margin / Padding
// ---------------------------------------------------------------------------

export interface XfaMarginProps {
  topInset?: string;
  bottomInset?: string;
  leftInset?: string;
  rightInset?: string;
}

export interface XfaPaddingProps {
  topInset?: string;
  bottomInset?: string;
  leftInset?: string;
  rightInset?: string;
}

// ---------------------------------------------------------------------------
// §2.4 — Font / Para
// ---------------------------------------------------------------------------

export interface XfaFontProps {
  typeface?: string;
  fontFamily?: string;
  size?: string;
  baselineShift?: string;
  letterSpacing?: string;
  lineThrough?: string;
  overline?: string;
  underline?: string;
  weight?: string | number;
  posture?: 'normal' | 'italic';
}

export interface XfaParaProps {
  hAlign?: 'left' | 'center' | 'right' | 'justify' | 'justifyAll' | 'radix';
  vAlign?: 'top' | 'middle' | 'bottom';
  spaceAbove?: string;
  spaceBelow?: string;
  textIndent?: string;
  marginLeft?: string;
  marginRight?: string;
  tabStops?: string;
  lineHeight?: string;
  widows?: string;
  orphans?: string;
  hyphenate?: string;
}

// ---------------------------------------------------------------------------
// §2.1.4 — Container layout
// ---------------------------------------------------------------------------

export type XfaLayout = 'position' | 'lr-tb' | 'rl-tb' | 'tb' | 'rl-row' | 'row' | 'table';

export interface XfaContainerProps {
  layout?: XfaLayout;
  h?: string;
  w?: string;
  x?: string;
  y?: string;
  minH?: string;
  maxH?: string;
  minW?: string;
  maxW?: string;
  columnWidths?: string;
  columnCount?: string;
  allowPageBreaks?: string;
  mergeMode?: 'consumeData' | 'matchTemplate';
  restoreState?: 'auto' | 'manual';
  overflow?: string;
}

// ---------------------------------------------------------------------------
// §2.1.3 — Field
// ---------------------------------------------------------------------------

export interface XfaFieldProps {
  contentType?: string;
  maxChars?: string;
  multiLine?: string;
  hScrollPolicy?: 'auto' | 'off' | 'on';
  vScrollPolicy?: 'auto' | 'off' | 'on';
}

// ---------------------------------------------------------------------------
// §6 — Occur
// ---------------------------------------------------------------------------

export interface XfaOccurProps {
  initial?: string;
  min?: string;
  max?: string;
}

// ---------------------------------------------------------------------------
// §4.4 — Bind
// ---------------------------------------------------------------------------

export interface XfaBindProps {
  ref?: string;
  match?: 'dataRef' | 'globalRef' | 'none' | 'picture';
  picture?: string;
  dataType?: string;
  relevant?: string;
}

// ---------------------------------------------------------------------------
// §10.2 — Calculate / Validate / Format
// ---------------------------------------------------------------------------

export interface XfaCalculateProps {
  override?: string;
  script?: string;
  language?: string;
}

export interface XfaValidateProps {
  nullTest?: 'error' | 'warning' | 'disabled';
  scriptTest?: string;
  pictureTest?: string;
  formatTest?: string;
  message?: string;
}

export interface XfaFormatProps {
  picture?: string;
}

// ---------------------------------------------------------------------------
// §2.1.3 — Caption / Assist
// ---------------------------------------------------------------------------

export interface XfaCaptionProps {
  reserve?: string;
  placement?: 'left' | 'right' | 'top' | 'bottom' | 'inline';
}

export interface XfaAssistProps {
  toolTip?: string;
  speak?: string;
  accessKey?: string;
  role?: string;
}

export interface XfaMessageProps {
  message?: string;
  severity?: string;
}

// ---------------------------------------------------------------------------
// Value / Items
// ---------------------------------------------------------------------------

export interface XfaValueProps {
  override?: string;
  /** Raw text content for simple values. */
  text?: string;
  /** Content type when the value contains typed data. */
  contentType?: string;
  /** For image/exData: the URI or base64 content. */
  href?: string;
}

export interface XfaItemsProps {
  preserve?: string;
  forceN?: string;
  relevant?: string;
}

// ---------------------------------------------------------------------------
// UI subtypes (§2.1.5)
// ---------------------------------------------------------------------------

export interface XfaUiProps {
  access?: 'open' | 'readOnly' | 'protected' | 'nonInteractive';
  accessKey?: string;
  placeholder?: string;
}

export interface XfaChoiceListUiProps extends XfaUiProps {
  open?: string;
}

// ---------------------------------------------------------------------------
// §2.1.3 — Draw
// ---------------------------------------------------------------------------

export interface XfaDrawProps {
  anchorType?: 'para' | 'subform' | 'template';
  x?: string;
  y?: string;
  w?: string;
  h?: string;
}

export interface XfaTextDrawProps extends XfaDrawProps {
  contentType?: string;
}

// ---------------------------------------------------------------------------
// §7 — Break / Keep / Bookend / Overflow
// ---------------------------------------------------------------------------

export interface XfaBreakProps {
  targetType?: string;
  startX?: string;
  startY?: string;
  bookend?: string;
  overflowTarget?: string;
}

export interface XfaKeepProps {
  together?: string;
  layout?: string;
}

export interface XfaBookendProps {
  leader?: string;
  trailer?: string;
}

export interface XfaOverflowProps {
  target?: string;
  leader?: string;
  trailer?: string;
  overflow?: string;
  minH?: string;
  maxH?: string;
}

// ---------------------------------------------------------------------------
// §12 — Barcode
// ---------------------------------------------------------------------------

export interface XfaBarcodeProps {
  type?: string;
  charEncoding?: string;
  data?: string;
  dataPrep?: string;
  checksum?: string;
  startChar?: string;
  endChar?: string;
  wideNarrowRatio?: string;
  printCheckDigit?: string;
  showError?: string;
  truncate?: string;
}

// ---------------------------------------------------------------------------
// §13 — Submit / Reset / Print / SignData / Execute / Connect
// ---------------------------------------------------------------------------

export interface XfaSubmitProps {
  format?: string;
  target?: string;
  encoding?: string;
  method?: string;
  embedPDF?: string;
  xdpContent?: string;
}

export interface XfaResetProps {
  target?: string;
}

export interface XfaPrintProps {
  printerName?: string;
  copies?: string;
  pageRange?: string;
  duplex?: string;
  shrinkToFit?: string;
}

export interface XfaSignDataProps {
  target?: string;
  operation?: string;
  offset?: string;
  total?: string;
  lock?: string;
}

export interface XfaExecuteProps {
  connection?: string;
  executeType?: string;
}

export interface XfaConnectProps {
  contentType?: string;
  operation?: string;
}

// ---------------------------------------------------------------------------
// §2.1.6 — Script / Variables
// ---------------------------------------------------------------------------

export interface XfaScriptProps {
  contentType?: string;
  runAt?: string;
}

export interface XfaVariablesProps {}

// ---------------------------------------------------------------------------
// §2.1.9 — Extras / Desc
// ---------------------------------------------------------------------------

export interface XfaExtrasProps {}

export interface XfaDescProps {
  name?: string;
  contentType?: string;
}

// ---------------------------------------------------------------------------
// §2.1.8 — Position / Medium
// ---------------------------------------------------------------------------

export interface XfaPositionProps {
  x?: string;
  y?: string;
}

export interface XfaMediumProps {
  size?: string;
  orientation?: string;
  short?: string;
  long?: string;
  imagingBBox?: string;
}

// ---------------------------------------------------------------------------
// §14 — Traversal
// ---------------------------------------------------------------------------

export interface XfaTraversalProps {
  ref?: string;
  operation?: string;
}

// ---------------------------------------------------------------------------
// §8 — Area / PageArea / PageSet / ContentArea
// ---------------------------------------------------------------------------

export interface XfaAreaProps {
  name?: string;
  x?: string;
  y?: string;
  w?: string;
  h?: string;
  relevant?: string;
}

export interface XfaPageAreaProps {
  id?: string;
  page?: string;
  number?: string;
  pos?: string;
}

export interface XfaPageSetProps {
  name?: string;
  relation?: string;
  relevant?: string;
  occurrence?: string;
}

export interface XfaContentAreaProps {
  x?: string;
  y?: string;
  w?: string;
  h?: string;
  relevant?: string;
}

// ---------------------------------------------------------------------------
// §9 — SubformSet / Proto
// ---------------------------------------------------------------------------

export interface XfaSubformSetProps {
  name?: string;
  relation?: string;
  relevant?: string;
  occurrence?: string;
  state?: string;
}

export interface XfaProtoProps {
  name?: string;
  use?: string;
  usehref?: string;
}

// ---------------------------------------------------------------------------
// §2.1.3 — Template (root)
// ---------------------------------------------------------------------------

export interface XfaTemplateProps {
  xmlns?: string;
  version?: string;
  baseProfile?: string;
  designerVersion?: string;
  encryptionLevel?: string;
}

// ---------------------------------------------------------------------------
// §5.3 — exObject
// ---------------------------------------------------------------------------

export interface XfaExObjectProps {
  id?: string;
  contentType?: string;
  use?: string;
  usehref?: string;
  relevant?: string;
}

// ---------------------------------------------------------------------------
// Element registry — maps tagName → { domType, knownAttrs }
// ---------------------------------------------------------------------------

/**
 * Describes a template element for the parser registry.
 */
export interface ElementDescriptor {
  /** The XML tag name (lowercase, namespace prefix stripped). */
  tagName: string;
  /** SOM DOM type identifier. */
  domType: string;
  /** Known attribute names to extract into properties. */
  attributes: string[];
}

/**
 * Registry of all template element types. The parser uses this to
 * determine the domType and which attributes to extract for each element
 * it encounters.
 *
 * Elements not in this registry are still parsed (all their attributes are
 * captured into `properties`), but they receive `domType: 'unknown'`.
 */
export const ELEMENT_REGISTRY: ElementDescriptor[] = [
  // Root
  { tagName: 'template', domType: 'template', attributes: ['xmlns', 'version', 'baseProfile', 'designerVersion', 'encryptionLevel'] },

  // Containers (§2.1.4)
  { tagName: 'subform', domType: 'subform', attributes: ['name', 'layout', 'locale', 'mergeMode', 'restoreState', 'allowPageBreaks', 'h', 'w', 'x', 'y', 'minH', 'maxH', 'minW', 'maxW', 'columnWidths', 'columnCount', 'overflow', 'relevant', 'access', 'presence', 'traverse', 'use', 'usehref', 'state'] },
  { tagName: 'subformset', domType: 'subformSet', attributes: ['name', 'relation', 'relevant', 'occurrence', 'state'] },
  { tagName: 'area', domType: 'area', attributes: ['name', 'x', 'y', 'w', 'h', 'relevant'] },
  { tagName: 'pagearea', domType: 'pageArea', attributes: ['name', 'id', 'page', 'number', 'pos', 'span'] },
  { tagName: 'pageset', domType: 'pageSet', attributes: ['name', 'relation', 'relevant', 'occurrence'] },
  { tagName: 'contentarea', domType: 'contentArea', attributes: ['x', 'y', 'w', 'h', 'relevant'] },

  // Fields (§2.1.3)
  { tagName: 'field', domType: 'field', attributes: ['name', 'access', 'presence', 'h', 'w', 'x', 'y', 'minH', 'maxH', 'minW', 'maxW', 'contentType', 'maxChars', 'multiLine', 'hScrollPolicy', 'vScrollPolicy', 'relevant', 'traverse', 'use', 'usehref', 'locale'] },
  { tagName: 'exclgroup', domType: 'exclGroup', attributes: ['name', 'access', 'presence', 'relevant', 'traverse', 'layout'] },

  // Draw (§2.1.5.1)
  { tagName: 'draw', domType: 'draw', attributes: ['name', 'x', 'y', 'w', 'h', 'anchorType', 'contentType', 'access', 'presence', 'relevant', 'use', 'usehref'] },
  { tagName: 'line', domType: 'line', attributes: ['x1', 'y1', 'x2', 'y2', 'hand', 'stroke', 'color', 'thickness', 'cap', 'join'] },
  { tagName: 'rectangle', domType: 'rectangle', attributes: ['x', 'y', 'w', 'h', 'corner', 'edges', 'fill', 'stroke', 'use', 'usehref', 'relevant'] },
  { tagName: 'arc', domType: 'arc', attributes: ['x', 'y', 'w', 'h', 'hand', 'edgestroke', 'startAngle', 'openingAngle', 'stroke', 'color', 'thickness'] },
  { tagName: 'text', domType: 'text', attributes: ['name', 'x', 'y', 'w', 'h', 'contentType', 'maxChars', 'multiLine', 'access', 'presence', 'relevant', 'use', 'usehref'] },

  // Value / Caption / Items
  { tagName: 'value', domType: 'value', attributes: ['override', 'text', 'contentType', 'href', 'rawValue', 'saveFormat'] },
  { tagName: 'caption', domType: 'caption', attributes: ['reserve', 'placement', 'presence', 'name'] },
  { tagName: 'assist', domType: 'assist', attributes: ['toolTip', 'speak', 'accessKey', 'role'] },
  { tagName: 'items', domType: 'items', attributes: ['preserve', 'forceN', 'relevant', 'name'] },
  { tagName: 'desc', domType: 'desc', attributes: ['name', 'contentType'] },
  { tagName: 'message', domType: 'message', attributes: ['message', 'severity'] },
  { tagName: 'exdata', domType: 'exData', attributes: ['contentType', 'name', 'href', 'relevant', 'use', 'usehref'] },

  // Binding
  { tagName: 'bind', domType: 'bind', attributes: ['ref', 'match', 'picture', 'dataType', 'relevant'] },
  { tagName: 'binditems', domType: 'bindItems', attributes: ['ref', 'connection', 'name', 'labelRef'] },

  // Logic
  { tagName: 'calculate', domType: 'calculate', attributes: ['override', 'script', 'language', 'relevant'] },
  { tagName: 'validate', domType: 'validate', attributes: ['nullTest', 'scriptTest', 'pictureTest', 'formatTest', 'message', 'severity'] },
  { tagName: 'format', domType: 'format', attributes: ['picture', 'nullType', 'relevant'] },

  // Layout control
  { tagName: 'occur', domType: 'occur', attributes: ['initial', 'min', 'max'] },
  { tagName: 'break', domType: 'break', attributes: ['before', 'after', 'targetType', 'startX', 'startY', 'bookend', 'overflowTarget'] },
  { tagName: 'breakbefore', domType: 'breakBefore', attributes: ['targetType', 'startX', 'startY', 'overflowTarget'] },
  { tagName: 'breakafter', domType: 'breakAfter', attributes: ['targetType', 'startX', 'startY', 'bookend', 'overflowTarget'] },
  { tagName: 'keep', domType: 'keep', attributes: ['together', 'layout', 'relevant'] },
  { tagName: 'bookend', domType: 'bookend', attributes: ['leader', 'trailer'] },
  { tagName: 'overflow', domType: 'overflow', attributes: ['target', 'leader', 'trailer', 'overflow', 'minH', 'maxH'] },

  // Border / Margin / Padding / Font / Para
  { tagName: 'border', domType: 'border', attributes: ['hand', 'presence'] },
  { tagName: 'edge', domType: 'edge', attributes: ['cap', 'presence', 'stroke', 'thickness', 'color'] },
  { tagName: 'margin', domType: 'margin', attributes: ['topInset', 'bottomInset', 'leftInset', 'rightInset'] },
  { tagName: 'padding', domType: 'padding', attributes: ['topInset', 'bottomInset', 'leftInset', 'rightInset'] },
  { tagName: 'font', domType: 'font', attributes: ['typeface', 'fontFamily', 'size', 'baselineShift', 'letterSpacing', 'lineThrough', 'overline', 'underline', 'weight', 'posture'] },
  { tagName: 'para', domType: 'para', attributes: ['hAlign', 'vAlign', 'spaceAbove', 'spaceBelow', 'textIndent', 'marginLeft', 'marginRight', 'tabStops', 'lineHeight', 'widows', 'orphans', 'hyphenate', 'preserve'] },

  // UI subtypes
  { tagName: 'ui', domType: 'ui', attributes: ['access', 'accessKey', 'placeholder', 'presence'] },
  { tagName: 'textedit', domType: 'textEdit', attributes: ['multiLine', 'maxChars', 'hScrollPolicy', 'vScrollPolicy', 'autoFit'] },
  { tagName: 'datetimeedit', domType: 'dateTimeEdit', attributes: ['h', 'w', 'x', 'y'] },
  { tagName: 'numericedit', domType: 'numericEdit', attributes: ['fracDigits', 'leadDigits', 'locale'] },
  { tagName: 'passwordedit', domType: 'passwordEdit', attributes: ['size', 'passwordChar'] },
  { tagName: 'imageedit', domType: 'imageEdit', attributes: ['data', 'href', 'aspect', 'size', 'transferEncoding'] },
  { tagName: 'choiceList', domType: 'choiceList', attributes: ['open', 'commitOn', 'autoFit'] },
  { tagName: 'checkbutton', domType: 'checkButton', attributes: ['shape', 'size', 'mark'] },
  { tagName: 'button', domType: 'button', attributes: ['highlight', 'href', 'transition'] },
  { tagName: 'barcode', domType: 'barcode', attributes: ['type', 'charEncoding', 'data', 'dataPrep', 'checksum', 'startChar', 'endChar', 'wideNarrowRatio', 'printCheckDigit', 'showError', 'truncate'] },
  { tagName: 'signature', domType: 'signature', attributes: ['type', 'ignoreDataGroups', 'defaultState'] },
  { tagName: 'lock', domType: 'lock', attributes: ['ref', 'field', 'action', 'type'] },
  { tagName: 'defaultui', domType: 'defaultUi', attributes: [] },

  // Actions
  { tagName: 'submit', domType: 'submit', attributes: ['format', 'target', 'encoding', 'method', 'embedPDF', 'xdpContent'] },
  { tagName: 'print', domType: 'print', attributes: ['printerName', 'copies', 'pageRange', 'duplex', 'shrinkToFit'] },
  { tagName: 'reset', domType: 'reset', attributes: ['target'] },
  { tagName: 'signdata', domType: 'signData', attributes: ['target', 'operation', 'offset', 'total', 'lock'] },
  { tagName: 'execute', domType: 'execute', attributes: ['connection', 'executeType'] },
  { tagName: 'connect', domType: 'connect', attributes: ['contentType', 'operation'] },

  // Scripting
  { tagName: 'script', domType: 'script', attributes: ['contentType', 'runAt', 'name'] },
  { tagName: 'event', domType: 'event', attributes: ['activity', 'name', 'ref'] },
  { tagName: 'setproperty', domType: 'setProperty', attributes: ['ref', 'target'] },

  // Variables / Extras
  { tagName: 'variables', domType: 'variables', attributes: ['script', 'calculate', 'validate', 'initialize', 'ready'] },
  { tagName: 'extras', domType: 'extras', attributes: [] },
  { tagName: 'proto', domType: 'proto', attributes: ['name', 'use', 'usehref'] },

  // Layout
  { tagName: 'position', domType: 'position', attributes: ['x', 'y', 'presence'] },
  { tagName: 'medium', domType: 'medium', attributes: ['size', 'orientation', 'short', 'long', 'imagingBBox'] },
  { tagName: 'traversal', domType: 'traversal', attributes: ['ref', 'operation'] },
  { tagName: 'lockdocument', domType: 'lockDocument', attributes: [] },

  // exObject
  { tagName: 'exobject', domType: 'exObject', attributes: ['id', 'contentType', 'use', 'usehref', 'relevant'] },
  { tagName: 'manifest', domType: 'manifest', attributes: ['name', 'action'] },
  { tagName: 'increment', domType: 'increment', attributes: ['name'] },
];
