/**
 * XFA Connection Set per §20.
 *
 * Parses the <connectionSet> packet for:
 * - SOAP operations
 * - HTTP operations
 * - Input/output SOM mappings
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface XfaConnection {
  name: string;
  type: 'soap' | 'http' | 'unknown';
  /** Target URL. */
  uri?: string;
  /** HTTP method. */
  method?: 'GET' | 'POST';
  /** Content encoding (e.g. 'UTF-8', 'base64'). */
  contentEncoding?: string;
  /** WSDL URI for SOAP. */
  wsdlUri?: string;
  /** WSDL definition (inline content). */
  wsdl?: string;
  /** Operation name. */
  operation?: string;
  /** SOAP action header value. */
  soapAction?: string;
  /** SOAP envelope template. */
  envelope?: string;
  /** Input data mapping (SOM ref → parameter name). */
  inputMapping: Array<{ somRef: string; paramName: string }>;
  /** Output data mapping (parameter name → SOM ref). */
  outputMapping: Array<{ paramName: string; somRef: string }>;
}

export interface XfaSourceSetItem {
  name: string;
  uri?: string;
  /** Data type hint (e.g. 'xml', 'html', 'text'). */
  dataType?: string;
  /** MIME content type. */
  contentType?: string;
  /** Inline data (base64 or text). */
  data?: string;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/**
 * Parse the connectionSet packet XML.
 */
export function parseConnectionSet(xml: string): XfaConnection[] {
  const connections: XfaConnection[] = [];
  const re = /<(?:[^:>\s]+:)?connection\b([^>]*)>/g;
  let m: RegExpExecArray | null;

  while ((m = re.exec(xml))) {
    const attrs = m[1];
    const name = getAttr(attrs, 'name') ?? '';
    const type = parseConnectionType(getAttr(attrs, 'type') ?? '');

    const connection: XfaConnection = {
      name,
      type,
      inputMapping: [],
      outputMapping: [],
    };

    // Extract HTTP attributes from <connection> element
    const uri = getAttr(attrs, 'uri');
    if (uri) connection.uri = uri;

    const method = getAttr(attrs, 'method');
    if (method) connection.method = method.toUpperCase() === 'GET' ? 'GET' : 'POST';

    const contentEncoding = getAttr(attrs, 'contentEncoding');
    if (contentEncoding) connection.contentEncoding = contentEncoding;

    // Find the matching close tag body
    const nsPrefix = m[0].match(/^<([^:>\s]+):/)?.[1];
    const closeTag = nsPrefix ? `</${nsPrefix}:connection>` : `</connection>`;
    const closeIdx = xml.indexOf(closeTag, m.index + m[0].length);
    const body = closeIdx >= 0 ? xml.slice(m.index + m[0].length, closeIdx) : '';

    // Operation
    const opMatch = /<operation\b([^>]*)>/g.exec(body);
    if (opMatch) {
      connection.operation = getAttr(opMatch[1], 'name') ?? '';
      connection.uri = getAttr(opMatch[1], 'uri') ?? connection.uri;
      connection.wsdlUri = getAttr(opMatch[1], 'wsdlUri') ?? '';
    }

    // SOAP-specific child elements
    if (type === 'soap') {
      const wsdlMatch = /<wsdl\b[^>]*>([\s\S]*?)<\/wsdl\s*>/g.exec(body);
      if (wsdlMatch) {
        connection.wsdl = wsdlMatch[1].trim() || undefined;
      } else {
        // wsdl may also be an attribute on the connection or operation
        const wsdlAttr = getAttr(attrs, 'wsdl') ?? (opMatch ? getAttr(opMatch[1], 'wsdl') : undefined);
        if (wsdlAttr) connection.wsdl = wsdlAttr;
      }

      const soapActionMatch = /<soapAction\b[^>]*>([\s\S]*?)<\/soapAction\s*>/g.exec(body);
      if (soapActionMatch) {
        connection.soapAction = soapActionMatch[1].trim() || undefined;
      } else {
        const soapActionAttr = getAttr(attrs, 'soapAction');
        if (soapActionAttr) connection.soapAction = soapActionAttr;
      }

      const envelopeMatch = /<envelope\b[^>]*>([\s\S]*?)<\/envelope\s*>/g.exec(body);
      if (envelopeMatch) {
        connection.envelope = envelopeMatch[1].trim() || undefined;
      }

      const operationMatch = /<operation\b[^>]*>([\s\S]*?)<\/operation\s*>/g.exec(body);
      if (operationMatch && !connection.operation) {
        connection.operation = operationMatch[1].trim() || undefined;
      }
    }

    // Input/output mappings
    const inputRe = /<input\b([^>]*)>/g;
    let im: RegExpExecArray | null;
    while ((im = inputRe.exec(body))) {
      const somRef = getAttr(im[1], 'ref') ?? '';
      const paramName = getAttr(im[1], 'name') ?? '';
      if (somRef || paramName) {
        connection.inputMapping.push({ somRef, paramName });
      }
    }

    const outputRe = /<output\b([^>]*)>/g;
    let om: RegExpExecArray | null;
    while ((om = outputRe.exec(body))) {
      const somRef = getAttr(om[1], 'ref') ?? '';
      const paramName = getAttr(om[1], 'name') ?? '';
      if (somRef || paramName) {
        connection.outputMapping.push({ paramName, somRef });
      }
    }

    connections.push(connection);
  }

  return connections;
}

/**
 * Parse the sourceSet packet XML.
 */
export function parseSourceSet(xml: string): XfaSourceSetItem[] {
  const sources: XfaSourceSetItem[] = [];
  const re = /<source\b([^>]*)>([\s\S]*?)<\/source\s*>/g;
  let m: RegExpExecArray | null;

  while ((m = re.exec(xml))) {
    const attrs = m[1];
    const body = m[2].trim();

    const uri = getAttr(attrs, 'uri') ?? '';
    const contentType = getAttr(attrs, 'contentType') ?? '';
    const dataType = getAttr(attrs, 'dataType') ?? '';

    sources.push({
      name: getAttr(attrs, 'name') ?? '',
      uri: uri || undefined,
      dataType: dataType || undefined,
      contentType: contentType || undefined,
      data: body || undefined,
    });
  }

  return sources;
}

function parseConnectionType(v: string): XfaConnection['type'] {
  switch (v.toLowerCase()) {
    case 'soap': return 'soap';
    case 'http': return 'http';
    case 'webservice': return 'http';
    default: return 'unknown';
  }
}

function getAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*"([^"]*)"`);
  const m = re.exec(attrs);
  return m?.[1] ?? undefined;
}
