/**
 * XFA Error Codes per Appendix B.
 *
 * Error codes used across the XFA subsystem for validation,
 * script execution, data binding, and connectivity errors.
 */

// ---------------------------------------------------------------------------
// Error codes
// ---------------------------------------------------------------------------

export const XFA_ERRORS: Record<number, { code: number; message: string; severity: string }> = {
  // General errors (1-99)
  1:   { code: 1,   message: 'General error', severity: 'error' },
  2:   { code: 2,   message: 'Operation failed', severity: 'error' },
  3:   { code: 3,   message: 'Invalid argument', severity: 'error' },
  4:   { code: 4,   message: 'Index out of range', severity: 'error' },
  5:   { code: 5,   message: 'Object not found', severity: 'error' },
  6:   { code: 6,   message: 'Permission denied', severity: 'error' },
  7:   { code: 7,   message: 'File not found', severity: 'error' },
  8:   { code: 8,   message: 'Read error', severity: 'error' },
  9:   { code: 9,   message: 'Write error', severity: 'error' },
  10:  { code: 10,  message: 'Network error', severity: 'error' },

  // Template errors (100-199)
  100: { code: 100, message: 'Invalid template syntax', severity: 'error' },
  101: { code: 101, message: 'Missing required attribute', severity: 'error' },
  102: { code: 102, message: 'Invalid element nesting', severity: 'error' },
  103: { code: 103, message: 'Duplicate element ID', severity: 'warning' },
  104: { code: 104, message: 'Invalid layout type', severity: 'error' },
  105: { code: 105, message: 'Unknown element type', severity: 'warning' },

  // Data binding errors (200-299)
  200: { code: 200, message: 'Data binding failed', severity: 'error' },
  201: { code: 201, message: 'Invalid SOM expression', severity: 'error' },
  202: { code: 202, message: 'Data node not found', severity: 'warning' },
  203: { code: 203, message: 'Data type mismatch', severity: 'error' },
  204: { code: 204, message: 'Null value violation', severity: 'error' },
  205: { code: 205, message: 'Bind match mode error', severity: 'error' },

  // Validation errors (300-399)
  300: { code: 300, message: 'Validation failed', severity: 'error' },
  301: { code: 301, message: 'Null test failed', severity: 'error' },
  302: { code: 302, message: 'Script test failed', severity: 'error' },
  303: { code: 303, message: 'Picture test failed', severity: 'error' },
  304: { code: 304, message: 'Format test failed', severity: 'warning' },
  305: { code: 305, message: 'Pattern mismatch', severity: 'error' },

  // Calculation errors (400-499)
  400: { code: 400, message: 'Calculation error', severity: 'error' },
  401: { code: 401, message: 'Circular calculation reference', severity: 'error' },
  402: { code: 402, message: 'Division by zero', severity: 'error' },
  403: { code: 403, message: 'Numeric overflow', severity: 'warning' },

  // Script errors (500-599)
  500: { code: 500, message: 'Script execution error', severity: 'error' },
  501: { code: 501, message: 'Script syntax error', severity: 'error' },
  502: { code: 502, message: 'Script runtime error', severity: 'error' },
  503: { code: 503, message: 'Script timeout', severity: 'error' },
  504: { code: 504, message: 'Unknown function', severity: 'error' },
  505: { code: 505, message: 'Function argument error', severity: 'error' },
  506: { code: 506, message: 'Undefined variable', severity: 'warning' },
  507: { code: 507, message: 'Script: recursion limit exceeded', severity: 'error' },

  // Connectivity errors (600-699)
  600: { code: 600, message: 'Connection failed', severity: 'error' },
  601: { code: 601, message: 'SOAP fault', severity: 'error' },
  602: { code: 602, message: 'HTTP error', severity: 'error' },
  603: { code: 603, message: 'Submit failed', severity: 'error' },
  604: { code: 604, message: 'Connectivity: request timeout', severity: 'error' },

  // Signature errors (700-799)
  700: { code: 700, message: 'Signature error', severity: 'error' },
  701: { code: 701, message: 'Signature verification failed', severity: 'error' },
  702: { code: 702, message: 'Signature field locked', severity: 'warning' },

  // Security errors (800-899)
  800: { code: 800, message: 'Security: permission denied', severity: 'error' },
  801: { code: 801, message: 'Security: certificate not trusted', severity: 'error' },
  802: { code: 802, message: 'Security: certificate expired', severity: 'error' },

  // Internal errors (900-999)
  900: { code: 900, message: 'Internal: out of memory', severity: 'error' },
  901: { code: 901, message: 'Internal: implementation error', severity: 'error' },
};

// ---------------------------------------------------------------------------
// Error collector
// ---------------------------------------------------------------------------

export interface XfaError {
  code: number;
  message: string;
  severity: 'error' | 'warning';
  source?: string;
  path?: string;
}

export class XfaErrorCollector {
  private errors: XfaError[] = [];

  add(code: number, source?: string, path?: string): void {
    const def = XFA_ERRORS[code];
    const message = def?.message ?? `Unknown error ${code}`;
    const severity = (def?.severity as 'error' | 'warning') ?? 'error';

    // Dedup: skip if the exact same error (code + message + source + path) already exists
    if (this.errors.some(e => e.code === code && e.message === message && e.source === source && e.path === path)) {
      return;
    }

    this.errors.push({ code, message, severity, source, path });
  }

  addMessage(code: number, message: string, severity: 'error' | 'warning' = 'error', source?: string, path?: string): void {
    if (this.errors.some(e => e.code === code && e.message === message && e.source === source && e.path === path)) {
      return;
    }
    this.errors.push({ code, message, severity, source, path });
  }

  getErrors(): XfaError[] {
    return this.errors.filter(e => e.severity === 'error');
  }

  getWarnings(): XfaError[] {
    return this.errors.filter(e => e.severity === 'warning');
  }

  getAll(): XfaError[] {
    return [...this.errors];
  }

  hasErrors(): boolean {
    return this.errors.some(e => e.severity === 'error');
  }

  clear(): void {
    this.errors = [];
  }
}
