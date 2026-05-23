/**
 * XFA Data Description (XSD) per §4.5.
 *
 * Parses XSD schema from the datasets packet to extract:
 * - Type information for data elements
 * - Facet validation (minLength, maxLength, pattern, enumeration)
 * - Simple type definitions
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface XfaTypeFacet {
  kind: 'minLength' | 'maxLength' | 'minInclusive' | 'maxInclusive' |
    'pattern' | 'enumeration' | 'totalDigits' | 'fractionDigits' |
    'whiteSpace' | 'minExclusive' | 'maxExclusive';
  value: string;
}

export interface XfaSimpleType {
  name: string;
  baseType?: string;
  facets: XfaTypeFacet[];
}

export interface XfaDataDescription {
  /** Named simple type definitions. */
  types: Map<string, XfaSimpleType>;
  /** Element declarations: element name → type name. */
  elements: Map<string, string>;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/**
 * Parse XSD schema definitions from the datasets packet.
 * Extracts simpleType declarations and element→type mappings.
 */
export function parseDataDescription(datasetsXml: string): XfaDataDescription {
  const desc: XfaDataDescription = {
    types: new Map(),
    elements: new Map(),
  };

  // Find xsd:schema or schema elements
  const schemaMatch = /<(?:xsd:)?schema\b[^>]*>([\s\S]*?)<\/(?:xsd:)?schema\s*>/.exec(datasetsXml);
  if (!schemaMatch) return desc;

  const schemaBody = schemaMatch[1];

  // Parse simpleType declarations
  const simpleTypeRe = /<(?:xsd:)?simpleType\b([^>]*)>([\s\S]*?)<\/(?:xsd:)?simpleType\s*>/g;
  let m: RegExpExecArray | null;
  while ((m = simpleTypeRe.exec(schemaBody))) {
    const attrs = m[1];
    const body = m[2];
    const name = getAttr(attrs, 'name');
    if (!name) continue;

    const type = parseSimpleType(body);
    desc.types.set(name, type);
  }

  // Parse element declarations
  const elemRe = /<(?:xsd:)?element\b([^>]*)\/?>/g;
  while ((m = elemRe.exec(schemaBody))) {
    const name = getAttr(m[1], 'name');
    const type = getAttr(m[1], 'type');
    if (name && type) {
      desc.elements.set(name, type);
    }
  }

  return desc;
}

function parseSimpleType(body: string): XfaSimpleType {
  const type: XfaSimpleType = { name: '', facets: [] };

  // Restriction
  const restrictMatch = /<(?:xsd:)?restriction\b([^>]*)>/g.exec(body);
  if (restrictMatch) {
    type.baseType = getAttr(restrictMatch[1], 'base');

    // Parse facets
    const facetRe = /<(?:xsd:)?(minLength|maxLength|minInclusive|maxInclusive|pattern|enumeration|totalDigits|fractionDigits|whiteSpace|minExclusive|maxExclusive)\b([^>]*)>/g;
    let fm: RegExpExecArray | null;
    while ((fm = facetRe.exec(body))) {
      type.facets.push({
        kind: fm[1] as XfaTypeFacet['kind'],
        value: getAttr(fm[2], 'value') ?? '',
      });
    }
  }

  return type;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Validate a value against a simple type's facets.
 * Returns null if valid, or an error message.
 */
export function validateAgainstType(
  value: string,
  typeName: string,
  desc: XfaDataDescription,
): string | null {
  const typeDef = desc.types.get(typeName);
  if (!typeDef) return null; // Unknown type — pass

  for (const facet of typeDef.facets) {
    const error = validateFacet(value, facet);
    if (error) return error;
  }

  return null;
}

function validateFacet(value: string, facet: XfaTypeFacet): string | null {
  switch (facet.kind) {
    case 'minLength':
      if (value.length < parseInt(facet.value, 10)) {
        return `Value must be at least ${facet.value} characters`;
      }
      break;
    case 'maxLength':
      if (value.length > parseInt(facet.value, 10)) {
        return `Value must not exceed ${facet.value} characters`;
      }
      break;
    case 'pattern': {
      try {
        if (!new RegExp(facet.value).test(value)) {
          return `Value does not match pattern ${facet.value}`;
        }
      } catch {
        // Invalid regex — skip
      }
      break;
    }
    case 'enumeration': {
      // Multiple enumeration values are in separate facets
      if (value !== facet.value) {
        return `Value must be one of the allowed values`;
      }
      break;
    }
    case 'minInclusive': {
      const n = Number(value);
      if (isNaN(n) || n < Number(facet.value)) {
        return `Value must be at least ${facet.value}`;
      }
      break;
    }
    case 'maxInclusive': {
      const n = Number(value);
      if (isNaN(n) || n > Number(facet.value)) {
        return `Value must not exceed ${facet.value}`;
      }
      break;
    }
    case 'totalDigits': {
      const digits = value.replace(/[^0-9]/g, '').length;
      if (digits > parseInt(facet.value, 10)) {
        return `Value must have at most ${facet.value} digits`;
      }
      break;
    }
    case 'fractionDigits': {
      const decimalPart = value.split('.')[1] ?? '';
      if (decimalPart.length > parseInt(facet.value, 10)) {
        return `Value must have at most ${facet.value} decimal places`;
      }
      break;
    }
    case 'whiteSpace': {
      if (facet.value === 'replace') {
        // Normalize whitespace: replace tabs/newlines/etc. with spaces
        value = value.replace(/[\t\n\r]/g, ' ');
      } else if (facet.value === 'collapse') {
        // Collapse whitespace: normalize then strip leading/trailing and collapse internal
        value = value.replace(/[\t\n\r ]+/g, ' ').trim();
      }
      // preserve: accept as-is
      break;
    }
    case 'minExclusive': {
      const n = Number(value);
      const minVal = Number(facet.value);
      if (isNaN(n) || n <= minVal) {
        return `Value must be greater than ${facet.value}`;
      }
      break;
    }
    case 'maxExclusive': {
      const n = Number(value);
      const maxVal = Number(facet.value);
      if (isNaN(n) || n >= maxVal) {
        return `Value must be less than ${facet.value}`;
      }
      break;
    }
  }
  return null;
}

/**
 * Get all enumeration values for a type.
 */
export function getEnumerationValues(
  typeName: string,
  desc: XfaDataDescription,
): string[] {
  const typeDef = desc.types.get(typeName);
  if (!typeDef) return [];
  return typeDef.facets
    .filter(f => f.kind === 'enumeration')
    .map(f => f.value);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getAttr(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\b${escaped}\\s*=\\s*"([^"]*)"`);
  const m = re.exec(attrs);
  return m?.[1] ?? undefined;
}
