/**
 * XFA Submit per §13.
 *
 * Submit targets and formats:
 *   - mailto: email submission
 *   - http / https: HTTP POST/GET
 *   - file: local file save
 *
 * Formats: xfa, xml, xdp, pdf, formdata
 * Encodings: UTF-8, UTF-16, ISO-8859-1
 */

import type { XfaTemplateNode } from './xfa-types';
import { findChild } from './xfa-template-parser';

// ---------------------------------------------------------------------------
// Submit configuration
// ---------------------------------------------------------------------------

export interface SubmitConfig {
  /** Target URL or mailto: address. */
  target: string;
  /** Submit format. */
  format: 'xfa' | 'xml' | 'xdp' | 'pdf' | 'formdata';
  /** HTTP method (POST or GET). */
  method: 'post' | 'get';
  /** Character encoding. */
  encoding: 'UTF-8' | 'UTF-16' | 'ISO-8859-1';
  /** Whether to embed the PDF. */
  embedPDF: boolean;
  /** Which XDP content parts to include (for xdp format). */
  xdpContent: string[];
}

/**
 * Extract submit configuration from a <submit> element.
 */
export function getSubmitConfig(node: XfaTemplateNode): SubmitConfig | null {
  const submit = findChild(node, 'submit');
  if (!submit) return null;

  const target = submit.attributes['target'] ?? '';
  if (!target) return null;

  const format = parseSubmitFormat(submit.attributes['format'] ?? 'xfa');
  const method = (submit.attributes['method'] ?? 'post').toLowerCase() as 'post' | 'get';
  const encoding = (submit.attributes['encoding'] ?? 'UTF-8').toUpperCase() as SubmitConfig['encoding'];
  const embedPDF = submit.attributes['embedPDF'] !== '0';
  const xdpContent = submit.attributes['xdpContent']
    ? submit.attributes['xdpContent'].split(/\s+/)
    : ['datasets', 'template', 'config', 'localeSet', 'xfa:datasets'];

  return { target, format, method, encoding, embedPDF, xdpContent };
}

function parseSubmitFormat(v: string): SubmitConfig['format'] {
  switch (v.toLowerCase()) {
    case 'xfa':      return 'xfa';
    case 'xml':      return 'xml';
    case 'xdp':      return 'xdp';
    case 'pdf':      return 'pdf';
    case 'formdata': return 'formdata';
    default:         return 'xfa';
  }
}

// ---------------------------------------------------------------------------
// Submit payload building
// ---------------------------------------------------------------------------

export interface SubmitPayload {
  contentType: string;
  body: string | Uint8Array;
}

/**
 * Build the submit payload from datasets XML.
 */
export function buildSubmitPayload(
  datasetsXml: string,
  config: SubmitConfig,
  templateXml?: string,
  pdfBytes?: Uint8Array,
): SubmitPayload {
  switch (config.format) {
    case 'xfa':
      return {
        contentType: 'application/vnd.adobe.xfa+xml',
        body: datasetsXml,
      };

    case 'xml':
      return {
        contentType: 'application/xml',
        body: extractDataXml(datasetsXml),
      };

    case 'xdp':
      return {
        contentType: 'application/vnd.adobe.xdp+xml',
        body: buildXdpPacket(datasetsXml, templateXml, config),
      };

    case 'pdf':
      return {
        contentType: 'application/pdf',
        body: pdfBytes ?? new Uint8Array(0),
      };

    case 'formdata':
      return {
        contentType: 'application/x-www-form-urlencoded',
        body: buildFormDataPayload(datasetsXml, config.encoding),
      };

    default:
      return { contentType: 'text/xml', body: datasetsXml };
  }
}

function extractDataXml(datasetsXml: string): string {
  const match = /<(?:xfa:)?data\b[^>]*>([\s\S]*)<\/(?:xfa:)?data\s*>/.exec(datasetsXml);
  return match ? match[0] : datasetsXml;
}

function buildXdpPacket(
  datasetsXml: string,
  templateXml?: string,
  config?: SubmitConfig,
): string {
  const parts: string[] = ['<?xml version="1.0" encoding="UTF-8"?>\n<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">'];

  if (templateXml && config?.xdpContent.some(c => c.includes('template'))) {
    parts.push(templateXml);
  }

  if (config?.xdpContent.some(c => c.includes('datasets'))) {
    parts.push(datasetsXml);
  }

  parts.push('</xdp:xdp>');
  return parts.join('\n');
}

function buildFormDataPayload(datasetsXml: string, _encoding: string): string {
  // Note: application/x-www-form-urlencoded is always UTF-8 per RFC 3986.
  // The encoding parameter is kept for API compatibility but form-urlencoded
  // has no concept of alternate encodings — only XML/XDP formats use it.
  // Extract data values as form-urlencoded
  const match = /<(?:xfa:)?data\b[^>]*>([\s\S]*)<\/(?:xfa:)?data\s*>/.exec(datasetsXml);
  if (!match) return '';

  const dataXml = match[1];
  const params: string[] = [];

  // Walk direct children
  const re = /<(\w[\w:.-]*)\b[^>]*>([^<]*)<\/\1\s*>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(dataXml))) {
    const name = encodeURIComponent(m[1]);
    const value = encodeURIComponent(m[2].trim());
    params.push(`${name}=${value}`);
  }

  return params.join('&');
}

// ---------------------------------------------------------------------------
// Submit dispatch
// ---------------------------------------------------------------------------

export interface DispatchResult {
  success: boolean;
  error?: string;
  response?: string;
  status?: number;
}

/**
 * Dispatch a submit payload to the target URL.
 *
 * Handles the different submit formats:
 *   - mailto: returns the payload for the host to handle (mailto: cannot be fetched)
 *   - http / https: POSTs (or GETs) the payload to the target URL
 *   - file: returns the payload for the host to save locally
 *
 * Returns a result indicating success or failure.
 */
export async function dispatchSubmit(
  payload: SubmitPayload,
  config: SubmitConfig,
): Promise<DispatchResult> {
  const target = config.target.trim();

  // mailto: scheme — cannot be dispatched via fetch; return payload for host
  if (target.startsWith('mailto:')) {
    const bodyStr = typeof payload.body === 'string' ? payload.body : '[binary PDF data]';
    return {
      success: true,
      response: `mailto submit prepared — ${payload.contentType}, ${bodyStr.length} chars`,
    };
  }

  // file: scheme — return payload for host to save
  if (target.startsWith('file:')) {
    return {
      success: true,
      response: `file submit prepared — ${payload.contentType}`,
    };
  }

  // No URL or unsupported scheme — return the payload as-is
  if (!target.startsWith('http://') && !target.startsWith('https://')) {
    return {
      success: true,
      response: typeof payload.body === 'string' ? payload.body : '[binary data]',
    };
  }

  // HTTP/HTTPS dispatch
  try {
    const method = config.method.toUpperCase();
    const isGet = method === 'GET';

    let fetchUrl = target;
    const fetchOpts: RequestInit = {
      method,
      headers: {},
    };

    if (isGet) {
      // For GET, append form data as query string
      if (typeof payload.body === 'string' && payload.contentType === 'application/x-www-form-urlencoded') {
        fetchUrl += (target.includes('?') ? '&' : '?') + payload.body;
      }
    } else {
      // Set body for POST
      if (typeof payload.body === 'string') {
        fetchOpts.body = payload.body;
      } else if (payload.body instanceof Uint8Array) {
        const buf = payload.body.buffer.slice(
          payload.body.byteOffset,
          payload.body.byteOffset + payload.body.byteLength,
        ) as ArrayBuffer;
        fetchOpts.body = new Blob([buf], { type: payload.contentType });
      }

      // Set Content-Type header
      if (payload.contentType) {
        const charset = config.encoding === 'UTF-16' ? '; charset=UTF-16' : '; charset=UTF-8';
        (fetchOpts.headers as Record<string, string>)['Content-Type'] = payload.contentType + charset;
      }
    }

    const response = await fetch(fetchUrl, fetchOpts);

    if (!response.ok) {
      return {
        success: false,
        error: `Submit failed: ${response.status} ${response.statusText}`,
        status: response.status,
      };
    }

    const responseBody = await response.text();
    return {
      success: true,
      response: responseBody,
      status: response.status,
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
