/**
 * XFDF (XML Forms Data Format) read + write per ISO 19444-1:2018 (and the
 * earlier Adobe XFDF 3.0 spec referenced by ISO 32000-2 §12.7.7).
 *
 * Structure:
 *   <?xml version="1.0" encoding="UTF-8"?>
 *   <xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">
 *     <fields>
 *       <field name="FullName"><value>Jane Doe</value></field>
 *       <field name="Subscribed"><value>Yes</value></field>
 *       <field name="Hobbies">
 *         <value>Reading</value>
 *         <value>Hiking</value>
 *       </field>
 *     </fields>
 *     <f href="path/to/source.pdf"/>
 *     <ids original="..." modified="..."/>
 *   </xfdf>
 *
 * For nested form fields (hierarchical), the spec allows:
 *   <field name="parent"><field name="child"><value>...</value></field></field>
 * which we serialise with PERIOD-joined names by default to keep things flat.
 */

import type { FormManager } from './form-manager';

export interface XfdfExportOptions {
  /** Optional href attribute on <f> referencing the source PDF. */
  sourcePdfPath?: string;
  /** Pretty-print with newlines + indentation (default true). */
  pretty?: boolean;
}

/**
 * Serialise all form field values to an XFDF XML string.
 */
export function exportXfdf(forms: FormManager, options: XfdfExportOptions = {}): string {
  const fields = forms.getFields();
  const pretty = options.pretty !== false;
  const NL = pretty ? '\n' : '';
  const INDENT = pretty ? '  ' : '';

  let out = '<?xml version="1.0" encoding="UTF-8"?>' + NL;
  out += '<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">' + NL;
  out += INDENT + '<fields>' + NL;
  for (const f of fields) {
    const valueNodes = renderFieldValue(f);
    if (!valueNodes) continue; // Skip empty / button / sig
    out += INDENT + INDENT + `<field name="${escapeXml(f.name)}">` + NL;
    for (const v of valueNodes) {
      out += INDENT + INDENT + INDENT + `<value>${escapeXml(v)}</value>` + NL;
    }
    out += INDENT + INDENT + '</field>' + NL;
  }
  out += INDENT + '</fields>' + NL;
  if (options.sourcePdfPath) {
    out += INDENT + `<f href="${escapeXmlAttr(options.sourcePdfPath)}"/>` + NL;
  }
  out += '</xfdf>' + NL;
  return out;
}

/**
 * Parse an XFDF XML string and apply field values to the PDF's form.
 * Returns counts + skipped names with reasons.
 */
export function importXfdf(forms: FormManager, xml: string): { applied: number; skipped: string[] } {
  const fields = parseXfdfFields(xml);
  let applied = 0;
  const skipped: string[] = [];
  for (const [name, values] of fields) {
    if (!name) continue;
    let value: string | string[] | boolean;
    if (values.length === 0) value = '';
    else if (values.length === 1) {
      // Booleans for checkbox-style: "Yes" / "Off"
      const single = values[0];
      if (single === 'Yes' || single === 'true' || single === 'On') value = true;
      else if (single === 'Off' || single === 'false') value = false;
      else value = single;
    } else {
      value = values;
    }
    try {
      forms.setFieldValue(name, value);
      applied++;
    } catch (e) {
      skipped.push(`${name}: ${(e as Error).message}`);
    }
  }
  return { applied, skipped };
}

// ---------------------------------------------------------------------------
//  Serialisation helpers
// ---------------------------------------------------------------------------

function renderFieldValue(field: ReturnType<FormManager['getFields']>[number]): string[] | null {
  if (field.type === 'button') return null;
  if (field.type === 'signature') return null;
  if (field.type === 'checkbox') {
    return [field.value === true ? 'Yes' : 'Off'];
  }
  if (field.type === 'listbox' && Array.isArray(field.value)) {
    return field.value.length === 0 ? null : field.value;
  }
  if (field.type === 'dropdown' || field.type === 'radio') {
    // pdf-lib returns string[] (typically one element) — pick first.
    if (typeof field.value === 'string') return field.value ? [field.value] : null;
    if (Array.isArray(field.value)) return field.value.length > 0 ? [String(field.value[0])] : null;
    return null;
  }
  if (typeof field.value === 'string') {
    return field.value ? [field.value] : [''];
  }
  if (typeof field.value === 'boolean') {
    return [field.value ? 'Yes' : 'Off'];
  }
  return null;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// ---------------------------------------------------------------------------
//  Parsing — minimal XML reader sufficient for the XFDF subset
// ---------------------------------------------------------------------------

/**
 * Walk the XML and collect every <field> element with its name attribute and
 * <value> children. Hierarchical <field><field>...</field></field> trees are
 * flattened to dotted names.
 *
 * We don't need a full XML parser — the XFDF subset is small and well-formed.
 * We just walk tags with a regex tokenizer and maintain a name-stack for
 * nested <field> elements.
 */
function parseXfdfFields(xml: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  // Strip XML comments + processing instructions
  const cleaned = xml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '');

  // SAX-like walk: maintain a stack of field name fragments. The current
  // dotted name is `stack.join('.')`. When we hit </field>, pop. When we
  // hit </value>, emit (currentName, accumulated text) into the result.
  const tagRe = /<\/?([a-zA-Z_][\w-]*)(\s+[^>]*?)?(\/?)>|([^<]+)/g;
  const fieldStack: string[] = [];
  let inValue = false;
  let valueText = '';

  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(cleaned))) {
    const tagName = m[1];
    const attrs = m[2] ?? '';
    const selfClose = m[3] === '/';
    const text = m[4];

    if (text !== undefined) {
      if (inValue) valueText += text;
      continue;
    }
    if (!tagName) continue;
    const isClose = m[0].startsWith('</');

    if (isClose) {
      if (tagName === 'value' && inValue) {
        const name = fieldStack.join('.');
        if (name) {
          const arr = out.get(name) ?? [];
          arr.push(decodeXmlEntities(valueText));
          out.set(name, arr);
        }
        valueText = '';
        inValue = false;
      } else if (tagName === 'field') {
        if (fieldStack.length > 0) fieldStack.pop();
      }
      continue;
    }

    if (tagName === 'field') {
      const nameMatch = attrs.match(/name\s*=\s*"([^"]*)"|name\s*=\s*'([^']*)'/);
      const name = nameMatch ? decodeXmlEntities(nameMatch[1] ?? nameMatch[2] ?? '') : '';
      if (selfClose) continue;
      fieldStack.push(name);
    } else if (tagName === 'value') {
      if (selfClose) continue;
      inValue = true;
      valueText = '';
    }
  }
  return out;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}
