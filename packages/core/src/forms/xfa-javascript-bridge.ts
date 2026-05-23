/**
 * XFA JavaScript Bridge per §11 and §25.
 *
 * Provides the XFA-specific JavaScript API surface that scripts
 * running in <script contentType="text/javascript"> elements expect:
 *
 *   xfa.resolveNode(somExpr)  — SOM expression → XfaNode proxy
 *   xfa.datasets              — data DOM access
 *   xfa.form                  — template root
 *   node.rawValue / .value    — field value get/set
 *   node.access               — access control
 *   node.presence             — visibility
 *   app.alert(msg)            — message dialog
 *   app.execDialog()          — (placeholder) dialog
 *   util.printf(fmt, ...)     — printf-style formatting
 *   util.scand(fmt, str)      — scanf-style scanning
 *   $.field                   — SOM shortcut for resolveNode
 *
 * The bridge creates lightweight proxy objects that delegate to the
 * template DOM and data DOM, keeping the API consistent with Adobe's
 * XFA JavaScript model without requiring a real DOM.
 */

import type { XfaTemplateNode, XfaTemplateDom, XfaDataNode, XfaPresence, XfaAccess } from './xfa-types';
import { resolveSom, resolveSomFrom, resolveDataSom, getDataRef } from './xfa-som';
import { findByPath, serialize } from './xfa-data-dom';
import { addInstance as occurAddInstance, removeInstance as occurRemoveInstance, getOccurrenceInfo } from './xfa-occur';
import { parseMeasurement } from './xfa-measurements';
import { getFormatPicture } from './xfa-template-parser';
import { formatPicture } from './xfa-picture';
import { DEFAULT_LOCALE } from './xfa-locale';
import { buildSubmitPayload, dispatchSubmit, type SubmitConfig, type SubmitPayload } from './xfa-submit';
import type { XfaConnection } from './xfa-connection-set';
import { parseConnectionSet, parseSourceSet } from './xfa-connection-set';

// ---------------------------------------------------------------------------
// Bridge configuration
// ---------------------------------------------------------------------------

export interface XfaJsBridgeConfig {
  templateDom: XfaTemplateDom | null;
  dataRoot: XfaDataNode | null;
  contextNode?: XfaTemplateNode | null;
  onAlert?: (message: string, title?: string, severity?: number) => void;
  onSetValue?: (somPath: string, value: string) => void;
  localeSetXml?: string;
  configXml?: string;
  connectionSetXml?: string;
  sourceSetXml?: string;
  templateXml?: string;
  pdfBytes?: Uint8Array;
  onLoadFile?: (uri: string) => string | Promise<string>;
  onSubmit?: (payload: SubmitPayload, config: SubmitConfig) => Promise<{ success: boolean; error?: string }>;
  onFocusChange?: (somExpr: string | null) => void;
}

// ---------------------------------------------------------------------------
// XfaNode proxy
// ---------------------------------------------------------------------------

/**
 * Lightweight proxy wrapping an XfaTemplateNode for JS access.
 * Mirrors the Adobe XFA OM: `.rawValue`, `.value`, `.name`,
 * `.presence`, `.access`, `.oneOfChild`, `.nodes`, etc.
 */
export class XfaNodeProxy {
  private _templateNode: XfaTemplateNode;
  private _dataNode: XfaDataNode | null;
  private _config: XfaJsBridgeConfig;

  constructor(templateNode: XfaTemplateNode, config: XfaJsBridgeConfig) {
    this._templateNode = templateNode;
    this._config = config;
    this._dataNode = this.resolveDataNode();
  }

  private resolveDataNode(): XfaDataNode | null {
    if (!this._config.dataRoot) return null;
    const ref = getDataRef(this._templateNode);
    if (!ref) return null;
    const result = resolveDataSom(this._config.dataRoot, ref);
    if (Array.isArray(result)) return result[0] ?? null;
    return result;
  }

  private syncDataNode(): void {
    this._dataNode = this.resolveDataNode();
  }

  // --- Properties ---

  get name(): string {
    return this._templateNode.universal.name ?? '';
  }

  get somExpression(): string {
    const parts: string[] = [];
    let cur: XfaTemplateNode | null = this._templateNode;
    while (cur) {
      const n = cur.universal.name ?? cur.tagName;
      if (cur.parent) {
        const siblings = cur.parent.children.filter(s => (s.universal.name ?? s.tagName) === n);
        const idx = siblings.indexOf(cur);
        parts.unshift(idx > 0 ? `${n}[${idx}]` : n);
      } else if (n !== 'template') {
        parts.unshift(n);
      }
      cur = cur.parent;
    }
    return '$.' + parts.join('.');
  }

  /** The raw string value from the data DOM. */
  get rawValue(): string {
    this.syncDataNode();
    return this._dataNode?.textContent ?? '';
  }

  set rawValue(val: string) {
    this.syncDataNode();
    if (this._dataNode) {
      this._dataNode.textContent = val;
      this._dataNode.modified = true;
    } else if (this._config.dataRoot) {
      const ref = getDataRef(this._templateNode);
      if (ref) {
        const created = findByPath(this._config.dataRoot, ref.replace(/^xfa\.datasets\./, ''));
        if (created) {
          created.textContent = val;
          created.modified = true;
        }
      }
    }
    this._config.onSetValue?.(this.somExpression, val);
  }

  /** Formatted value — uses format picture if available, otherwise returns rawValue. */
  get value(): string {
    const picture = getFormatPicture(this._templateNode);
    if (!picture) return this.rawValue;
    const category = inferCategory(this._templateNode);
    return formatPicture(this.rawValue, picture, { category, locale: DEFAULT_LOCALE });
  }

  set value(val: string) {
    this.rawValue = val;
  }

  get presence(): XfaPresence {
    return this._templateNode.universal.presence ?? 'visible';
  }

  set presence(val: XfaPresence) {
    this._templateNode.universal.presence = val;
  }

  get access(): XfaAccess {
    return this._templateNode.universal.access ?? 'open';
  }

  set access(val: XfaAccess) {
    this._templateNode.universal.access = val;
  }

  get contentType(): string {
    return this._templateNode.attributes['contentType'] ?? 'text';
  }

  get dataType(): string {
    for (const child of this._templateNode.children) {
      if (child.domType === 'bind') {
        return child.attributes['dataType'] ?? '';
      }
    }
    return '';
  }

  get formattedValue(): string {
    const picture = getFormatPicture(this._templateNode);
    if (!picture) return this.rawValue;
    const category = inferCategory(this._templateNode);
    return formatPicture(this.rawValue, picture, { category, locale: DEFAULT_LOCALE });
  }

  get parent(): XfaNodeProxy | null {
    if (!this._templateNode.parent) return null;
    return new XfaNodeProxy(this._templateNode.parent, this._config);
  }

  get index(): number {
    if (!this._templateNode.parent) return 0;
    const siblings = this._templateNode.parent.children.filter(
      s => (s.universal.name ?? s.tagName) === (this._templateNode.universal.name ?? this._templateNode.tagName),
    );
    return siblings.indexOf(this._templateNode);
  }

  // --- Methods ---

  resolveNode(somExpr: string): XfaNodeProxy | XfaNodeProxy[] | null {
    const result = resolveSomFrom(this._templateNode, somExpr);
    if (!result) return null;
    if (Array.isArray(result)) return result.map(n => new XfaNodeProxy(n, this._config));
    return new XfaNodeProxy(result, this._config);
  }

  /** Get a named child element node. */
  nodes(): XfaNodeProxy[] {
    return this._templateNode.children.map(c => new XfaNodeProxy(c, this._config));
  }

  /** Get the first child of a given name. */
  namedChild(name: string): XfaNodeProxy | null {
    for (const child of this._templateNode.children) {
      if ((child.universal.name ?? child.tagName) === name) {
        return new XfaNodeProxy(child, this._config);
      }
    }
    return null;
  }

  /** Append a new data instance (delegates to xfa-occur). */
  addInstance(_index?: number): number {
    if (!this._config.dataRoot || !this._config.templateDom) return -1;
    const result = occurAddInstance(this._templateNode, this._config.dataRoot, this._config.templateDom);
    if (!result) return -1;
    const info = getOccurrenceInfo(this._templateNode);
    return info.current - 1;
  }

  /** Remove an instance (delegates to xfa-occur). */
  removeInstance(index: number): void {
    if (!this._config.dataRoot) return;
    occurRemoveInstance(this._templateNode, index, this._config.dataRoot);
  }

  /** Set the selected instance index. */
  setIndex(index: number): void {
    const info = getOccurrenceInfo(this._templateNode);
    if (index >= 0 && index < info.current) {
      const current = info.current - 1;
      if (current !== index) {
        const parent = this._templateNode.parent;
        if (parent) {
          // Work directly on parent.children so the splice actually mutates the DOM.
          // The current instance index maps to the same-named sibling at position
          // `current` within the full children array; similarly for `index`.
          const name = this._templateNode.universal.name ?? this._templateNode.tagName;
          const sameName = parent.children.filter(c => (c.universal.name ?? c.tagName) === name);
          if (index < sameName.length && current < sameName.length) {
            const sourceNode = sameName[current];
            const targetNode = sameName[index];
            const sourceIdx = parent.children.indexOf(sourceNode);
            const targetIdx = parent.children.indexOf(targetNode);
            if (sourceIdx >= 0 && targetIdx >= 0) {
              // Remove from old position
              parent.children.splice(sourceIdx, 1);
              // Re-find target index (may have shifted after removal)
              const newTargetIdx = parent.children.indexOf(targetNode);
              // Insert at new position
              parent.children.splice(newTargetIdx, 0, sourceNode);
            }
          }
        }
      }
    }
  }

  /** Re-merge the data into this node (re-resolve binding). */
  remerge(): void {
    this._dataNode = this.resolveDataNode();
  }

  /** Execute a script in this node's context. */
  execScript(script: string, language?: string): void {
    executeXfaScript(script, {
      ...this._config,
      contextNode: this._templateNode,
    });
  }

  /** Assign a new value to a property. */
  assignNode(somExpr: string, value: any): void {
    const node = this.resolveNode(somExpr);
    if (node && !Array.isArray(node)) {
      node.rawValue = String(value ?? '');
    }
  }

  /** Get the underlying template node (internal use). */
  get _node(): XfaTemplateNode {
    return this._templateNode;
  }
}

import type { PictureCategory } from './xfa-picture';

function inferCategory(node: XfaTemplateNode): PictureCategory {
  const uiChild = node.children.find(c => c.domType === 'ui');
  if (uiChild) {
    for (const child of uiChild.children) {
      if (child.tagName === 'datetimeedit') return 'date';
      if (child.tagName === 'numericedit') return 'num';
      if (child.tagName === 'passwordedit') return 'text';
    }
  }
  const ct = node.attributes['contentType'] ?? '';
  if (ct.includes('date') || ct.includes('time')) return 'date';
  if (ct === 'integer' || ct === 'decimal' || ct === 'float') return 'num';
  return 'text';
}

// ---------------------------------------------------------------------------
// xfa host object
// ---------------------------------------------------------------------------

export class XfaHostObject {
  private _config: XfaJsBridgeConfig;

  constructor(config: XfaJsBridgeConfig) {
    this._config = config;
  }

  get form(): XfaNodeProxy | null {
    if (!this._config.templateDom) return null;
    return new XfaNodeProxy(this._config.templateDom.root, this._config);
  }

  get template(): XfaNodeProxy | null {
    return this.form;
  }

  get datasets(): XfaDataNodeProxy | null {
    if (!this._config.dataRoot) return null;
    return new XfaDataNodeProxy(this._config.dataRoot, this._config);
  }

  get records(): XfaDataNodeProxy | null {
    return this.datasets;
  }

  get localeSet(): Record<string, any> {
    const { parseLocaleSet } = require('./xfa-locale');
    const xml = this._config.localeSetXml;
    if (xml) {
      return Object.fromEntries(parseLocaleSet(xml));
    }
    return Object.fromEntries(parseLocaleSet(
      '<localeSet xmlns="http://www.xfa.org/schema/xfa-locale/2.7/"><locale name="en_US"/></localeSet>',
    ));
  }

  get config(): Record<string, any> {
    const { parseConfigPacket } = require('./xfa-config');
    const xml = this._config.configXml;
    if (xml) {
      return parseConfigPacket(xml);
    }
    return parseConfigPacket(
      '<config xmlns="http://www.xfa.org/schema/xfa-config/3.0/"><present/><pdf/><agent/></config>',
    );
  }

  get connectionSet(): Record<string, any> {
    const xml = this._config.connectionSetXml;
    const connections = xml ? parseConnectionSet(xml) : [];
    const sources = this._config.sourceSetXml ? parseSourceSet(this._config.sourceSetXml) : [];
    return { connections, sources };
  }

  /**
   * Resolve a SOM expression to a node proxy.
   * This is the primary API: `xfa.resolveNode("$.form.page1.field1")`.
   */
  resolveNode(somExpr: string): XfaNodeProxy | XfaNodeProxy[] | null {
    if (!this._config.templateDom) return null;

    const result = resolveSom(this._config.templateDom, somExpr);
    if (!result) return null;

    if (Array.isArray(result)) {
      // Filter to only template nodes (resolveSom may also return data nodes)
      const templateNodes = result.filter(
        (n): n is XfaTemplateNode => 'domType' in n,
      );
      if (templateNodes.length === 0) return null;
      return templateNodes.map(n => new XfaNodeProxy(n, this._config));
    }
    // resolveSom may return a data node for xfa.datasets.* expressions;
    // only wrap template nodes in XfaNodeProxy
    if ('domType' in result) {
      return new XfaNodeProxy(result as XfaTemplateNode, this._config);
    }
    return null;
  }

  /**
   * Resolve a SOM expression against the data DOM.
   */
  resolveNodes(somExpr: string): XfaDataNodeProxy | XfaDataNodeProxy[] | null {
    if (!this._config.dataRoot) return null;
    const result = resolveDataSom(this._config.dataRoot, somExpr);
    if (!result) return null;
    if (Array.isArray(result)) {
      return result.map(n => new XfaDataNodeProxy(n, this._config));
    }
    return new XfaDataNodeProxy(result, this._config);
  }

  /** Create a new connection from the connection set. */
  createConnection(name?: string): Record<string, any> {
    const xml = this._config.connectionSetXml;
    const connections = xml ? parseConnectionSet(xml) : [];
    const conn = name ? connections.find(c => c.name === name) : connections[0];
    if (!conn) {
      return {
        name: name ?? '',
        execute: async () => ({ success: false, error: `Connection "${name ?? ''}" not found` }),
        getConnectionInfo: () => ({ name: '', type: 'unknown', uri: '' }),
      };
    }
    const bridgeConfig = this._config;
    return {
      name: conn.name,
      type: conn.type,
      uri: conn.uri ?? '',
      getConnectionInfo: () => ({
        name: conn.name,
        type: conn.type,
        uri: conn.uri ?? '',
        method: conn.method ?? 'POST',
        operation: conn.operation ?? '',
        contentEncoding: conn.contentEncoding ?? 'UTF-8',
        inputMapping: conn.inputMapping,
        outputMapping: conn.outputMapping,
      }),
      execute: async (inputData?: Record<string, string>): Promise<Record<string, any>> => {
        try {
          if (conn.type === 'soap' && conn.uri) {
            const envelope = buildSoapEnvelope(conn, inputData ?? {});
            const response = await fetch(conn.uri, {
              method: conn.method ?? 'POST',
              headers: {
                'Content-Type': `text/xml; charset=${conn.contentEncoding ?? 'UTF-8'}`,
                ...(conn.soapAction ? { SOAPAction: conn.soapAction } : {}),
              },
              body: envelope,
            });
            if (!response.ok) {
              return { success: false, error: `SOAP request failed: ${response.status} ${response.statusText}` };
            }
            const responseBody = await response.text();
            const mapped = applyOutputMapping(conn, responseBody);
            return { success: true, data: mapped };
          }
          if (conn.type === 'http' && conn.uri) {
            const isGet = (conn.method ?? 'POST') === 'GET';
            const params = buildQueryParams(conn, inputData ?? {});
            const url = isGet ? `${conn.uri}?${params}` : conn.uri;
            const fetchOpts: RequestInit = {
              method: conn.method ?? 'POST',
              headers: { 'Content-Type': `application/x-www-form-urlencoded; charset=${conn.contentEncoding ?? 'UTF-8'}` },
            };
            if (!isGet) fetchOpts.body = params;
            const response = await fetch(url, fetchOpts);
            if (!response.ok) {
              return { success: false, error: `HTTP request failed: ${response.status} ${response.statusText}` };
            }
            const responseBody = await response.text();
            const mapped = applyOutputMapping(conn, responseBody);
            return { success: true, data: mapped };
          }
          return { success: false, error: `Unsupported connection type: ${conn.type}` };
        } catch (err) {
          return { success: false, error: err instanceof Error ? err.message : String(err) };
        }
      },
    };
  }

  /** Load an external file — delegates to host callback when available. */
  /* async loadFile not supported — synchronous callback only */
  loadFile(uri: string): string {
    if (this._config.onLoadFile) {
      const result = this._config.onLoadFile(uri);
      if (typeof result === 'string') return result;
      if (result && typeof result === 'object' && typeof (result as any).then === 'function') {
        console.warn(
          `xfa.loadFile("${uri}"): onLoadFile returned a Promise, but loadFile is synchronous. ` +
          'The result will be lost. Use a synchronous callback instead.',
        );
      }
      return '';
    }
    if (uri.startsWith('data:')) {
      const commaIdx = uri.indexOf(',');
      if (commaIdx >= 0) {
        try {
          return atob(uri.slice(commaIdx + 1));
        } catch {
          return '';
        }
      }
      return '';
    }
    return '';
  }

  private _focusedField: XfaNodeProxy | null = null;

  /** Set the focus to a node — resolves the SOM expression and tracks focused field. */
  setFocus(somExpr: string): void {
    const resolved = this.resolveNode(somExpr);
    if (resolved && !Array.isArray(resolved)) {
      this._focusedField = resolved;
      this._config.onFocusChange?.(somExpr);
    }
  }

  /** Get the currently focused field node. */
  getField(): XfaNodeProxy | null {
    return this._focusedField;
  }

  /**
   * Submit the form.
   */
  async submit(target?: string): Promise<Record<string, any>> {
    const { getSubmitConfig } = require('./xfa-submit') as typeof import('./xfa-submit');
    const node = this._config.contextNode ?? this._config.templateDom?.root;
    if (!node) return { success: false, error: 'No template context available for submit' };
    let submitConfig = getSubmitConfig(node);
    if (!submitConfig && target) {
      submitConfig = {
        target,
        format: 'xfa',
        method: 'post',
        encoding: 'UTF-8',
        embedPDF: false,
        xdpContent: ['datasets', 'template', 'config', 'localeSet', 'xfa:datasets'],
      };
    }
    if (!submitConfig) return { success: false, error: 'No submit configuration found and no target specified' };
    const datasetsXml = this._config.dataRoot ? serialize(this._config.dataRoot) : '';
    const payload = buildSubmitPayload(datasetsXml, submitConfig, this._config.templateXml, this._config.pdfBytes);
    if (this._config.onSubmit) {
      return this._config.onSubmit(payload, submitConfig);
    }
    return dispatchSubmit(payload, submitConfig);
  }
}

// ---------------------------------------------------------------------------
// Data node proxy (for xfa.datasets access)
// ---------------------------------------------------------------------------

export class XfaDataNodeProxy {
  private _dataNode: XfaDataNode;
  private _config: XfaJsBridgeConfig;

  constructor(dataNode: XfaDataNode, config: XfaJsBridgeConfig) {
    this._dataNode = dataNode;
    this._config = config;
  }

  get name(): string {
    return this._dataNode.tagName;
  }

  get value(): string {
    return this._dataNode.textContent;
  }

  set value(val: string) {
    this._dataNode.textContent = val;
    this._dataNode.modified = true;
  }

  /** Alias for value — data nodes use .value per spec. */
  get rawValue(): string {
    return this._dataNode.textContent;
  }

  set rawValue(val: string) {
    this.value = val;
  }

  get parent(): XfaDataNodeProxy | null {
    if (!this._dataNode.parent) return null;
    return new XfaDataNodeProxy(this._dataNode.parent, this._config);
  }

  nodes(): XfaDataNodeProxy[] {
    return this._dataNode.children.map(c => new XfaDataNodeProxy(c, this._config));
  }

  namedChild(name: string): XfaDataNodeProxy | null {
    for (const child of this._dataNode.children) {
      if (child.tagName === name) return new XfaDataNodeProxy(child, this._config);
    }
    return null;
  }

  /** Append a new child data node. */
  appendChild(tagName: string, textContent?: string): XfaDataNodeProxy {
    const child: XfaDataNode = {
      tagName,
      attributes: {},
      textContent: textContent ?? '',
      children: [],
      parent: this._dataNode,
      sourceStart: -1,
      sourceEnd: -1,
      modified: true,
    };
    this._dataNode.children.push(child);
    return new XfaDataNodeProxy(child, this._config);
  }

  /** Remove this node from its parent. */
  remove(): void {
    if (this._dataNode.parent) {
      const idx = this._dataNode.parent.children.indexOf(this._dataNode);
      if (idx >= 0) this._dataNode.parent.children.splice(idx, 1);
      this._dataNode.parent = null;
    }
  }

  /** Get attribute value. */
  getAttribute(name: string): string {
    return this._dataNode.attributes[name] ?? '';
  }

  /** Set attribute value. */
  setAttribute(name: string, value: string): void {
    this._dataNode.attributes[name] = value;
    this._dataNode.modified = true;
  }

  /** Get all attribute names. */
  get attributes(): Record<string, string> {
    return { ...this._dataNode.attributes };
  }

  /** Clone this data node (deep copy without parent). */
  clone(): XfaDataNodeProxy {
    const clone = deepCloneData(this._dataNode);
    return new XfaDataNodeProxy(clone, this._config);
  }

  get _node(): XfaDataNode {
    return this._dataNode;
  }
}

function deepCloneData(node: XfaDataNode): XfaDataNode {
  return {
    tagName: node.tagName,
    attributes: { ...node.attributes },
    textContent: node.textContent,
    children: node.children.map(deepCloneData),
    parent: null,
    sourceStart: -1,
    sourceEnd: -1,
    modified: true,
  };
}

// ---------------------------------------------------------------------------
// app host object
// ---------------------------------------------------------------------------

export class XfaAppObject {
  private _onAlert?: (message: string, title?: string, severity?: number) => void;

  constructor(onAlert?: (message: string, title?: string, severity?: number) => void) {
    this._onAlert = onAlert;
  }

  /**
   * Display an alert message.
   * severity: 0=Error, 1=Warning, 2=Information, 3=Status (per §25)
   */
  alert(message: string, title?: string, severity?: number): void {
    this._onAlert?.(message, title, severity);
  }

  /** Display a response dialog. */
  response(message: string, title?: string, defaultResponse?: string, mismatch?: string): string {
    // Synchronous dialog — return default if provided
    if (defaultResponse !== undefined) return defaultResponse;
    return '';
  }

  /** Execute a menu item. */
  execMenuItem(name: string): void {
    console.warn(`app.execMenuItem("${name}") — menu items are not supported in this environment`);
  }

  /** Get/set the active document language. */
  private _language: string = 'ENU';

  get language(): string {
    return this._language;
  }

  set language(val: string) {
    this._language = val;
  }

  /** Get runtime platform info. */
  get platform(): string {
    return typeof navigator !== 'undefined' ? navigator.platform : 'Win32';
  }

  /** Get viewer name. */
  get viewerName(): string {
    return 'AnyEditor';
  }

  /** Get viewer version. */
  get viewerVersion(): string {
    return '1.0.0';
  }

  /** Get current date/time. */
  get currentDateTime(): Date {
    return new Date();
  }

  /** Get/Set focused field. */
  private _focusedNode: any = null;

  get focus(): any {
    return this._focusedNode;
  }

  set focus(node: any) {
    this._focusedNode = node;
  }

  /** Close the document. */
  closeDoc(): void {
    // Host-environment method — requires browser runtime
  }

  /** Open a document. */
  openDoc(_path: string): any {
    // Host-environment method — requires browser runtime
    return null;
  }

  /** Print the document. */
  print(_silent?: boolean): void {
    // Host-environment method — requires browser runtime
  }
}

// ---------------------------------------------------------------------------
// util host object
// ---------------------------------------------------------------------------

export class XfaUtilObject {
  /**
   * printf-style formatting per §25.
   *
   * Format specifiers:
   *   %d — integer
   *   %f — float
   *   %s — string
   *   %x — hex (lower)
   *   %X — hex (upper)
   *   %o — octal
   *   %e — scientific notation
   *   %% — literal %
   */
  printf(format: string, ...args: any[]): string {
    let result = '';
    let argIdx = 0;
    let i = 0;

    while (i < format.length) {
      if (format[i] === '%' && i + 1 < format.length) {
        i++;
        if (format[i] === '%') {
          result += '%';
          i++;
          continue;
        }

        // Parse width/precision
        let width = '';
        let precision = '';
        while (i < format.length && /\d/.test(format[i])) {
          width += format[i++];
        }
        if (i < format.length && format[i] === '.') {
          i++;
          while (i < format.length && /\d/.test(format[i])) {
            precision += format[i++];
          }
        }

        // Parse specifier
        const spec = format[i++];
        const arg = argIdx < args.length ? args[argIdx++] : '';
        const w = width ? parseInt(width, 10) : 0;
        const p = precision ? parseInt(precision, 10) : undefined;
        let formatted = this.formatArg(spec, arg, w, p);
        result += formatted;
      } else {
        result += format[i++];
      }
    }

    return result;
  }

  private formatArg(spec: string, arg: any, width: number, precision?: number): string {
    let s: string;

    switch (spec) {
      case 'd':
      case 'i':
        s = String(Math.round(Number(arg) || 0));
        break;
      case 'f': {
        const n = Number(arg) || 0;
        const places = precision ?? 2;
        s = n.toFixed(places);
        break;
      }
      case 'e': {
        const n = Number(arg) || 0;
        const places = precision ?? 6;
        s = n.toExponential(places);
        break;
      }
      case 's':
        s = String(arg ?? '');
        break;
      case 'x':
        s = (Number(arg) || 0).toString(16).toLowerCase();
        break;
      case 'X':
        s = (Number(arg) || 0).toString(16).toUpperCase();
        break;
      case 'o':
        s = (Number(arg) || 0).toString(8);
        break;
      default:
        s = String(arg ?? '');
    }

    // Apply width padding
    if (width > s.length) {
      s = s.padStart(width, ' ');
    }

    return s;
  }

  /**
   * scanf-style scanning per §25.
   * Parses a string according to a format pattern.
   */
  scand(format: string, input: string): any[] {
    const results: any[] = [];
    let inputIdx = 0;
    let formatIdx = 0;

    while (formatIdx < format.length && inputIdx < input.length) {
      if (format[formatIdx] === '%' && formatIdx + 1 < format.length) {
        formatIdx++;
        if (format[formatIdx] === '%') {
          if (input[inputIdx] === '%') inputIdx++;
          formatIdx++;
          continue;
        }

        // Skip width
        while (formatIdx < format.length && /\d/.test(format[formatIdx])) formatIdx++;

        const spec = format[formatIdx++];
        const remaining = input.slice(inputIdx);

        switch (spec) {
          case 'd':
          case 'i': {
            const m = remaining.match(/^(\s*)(-?\d+)/);
            if (m) {
              results.push(parseInt(m[2], 10));
              inputIdx += m[0].length;
            }
            break;
          }
          case 'f': {
            const m = remaining.match(/^(\s*)(-?\d+\.?\d*)/);
            if (m) {
              results.push(parseFloat(m[2]));
              inputIdx += m[0].length;
            }
            break;
          }
          case 's': {
            const m = remaining.match(/^(\S+)/);
            if (m) {
              results.push(m[1]);
              inputIdx += m[1].length;
            }
            break;
          }
          default:
            break;
        }
      } else {
        // Literal match
        if (format[formatIdx] === input[inputIdx]) {
          inputIdx++;
        }
        formatIdx++;
      }
    }

    return results;
  }

  /**
   * Print an XFA date value per §25.
   */
  printd(picture: string, date: Date | number | string): string {
    const d = typeof date === 'number' ? new Date(date)
      : typeof date === 'string' ? new Date(date)
      : date;
    return this.formatXfaDate(d, picture);
  }

  /**
   * Scan an XFA date string per §25.
   */
  printx(picture: string, value: string): string {
    // Edit mask: apply character-by-character mapping
    let result = '';
    let vi = 0;
    for (let pi = 0; pi < picture.length; pi++) {
      const ch = picture[pi];
      if (ch === 'X' || ch === 'x') {
        // Map: convert to uppercase/lowercase
        result += vi < value.length ? value[vi++] : '';
      } else if (ch === 'A') {
        // Alphanumeric
        result += vi < value.length ? value[vi++] : '';
      } else if (ch === '9') {
        // Numeric
        result += vi < value.length ? value[vi++] : '';
      } else {
        result += ch;
      }
    }
    return result;
  }

  private formatXfaDate(d: Date, picture: string): string {
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const year = d.getFullYear();
    const month = d.getMonth() + 1;
    const day = d.getDate();
    const hours = d.getHours();
    const minutes = d.getMinutes();
    const seconds = d.getSeconds();

    const monthFull = d.toLocaleString('en-US', { month: 'long' });
    const monthAbbr = d.toLocaleString('en-US', { month: 'short' });

    // Single-pass replacement using a regex that matches all date/time
    // patterns at once. Longer patterns are listed first so the engine
    // prefers them over shorter prefixes (e.g. YYYY before YY).
    const tokenRe = /MMMM|MMM|YYYY|YY|MM|DD|HH|mm|SS|ss/g;
    return picture.replace(tokenRe, (match) => {
      switch (match) {
        case 'YYYY': return String(year);
        case 'YY':   return String(year % 100);
        case 'MMMM': return monthFull;
        case 'MMM':  return monthAbbr;
        case 'MM':   return pad2(month);
        case 'DD':   return pad2(day);
        case 'HH':   return pad2(hours);
        case 'mm':   return pad2(minutes);
        case 'SS':   return pad2(seconds);
        case 'ss':   return String(seconds);
        default:     return match;
      }
    });
  }

  /**
   * Convert a measurement string to points.
   */
  measurementToPoints(measurement: string): number {
    const m = parseMeasurement(measurement);
    return m?.pt ?? 0;
  }
}

// ---------------------------------------------------------------------------
// Bridge factory
// ---------------------------------------------------------------------------

/**
 * Build the JavaScript sandbox globals for XFA script execution.
 *
 * Returns an object with the host objects (`xfa`, `app`, `util`, `$`)
 * that should be injected into the JS execution context.
 */
export function createJsBridge(config: XfaJsBridgeConfig): {
  xfa: XfaHostObject;
  app: XfaAppObject;
  util: XfaUtilObject;
  $: XfaHostObject;
} {
  const xfa = new XfaHostObject(config);
  const app = new XfaAppObject(config.onAlert);
  const util = new XfaUtilObject();

  return { xfa, app, util, $: xfa };
}

/**
 * Execute an XFA JavaScript script string in a sandboxed context.
 *
 * Creates the host objects, wraps the script to catch errors,
 * and returns the result.
 */
export function executeXfaScript(
  script: string,
  config: XfaJsBridgeConfig,
): { result?: any; error?: string } {
  try {
    const { xfa, app, util } = createJsBridge(config);

    // Build sandbox function
    const sandbox = new Function(
      'xfa', 'app', 'util', '$',
      `"use strict";\n${script}`,
    );

    const result = sandbox(xfa, app, util, xfa);
    return { result };
  } catch (err: any) {
    return { error: err?.message ?? String(err) };
  }
}

// ---------------------------------------------------------------------------
// Connection helpers
// ---------------------------------------------------------------------------

function buildSoapEnvelope(conn: XfaConnection, inputData: Record<string, string>): string {
  if (conn.envelope) {
    let envelope = conn.envelope;
    for (const mapping of conn.inputMapping) {
      const value = mapping.somRef ? (inputData[mapping.somRef] ?? inputData[mapping.paramName] ?? '') : (inputData[mapping.paramName] ?? '');
      envelope = envelope.replace(new RegExp(`\\{${escapeRegex(mapping.paramName)}\\}`, 'g'), escapeXml(value));
    }
    return envelope;
  }
  const ns = conn.wsdlUri ? ` xmlns="${conn.wsdlUri}"` : '';
  let body = '';
  for (const mapping of conn.inputMapping) {
    const value = mapping.somRef ? (inputData[mapping.somRef] ?? inputData[mapping.paramName] ?? '') : (inputData[mapping.paramName] ?? '');
    body += `    <${mapping.paramName}>${escapeXml(value)}</${mapping.paramName}>\n`;
  }
  const operation = conn.operation ?? 'execute';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"${ns}>\n  <soapenv:Body>\n    <${operation}>\n${body}    </${operation}>\n  </soapenv:Body>\n</soapenv:Envelope>`;
}

function buildQueryParams(conn: XfaConnection, inputData: Record<string, string>): string {
  const params: string[] = [];
  for (const mapping of conn.inputMapping) {
    const value = mapping.somRef ? (inputData[mapping.somRef] ?? inputData[mapping.paramName] ?? '') : (inputData[mapping.paramName] ?? '');
    params.push(`${encodeURIComponent(mapping.paramName)}=${encodeURIComponent(value)}`);
  }
  return params.join('&');
}

function applyOutputMapping(_conn: XfaConnection, responseBody: string): Record<string, any> {
  try {
    const text = responseBody.replace(/<[^>]*>/g, '').trim();
    const parsed = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null ? parsed : { raw: text };
  } catch {
    return { raw: responseBody };
  }
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
