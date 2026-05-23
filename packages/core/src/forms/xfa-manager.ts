/**
 * XFA (XML Forms Architecture) read + edit support.
 *
 * Status of XFA in modern PDF
 *   PDF 2.0 (ISO 32000-2:2020) deprecated XFA in Annex K. The format is
 *   no longer normative; conforming readers aren't required to render it.
 *   Real-world LiveCycle / Acrobat-authored forms still use it heavily,
 *   though, so we provide minimal viewing + editing as a usability layer
 *   on top of the rest of the toolkit.
 *
 * What this module supports
 *   - Locate the `/AcroForm /XFA` entry as either:
 *       (a) a stream whose body is the full xdp:xdp packet, OR
 *       (b) an array of named-packet pairs
 *           [ (xdp:xdp) N R (config) N R (template) N R … ].
 *     pdf-lib sometimes can't surface /XFA when a linearization-hint xref
 *     resolves a stale /AcroForm. As a fallback we scan the raw PDF bytes
 *     for the `/XFA[…]` array literal and parse the refs ourselves.
 *   - Decode + decompress the named packets we care about: `template`,
 *     `datasets`, and (read-only) `config` / `localeSet`.
 *   - Parse the template XML to enumerate every `<field>` element with
 *     its name, caption, ui subtype, default value, and dataset binding
 *     path. Subform nesting is tracked so binding paths resolve.
 *   - Read the current value of each field from `<xfa:datasets><xfa:data>`.
 *   - Write a new value back into the datasets DOM and re-emit a fresh
 *     xfa:datasets stream that pdf-lib re-saves.
 *
 * What this module deliberately does NOT do
 *   - FormCalc / JavaScript scripting. XFA scripts run on field events
 *     (initialize / change / calculate / validate). We treat the form
 *     as static data.
 *   - Layout. XFA `layout="tb"` subforms compute positions at runtime
 *     from the data — there is no fixed bbox per field. We surface
 *     fields as a flat list rather than positional overlays.
 *   - Connection-set / data binding to external XSDs.
 *   - Digital signature interactions inside XFA (the signature widget
 *     is exposed but we don't sign it).
 *
 * Trade-off note
 *   We use a tiny regex-driven XML walker rather than pulling in a full
 *   XML parser dependency. XFA emitted by LiveCycle / Designer is
 *   well-formed and conventional enough that the regex walker is
 *   reliable. If we ever need full XPath or namespace-aware editing,
 *   swap in a real parser without changing the public surface here.
 */

import type { PDFDocumentModel } from '../parser/document-model';
import { inflate as pakoInflate, deflate as pakoDeflate } from 'pako';
import { decodePDFRawStream, PDFName, PDFNumber, PDFArray, PDFRef, PDFString } from 'pdf-lib';
import { parseLocaleSet, resolveLocale, DEFAULT_LOCALE, type LocaleData } from './xfa-locale';
import { formatPicture, type PictureCategory } from './xfa-picture';
import { decodeXmlEntities, encodeXmlEntities, escapeRegex, findMatchingClose, splitTopLevelChildren, walkElements, bytesToLatin1, latin1ToBytes, decodeUtf8 } from './xfa-xml-walker';
import type { XfaVersion, XfaFormKind, XfaTemplateDom, XfaDataNode } from './xfa-types';
import { detectVersion, classifyForm } from './xfa-version';
import { parseTemplate, findChild, findChildren, walkPath, getSomPath, getBindRef, getFieldValue, getFormatPicture } from './xfa-template-parser';
import { resolveSom, resolveSomFrom, parseSom, getDataRef, resolveDataSom } from './xfa-som';
import { parseDataDom, findByPath as dataFindByPath, ensurePath as dataEnsurePath, setValue as dataSetValue } from './xfa-data-dom';
import { resolveAllBindings } from './xfa-data-binding';
import { expandFromData } from './xfa-occur';
import { buildCalcGraph, executeCalculations } from './xfa-calculate';
import { FormCalcEvaluator } from './xfa-formcalc';
import { validateField as xfaValidateField, validateAllFields, setValidationDataRoot } from './xfa-validate';
import { computeLayout } from './xfa-layout';
import { getSubmitConfig, buildSubmitPayload } from './xfa-submit';
import { extractUXProps } from './xfa-ux';
import { parseConfigPacket } from './xfa-config';
import { parseConnectionSet } from './xfa-connection-set';
import { mergeProtos } from './xfa-form-merge';
import { createJsBridge, executeXfaScript } from './xfa-javascript-bridge';
import { dispatchEvent } from './xfa-events';
import { XfaErrorCollector } from './xfa-errors';
import { parseCanonicalInput } from './xfa-canonical';

/**
 * One XFA packet, identified by its conventional name (template,
 * datasets, config, …) and the XML body as a UTF-8 string.
 */
export interface XfaPacket {
  /** Conventional packet name; lowercased for matching. */
  name: string;
  /** UTF-8 decoded packet body. */
  xml: string;
  /** Object number of the underlying stream (for write-back). null when the
      whole xdp:xdp lives in a single stream. */
  objNum: number | null;
}

/**
 * One XFA field surfaced from the template, with a binding path into
 * the datasets packet so we can read/write its current value.
 */
export interface XfaField {
  /** Field name from the template `name` attribute (may be ''). */
  name: string;
  /** UI subtype derived from `<ui>`'s child element, lowercased. */
  ui: 'textEdit' | 'checkButton' | 'choiceList' | 'dateTimeEdit'
    | 'numericEdit' | 'imageEdit' | 'passwordEdit' | 'signature'
    | 'button' | 'barcode' | 'defaultUi';
  /** Caption text from `<caption><value><text>…</text></value></caption>`. */
  caption: string;
  /**
   * Slash-separated XPath-like binding into the datasets packet, e.g.
   * `Work_Request/RequestingPerson/Name`. Used to read + write the value.
   * The leaf segment is the field name; preceding segments are the
   * subform names walked from the topmost named subform.
   */
  bindingPath: string;
  /** Current value read from datasets, or '' when unset. */
  value: string;
  /**
   * Locale-formatted display value computed from `value` + the field's
   * `<format><picture>` and the resolved locale. Falls back to `value`
   * when no picture is set or the value can't be parsed canonically.
   * Read-only — used in the UI for display alongside the editable input.
   */
  displayValue: string;
  /** Choice list options when ui === 'choiceList'. */
  options?: string[];
  /** Whether `<bind match="none"/>` is set — field has no datasets target. */
  bindMatchNone?: boolean;
  /** True when the field is read-only (`<ui access="readOnly"/>` or similar). */
  readOnly?: boolean;
  /**
   * Output picture clause from `<format><picture>`. Drives display
   * formatting (canonical → locale-friendly).
   */
  formatPicture?: string;
  /** Inferred picture category from <ui> subtype + bind picture. */
  pictureCategory?: PictureCategory;
  /** Tooltip from `<assist><toolTip>` — usually a short hint or required marker. */
  tooltip?: string;
  /**
   * Required flag from `<validate nullTest="error"/>` (or similar).
   * Surfaced in the UI as `*` adornment.
   */
  required?: boolean;
  /**
   * Visibility per the XFA `presence` attribute on the field's <ui> /
   * containing subform. `visible` means render normally; `hidden` and
   * `invisible` should be skipped from the panel; `inactive` means show
   * as disabled.
   */
  presence: 'visible' | 'hidden' | 'invisible' | 'inactive';
  /**
   * For fields inside a repeating subform (`<occur min=0 max=-1>` …),
   * the zero-based occurrence index. Undefined for non-repeating fields.
   */
  occurrenceIndex?: number;
  /**
   * Total occurrences for the parent repeating subform. Used to render
   * group headings like "AffectedObjectList[0]", "AffectedObjectList[1]".
   */
  occurrenceCount?: number;
}

export class XfaManager {
  /** Cached packets from readPackets() — populated on first call. */
  private _packets: XfaPacket[] | null = null;
  /** Parsed template DOM — populated by initialize(). */
  private templateDom: XfaTemplateDom | null = null;
  /** Parsed data DOM — populated by initialize(). */
  private dataDom: XfaDataNode | null = null;
  /** Parsed config packet data. */
  private configData: any = null;
  /** Parsed connection-set data. */
  private connectionSetData: any = null;
  /** Parsed locale data. */
  private localeData: any = null;
  /** Whether the processing pipeline has been run. */
  private _initialized = false;
  /** Error collector for the XFA processing pipeline. */
  private errorCollector: XfaErrorCollector;

  constructor(private model: PDFDocumentModel) {
    this.errorCollector = new XfaErrorCollector();
  }

  /**
   * Run the full XFA processing pipeline: parse template, merge protos,
   * parse data DOM, resolve bindings, expand repeating subforms, parse
   * config/connection-set, set validation root, and execute initial
   * calculations.
   *
   * Called automatically on first access to template-dependent methods.
   * Can be called explicitly after external packet modifications.
   */
  initialize(): void {
    if (this._initialized) return;
    const packets = this.readPackets();
    if (packets.length === 0) return;

    const template = packets.find((p) => p.name === 'template');
    if (!template) return;

    try {
      // 1. Parse template
      this.templateDom = parseTemplate(template.xml);

      // 2. Merge proto/use references
      mergeProtos(this.templateDom.root);

      // 3. Parse data DOM
      const datasets = packets.find((p) => p.name === 'datasets');
      if (datasets) {
        this.dataDom = parseDataDom(datasets.xml);
      }

      // 4. Resolve bindings
      if (this.dataDom) {
        resolveAllBindings(this.templateDom.root, this.dataDom);
      }

      // 5. Expand repeating subforms from data
      if (this.templateDom.root && this.dataDom) {
        expandFromData(this.templateDom.root, this.dataDom);
      }

      // 6. Parse config packet
      const config = packets.find((p) => p.name === 'config');
      if (config) {
        this.configData = parseConfigPacket(config.xml);
      }

      // 7. Parse connection-set packet
      const connectionSet = packets.find((p) => p.name === 'connectionset' || p.name === 'connectionSet');
      if (connectionSet) {
        this.connectionSetData = parseConnectionSet(connectionSet.xml);
      }

      // 8. Parse locale data
      const localeSet = packets.find((p) => p.name === 'localeset' || p.name === 'localeSet');
      if (localeSet) {
        this.localeData = parseLocaleSet(localeSet.xml);
      }

      // 9. Set validation data root
      setValidationDataRoot(this.dataDom);

      // 10. Execute initial calculations
      this.recalculate();
    } catch (err) {
      this.errorCollector.addMessage(
        1,
        `Initialization failed: ${err instanceof Error ? err.message : String(err)}`,
        'error',
        'XfaManager.initialize',
      );
    }

    this._initialized = true;
  }

  /** Detect the XFA version from the template packet. */
  getVersion(): XfaVersion | null {
    const packets = this.readPackets();
    const template = packets.find((p) => p.name === 'template');
    return template ? detectVersion(template.xml) : null;
  }

  /** Classify the form as dynamic, static, interactive, or print-only. */
  getFormKind(): XfaFormKind {
    const packets = this.readPackets();
    const template = packets.find((p) => p.name === 'template');
    return template ? classifyForm(template.xml) : 'static';
  }

  /**
   * Parse the full template DOM tree.
   * Returns null if no template packet exists.
   */
  getTemplateDom(): XfaTemplateDom | null {
    this.initialize();
    return this.templateDom;
  }

  /**
   * Parse the data DOM tree from the datasets packet.
   * Returns null if no datasets packet exists.
   */
  getDataDom(): XfaDataNode | null {
    this.initialize();
    return this.dataDom;
  }

  /**
   * Resolve a SOM expression against the template DOM.
   * Returns the resolved node(s) or null.
   */
  resolveSom(expr: string): any {
    const dom = this.getTemplateDom();
    if (!dom) return null;
    return resolveSom(dom, expr);
  }

  /**
   * Resolve a SOM expression against the data DOM.
   * Returns the resolved data node(s) or null.
   */
  resolveDataSom(expr: string): any {
    const dataRoot = this.getDataDom();
    if (!dataRoot) return null;
    return resolveDataSom(dataRoot, expr);
  }

  // -------------------- processing pipeline --------------------

  /**
   * Run the calculation engine on all fields that have <calculate> scripts.
   * Returns the list of { path, value } for all computed fields.
   */
  recalculate(): { path: string; value: any }[] {
    if (!this.templateDom) return [];
    const graph = buildCalcGraph(this.templateDom.root);
    return executeCalculations(graph);
  }

  /**
   * Run validation on all fields in the template tree.
   * Returns an array of validation failures.
   */
  revalidate(): { field: string; message: string; level: string }[] {
    if (!this.templateDom || !this.dataDom) return [];
    // Build a values map from the current data DOM
    const values = new Map<string, string>();
    const walkData = (node: any, path: string) => {
      if (!node) return;
      if (node.tagName && !node.children?.length && node.textContent !== undefined) {
        values.set(path, node.textContent);
      }
      if (node.children) {
        for (const child of node.children) {
          const childPath = path ? `${path}/${child.tagName ?? ''}` : (child.tagName ?? '');
          walkData(child, childPath);
        }
      }
    };
    walkData(this.dataDom, '');
    const results = validateAllFields(this.templateDom.root, values);
    return results.map(r => ({
      field: r.path,
      message: r.result.message ?? 'Validation failed',
      level: r.result.severity ?? 'error',
    }));
  }

  /**
   * Validate a single field by its SOM path.
   */
  validateFieldPath(fieldPath: string): { valid: boolean; message?: string } {
    this.initialize();
    if (!this.templateDom) return { valid: true, message: 'Template not loaded' };
    const resolved = resolveSom(this.templateDom, fieldPath);
    if (!resolved || Array.isArray(resolved)) return { valid: true, message: 'Field not found' };
    // Narrow: validateField expects XfaTemplateNode, not XfaDataNode
    const node = resolved as import('./xfa-types').XfaTemplateNode;
    // Read actual value from data DOM
    let currentValue = '';
    if (this.dataDom) {
      const dataPath = getDataRef(node);
      if (dataPath) {
        const dataNode = resolveDataSom(this.dataDom, dataPath);
        if (dataNode && !Array.isArray(dataNode)) {
          currentValue = dataNode.textContent ?? '';
        }
      }
    }
    const result = xfaValidateField(node, { value: currentValue });
    return { valid: result.valid, message: result.message };
  }

  /**
   * Create the JavaScript bridge object for XFA scripting.
   */
  createBridge(): any {
    this.initialize();
    const packets = this.readPackets();
    const config = packets.find((p) => p.name === 'config');
    const connectionSet = packets.find((p) => p.name === 'connectionset' || p.name === 'connectionSet');
    const localeSet = packets.find((p) => p.name === 'localeset' || p.name === 'localeSet');
    const sourceSet = packets.find((p) => p.name === 'sourceset' || p.name === 'sourceSet');
    const template = packets.find((p) => p.name === 'template');
    return createJsBridge({
      templateDom: this.templateDom,
      dataRoot: this.dataDom,
      localeSetXml: localeSet?.xml,
      configXml: config?.xml,
      connectionSetXml: connectionSet?.xml,
      sourceSetXml: sourceSet?.xml,
      templateXml: template?.xml,
      pdfBytes: (this.model as any).pdfBytes ?? (this.model as any).originalBytes,
    });
  }

  /**
   * Build a submit payload from the current form data.
   * Returns null if no <submit> configuration is found in the template.
   */
  submit(): { format: string; contentType: string; body: string | Uint8Array } | null {
    this.initialize();
    if (!this.templateDom) return null;
    const config = getSubmitConfig(this.templateDom.root);
    if (!config) return null;
    const packets = this.readPackets();
    const datasets = packets.find((p) => p.name === 'datasets');
    const template = packets.find((p) => p.name === 'template');
    const payload = buildSubmitPayload(
      datasets?.xml ?? '',
      config,
      template?.xml,
      (this.model as any).pdfBytes ?? (this.model as any).originalBytes,
    );
    return { format: config.format, contentType: payload.contentType, body: payload.body };
  }

  /**
   * Access the parsed config packet data.
   */
  getConfig(): any { return this.configData; }

  /**
   * Access the parsed connection-set data.
   */
  getConnectionSet(): any { return this.connectionSetData; }

  /**
   * Access the parsed locale data.
   */
  getLocale(): any { return this.localeData; }

  /**
   * Get all accumulated errors and warnings from the XFA pipeline.
   */
  getErrors(): any[] { return this.errorCollector.getAll(); }

  /**
   * Compute the layout tree for the template.
   * Returns the root layout box, or null if no template is loaded.
   */
  computeLayout(pageWidth?: number, pageHeight?: number): any {
    this.initialize();
    if (!this.templateDom) return null;
    return computeLayout(this.templateDom.root, {
      availableWidth: pageWidth ?? 612,
      availableHeight: pageHeight ?? 792,
    });
  }

  /**
   * Dispatch an XFA event on a field.
   * Returns true if the event was not cancelled by any handler.
   */
  dispatchFieldEvent(fieldPath: string, eventActivity: import('./xfa-types').XfaEventType): boolean {
    this.initialize();
    if (!this.templateDom) return false;
    const resolved = resolveSom(this.templateDom, fieldPath);
    if (!resolved || Array.isArray(resolved)) return false;
    const node = resolved as import('./xfa-types').XfaTemplateNode;
    const result = dispatchEvent(node, eventActivity, {
      name: eventActivity,
      target: node,
    }, (handler, _event) => {
      try {
        if (handler.language === 'formcalc') {
          const dom = this.templateDom;
          const dataDom = this.dataDom;
          const evaluator = new FormCalcEvaluator({
            getFieldValue: (ref: string) => {
              if (!dom) return '';
              const resolved = resolveSom(dom, ref);
              if (resolved && !Array.isArray(resolved) && 'domType' in resolved) {
                return getFieldValue(resolved as any);
              }
              return '';
            },
          });
          evaluator.execute(handler.script ?? '');
          return;
        } else {
          executeXfaScript(handler.script, {
            templateDom: this.templateDom,
            dataRoot: this.dataDom,
          });
        }
      } catch (err) {
        this.errorCollector.addMessage(
          3,
          `Event handler error: ${err instanceof Error ? err.message : String(err)}`,
          'error',
          'XfaManager.dispatchFieldEvent',
          fieldPath,
        );
      }
    });
    return !result.cancelled;
  }

  /**
   * Parse a display string back to canonical form using the field's picture clause.
   * Returns null if parsing fails.
   */
  parseCanonicalInput(
    display: string,
    picture: string,
    category: 'date' | 'time' | 'datetime' | 'num' | 'text',
  ): string | null {
    const localeSet = this.readPackets().find((p) => p.name === 'localeset' || p.name === 'localeSet');
    const localeMap = localeSet ? parseLocaleSet(localeSet.xml) : new Map<string, LocaleData>();
    const template = this.readPackets().find((p) => p.name === 'template');
    const locale = template ? resolveLocale(localeMap, readRootSubformLocale(template.xml)) : DEFAULT_LOCALE;
    return parseCanonicalInput(display, picture, { category, locale });
  }

  /**
   * Get the locale map parsed from the localeSet packet.
   */
  getLocaleMap(): Map<string, LocaleData> {
    const localeSet = this.readPackets().find((p) => p.name === 'localeset' || p.name === 'localeSet');
    return localeSet ? parseLocaleSet(localeSet.xml) : new Map<string, LocaleData>();
  }

  /**
   * Get resolved bindings for all fields in the template.
   */
  getFieldBindings(): Map<any, { dataNode: any; created: boolean; ref: string }> | null {
    const templateDom = this.getTemplateDom();
    const dataRoot = this.getDataDom();
    if (!templateDom || !dataRoot) return null;
    return resolveAllBindings(templateDom.root, dataRoot);
  }

  /**
   * Read all XFA packets present in the document. Returns an empty array
   * if the file has no XFA. Logs a console warning if /AcroForm /XFA was
   * detected but no packets could be decoded (corrupt form).
   */
  readPackets(): XfaPacket[] {
    if (this._packets !== null) return this._packets;
    if (!this.model.isLoaded()) return [];
    // First try the standard structured path via pdf-lib.
    const viaCatalog = this.readViaCatalog();
    if (viaCatalog.length > 0) {
      this._packets = viaCatalog;
      return this._packets;
    }
    // Fallback: scan raw PDF bytes for `/XFA [ … ]` entries.
    this._packets = this.readViaRawScan();
    return this._packets;
  }

  /**
   * Convenience: parse the template + datasets and return an editable
   * field list. Fields whose `<bind match="none"/>` are skipped (they
   * have no dataset target).
   */
  getFields(): XfaField[] {
    this.initialize();
    const packets = this.readPackets();
    if (packets.length === 0) return [];
    const template = packets.find((p) => p.name === 'template');
    if (!template) return [];
    const datasets = packets.find((p) => p.name === 'datasets');
    const localeSet = packets.find((p) => p.name === 'localeset' || p.name === 'localeSet');
    const localeMap = localeSet ? parseLocaleSet(localeSet.xml) : new Map<string, LocaleData>();
    const formLocale = readRootSubformLocale(template.xml);
    const locale = resolveLocale(localeMap, formLocale);

    let fields = parseTemplateFields(template.xml);
    // Strip presence=hidden / invisible — they should never reach the UI.
    fields = fields.filter((f) => f.presence !== 'hidden' && f.presence !== 'invisible');
    if (datasets) {
      // Expand repeating subforms by walking the datasets packet for
      // multiple matches at the same path. Each match becomes a fresh
      // field with the parent occurrence index folded into its binding.
      fields = expandRepeatingFields(fields, datasets.xml);
      hydrateValuesFromDatasets(fields, datasets.xml);
    }
    // Apply picture-clause formatting for the display layer. Per §26 the
    // implementation chooses a default predefined picture when no explicit
    // <format><picture> is set: Acrobat selects `medium` for date/time
    // and `decimal` for numeric. We follow the same convention.
    for (const f of fields) {
      const cat = f.pictureCategory ?? inferCategoryFromUi(f.ui);
      f.pictureCategory = cat;
      let picture = f.formatPicture;
      if (!picture) {
        if (cat === 'date') picture = 'date.med{}';
        else if (cat === 'time') picture = 'time.med{}';
        else if (cat === 'datetime') picture = 'datetime.med{}';
        else if (cat === 'num') picture = 'num.decimal{}';
      }
      f.displayValue = picture
        ? formatPicture(f.value, picture, { category: cat, locale, localeMap })
        : f.value;
    }
    // Enrich with UX properties from the parsed template DOM (if available)
    // and validation status from any prior revalidate() call.
    if (this.templateDom) {
      for (const f of fields) {
        const resolved = resolveSom(this.templateDom, f.bindingPath.replace(/\//g, '.'));
        if (resolved && !Array.isArray(resolved)) {
          const ux = extractUXProps(resolved as import('./xfa-types').XfaTemplateNode);
          (f as any).ux = ux;
        }
      }
    }
    return fields;
  }

  /**
   * Update the in-memory datasets packet so a subsequent save embeds the
   * new value. The new value is XML-escaped automatically. Returns the
   * updated full datasets XML so the caller can pass it on to a writer.
   * `bindingPath` matches the value returned in `XfaField.bindingPath`.
   */
  updateValue(bindingPath: string, value: string): string | null {
    const packets = this.readPackets();
    const datasets = packets.find((p) => p.name === 'datasets');
    if (!datasets) return null;
    const updated = setDatasetValue(datasets.xml, bindingPath, value);
    // Trigger recalculation if initialized
    if (this.templateDom) {
      this.recalculate();
    }
    return updated;
  }

  /**
   * Write back a single field value: locate the datasets stream by ref,
   * substitute the new value into its XML, replace the underlying
   * stream's contents in pdf-lib's context. The caller drives save() to
   * actually serialise the updated PDF.
   *
   * Returns true on success, false when the datasets packet couldn't be
   * located (no XFA in this file, or pdf-lib lost the ref).
   */
  writeFieldValue(bindingPath: string, value: string): boolean {
    return this.writeFieldValuesBatch([{ bindingPath, value }]);
  }

  /**
   * Same as writeFieldValue but batched — useful when the UI submits
   * many edits at once (we re-parse XML once and re-flate the result
   * once). Updates that target a missing path are inserted using the
   * same logic as setDatasetValue.
   *
   * Resolution strategy: find the datasets packet via readPackets (which
   * already handles both pdf-lib catalog and the raw-scan fallback for
   * linearized files), then mutate the underlying stream by its objNum.
   * Also re-inject the /AcroForm /XFA array reference when pdf-lib's
   * resolved /AcroForm is missing it (linearization-stale lookup) — so
   * the saved file still points at the updated XFA streams.
   */
  writeFieldValuesBatch(updates: Array<{ bindingPath: string; value: string }>): boolean {
    const packets = this.readPackets();
    if (packets.length === 0) return false;
    const datasets = packets.find((p) => p.name === 'datasets');
    if (!datasets) return false;
    let xml = datasets.xml;
    for (const u of updates) {
      xml = setDatasetValue(xml, u.bindingPath, u.value);
    }
    const ok = this.writePacketXml(datasets, xml);
    if (ok) this.ensureAcroFormXfaRef(packets);
    // Trigger recalculation if initialized
    if (ok && this.templateDom) {
      this.recalculate();
    }
    return ok;
  }

  /**
   * If the AcroForm dict pdf-lib resolved is missing /XFA (a real-world
   * symptom on linearized files where the catalog xref points at an
   * abridged /AcroForm), patch in a fresh /XFA array referencing the
   * packets we discovered. Without this, pdf-lib's save() would write a
   * file whose /AcroForm has no /XFA pointer and Adobe Reader would not
   * find the form at open.
   */
  private ensureAcroFormXfaRef(packets: XfaPacket[]): void {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) =>
      d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
    const acroForm = lookup(get(doc.catalog, '/AcroForm'));
    if (!acroForm?.entries) return;
    if (get(acroForm, '/XFA')) return; // already present, nothing to fix
    // Build a fresh PDFArray of [name, ref] pairs from the packets.
    const arr = PDFArray.withContext(ctx);
    for (const p of packets) {
      if (p.objNum == null) continue;
      arr.push(PDFString.of(p.name));
      arr.push(PDFRef.of(p.objNum));
    }
    if (arr.size() === 0) return;
    acroForm.set(PDFName.of('XFA'), arr);
  }

  /**
   * Persist a packet's new XML body back into the underlying stream,
   * looking it up by objNum (which readPackets captured from the array
   * entry / indirect ref).
   */
  private writePacketXml(packet: XfaPacket, newXml: string): boolean {
    if (packet.objNum == null) return false;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    // Find the indirect object by number. pdf-lib stores indirect objects
    // in a Map keyed by PDFRef; we look up by objectNumber on the keys.
    const indirect: Map<any, any> | undefined = (ctx as any).indirectObjects;
    if (!indirect) return false;
    let stream: any = null;
    for (const [ref, obj] of indirect) {
      if (ref?.objectNumber === packet.objNum) { stream = obj; break; }
    }
    if (!stream) return false;
    return replaceStreamContents(stream, ctx, newXml);
  }

  // -------------------- private --------------------

  private readViaCatalog(): XfaPacket[] {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) =>
      d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
    const acroForm = lookup(get(doc.catalog, '/AcroForm'));
    if (!acroForm?.entries) return [];
    const xfa = lookup(get(acroForm, '/XFA'));
    if (!xfa) return [];
    // Two shapes: stream or array of [name, ref] pairs.
    if ((xfa as any).contents !== undefined) {
      // Single stream — decode whole xdp:xdp packet.
      const bytes = decodeStreamBytes(xfa);
      if (!bytes) return [];
      return splitXdpPacket(decodeUtf8(bytes), null);
    }
    if ((xfa as any).array) {
      const out: XfaPacket[] = [];
      const arr = (xfa as any).array as any[];
      for (let i = 0; i + 1 < arr.length; i += 2) {
        const rawName = arr[i]?.toString?.() ?? '';
        const name = rawName.replace(/^\(|\)$/g, '').toLowerCase();
        const stream = lookup(arr[i + 1]);
        const bytes = decodeStreamBytes(stream);
        if (!bytes) continue;
        const objNum = ((arr[i + 1] as any)?.objectNumber ?? null) as number | null;
        out.push({ name, xml: decodeUtf8(bytes), objNum });
      }
      return out;
    }
    return [];
  }

  /**
   * Last-resort packet recovery when pdf-lib's catalog lookup misses /XFA
   * (linearization xref staleness). We scan the raw PDF bytes for
   * `/XFA[...]` and resolve each named ref against the original byte
   * stream.
   */
  private readViaRawScan(): XfaPacket[] {
    const raw: Uint8Array | undefined = (this.model as any).pdfBytes ?? (this.model as any).originalBytes;
    if (!raw) return [];
    const text = bytesToLatin1(raw);
    // Collect ALL /XFA arrays in the file. PDFs with incremental updates
    // store the original /XFA in the early part of the file and the
    // updated one later; the LATEST occurrence (in file order) reflects
    // the current document state. Prefer the LAST match.
    const xfaCandidates: string[] = [];
    const directRe = /\/XFA\s*\[([^\]]*)\]/g;
    let dm: RegExpExecArray | null;
    while ((dm = directRe.exec(text))) xfaCandidates.push(dm[1]);
    if (xfaCandidates.length === 0) {
      // Sweep flate streams. This is O(file size) but only runs once when
      // pdf-lib couldn't locate /XFA.
      const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
      let m: RegExpExecArray | null;
      while ((m = streamRe.exec(text))) {
        try {
          const compressed = latin1ToBytes(m[1]);
          const dec = pakoInflate(compressed);
          const decText = bytesToLatin1(dec);
          const inners = decText.matchAll(/\/XFA\s*\[([^\]]*)\]/g);
          for (const inner of inners) xfaCandidates.push(inner[1]);
        } catch {}
      }
    }
    // Pick the LAST /XFA encountered — that's the one applied by the
    // most recent incremental update (file order = update order).
    const xfaArrayText: string | null = xfaCandidates.length > 0
      ? xfaCandidates[xfaCandidates.length - 1]
      : null;
    if (!xfaArrayText) return [];

    // Parse `(name) N R (name) N R …` pairs.
    const pairRe = /\(([^)]+)\)\s*(\d+)\s+\d+\s+R/g;
    const pairs: { name: string; objNum: number }[] = [];
    let pm: RegExpExecArray | null;
    while ((pm = pairRe.exec(xfaArrayText))) {
      pairs.push({ name: pm[1].toLowerCase(), objNum: parseInt(pm[2], 10) });
    }
    if (pairs.length === 0) return [];

    // Build an offset map for indirect objects in the raw file (for both
    // top-level and ObjStm-compressed entries). We rely on pdf-lib's xref
    // — try to look the object up via the document context first; if that
    // fails, fall back to a raw byte search.
    const out: XfaPacket[] = [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    for (const { name, objNum } of pairs) {
      let bytes: Uint8Array | null = null;
      try {
        // pdf-lib's PDFContext.lookup accepts a PDFRef
        const ref: any = (ctx as any).indirectObjects?.keys
          ? [...(ctx as any).indirectObjects.keys()].find((r: any) => r.objectNumber === objNum)
          : null;
        if (ref) {
          const obj = ctx.lookup(ref);
          bytes = decodeStreamBytes(obj);
        }
      } catch {}
      if (!bytes) bytes = scanRawObject(raw, objNum);
      if (!bytes) continue;
      out.push({ name, xml: decodeUtf8(bytes), objNum });
    }
    return out;
  }
}

/**
 * Replace a pdf-lib stream's contents with a fresh XML body. We re-flate
 * the body so the resulting stream stays compressed (matching what
 * LiveCycle / Acrobat originally emitted) and rewrite /Length. The
 * stream's original ref is preserved — pdf-lib's save() will pick up
 * the change automatically since pdf-lib treats stream contents as
 * mutable bytes attached to the dict.
 */
function replaceStreamContents(stream: any, ctx: any, newXml: string): boolean {
  try {
    const utf8 = new TextEncoder().encode(newXml);
    // Detect /Filter on the stream dict.
    const filter = stream.dict?.entries?.().find((e: any[]) => e[0].toString() === '/Filter')?.[1];
    const filterStr = filter?.toString() ?? '';
    let payload: Uint8Array = utf8;
    if (filterStr.includes('FlateDecode')) {
      payload = pakoDeflate(utf8);
    }
    // Replace the underlying contents Uint8Array on the stream.
    if (stream.contents instanceof Uint8Array || stream.contents !== undefined) {
      stream.contents = payload;
    } else {
      return false;
    }
    // Update /Length to match.
    if (stream.dict && typeof stream.dict.set === 'function') {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      stream.dict.set(PDFName.of('Length'), PDFNumber.of(payload.length));
    }
    return true;
  } catch (_err) {
    return false;
  }
}

/**
 * Decode pdf-lib raw stream / regular stream into bytes. Returns null when
 * the object isn't actually a stream.
 */
function decodeStreamBytes(obj: any): Uint8Array | null {
  if (!obj) return null;
  try {
    // PDFRawStream — has a contents Uint8Array (already encoded with the
    // stream's filters). We need the *decoded* bytes. pdf-lib exposes
    // decodePDFRawStream.
    if (obj.dict && obj.contents instanceof Uint8Array) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return decodePDFRawStream(obj).decode();
    }
    if (obj.contents instanceof Uint8Array) return obj.contents;
    if (typeof obj.getContents === 'function') return obj.getContents();
  } catch {}
  return null;
}

/**
 * Split a single xdp:xdp packet into its constituent named packets by
 * walking top-level child elements. Falls back to returning the whole
 * thing as a `template` packet if it's not an xdp wrapper.
 */
function splitXdpPacket(xml: string, objNum: number | null): XfaPacket[] {
  // xdp:xdp wraps top-level packets like <config>, <template>, etc.,
  // each in its own namespace. We match each top-level element after the
  // opening <xdp:xdp …>.
  const xdpOpen = /<xdp:xdp\b[^>]*>/.exec(xml);
  if (!xdpOpen) {
    return [{ name: 'template', xml, objNum }];
  }
  const after = xml.slice(xdpOpen.index + xdpOpen[0].length);
  const out: XfaPacket[] = [];
  // Iterate balanced top-level child elements.
  let i = 0;
  while (i < after.length) {
    while (i < after.length && /\s/.test(after[i])) i++;
    if (after.startsWith('</xdp:xdp', i)) break;
    if (after[i] !== '<') { i++; continue; }
    if (after.startsWith('<!--', i)) {
      const end = after.indexOf('-->', i + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    if (after.startsWith('<?', i)) {
      const end = after.indexOf('?>', i + 2);
      if (end < 0) break;
      i = end + 2;
      continue;
    }
    // Read the element's tag name.
    const tagMatch = /^<([A-Za-z_][\w:.-]*)\b/.exec(after.slice(i));
    if (!tagMatch) { i++; continue; }
    const tagName = tagMatch[1];
    // Find the matching close.
    const close = findMatchingClose(after, i, tagName);
    if (close < 0) break;
    const elem = after.slice(i, close);
    out.push({
      name: tagName.replace(/^xfa:/, '').toLowerCase(),
      xml: elem,
      objNum,
    });
    i = close;
  }
  return out;
}

/**
 * Given an offset pointing at `<tag…>`, return the offset just past the
 * matching `</tag>`. Skips nested same-name elements. Self-closing tags
 * (`<tag …/>`) return immediately. Returns -1 on imbalance.
 */
/**
 * Scan the raw PDF bytes for `N 0 obj … endobj` and return the decoded
 * stream contents. Used as a last resort when pdf-lib can't resolve
 * the reference (e.g. for ObjStm-compressed streams not surfaced by the
 * linearization xref pdf-lib happened to load).
 */
function scanRawObject(buf: Uint8Array, objNum: number): Uint8Array | null {
  const text = bytesToLatin1(buf);
  const re = new RegExp(`\\b${objNum}\\s+\\d+\\s+obj\\b([\\s\\S]*?)\\bendobj\\b`);
  const m = text.match(re);
  if (!m) return null;
  const body = m[1];
  const streamMatch = /stream\r?\n([\s\S]*?)\r?\nendstream/.exec(body);
  if (!streamMatch) return null;
  const compressed = latin1ToBytes(streamMatch[1]);
  // Detect /Filter — only FlateDecode supported here. Other filters
  // (LZWDecode, ASCII85, etc.) are vanishingly rare on XFA packets.
  if (/\/Filter\s*\/FlateDecode\b/.test(body) || /\/Filter\s*\[\s*\/FlateDecode/.test(body)) {
    try {
      return pakoInflate(compressed);
    } catch {
      return null;
    }
  }
  return compressed;
}

// -------------------- template walker --------------------

/**
 * Walk the template XML, gathering every <field> element. Subform names
 * accumulate into the binding path so dataset lookups can resolve.
 *
 * The walker is recursive but iterative to avoid blowing the call stack
 * on deeply-nested LiveCycle templates.
 */
function parseTemplateFields(template: string): XfaField[] {
  const fields: XfaField[] = [];
  // Stack of subform context — name + presence + locale + repeating-flag.
  interface SubformFrame {
    name: string;
    presence: XfaField['presence'];
    repeating: boolean;
  }
  const stack: SubformFrame[] = [];

  // We walk the template by repeatedly finding the next opening tag of
  // interest (<subform>, </subform>, <field>) and reading its body.
  const re = /<(\/?)(subform|field)\b([^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(template))) {
    const close = m[1] === '/';
    const tag = m[2];
    const attrs = m[3];
    const selfClose = attrs.endsWith('/');
    if (tag === 'subform') {
      if (close) {
        stack.pop();
        continue;
      }
      const name = attrAt(attrs, 'name') ?? '';
      const presence = (attrAt(attrs, 'presence') as XfaField['presence']) ?? 'visible';
      // We'd ideally peek into the subform body for `<occur>`, but the
      // walker is forward-only and `<occur>` appears as a child element.
      // Instead we mark a frame as "repeating" lazily after seeing an
      // `<occur>` tag inside it (handled when we read field bodies).
      stack.push({ name, presence, repeating: false });
      // Quick sniff of `<occur>` in the immediate vicinity (next 600 chars).
      const ahead = template.slice(m.index + m[0].length, m.index + m[0].length + 600);
      const occMatch = /<occur\b([^>]*)\/?\s*>/.exec(ahead);
      if (occMatch) {
        const occAttrs = occMatch[1];
        const max = attrAt(occAttrs, 'max');
        if (max && (max === '-1' || parseInt(max, 10) > 1)) {
          stack[stack.length - 1].repeating = true;
        }
      }
      if (selfClose) stack.pop();
      continue;
    }
    // <field …>
    if (close) continue;
    const fieldName = attrAt(attrs, 'name') ?? '';
    const fieldPresence = (attrAt(attrs, 'presence') as XfaField['presence']) ?? 'visible';
    // Effective presence = field presence ∧ all ancestor subforms.
    const effPresence: XfaField['presence'] = stack.some((s) => s.presence === 'hidden')
      ? 'hidden'
      : stack.some((s) => s.presence === 'invisible')
        ? 'invisible'
        : fieldPresence;

    if (selfClose) {
      fields.push({
        name: fieldName,
        ui: 'defaultUi',
        caption: '',
        bindingPath: buildBindingPath(stack.map((s) => s.name), fieldName),
        value: '',
        displayValue: '',
        presence: effPresence,
      });
      continue;
    }
    // Read field body.
    const bodyStart = m.index + m[0].length;
    const bodyEnd = matchClosingTag(template, bodyStart, 'field');
    if (bodyEnd < 0) continue;
    const body = template.slice(bodyStart, bodyEnd);
    const ui = readUiSubtype(body);
    const caption = readCaption(body);
    const value = readDefaultValue(body);
    const options = ui === 'choiceList' ? readChoiceListOptions(body) : undefined;
    const bindRef = readBindRef(body);
    const bindMatchNone = /<bind\b[^>]*\bmatch="none"/.test(body);
    const readOnly = /<ui[^>]*\baccess="readOnly"/.test(body)
      || /<ui[^>]*\baccess="protected"/.test(body);
    const tooltip = readTooltip(body);
    const required = isRequiredField(body);
    const formatPic = readFormatPicture(body);
    const bindPic = readBindPicture(body);
    const pictureCategory = inferCategory(ui, formatPic, bindPic);
    // Find the innermost repeating subform ancestor (if any). Fields
    // inside such a subform need their dataset path resolved per
    // occurrence by expandRepeatingFields case (b).
    let repeatingContext: string | undefined;
    for (let s = stack.length - 1; s >= 0; s--) {
      if (stack[s].repeating) { repeatingContext = stack[s].name || `__anon_${s}`; break; }
    }
    const f: XfaField = {
      name: fieldName,
      ui,
      caption,
      // Prefer explicit <bind ref="…"> when present (XFA designer-friendly
      // subform names rarely match the dataset structure). Fall back to
      // subform-derived path for legacy templates.
      bindingPath: bindRef ?? buildBindingPath(stack.map((s) => s.name), fieldName),
      value,
      displayValue: '',
      options,
      bindMatchNone,
      readOnly,
      tooltip,
      required,
      formatPicture: formatPic,
      pictureCategory,
      presence: effPresence,
    };
    if (repeatingContext) (f as any).__repeatingContext = repeatingContext;
    fields.push(f);
    re.lastIndex = bodyEnd + `</field>`.length;
  }
  return fields;
}

/**
 * Expand fields belonging to a repeating subform into one row per
 * dataset occurrence.
 *
 * Two cases:
 *
 *   (a) The field's own bindingPath crosses a multi-instance dataset
 *       node (parent has N same-name siblings). Already detected by
 *       countOccurrences on the field's parent path.
 *
 *   (b) The field's bindingPath is misleadingly short (XFA's `$.Foo`
 *       refs evaluate in the field's *binding context*, which is the
 *       innermost repeating subform's data scope — not the document
 *       root). For these, a heuristic kicks in: the field is annotated
 *       with `repeatingContext` (its repeating ancestor's name); we
 *       group all fields sharing that context and find a dataset path
 *       whose child siblings carry those field names. That path becomes
 *       the row scope.
 *
 *   Real-world concrete: the Change Request form's "AffectedObjectList"
 *   table — Row1 subform has `<occur max="-1"/>`, contains fields
 *   named `Type/Number/Name/Date/Version/Filename`. The data has three
 *   `<AffObject>` siblings each carrying those field names. Case (b)
 *   detects `AffectedObjectList/AffObject[i]` as the row scope.
 */
function expandRepeatingFields(fields: XfaField[], datasetsXml: string): XfaField[] {
  const dataMatch = /<(?:xfa:)?data\b[^>]*?\s*>([\s\S]*?)<\/(?:xfa:)?data\s*>/.exec(datasetsXml);
  if (!dataMatch) return fields;
  const dataXml = dataMatch[1];

  // ----- case (b): inferred-scope expansion -----
  // Strategy A — by template-side `__repeatingContext`: walk-time we
  //   marked fields whose innermost ancestor was a `<occur max>` subform.
  // Strategy B — by name-collision: when we have a set of root-relative
  //   fields whose names overlap with the children of a multi-instance
  //   dataset row path, AND the same path-shape repeats, treat that set
  //   as a row group. This covers the common LiveCycle pattern where
  //   the row subform has no explicit `<occur>` — the template relies on
  //   XFA's data-driven layout where each AffObject in the data spawns
  //   one row at runtime. Adobe's template doesn't need to declare
  //   repetition; the data does.
  const inferred: XfaField[] = [];
  const passthrough: XfaField[] = [];
  const byCtx = new Map<string, XfaField[]>();
  // Strategy A
  for (const f of fields) {
    if (f.bindMatchNone) { passthrough.push(f); continue; }
    if (!(f as any).__repeatingContext) { passthrough.push(f); continue; }
    const list = byCtx.get((f as any).__repeatingContext) ?? [];
    list.push(f);
    byCtx.set((f as any).__repeatingContext, list);
  }
  // Strategy B — group root-relative fields whose paths collide with
  // earlier-bound siblings (i.e. multiple fields all bind to "X" — the
  // first wins for the document root, the rest must be row members).
  // We detect this by scanning for fields whose binding leaf appears
  // on >1 fields at the same exact path AND there's a deeper multi-
  // instance dataset path that carries those leaves.
  const pathCounts = new Map<string, number>();
  for (const f of passthrough) {
    pathCounts.set(f.bindingPath, (pathCounts.get(f.bindingPath) ?? 0) + 1);
  }
  const collidingLeaves = new Set<string>();
  for (const [p, c] of pathCounts) if (c > 1 && !p.includes('/')) collidingLeaves.add(p);
  // Within passthrough, identify the "secondary" copies of each
  // colliding leaf — the ones beyond the first occurrence.
  const seen = new Map<string, number>();
  const refined: XfaField[] = [];
  const ambiguousRowFields: XfaField[] = [];
  for (const f of passthrough) {
    if (!collidingLeaves.has(f.bindingPath)) { refined.push(f); continue; }
    const n = seen.get(f.bindingPath) ?? 0;
    seen.set(f.bindingPath, n + 1);
    if (n === 0) refined.push(f);
    else ambiguousRowFields.push(f);
  }
  if (ambiguousRowFields.length > 0) {
    const groupNames = new Set(ambiguousRowFields.map((f) => f.bindingPath));
    // Add nearby fields that aren't colliding but come from the same
    // template region — heuristic: any non-colliding field whose name
    // appears as a child of the inferred row path.
    const rowPath = findRepeatingRowPath(dataXml, groupNames);
    if (rowPath) {
      // Pick up other non-colliding fields whose names also appear under rowPath.
      const rowChildren = collectRowChildNames(dataXml, rowPath);
      for (let i = refined.length - 1; i >= 0; i--) {
        const f = refined[i];
        if (collidingLeaves.has(f.bindingPath)) continue;
        if (!f.bindingPath.includes('/') && rowChildren.has(f.bindingPath)
            && !pathExists(dataXml, f.bindingPath)) {
          ambiguousRowFields.push(refined.splice(i, 1)[0]);
        }
      }
      byCtx.set(`__rowAuto:${rowPath}`, ambiguousRowFields);
    } else {
      refined.push(...ambiguousRowFields);
    }
  }

  for (const [ctxKey, group] of byCtx) {
    const fieldNames = new Set(group.map((f) => f.bindingPath.split('/').pop()!));
    const rowPath = ctxKey.startsWith('__rowAuto:')
      ? ctxKey.slice('__rowAuto:'.length)
      : findRepeatingRowPath(dataXml, fieldNames);
    if (!rowPath) {
      inferred.push(...group);
      continue;
    }
    const occs = countOccurrences(dataXml, rowPath);
    if (occs <= 1) {
      // Single occurrence — still rewrite paths so values resolve.
      for (const f of group) {
        const leaf = f.bindingPath.split('/').pop();
        inferred.push({ ...f, bindingPath: `${rowPath}/${leaf}` });
      }
      continue;
    }
    for (let i = 0; i < occs; i++) {
      for (const f of group) {
        const leaf = f.bindingPath.split('/').pop();
        inferred.push({
          ...f,
          bindingPath: `${rowPath}[${i}]/${leaf}`,
          occurrenceIndex: i,
          occurrenceCount: occs,
        });
      }
    }
  }

  // ----- case (a): direct sibling-count expansion -----
  const all = [...refined, ...inferred];
  const out: XfaField[] = [];
  const byParent = new Map<string, XfaField[]>();
  for (const f of all) {
    if (f.bindMatchNone) { out.push(f); continue; }
    if (f.occurrenceIndex != null) { out.push(f); continue; } // already expanded
    const segs = f.bindingPath.split('/').filter(Boolean);
    if (segs.length === 0) { out.push(f); continue; }
    const parent = segs.slice(0, -1).join('/');
    if (!parent) { out.push(f); continue; }
    const list = byParent.get(parent) ?? [];
    list.push(f);
    byParent.set(parent, list);
  }
  for (const [parent, group] of byParent) {
    const occs = countOccurrences(dataXml, parent);
    if (occs <= 1) { out.push(...group); continue; }
    for (let i = 0; i < occs; i++) {
      for (const f of group) {
        out.push({
          ...f,
          bindingPath: f.bindingPath.replace(
            new RegExp(`^(${escapeRegex(parent)})(/|$)`),
            `$1[${i}]$2`,
          ),
          occurrenceIndex: i,
          occurrenceCount: occs,
        });
      }
    }
  }
  return out;
}

/**
 * Search the datasets XML for a path `outer/inner` such that:
 *   - `outer/inner` has multiple sibling occurrences (or one, if no
 *     better match), AND
 *   - each occurrence of `inner` has children whose names cover most
 *     of `wantNames`.
 * Returns `outer/inner` slash-form or null when no good match is found.
 *
 * Walk strategy: BFS over open-tag positions, look at each element's
 * direct children (one nesting level), score by overlap with wantNames.
 */
function findRepeatingRowPath(dataXml: string, wantNames: Set<string>): string | null {
  const candidates: Array<{ path: string; score: number; depth: number; count: number }> = [];
  walkElements(dataXml, '', (path, _name, body) => {
    // Count *direct* children only — this is balanced-aware via splitTopLevel.
    const directChildren = splitTopLevelChildren(body);
    const childCounts = new Map<string, number>();
    for (const c of directChildren) childCounts.set(c.name, (childCounts.get(c.name) ?? 0) + 1);
    for (const [child, count] of childCounts) {
      // Pick the first instance to inspect for grandchild names.
      const sample = directChildren.find((c) => c.name === child)!;
      const grand = splitTopLevelChildren(sample.body);
      const grandNames = new Set(grand.map((g) => g.name));
      let score = 0;
      for (const w of wantNames) if (grandNames.has(w)) score++;
      if (score === 0) continue;
      const fullPath = path ? `${path}/${child}` : child;
      candidates.push({ path: fullPath, score, depth: fullPath.split('/').length, count });
    }
  });
  // Prefer high score, then multi-instance (count > 1), then deepest path.
  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aMulti = a.count > 1 ? 1 : 0;
    const bMulti = b.count > 1 ? 1 : 0;
    if (aMulti !== bMulti) return bMulti - aMulti;
    return b.depth - a.depth;
  });
  return candidates.length > 0 ? candidates[0].path : null;
}

/**
 * Check whether the given root-relative single-segment name exists as a
 * *direct* child of the dataset root (not anywhere deeper). Used when
 * deciding if a root-bound field is "real" or has been mis-bound by XFA's
 * `$.Foo` evaluating against the wrong scope.
 */
function pathExists(dataXml: string, path: string): boolean {
  if (path.includes('/')) return readDatasetValueByPath(dataXml, path) !== null;
  // Walk to the dataset root (first non-trivial element under <xfa:data>).
  // `dataXml` here is already the body of <xfa:data>, so the root is the
  // first element. We then check its direct children.
  const children = splitTopLevelChildren(dataXml);
  if (children.length === 0) return false;
  // Single root element (e.g. <Work_Request>...</Work_Request>) — descend.
  const rootChildren = splitTopLevelChildren(children[0].body);
  return rootChildren.some((c) => c.name === path);
}

/** Names of every direct child element under the first occurrence of `rowPath`. */
function collectRowChildNames(dataXml: string, rowPath: string): Set<string> {
  const names = new Set<string>();
  const segs = rowPath.split('/').filter(Boolean);
  let xml = dataXml;
  for (const seg of segs) {
    const re = new RegExp(`<(?:[^:>\\s]+:)?${escapeRegex(seg)}\\b[^>]*?\\s*>([\\s\\S]*?)</(?:[^:>\\s]+:)?${escapeRegex(seg)}\\s*>`);
    const m = re.exec(xml);
    if (!m) return names;
    xml = m[1];
  }
  const childRe = /<(?:[^:>\s]+:)?([A-Za-z_][\w-]*)\b/g;
  let m: RegExpExecArray | null;
  while ((m = childRe.exec(xml))) names.add(m[1]);
  return names;
}

/**
 * Count how many sibling occurrences exist for a slash-separated path
 * inside the data XML. Walks segment-by-segment; the LAST segment's
 * count is what we return.
 */
function countOccurrences(dataXml: string, path: string): number {
  const segs = path.split('/').filter(Boolean);
  if (segs.length === 0) return 1;
  // Walk to the parent of the last segment.
  let xml = dataXml;
  for (let i = 0; i < segs.length - 1; i++) {
    const re = new RegExp(`<(?:[^:>\\s]+:)?${escapeRegex(segs[i])}\\b[^>]*?\\s*>([\\s\\S]*?)</(?:[^:>\\s]+:)?${escapeRegex(segs[i])}\\s*>`);
    const m = re.exec(xml);
    if (!m) return 1;
    xml = m[1];
  }
  const last = segs[segs.length - 1];
  const re = new RegExp(`<(?:[^:>\\s]+:)?${escapeRegex(last)}\\b(?:[^>]*?\\s*>[\\s\\S]*?</(?:[^:>\\s]+:)?${escapeRegex(last)}\\s*>|[^>]*?\\s*/\\s*>)`, 'g');
  let count = 0;
  while (re.exec(xml)) count++;
  return count;
}

/** Read the topmost `<subform>`'s `locale` attribute — drives display formatting. */
function readRootSubformLocale(template: string): string | null {
  const m = /<subform\b([^>]*?)\s*>/.exec(template);
  if (!m) return null;
  return attrAt(m[1], 'locale');
}

/** `<assist><toolTip>…</toolTip></assist>` — surfaced as title attribute. */
function readTooltip(fieldBody: string): string | undefined {
  const m = /<assist\b[^>]*?\s*>([\s\S]*?)<\/assist\s*>/.exec(fieldBody);
  if (!m) return undefined;
  const t = /<toolTip\b[^>]*?\s*>([\s\S]*?)<\/toolTip\s*>/.exec(m[1]);
  return t ? decodeXmlEntities(t[1].trim()) || undefined : undefined;
}

/**
 * `<validate nullTest="error"/>` (or "warning") marks the field required.
 * We don't run scripts; this is metadata-only.
 */
function isRequiredField(fieldBody: string): boolean {
  const m = /<validate\b([^>]*?)\s*\/?\s*>/.exec(fieldBody);
  if (!m) return false;
  const nt = attrAt(m[1], 'nullTest');
  return nt === 'error' || nt === 'warning';
}

/**
 * Output picture from `<format><picture>…</picture></format>`.
 * Drives canonical → localized rendering.
 */
function readFormatPicture(fieldBody: string): string | undefined {
  const m = /<format\b[^>]*?\s*>([\s\S]*?)<\/format\s*>/.exec(fieldBody);
  if (!m) return undefined;
  const p = /<picture\b[^>]*?\s*>([\s\S]*?)<\/picture\s*>/.exec(m[1]);
  return p ? decodeXmlEntities(p[1].trim()) || undefined : undefined;
}

/** `<bind><picture>…</picture></bind>` — informs the picture category. */
function readBindPicture(fieldBody: string): string | undefined {
  const m = /<bind\b[^>]*?\s*>([\s\S]*?)<\/bind\s*>/.exec(fieldBody);
  if (!m) return undefined;
  const p = /<picture\b[^>]*?\s*>([\s\S]*?)<\/picture\s*>/.exec(m[1]);
  return p ? decodeXmlEntities(p[1].trim()) || undefined : undefined;
}

/** Map ui subtype → likely picture category. */
function inferCategoryFromUi(ui: XfaField['ui']): PictureCategory {
  if (ui === 'dateTimeEdit') return 'date';
  if (ui === 'numericEdit') return 'num';
  return 'text';
}

function inferCategory(
  ui: XfaField['ui'],
  formatPic: string | undefined,
  bindPic: string | undefined,
): PictureCategory {
  // Explicit `category{…}` prefix wins.
  for (const p of [formatPic, bindPic]) {
    if (!p) continue;
    const m = /^(date|time|datetime|num|text)[.{(]/.exec(p.trim());
    if (m) return m[1] as PictureCategory;
  }
  return inferCategoryFromUi(ui);
}

function buildBindingPath(subforms: string[], fieldName: string): string {
  // First subform is conventionally the form root and is dropped from
  // the dataset path (LiveCycle convention: dataset root maps to it).
  // We keep all named subforms after that, plus the field name.
  const named = subforms.filter((s) => s !== '');
  const tail = named.slice(1); // drop root subform
  return [...tail, fieldName].filter((s) => s !== '').join('/');
}

function attrAt(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`);
  const m = re.exec(attrs);
  return m ? m[1] : null;
}

function matchClosingTag(text: string, fromIdx: number, tag: string): number {
  let depth = 1;
  const both = new RegExp(`<(\\/?)${tag}\\b([^>]*)>`, 'g');
  both.lastIndex = fromIdx;
  let m: RegExpExecArray | null;
  while ((m = both.exec(text))) {
    const isClose = m[1] === '/';
    const isSelf = !isClose && /\/\s*$/.test(m[2]);
    if (isSelf) continue;
    if (isClose) {
      depth--;
      if (depth === 0) return m.index;
    } else {
      depth++;
    }
  }
  return -1;
}

// LiveCycle / Designer formats XFA with line breaks inside open / close
// tags (e.g. `<text\n>Number:</text\n>`). All tag-matching regexes here
// allow optional whitespace before each `>` so we don't miss content.

function readUiSubtype(fieldBody: string): XfaField['ui'] {
  const ui = /<ui\b[^>]*?\s*>([\s\S]*?)<\/ui\s*>/.exec(fieldBody)
    ?? /<ui\b[^>]*\/\s*>/.exec(fieldBody);
  if (!ui) return 'defaultUi';
  const inner = ui[1] ?? '';
  const sub = /<(textEdit|checkButton|choiceList|dateTimeEdit|numericEdit|imageEdit|passwordEdit|signature|button|barcode|defaultUi)\b/.exec(inner);
  return (sub?.[1] as XfaField['ui']) ?? 'defaultUi';
}

function readCaption(fieldBody: string): string {
  const cap = /<caption\b[^>]*?\s*>([\s\S]*?)<\/caption\s*>/.exec(fieldBody);
  if (!cap) return '';
  const text = /<text\b[^>]*?\s*>([\s\S]*?)<\/text\s*>/.exec(cap[1]);
  return text ? decodeXmlEntities(text[1].trim()) : '';
}

function readDefaultValue(fieldBody: string): string {
  const val = /<value\b[^>]*?\s*>([\s\S]*?)<\/value\s*>/.exec(fieldBody);
  if (!val) return '';
  // Inside <value> there's a typed child like <text>, <integer>, <date>.
  const inner = val[1];
  const typed = /<(text|integer|decimal|float|date|time|dateTime|boolean|exData)\b[^>]*?\s*>([\s\S]*?)<\/\1\s*>/.exec(inner);
  if (typed) return decodeXmlEntities(typed[2].trim());
  return '';
}

function readChoiceListOptions(fieldBody: string): string[] {
  const items: string[] = [];
  const re = /<items\b[^>]*?\s*>([\s\S]*?)<\/items\s*>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(fieldBody))) {
    const inner = m[1];
    const textRe = /<text\b[^>]*?\s*>([\s\S]*?)<\/text\s*>/g;
    let t: RegExpExecArray | null;
    while ((t = textRe.exec(inner))) {
      items.push(decodeXmlEntities(t[1].trim()));
    }
    if (items.length) break;
  }
  return items;
}

/**
 * Read the `<bind ref="$.path">` (or `<bind ref="path">`) attribute from a
 * field body. Returns the path as `seg/seg/seg`, with the leading `$.`
 * stripped (`$` represents the dataset root). Returns null when the
 * field has no explicit bind — fall back to subform-derived path.
 */
function readBindRef(fieldBody: string): string | null {
  const m = /<bind\b[^>]*?\bref\s*=\s*"([^"]+)"/.exec(fieldBody);
  if (!m) return null;
  let ref = m[1];
  // `$.foo.bar` → root-relative dotted path.
  // `foo.bar` → also root-relative.
  // `.foo` → relative to current subform; we don't fully resolve this and
  //          treat as root-relative.
  if (ref.startsWith('$.')) ref = ref.slice(2);
  else if (ref.startsWith('$')) ref = ref.slice(1);
  // Strip a leading dot.
  ref = ref.replace(/^\.+/, '');
  // XFA dot syntax → slash form.
  return ref.replace(/\./g, '/');
}

// -------------------- datasets read/write --------------------

function hydrateValuesFromDatasets(fields: XfaField[], datasetsXml: string): void {
  // Locate <xfa:data> body — allow whitespace before `>` per LiveCycle convention.
  const dataMatch = /<(?:xfa:)?data\b[^>]*?\s*>([\s\S]*?)<\/(?:xfa:)?data\s*>/.exec(datasetsXml);
  if (!dataMatch) return;
  const dataXml = dataMatch[1];
  for (const f of fields) {
    if (f.bindMatchNone) continue;
    const val = readDatasetValueByPath(dataXml, f.bindingPath);
    if (val !== null) f.value = val;
  }
}

/**
 * Walk the datasets XML by following `bindingPath` segment-by-segment.
 * Each segment is a child-element name, optionally suffixed with `[N]`
 * to select the Nth (0-based) occurrence. Returns the leaf element's
 * text content, or null if any segment is missing.
 */
function readDatasetValueByPath(dataXml: string, path: string): string | null {
  if (!path) return null;
  const segments = path.split('/').filter(Boolean);
  let xml = dataXml;
  for (const seg of segments) {
    const idxMatch = /^(.+?)\[(\d+)\]$/.exec(seg);
    const name = idxMatch ? idxMatch[1] : seg;
    const wantIndex = idxMatch ? parseInt(idxMatch[2], 10) : 0;
    // Allow whitespace before the closing `>` on both open + close tags.
    const reOpen = new RegExp(
      `<(?:[^:>\\s]+:)?${escapeRegex(name)}\\b[^>]*?\\s*>([\\s\\S]*?)</(?:[^:>\\s]+:)?${escapeRegex(name)}\\s*>`,
      'g',
    );
    let count = 0;
    let matched: RegExpExecArray | null = null;
    let cm: RegExpExecArray | null;
    while ((cm = reOpen.exec(xml))) {
      if (count === wantIndex) { matched = cm; break; }
      count++;
    }
    if (!matched) {
      // Self-closing — only when index 0 (no inner content).
      const selfRe = new RegExp(`<(?:[^:>\\s]+:)?${escapeRegex(name)}\\b[^>]*?\\s*/\\s*>`);
      if (idxMatch == null && selfRe.test(xml)) return '';
      return null;
    }
    xml = matched[1];
  }
  // xml is now the inner content of the leaf. Strip child elements; return text.
  const text = xml.replace(/<[^>]*>/g, '').trim();
  return decodeXmlEntities(text);
}

/**
 * Set a value in the datasets XML, returning the modified full string.
 * If the path doesn't exist, the value is inserted at the deepest
 * existing parent (best-effort — XFA datasets are almost always
 * pre-populated with the full element tree by Designer).
 */
export function setDatasetValue(datasetsXml: string, bindingPath: string, value: string): string {
  if (!bindingPath) return datasetsXml;
  const segments = bindingPath.split('/').filter(Boolean);
  if (segments.length === 0) return datasetsXml;
  // We do a single-pass replacement of the leaf segment's text content.
  // Build a regex that matches the deepest path uniquely.
  // Strategy: walk segments and remember the (start, end) of each match.
  let cursor = 0;
  let leafStart = -1, leafEnd = -1;
  const escaped = encodeXmlEntities(value);
  const lookFor = (xml: string, seg: string, fromIdx: number): { open: number; closeStart: number; closeEnd: number } | null => {
    const re = new RegExp(`<(?:[^:>\\s]+:)?${escapeRegex(seg)}\\b[^>]*?>`, 'g');
    re.lastIndex = fromIdx;
    const m = re.exec(xml);
    if (!m) return null;
    const open = m.index;
    const openEnd = m.index + m[0].length;
    // Find matching close (skip same-name nesting).
    const closeRe = new RegExp(`<(/?)(?:[^:>\\s]+:)?${escapeRegex(seg)}\\b[^>]*?>`, 'g');
    closeRe.lastIndex = openEnd;
    let depth = 1;
    let cm: RegExpExecArray | null;
    while ((cm = closeRe.exec(xml))) {
      const isClose = cm[1] === '/';
      const isSelf = !isClose && cm[0].endsWith('/>');
      if (isSelf) continue;
      if (isClose) {
        depth--;
        if (depth === 0) {
          return { open: openEnd, closeStart: cm.index, closeEnd: cm.index + cm[0].length };
        }
      } else {
        depth++;
      }
    }
    return null;
  };

  let xml = datasetsXml;
  let scanFrom = 0;
  // Locate <xfa:data> root.
  const dataOpenRe = /<(?:xfa:)?data\b[^>]*>/.exec(xml);
  if (dataOpenRe) scanFrom = dataOpenRe.index + dataOpenRe[0].length;
  for (let i = 0; i < segments.length; i++) {
    const idxMatch = /^(.+?)\[(\d+)\]$/.exec(segments[i]);
    const name = idxMatch ? idxMatch[1] : segments[i];
    const wantIndex = idxMatch ? parseInt(idxMatch[2], 10) : 0;
    // Find the Nth same-name match starting from scanFrom.
    let cursor = scanFrom;
    let m: ReturnType<typeof lookFor> = null;
    for (let occ = 0; occ <= wantIndex; occ++) {
      m = lookFor(xml, name, cursor);
      if (!m) break;
      cursor = m.closeEnd;
      if (occ === wantIndex) break;
    }
    if (!m) {
      // Create missing tail elements at scanFrom (without indexes).
      const tail = segments.slice(i).map((s) => s.replace(/\[\d+\]$/, ''));
      const insert = tail.map((s) => `<${s}>`).join('') + escaped + tail.slice().reverse().map((s) => `</${s}>`).join('');
      return xml.slice(0, scanFrom) + insert + xml.slice(scanFrom);
    }
    if (i === segments.length - 1) {
      leafStart = m.open;
      leafEnd = m.closeStart;
      break;
    }
    scanFrom = m.open;
  }
  if (leafStart < 0 || leafEnd < 0) return xml;
  return xml.slice(0, leafStart) + escaped + xml.slice(leafEnd);
}

// -------------------- entity helpers --------------------

