import type { SecurityPermissions } from '../types';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Bit masks within the 32-bit /P permission flags per
 * ISO 32000-2:2020 Table 23 (§7.6.3.2) and Table 22 (§7.6.4.2).
 *
 * The /P value is a signed 32-bit integer. Each bit position controls
 * a specific permission. The convention uses bit positions 2-12 (0-indexed
 * from LSB), with bits 0-1 always clear and bits 13-31 reserved.
 */
const PERM_BIT_PRINT = 1 << 2;           // bit 2 (0-indexed) — Print
const PERM_BIT_MODIFY = 1 << 3;          // bit 3 — Modify contents
const PERM_BIT_EXTRACT = 1 << 4;         // bit 4 — Copy/extract
const PERM_BIT_ANNOT_FORM = 1 << 5;      // bit 5 — Add/modify annotations, fill forms
const PERM_BIT_FILL_FORMS = 1 << 8;      // bit 8 — Fill existing form fields (R>=3)
const PERM_BIT_EXTRACT_ACCESS = 1 << 9;  // bit 9 — Extract for accessibility
const PERM_BIT_ASSEMBLE = 1 << 10;       // bit 10 (0-indexed) = position 11 — Assemble document
const PERM_BIT_HIGH_Q_PRINT = 1 << 11;   // bit 11 (0-indexed) = position 12 — High-quality print

export class SecurityManager {
  private model: PDFDocumentModel | null = null;

  constructor(model?: PDFDocumentModel) {
    this.model = model ?? null;
  }

  setModel(model: PDFDocumentModel): void {
    this.model = model;
  }

  isEncrypted(): boolean {
    if (!this.model?.isLoaded()) return false;
    try {
      const doc = this.model.getDocument();
      const encryptEntry = doc.catalog.entries().find(
        ([k]: any[]) => k.toString() === '/Encrypt',
      );
      return !!encryptEntry;
    } catch {
      return false;
    }
  }

  /**
   * Read the actual permission flags from the /Encrypt dictionary's /P entry
   * and map them to the SecurityPermissions interface per Table 23.
   *
   * If the document is not encrypted or /P is not present, all permissions
   * are granted (consistent with an unencrypted document).
   */
  getPermissions(): SecurityPermissions {
    if (!this.model?.isLoaded()) {
      return allGranted();
    }

    try {
      const doc = this.model.getDocument();
      const ctx = doc.context;
      const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
      const encryptRef = doc.catalog.entries().find(
        ([k]: any[]) => k.toString() === '/Encrypt',
      );
      if (!encryptRef) return allGranted();

      const encryptDict = lookup(encryptRef[1]);
      if (!encryptDict?.entries) return allGranted();

      const pEntry = encryptDict.entries().find(
        ([k]: any[]) => k.toString() === '/P',
      );
      if (!pEntry) return allGranted();

      const pValue = typeof (pEntry[1] as any).asNumber === 'function'
        ? (pEntry[1] as any).asNumber()
        : Number(String(pEntry[1]));
      if (!Number.isFinite(pValue)) return allGranted();

      return parsePermissionFlags(pValue);
    } catch {
      return allGranted();
    }
  }

  /**
   * Read the raw /P integer from the /Encrypt dictionary.
   * Returns -4 (all permitted) if not encrypted or /P is absent.
   */
  getRawPValue(): number {
    if (!this.model?.isLoaded()) return -4;
    try {
      const doc = this.model.getDocument();
      const ctx = doc.context;
      const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
      const encryptRef = doc.catalog.entries().find(
        ([k]: any[]) => k.toString() === '/Encrypt',
      );
      if (!encryptRef) return -4;
      const encryptDict = lookup(encryptRef[1]);
      if (!encryptDict?.entries) return -4;
      const pEntry = encryptDict.entries().find(
        ([k]: any[]) => k.toString() === '/P',
      );
      if (!pEntry) return -4;
      const pValue = typeof (pEntry[1] as any).asNumber === 'function'
        ? (pEntry[1] as any).asNumber()
        : Number(String(pEntry[1]));
      return Number.isFinite(pValue) ? pValue : -4;
    } catch {
      return -4;
    }
  }
}

function allGranted(): SecurityPermissions {
  return {
    printing: true,
    modifying: true,
    copying: true,
    annotating: true,
    fillingForms: true,
    contentAccessibility: true,
    documentAssembly: true,
    highQualityPrint: true,
  };
}

function parsePermissionFlags(p: number): SecurityPermissions {
  return {
    printing: (p & PERM_BIT_PRINT) !== 0,
    modifying: (p & PERM_BIT_MODIFY) !== 0,
    copying: (p & PERM_BIT_EXTRACT) !== 0,
    annotating: (p & PERM_BIT_ANNOT_FORM) !== 0,
    fillingForms: (p & PERM_BIT_FILL_FORMS) !== 0,
    contentAccessibility: (p & PERM_BIT_EXTRACT_ACCESS) !== 0,
    documentAssembly: (p & PERM_BIT_ASSEMBLE) !== 0,
    highQualityPrint: (p & PERM_BIT_HIGH_Q_PRINT) !== 0,
  };
}
