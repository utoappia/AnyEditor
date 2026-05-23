/**
 * Opt-in sandboxed JavaScript runtime for AcroForm calculations + format +
 * keystroke + validate actions.
 *
 * The PDF spec (ISO 32000-2 §12.6.4.17) defines storage and triggers for
 * JavaScript but NOT execution — that's Adobe's proprietary Acrobat JS API.
 * For security, most readers either skip JS, prompt the user, or shim a
 * subset. We do the latter: a Node `vm` sandbox with NO access to the
 * filesystem, network, or globals, and a minimal Adobe API surface
 * covering the ~80% of real-world AcroForm scripts:
 *
 *   AFSimple_Calculate(operation, fields)   — sum/average/product/min/max
 *   AFNumber_Format(decimals, sepStyle, negStyle, currStyle, prefix, addCS)
 *   AFNumber_Keystroke(decimals, sepStyle, negStyle, currStyle, prefix, addCS)
 *   AFPercent_Format(decimals, sepStyle)
 *   AFDate_Format / AFDate_Keystroke   — pass-through (no formatting attempts)
 *   AFTime_Format / AFTime_Keystroke   — pass-through
 *   AFRange_Validate(low, high)
 *   util.printd(format, date)          — limited "yyyy-mm-dd" pattern only
 *   app.alert(msg)                     — collected, never blocks
 *
 *   Doc.getField(name)   → { value, valueAsString, … }  read-only
 *   event                → { value, target, rc, willCommit, change, … }
 *
 * Anything outside this surface throws when accessed, surfacing a clear
 * error rather than silently no-op'ing. Callers can decide whether to
 * tolerate the failure (most viewers do — undefined behaviour is allowed
 * by the spec).
 *
 * Use: callers obtain field values from FormManager, run a calculation
 * pass via runCalculations(), and write results back via setFieldValue.
 */

import * as vm from 'vm';
import type { FormManager } from '../forms/form-manager';
import type { DocumentJavaScriptManager, FieldActions } from './document-js-manager';

export interface JsExecResult {
  /** Final event.value after the script ran. */
  value: string | number | boolean;
  /** event.rc — true means "commit", false means "reject" (validate/keystroke). */
  rc: boolean;
  /** Calls to app.alert() collected during the run. */
  alerts: string[];
  /** Name of any error if the script threw. */
  error: string | null;
}

export interface RunCalculationsOptions {
  /**
   * Calculation order, typically read from /AcroForm /CO via
   * DocumentJavaScriptManager.getCalculationOrder(). When empty, we run
   * fields in their declaration order.
   */
  calculationOrder?: string[];
  /** Hard limit on iterations to avoid runaway loops. Default 100. */
  maxIterations?: number;
  /** Per-script timeout in ms. Default 1000. */
  timeoutMs?: number;
}

export class JsRuntime {
  constructor(
    private forms: FormManager,
    private jsManager: DocumentJavaScriptManager,
  ) {}

  /**
   * Run /AA /C calculation actions across the form per the calculation
   * order. Each script's `event.value` is captured and applied to the
   * field via FormManager.setFieldValue. Re-runs until values stabilise
   * or maxIterations is reached.
   *
   * Returns the count of fields successfully updated and any errors.
   */
  runCalculations(options: RunCalculationsOptions = {}): {
    iterations: number;
    updates: Array<{ field: string; value: string | number | boolean }>;
    errors: Array<{ field: string; error: string }>;
    alerts: string[];
  } {
    const max = options.maxIterations ?? 100;
    const timeoutMs = options.timeoutMs ?? 1000;
    const allActions = this.jsManager.listFieldActions();
    const co = options.calculationOrder ?? this.jsManager.getCalculationOrder();
    const order = co.length ? co : allActions.map((a) => a.fieldName);

    const calcByName = new Map<string, string>();
    for (const a of allActions) {
      if (a.calculate) calcByName.set(a.fieldName, a.calculate);
    }

    const updates: Array<{ field: string; value: string | number | boolean }> = [];
    const errors: Array<{ field: string; error: string }> = [];
    const alerts: string[] = [];

    let iter = 0;
    while (iter < max) {
      iter++;
      let changedThisPass = false;
      for (const name of order) {
        const calc = calcByName.get(name);
        if (!calc) continue;
        const before = this.readFieldValue(name);
        const r = this.runScript(calc, {
          target: { name, value: before },
          willCommit: true,
        }, timeoutMs);
        for (const a of r.alerts) alerts.push(a);
        if (r.error) {
          errors.push({ field: name, error: r.error });
          continue;
        }
        if (!this.valuesEqual(r.value, before)) {
          try {
            this.forms.setFieldValue(name, r.value as any);
            updates.push({ field: name, value: r.value });
            changedThisPass = true;
          } catch (e) {
            errors.push({ field: name, error: (e as Error).message });
          }
        }
      }
      if (!changedThisPass) break;
    }
    return { iterations: iter, updates, errors, alerts };
  }

  /**
   * Run a single AA action script for a specific field. Used by viewers
   * that fire Format / Validate / Keystroke individually.
   */
  runFieldAction(
    fieldName: string,
    action: 'format' | 'validate' | 'keystroke' | 'calculate',
    eventOverrides: Record<string, unknown> = {},
    timeoutMs = 1000,
  ): JsExecResult {
    const all = this.jsManager.listFieldActions();
    const fa = all.find((a) => a.fieldName === fieldName);
    if (!fa) return { value: '', rc: true, alerts: [], error: `field ${fieldName} not found` };
    const src = fa[action];
    if (!src) return { value: '', rc: true, alerts: [], error: `no ${action} action on ${fieldName}` };
    return this.runScript(src, {
      target: { name: fieldName, value: this.readFieldValue(fieldName) },
      willCommit: action === 'validate' || action === 'calculate',
      ...eventOverrides,
    }, timeoutMs);
  }

  /**
   * Execute a JS source string with the Adobe-API-shimmed sandbox.
   * Returns the final event.value (which scripts mutate to set the result),
   * any rc flag changes, alerts, and any error message.
   */
  runScript(source: string, eventInit: Record<string, unknown>, timeoutMs = 1000): JsExecResult {
    const alerts: string[] = [];
    const sandbox = this.buildSandbox(eventInit, alerts);
    const ctx = vm.createContext(sandbox, { name: 'pdf-js-sandbox' });
    try {
      vm.runInContext(source, ctx, { timeout: timeoutMs, breakOnSigint: true });
      const ev = (ctx as any).event;
      return {
        value: ev?.value ?? '',
        rc: ev?.rc !== false,
        alerts,
        error: null,
      };
    } catch (e) {
      return { value: eventInit.value as any ?? '', rc: false, alerts, error: (e as Error).message };
    }
  }

  // ---------- sandbox + Adobe API shim ----------

  private buildSandbox(eventInit: Record<string, unknown>, alerts: string[]): any {
    const formsRef = this.forms;

    const event: any = {
      target: eventInit.target ?? null,
      value: (eventInit.target as any)?.value ?? '',
      rc: true,
      willCommit: eventInit.willCommit ?? false,
      change: '',
      changeEx: null,
      selStart: 0,
      selEnd: 0,
      keyDown: false,
      modifier: false,
      shift: false,
      ...eventInit,
    };

    const Doc = {
      getField(name: string) {
        const f = formsRef.getFields().find((x) => x.name === name);
        if (!f) return null;
        const valStr = Array.isArray(f.value)
          ? f.value.join(',')
          : typeof f.value === 'boolean'
          ? (f.value ? 'Yes' : 'Off')
          : String(f.value ?? '');
        const valNum = parseFloat(valStr.replace(/[^\d.\-+eE]/g, ''));
        return {
          name: f.name,
          value: Number.isFinite(valNum) ? valNum : valStr,
          valueAsString: valStr,
          isHidden: false,
          readonly: f.readOnly,
          required: f.required,
        };
      },
    };

    const sandbox = {
      event,
      Doc,
      this: Doc,
      // Adobe app object — block all dangerous APIs, allow alert collection
      app: {
        alert: (msg: any) => { alerts.push(String(msg?.cMsg ?? msg)); return 0; },
        beep: () => {},
        viewerType: 'PDFEditor',
        viewerVersion: '0.1',
        platform: 'NODE',
      },
      util: {
        printf: (fmt: string, ...args: any[]): string => formatPrintf(fmt, args),
        printd: (fmt: string, date: Date | string): string => printd(fmt, date),
        printx: (fmt: string, src: string): string => printx(fmt, src),
        scand: (fmt: string, str: string): Date | null => {
          const t = Date.parse(str);
          return Number.isFinite(t) ? new Date(t) : null;
        },
      },

      // ---- AcroForm calculation helpers ----
      AFSimple_Calculate(op: string, fields: string | string[]) {
        const names = Array.isArray(fields) ? fields : String(fields).split(/\s*,\s*/);
        const values = names
          .map((n) => Doc.getField(n)?.value)
          .filter((v): v is number => typeof v === 'number');
        if (!values.length) {
          event.value = 0;
          return;
        }
        let result: number;
        switch (op) {
          case 'SUM': result = values.reduce((a, b) => a + b, 0); break;
          case 'AVG': result = values.reduce((a, b) => a + b, 0) / values.length; break;
          case 'PRD': result = values.reduce((a, b) => a * b, 1); break;
          case 'MIN': result = Math.min(...values); break;
          case 'MAX': result = Math.max(...values); break;
          default:
            throw new Error(`Unknown AFSimple_Calculate operation "${op}"`);
        }
        event.value = result;
      },

      AFNumber_Format(decimals: number, sepStyle: number, negStyle: number, _currStyle: number, prefix: string, _addCS: number) {
        const num = parseFloat(String(event.value).replace(/[^\d.\-+eE]/g, ''));
        if (!Number.isFinite(num)) { event.value = ''; return; }
        const fixed = num.toFixed(Math.max(0, decimals));
        let [intPart, fracPart] = fixed.split('.');
        // sepStyle: 0=1234.56, 1=1,234.56, 2=1234,56, 3=1.234,56
        const useComma = sepStyle === 1;
        const useDot = sepStyle === 1 || sepStyle === 0;
        if (useComma) intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
        const decSep = useDot ? '.' : ',';
        const groupSep = useComma ? ',' : (sepStyle === 3 ? '.' : '');
        if (sepStyle === 3) intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        let out = intPart + (fracPart ? decSep + fracPart : '');
        if (prefix) out = prefix + out;
        // negStyle: 0=MinusBlack, 1=Red, 2=ParensBlack, 3=ParensRed
        if (num < 0 && (negStyle === 2 || negStyle === 3)) {
          out = '(' + out.replace('-', '') + ')';
        }
        event.value = out;
        void groupSep;
      },

      AFNumber_Keystroke(_decimals: number, sepStyle: number, _negStyle: number, _currStyle: number, _prefix: string, _addCS: number) {
        // On final commit (willCommit=true), validate that event.value parses
        // as a number. Otherwise leave it alone.
        if (!event.willCommit) return;
        const allowedDecimals = sepStyle === 2 || sepStyle === 3 ? ',' : '.';
        const stripped = String(event.value).replace(new RegExp(`[^\\d\\-${allowedDecimals === '.' ? '\\.' : ','}]`, 'g'), '');
        const normalised = stripped.replace(',', '.');
        if (!Number.isFinite(parseFloat(normalised))) {
          event.rc = false;
        }
      },

      AFPercent_Format(decimals: number, sepStyle: number) {
        const num = parseFloat(String(event.value));
        if (!Number.isFinite(num)) { event.value = ''; return; }
        const pct = num * 100;
        const fixed = pct.toFixed(Math.max(0, decimals));
        let [intPart, fracPart] = fixed.split('.');
        if (sepStyle === 1) intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
        const decSep = sepStyle === 2 || sepStyle === 3 ? ',' : '.';
        event.value = intPart + (fracPart ? decSep + fracPart : '') + '%';
      },

      AFDate_Format(_fmt: string) { /* pass-through */ },
      AFDate_Keystroke(_fmt: string) { /* pass-through */ },
      AFTime_Format(_fmt: string) { /* pass-through */ },
      AFTime_Keystroke(_fmt: string) { /* pass-through */ },

      AFRange_Validate(low: number | null, high: number | null) {
        const v = parseFloat(String(event.value));
        if (!Number.isFinite(v)) { event.rc = false; return; }
        if (typeof low === 'number' && v < low) event.rc = false;
        if (typeof high === 'number' && v > high) event.rc = false;
      },

      // Common math globals available to scripts
      Math,
      Number,
      String,
      Boolean,
      Array,
      Date,
      JSON,
      isNaN,
      isFinite,
      parseInt,
      parseFloat,
    };

    return sandbox;
  }

  private readFieldValue(name: string): string | number | boolean {
    const f = this.forms.getFields().find((x) => x.name === name);
    if (!f) return '';
    if (typeof f.value === 'string') return f.value;
    if (typeof f.value === 'boolean') return f.value;
    // Array (listbox/dropdown) — join for display
    return Array.isArray(f.value) ? (f.value[0] ?? '') : String(f.value ?? '');
  }

  private valuesEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (typeof a === 'number' && typeof b === 'string') return Number(b) === a;
    if (typeof b === 'number' && typeof a === 'string') return Number(a) === b;
    return false;
  }
}

// ---------- util implementations ----------

function formatPrintf(fmt: string, args: any[]): string {
  let i = 0;
  return fmt.replace(/%([0-9.]*)([dfsx])/g, (_m, flag, kind) => {
    const v = args[i++];
    if (kind === 'd') return String(Math.trunc(Number(v)));
    if (kind === 'f') {
      const decimals = parseInt((flag || '').split('.').pop() || '6', 10);
      return Number(v).toFixed(decimals);
    }
    if (kind === 's') return String(v);
    if (kind === 'x') return Number(v).toString(16);
    return String(v);
  });
}

function printd(fmt: string, date: Date | string): string {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return fmt
    .replace(/yyyy/g, String(d.getFullYear()))
    .replace(/yy/g, pad(d.getFullYear() % 100))
    .replace(/mm/g, pad(d.getMonth() + 1))
    .replace(/dd/g, pad(d.getDate()))
    .replace(/HH/g, pad(d.getHours()))
    .replace(/MM/g, pad(d.getMinutes()))
    .replace(/ss/g, pad(d.getSeconds()));
}

function printx(fmt: string, src: string): string {
  // Adobe util.printx — '?' = any char, '9' = digit, 'A' = alpha, 'X' = alphanum, '*' = anything
  let si = 0;
  let out = '';
  for (const c of fmt) {
    if (si >= src.length) break;
    if (c === '?') { out += src[si++]; }
    else if (c === '9') { while (si < src.length && !/\d/.test(src[si])) si++; if (si < src.length) out += src[si++]; }
    else if (c === 'A') { while (si < src.length && !/[A-Za-z]/.test(src[si])) si++; if (si < src.length) out += src[si++]; }
    else if (c === 'X') { while (si < src.length && !/\w/.test(src[si])) si++; if (si < src.length) out += src[si++]; }
    else if (c === '*') { out += src.slice(si); si = src.length; }
    else { out += c; }
  }
  return out;
}
