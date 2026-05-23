# PDF Documentation

PDF-specific systems. The PDF format is the most-developed of the
file types — most of the codebase is dedicated to its support, and
the architecture choices throughout the rest of the app
(EditorView interface, WebContentsView tabs, command dispatch) were
all driven by PDF needs first.

For format-agnostic infrastructure (the EditorView contract, frame +
tab architecture, build system, etc.), see [../README.md](../README.md).

## Documents

| File | Topic |
|---|---|
| [pipeline.md](pipeline.md) | Load → parse → render → save lifecycle. The 10-phase `loadDocument` flow + file map |
| [forms.md](forms.md) | AcroForm + XFA managers, form-layer overlay, `/AA` actions, hybrid forms, value-commit flow |
| [annotations.md](annotations.md) | Annotation manager, subtypes, layer rendering, draw / edit / save flow, tagged + popup chains |
| [save-and-print.md](save-and-print.md) | Save (incremental + full, XRef-stream bail-out), correctness checklist, print via hidden window + `webContents.print` (no Preview), no-printer fallback modal |
| [security.md](security.md) | Encryption read/write (R4/R5/R6/R7), decryption-reader, PAdES signing, MAC, conformance |
| [3d-models.md](3d-models.md) | PRC + U3D parsers, sample fixtures, inline Three.js viewer |

## File map for PDF concerns

| Concern | Where the code lives |
|---|---|
| pdf-lib document wrapper | `packages/core/src/parser/document-model.ts` |
| pdfjs document | Native `PDFDocumentProxy` — held on `App.pdfjsDoc` |
| Page rendering | `apps/desktop/src/renderer/components/pdf-viewer.ts` |
| Sidebar (pages / bookmarks / forms / images / attachments / tags / layers / specialized) | `apps/desktop/src/renderer/components/sidebar.ts` |
| Form overlay | `apps/desktop/src/renderer/components/form-layer.ts` |
| Annotation overlay | `apps/desktop/src/renderer/components/annotation-layer.ts` |
| Search bar | `apps/desktop/src/renderer/components/search-bar.ts` |
| Status / page-nav bar | `apps/desktop/src/renderer/components/status-bar.ts` |
| AcroForm | `packages/core/src/forms/form-manager.ts` |
| XFA | `packages/core/src/forms/xfa-*.ts` (35 files) |
| Annotations | `packages/core/src/annotations/annotation-manager.ts` |
| Attachments | `packages/core/src/attachments/attachment-manager.ts` |
| Signatures | `packages/core/src/signatures/signature-manager.ts` |
| Security | `packages/core/src/security/*` |
| 3D | `packages/core/src/3d/*` |
| Conformance | `packages/core/src/conformance/conformance-checker.ts` |
| Structure (tags) | `packages/core/src/structure/structure-manager.ts` |
| OCG (optional content / layers) | `packages/core/src/ocg/ocg-manager.ts` |
| Metadata + XMP | `packages/core/src/metadata/metadata-manager.ts` |
| Embedded JavaScript | `packages/core/src/javascript/javascript-bridge.ts` |
| Specialized features detector | `packages/core/src/specialized/feature-detector.ts` |
| Output intents (color spaces) | `packages/core/src/output-intents/output-intents-manager.ts` |
| Halftones | `packages/core/src/halftones/halftone-manager.ts` |
| Transparency | `packages/core/src/transparency/*` |
| Web Capture | `packages/core/src/web-capture/*` |
| Rich Media | `packages/core/src/rich-media/*` |
| 3D annotations (different from 3D models) | `packages/core/src/three-d/three-d-annotation-manager.ts` |
| Collections / Portfolios | `packages/core/src/collections/collection-manager.ts` |
| Compare two PDFs | `packages/core/src/compare/*` |
| Bookmarks / outline | `packages/core/src/bookmarks/bookmark-manager.ts` |
| Page operations (rotate / reorder / insert / delete / extract) | `packages/core/src/pages/page-manager.ts` |
| Text extraction + search | `packages/core/src/text/text-extractor.ts` |
| Article threads | `packages/core/src/threads/article-manager.ts` |
| Document parts (DPart) | `packages/core/src/parts/part-manager.ts` |
| Developer extensions | `packages/core/src/extensions/developer-extensions-manager.ts` |
| Action manager (link / form actions) | `packages/core/src/actions/action-manager.ts` |
| Trigger events / page transitions | `packages/core/src/actions/trigger-event-manager.ts` |
| Image extraction | `packages/core/src/images/image-extractor.ts` |
| URL handling | `packages/core/src/url/url-manager.ts` |
| Public-key encryption | `packages/core/src/security/public-key-encryption-manager.ts` |
| Document requirements (§12.11) | `packages/core/src/requirements/requirements-manager.ts` |
| Multimedia (sound / movie / screen) | `packages/core/src/multimedia/multimedia-manager.ts` |
| Geospatial (Geo) | `packages/core/src/geospatial/geo-manager.ts` |
| Legal attestation (§12.8.7) | `packages/core/src/legal/legal-manager.ts` |
| Page-piece dict (§14.5) | `packages/core/src/page-piece/page-piece-manager.ts` |
| Preferences (viewer preferences) | `packages/core/src/preferences/viewer-preferences-manager.ts` |
| PostScript Type 4 functions | `packages/core/src/functions/postscript-function-validator.ts` |
| Color transfer functions | `packages/core/src/renderer/transfer-functions.ts` |

## Spec coverage tracker

The codebase tracks ISO 32000-2 PDF 2.0 feature coverage (~3,094
items across the spec). As of mid-2026: ~93% (2,448 done + 441
partial + 205 missing). The remaining 205 missing breakdown:

- ~108 advanced 3D rendering features (excluded by design)
- ~30 Annex N halftones (informative; won't claim)
- ~15 Annex K XFA (deprecated; partial claim only)
- ~52 actionable niche items

Plus extension specs:
- ISO/TS 32001 (SHA-3 hash algorithm in signatures) ✓
- ISO/TS 32002 (ECDSA + EdDSA signing) ✓
- ISO/TS 32003 (AES-GCM / AESV4 encryption) ✓
- ISO/TS 32004 (PDF MAC) ✓
- ISO/TS 32005 (Namespaces for structure roles) ✓
- PDF/UA-2 (ISO 14289-2:2024) ✓
- WTPDF 1.0 ✓
- PDF Declarations (pdfd:) ✓
