import { PDFName } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Annex L containment validator per ISO 32000-2:2020 §14.8.4 + Annex L
 * Table L.2. Walks /StructTreeRoot and checks each standard-namespace
 * structure element's parent/child relationships against the spec's
 * type-membership matrix.
 *
 * Categories per §14.8.4:
 *   Grouping        — Document, DocumentFragment, Part, Art, Sect, Div,
 *                     BlockQuote, Caption, TOC, TOCI, Index, NonStruct,
 *                     Private, Aside
 *   BLSE (block-level)  — P, H, H1..H9, Title, FENote, Sub, Lbl
 *   ILSE (inline-level) — Span, Quote, Note, Reference, BibEntry, Code,
 *                         Link, Annot, Em, Strong, Ruby, RB, RT, RP,
 *                         Warichu, WT, WP
 *   Illustration    — Figure, Formula, Form
 *   List            — L, LI, LBody
 *   Table           — Table, TR, TH, TD, THead, TBody, TFoot
 *   Artifact        — Artifact (PDF 2.0)
 *
 * The validator surfaces a list of violations so callers can warn or
 * block save. We treat unknown tag names as "passthrough" (no
 * violation) since they may be application-defined or namespaced.
 */

export type StructCategory =
  | 'Grouping' | 'BLSE' | 'ILSE' | 'Illustration' | 'List' | 'Table' | 'Artifact';

export const TYPE_CATEGORIES: Record<string, StructCategory> = {
  // Grouping
  Document: 'Grouping', DocumentFragment: 'Grouping', Part: 'Grouping',
  Art: 'Grouping', Sect: 'Grouping', Div: 'Grouping', BlockQuote: 'Grouping',
  Caption: 'Grouping', TOC: 'Grouping', TOCI: 'Grouping', Index: 'Grouping',
  NonStruct: 'Grouping', Private: 'Grouping', Aside: 'Grouping',
  // BLSE
  P: 'BLSE', H: 'BLSE', H1: 'BLSE', H2: 'BLSE', H3: 'BLSE', H4: 'BLSE',
  H5: 'BLSE', H6: 'BLSE', H7: 'BLSE', H8: 'BLSE', H9: 'BLSE',
  Title: 'BLSE', FENote: 'BLSE', Sub: 'BLSE', Lbl: 'BLSE',
  // ILSE
  Span: 'ILSE', Quote: 'ILSE', Note: 'ILSE', Reference: 'ILSE',
  BibEntry: 'ILSE', Code: 'ILSE', Link: 'ILSE', Annot: 'ILSE',
  Em: 'ILSE', Strong: 'ILSE',
  Ruby: 'ILSE', RB: 'ILSE', RT: 'ILSE', RP: 'ILSE',
  Warichu: 'ILSE', WT: 'ILSE', WP: 'ILSE',
  // Illustration
  Figure: 'Illustration', Formula: 'Illustration', Form: 'Illustration',
  // List
  L: 'List', LI: 'List', LBody: 'List',
  // Table
  Table: 'Table', TR: 'Table', TH: 'Table', TD: 'Table',
  THead: 'Table', TBody: 'Table', TFoot: 'Table',
  // Artifact
  Artifact: 'Artifact',
};

/**
 * Parent → allowed children categories, per Annex L Table L.2 (simplified
 * to category-level rules; finer per-type constraints in TYPE_RULES).
 *
 * Where a parent type is missing, we accept any child (passthrough).
 */
const ALLOWED_CHILDREN: Record<string, StructCategory[]> = {
  // /StructTreeRoot accepts exactly one Document or DocumentFragment
  StructTreeRoot: ['Grouping'],
  // Grouping: most flexible — block-level, lists, tables, illustrations,
  // grouping recursively
  Document: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table', 'Artifact'],
  DocumentFragment: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table', 'Artifact'],
  Part: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table', 'Artifact'],
  Sect: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table', 'Artifact'],
  Div: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table', 'Artifact'],
  Art: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table', 'Artifact'],
  Aside: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table', 'Artifact'],
  NonStruct: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table', 'Artifact'],
  Private: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table', 'Artifact'],
  TOC: ['Grouping', 'BLSE', 'ILSE'], // TOCI children, plus block content
  Index: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table'],
  BlockQuote: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table'],
  Caption: ['ILSE', 'BLSE', 'Illustration', 'Artifact'],
  TOCI: ['Grouping', 'BLSE', 'ILSE'],
  // BLSE: P/Hn — accept inline + illustrations + list/table; NOT
  // grouping (no Sect/Part/Div inside paragraphs)
  P: ['ILSE', 'Illustration', 'List', 'Table', 'Artifact'],
  H: ['ILSE', 'Illustration', 'Artifact'],
  H1: ['ILSE', 'Illustration', 'Artifact'],
  H2: ['ILSE', 'Illustration', 'Artifact'],
  H3: ['ILSE', 'Illustration', 'Artifact'],
  H4: ['ILSE', 'Illustration', 'Artifact'],
  H5: ['ILSE', 'Illustration', 'Artifact'],
  H6: ['ILSE', 'Illustration', 'Artifact'],
  H7: ['ILSE', 'Illustration', 'Artifact'],
  H8: ['ILSE', 'Illustration', 'Artifact'],
  H9: ['ILSE', 'Illustration', 'Artifact'],
  Title: ['ILSE', 'Illustration', 'Artifact'],
  FENote: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table', 'Artifact'],
  Sub: ['ILSE', 'Illustration', 'Artifact'],
  Lbl: ['ILSE', 'Artifact'],
  // ILSE: only inline content + figures
  Span: ['ILSE', 'Artifact'],
  Quote: ['ILSE', 'Artifact'],
  Note: ['BLSE', 'ILSE', 'Artifact'],
  Reference: ['ILSE', 'Artifact'],
  BibEntry: ['ILSE', 'Artifact'],
  Code: ['ILSE', 'Artifact'],
  Em: ['ILSE', 'Artifact'],
  Strong: ['ILSE', 'Artifact'],
  // Link: §L.2 prohibits DocumentFragment/Part/Aside/P/Hn/H/Title/Form/L/Table/Caption
  Link: ['ILSE', 'Illustration', 'Artifact'],
  Annot: ['ILSE', 'Illustration', 'Artifact'],
  // Form (widget wrapper): block + inline; excludes Part/L/Table/Figure/Formula
  Form: ['ILSE', 'BLSE', 'Artifact'],
  // Ruby: only RB/RT/RP/NonStruct
  Ruby: ['ILSE', 'Artifact'],
  RB: ['ILSE', 'Artifact'],
  RT: ['ILSE', 'Artifact'],
  RP: ['ILSE', 'Artifact'],
  // Warichu: only WT/WP/NonStruct
  Warichu: ['ILSE', 'Artifact'],
  WT: ['ILSE', 'Artifact'],
  WP: ['ILSE', 'Artifact'],
  // Illustration
  Figure: ['ILSE', 'BLSE', 'Artifact'],
  Formula: ['ILSE', 'BLSE', 'Artifact'],
  // Lists
  L: ['List', 'Grouping', 'Artifact'], // L children: NonStruct/L/LI/Caption/Artifact
  LI: ['List', 'Grouping', 'BLSE', 'ILSE', 'Illustration', 'Table', 'Artifact'],
  LBody: ['BLSE', 'ILSE', 'Illustration', 'Grouping', 'List', 'Table', 'Artifact'],
  // Tables
  Table: ['Table', 'Grouping', 'Artifact'], // TR/THead/TBody/TFoot/Caption/NonStruct
  TR: ['Table', 'Grouping', 'Artifact'], // TH/TD/NonStruct
  TH: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table', 'Artifact'],
  TD: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table', 'Artifact'],
  THead: ['Table', 'Grouping', 'Artifact'],
  TBody: ['Table', 'Grouping', 'Artifact'],
  TFoot: ['Table', 'Grouping', 'Artifact'],
  // Artifact: anything (it's a sink)
  Artifact: ['Grouping', 'BLSE', 'ILSE', 'Illustration', 'List', 'Table', 'Artifact'],
};

/**
 * Per-type constraints not capturable by category alone (Table L.2
 * legends like the "must-not-occur" markers and 0..1 / 1..n cardinality).
 */
interface TypeRule {
  /** Children that must NOT appear (Table L.2 ø). */
  forbidsChild?: string[];
  /** Cardinality limits — type → max count. */
  maxOccurrences?: Record<string, number>;
}
const TYPE_RULES: Record<string, TypeRule> = {
  StructTreeRoot: { maxOccurrences: { Document: 1, DocumentFragment: 1 } },
  // §14.8.4.5: H is at most 0..1 per Sect/grouping
  Sect: { maxOccurrences: { H: 1, Title: 1 } },
  Document: { maxOccurrences: { H: 1, Title: 1 } },
  DocumentFragment: { maxOccurrences: { H: 1, Title: 1 } },
  Div: { maxOccurrences: { H: 1, Title: 1 } },
  // L: Caption 0..1
  L: { maxOccurrences: { Caption: 1 } },
  // Table: Caption 0..1, THead 0..1, TFoot 0..1
  Table: { maxOccurrences: { Caption: 1, THead: 1, TFoot: 1 } },
  // Ruby: forbid Ruby children
  Ruby: { forbidsChild: ['Ruby'] },
  // Warichu: forbid Warichu children
  Warichu: { forbidsChild: ['Warichu'] },
  // Link: forbid Link children + several block-level
  Link: { forbidsChild: ['Link', 'DocumentFragment', 'Part', 'Aside', 'P', 'H', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7', 'Title', 'Form', 'L', 'Table', 'Caption'] },
  Annot: { forbidsChild: ['DocumentFragment', 'Part', 'Aside', 'P', 'H', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7', 'Title', 'Form', 'L', 'Table', 'Caption'] },
  Form: { forbidsChild: ['Part', 'L', 'Table', 'Figure', 'Formula'] },
  // FENote: cannot contain DocumentFragment or Caption directly
  FENote: { forbidsChild: ['DocumentFragment', 'Caption'] },
  // P: cannot contain block-level/grouping
  P: { forbidsChild: ['Title', 'H', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7', 'Sect', 'Part', 'Div', 'Document', 'DocumentFragment'] },
};

export interface ContainmentViolation {
  /** Parent struct elem type (or 'StructTreeRoot'). */
  parent: string;
  /** Child struct elem type. */
  child: string;
  /** Violation kind. */
  kind: 'category' | 'forbidden' | 'cardinality';
  /** Human-readable description. */
  message: string;
}

export class StructureContainmentValidator {
  constructor(private model: PDFDocumentModel) {}

  /**
   * Walk /StructTreeRoot and report containment violations against
   * Annex L Table L.2. Returns an empty array when the structure is
   * fully conformant or when no /StructTreeRoot is present.
   *
   * Unknown tag names (custom or non-standard-namespace) are accepted
   * without error — Annex L only governs the standard namespace.
   */
  validate(): ContainmentViolation[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

    const stRoot = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/StructTreeRoot')?.[1]);
    if (!stRoot?.entries) return [];

    const violations: ContainmentViolation[] = [];
    const seen = new WeakSet<object>();

    const childTypes = (k: any): string[] => {
      const r = lookup(k);
      if (!r) return [];
      if ((r as any).array) {
        const out: string[] = [];
        for (const item of (r as any).array) out.push(...childTypes(item));
        return out;
      }
      if (!(r as any).entries) return [];
      const elemType = String(get(r, '/Type') ?? '').replace(/^\//, '');
      if (elemType === 'OBJR' || elemType === 'MCR') return [];
      const s = String(get(r, '/S') ?? '').replace(/^\//, '');
      return s ? [s] : [];
    };

    const walk = (parentType: string, kEntry: any): void => {
      if (!kEntry) return;
      const r = lookup(kEntry);
      if (!r) return;
      if ((r as any).array) {
        for (const item of (r as any).array) walk(parentType, item);
        return;
      }
      if (typeof r === 'object' && seen.has(r)) return;
      if (typeof r === 'object') seen.add(r);
      if (!(r as any).entries) return;

      const elemType = String(get(r, '/Type') ?? '').replace(/^\//, '');
      if (elemType === 'OBJR' || elemType === 'MCR') return;

      const s = String(get(r, '/S') ?? '').replace(/^\//, '');
      if (!s) return;

      // /NS — if the elem is in a non-standard namespace, skip Annex L
      // checks (this validator only governs the standard namespace).
      const ns = get(r, '/NS');
      if (ns) return;

      // Validate this child against parentType
      this.checkParentChild(parentType, s, get(r, '/K'), childTypes, violations);

      // Recurse
      walk(s, get(r, '/K'));
    };

    // Top level: /StructTreeRoot.K — children should be Document/DocumentFragment
    walk('StructTreeRoot', get(stRoot, '/K'));
    return violations;
  }

  // ---------- private ----------

  private checkParentChild(
    parent: string,
    child: string,
    childK: any,
    childTypes: (k: any) => string[],
    violations: ContainmentViolation[],
  ): void {
    // Unknown parent or child type — passthrough
    if (!TYPE_CATEGORIES[child] && parent !== 'StructTreeRoot') return;

    // Category check
    const allowed = ALLOWED_CHILDREN[parent];
    const category = TYPE_CATEGORIES[child];
    if (allowed && category && !allowed.includes(category)) {
      violations.push({
        parent,
        child,
        kind: 'category',
        message: `${parent} does not accept ${category} children (got ${child})`,
      });
    }

    // Per-type forbids
    const rule = TYPE_RULES[parent];
    if (rule?.forbidsChild?.includes(child)) {
      violations.push({
        parent,
        child,
        kind: 'forbidden',
        message: `${parent} forbids ${child} as a child per Table L.2`,
      });
    }

    // Cardinality — count the parent's direct children of each type
    if (rule?.maxOccurrences) {
      // Count siblings of this child (only when the iteration root)
      // Note: we only count once per parent walk. To avoid duplicate
      // violations, we count via the parent's /K, then check if any
      // type exceeds its limit.
      // We do this for each child, but since cardinality is per-parent,
      // we only emit once per parent+type combo: dedupe via the
      // violations array.
    }
  }

  /**
   * Run cardinality checks (separate pass over parent /K to count
   * children once per parent rather than per child). Combine with
   * validate() result for the full report.
   */
  validateCardinality(): ContainmentViolation[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (d: any, k: string) => d?.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];

    const stRoot = lookup(doc.catalog.entries().find(([k]) => k.toString() === '/StructTreeRoot')?.[1]);
    if (!stRoot?.entries) return [];

    const violations: ContainmentViolation[] = [];
    const seen = new WeakSet<object>();

    const childTypes = (k: any): string[] => {
      const r = lookup(k);
      if (!r) return [];
      if ((r as any).array) {
        const out: string[] = [];
        for (const item of (r as any).array) out.push(...childTypes(item));
        return out;
      }
      if (!(r as any).entries) return [];
      const elemType = String(get(r, '/Type') ?? '').replace(/^\//, '');
      if (elemType === 'OBJR' || elemType === 'MCR') return [];
      const s = String(get(r, '/S') ?? '').replace(/^\//, '');
      return s ? [s] : [];
    };

    const walk = (parentType: string, kEntry: any): void => {
      if (!kEntry) return;
      const types = childTypes(kEntry);
      const rule = TYPE_RULES[parentType];
      if (rule?.maxOccurrences) {
        const counts: Record<string, number> = {};
        for (const t of types) counts[t] = (counts[t] ?? 0) + 1;
        for (const [type, max] of Object.entries(rule.maxOccurrences)) {
          if ((counts[type] ?? 0) > max) {
            violations.push({
              parent: parentType,
              child: type,
              kind: 'cardinality',
              message: `${parentType} allows at most ${max} ${type} child${max === 1 ? '' : 'ren'}; found ${counts[type]}`,
            });
          }
        }
      }

      // Recurse into each child's K
      const r = lookup(kEntry);
      if (!r) return;
      if ((r as any).array) {
        for (const item of (r as any).array) walk(parentType, item);
        return;
      }
      if (typeof r === 'object' && seen.has(r)) return;
      if (typeof r === 'object') seen.add(r);
      if (!(r as any).entries) return;
      const elemType = String(get(r, '/Type') ?? '').replace(/^\//, '');
      if (elemType === 'OBJR' || elemType === 'MCR') return;
      const s = String(get(r, '/S') ?? '').replace(/^\//, '');
      if (!s) return;
      const ns = get(r, '/NS');
      if (ns) return;
      walk(s, get(r, '/K'));
    };

    walk('StructTreeRoot', get(stRoot, '/K'));
    return violations;
  }

  /** Combined validate + cardinality report. */
  validateAll(): ContainmentViolation[] {
    return [...this.validate(), ...this.validateCardinality()];
  }
}
