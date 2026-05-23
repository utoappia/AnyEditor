import { PDFDocument, rgb, PDFPage, PDFName, PDFArray, PDFDict, PDFNumber, PDFString, PDFBool } from 'pdf-lib';
import { PDFDocumentModel } from '../parser/document-model';
import type { Annotation, AnnotationType } from '../types';
import { v4 as uuid } from '../utils/uuid';

export class AnnotationManager {
  private annotations: Map<string, Annotation> = new Map();

  constructor(private model: PDFDocumentModel) {}

  addAnnotation(annotation: Omit<Annotation, 'id' | 'createdAt' | 'modifiedAt'>): Annotation {
    const now = new Date();
    const full: Annotation = {
      ...annotation,
      id: uuid(),
      createdAt: now,
      modifiedAt: now,
    };
    this.annotations.set(full.id, full);
    return full;
  }

  getAnnotation(id: string): Annotation | undefined {
    return this.annotations.get(id);
  }

  getAnnotationsForPage(pageIndex: number): Annotation[] {
    return Array.from(this.annotations.values()).filter((a) => a.pageIndex === pageIndex);
  }

  getAllAnnotations(): Annotation[] {
    return Array.from(this.annotations.values());
  }

  updateAnnotation(id: string, updates: Partial<Annotation>): Annotation | undefined {
    const existing = this.annotations.get(id);
    if (!existing) return undefined;
    const updated = { ...existing, ...updates, id, modifiedAt: new Date() };
    this.annotations.set(id, updated);
    return updated;
  }

  removeAnnotation(id: string): boolean {
    return this.annotations.delete(id);
  }

  clearAnnotations(): void {
    this.annotations.clear();
  }

  /**
   * Import annotations from a pdfjs-parsed document. Annotations imported here
   * are flagged as imported so writers can choose to leave them in place rather
   * than re-emit them.
   */
  async importFromPdfjs(pdfjsDoc: any): Promise<number> {
    let imported = 0;
    const numPages = pdfjsDoc.numPages;
    for (let pageIndex = 0; pageIndex < numPages; pageIndex++) {
      const page = await pdfjsDoc.getPage(pageIndex + 1);
      const viewport = page.getViewport({ scale: 1, rotation: 0 });
      const pageHeight = viewport.height;
      const annos: any[] = await page.getAnnotations();
      for (const a of annos) {
        const mapped = this.mapPdfjsAnnotation(a, pageIndex, pageHeight);
        if (mapped) {
          this.annotations.set(mapped.id, mapped);
          imported++;
        }
      }
    }
    return imported;
  }

  private mapPdfjsAnnotation(a: any, pageIndex: number, pageHeight: number): Annotation | null {
    const subtype = (a.subtype || '').toLowerCase();
    const typeMap: Record<string, AnnotationType> = {
      text: 'note',
      freetext: 'freetext',
      ink: 'ink',
      square: 'square',
      circle: 'circle',
      line: 'line',
      polygon: 'polygon',
      polyline: 'polyline',
      highlight: 'highlight',
      underline: 'underline',
      squiggly: 'squiggly',
      strikeout: 'strikethrough',
      caret: 'caret',
      stamp: 'stamp',
      popup: 'popup',
      link: 'link',
      redact: 'redact',
      fileattachment: 'fileattachment',
    };
    const type = typeMap[subtype];
    if (!type) return null;

    // pdfjs returns rect as [x1, y1, x2, y2] in PDF user space
    const [x1, y1, x2, y2] = a.rect ?? [0, 0, 0, 0];
    const rect = {
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      width: Math.abs(x2 - x1),
      height: Math.abs(y2 - y1),
    };

    const colorArr = a.color ? Array.from(a.color as Uint8ClampedArray) : null;
    const defaultColor = type === 'highlight' ? '#FFFF00' : '#000000';
    const color = colorArr
      ? '#' + colorArr.slice(0, 3).map((c) => c.toString(16).padStart(2, '0')).join('')
      : defaultColor;

    const id = a.id ? `imported-${pageIndex}-${a.id}` : uuid();

    // Highlights must always be rendered semi-transparent so the text shows through
    const opacity = type === 'highlight' ? 0.4 : (a.opacity ?? 1);

    const out: Annotation & { _imported?: true; _action?: any } = {
      id,
      type,
      pageIndex,
      rect,
      color,
      opacity,
      contents: a.contents ?? '',
      author: a.titleObj?.str ?? a.title ?? '',
      createdAt: new Date(),
      modifiedAt: a.modificationDate ? new Date(a.modificationDate) : new Date(),
    };
    (out as any)._imported = true;

    // pdfjs returns quadPoints as either:
    //   - a flat Float32Array of 8N numbers (PDF spec form), or
    //   - an array of 4-point arrays [{x,y},{x,y},{x,y},{x,y}] in some versions
    if (a.quadPoints) {
      const qp = a.quadPoints;
      if (typeof qp[0] === 'number' || qp instanceof Float32Array || qp instanceof Float64Array) {
        const flat = Array.from(qp as ArrayLike<number>);
        out.quadPoints = [];
        for (let i = 0; i + 8 <= flat.length; i += 8) {
          out.quadPoints.push(flat.slice(i, i + 8));
        }
      } else {
        out.quadPoints = (qp as any[]).map((q: any) =>
          Array.isArray(q) ? q.flatMap((p: any) => [p.x, p.y]) : Array.from(q),
        );
      }
    }

    // Ink list comes as inkLists: array of paths, each path is array of {x,y}
    if (a.inkLists) {
      out.inkPaths = a.inkLists.map((path: any[]) => path.map((p: any) => ({ x: p.x, y: p.y })));
    }

    // FileAttachment: remember the filename pdfjs hands us so the viewer
    // can resolve it to bytes via AttachmentManager (we don't get a raw
    // PDFRef back from pdfjs's parsed annotation, just the parsed file
    // record).
    if (subtype === 'fileattachment') {
      const f = a.file ?? a.attachment ?? null;
      const fname = f?.filename ?? f?.rawFilename ?? a.fileName ?? null;
      if (fname) out.attachmentFileName = fname;
      // Set a sensible icon default — Acrobat-style is a paperclip,
      // which is what we drew when embedding.
      out.attachmentIcon = (a.name as any) ?? 'Paperclip';
    }

    // For Link annotations, capture the action / URL so the viewer can dispatch it.
    // Per ISO 32000-2 §12.6.4, common action types are URI, GoTo, GoToR, Named,
    // Launch, JavaScript, Hide, SubmitForm, ResetForm, ImportData, Trans,
    // SetOCGState, Rendition, GoTo3DView, RichMediaExecute. We surface the most
    // common ones here so the viewer can dispatch them; less common types pass
    // through with the raw subtype name for caller handling.
    if (subtype === 'link') {
      if (a.url) {
        (out as any)._action = { type: 'URI', uri: a.url };
      } else if (a.dest) {
        (out as any)._action = { type: 'GoTo', dest: a.dest };
      } else if (a.action) {
        // pdfjs surfaces a.action as a string keyword for Named actions
        // (NextPage/PrevPage/FirstPage/LastPage/GoBack/GoForward/Print/...) or
        // as a structured object for everything else.
        const actType = typeof a.action === 'string' ? a.action : a.action?.action ?? a.action?.type;
        const namedKeywords = new Set([
          'NextPage', 'PrevPage', 'FirstPage', 'LastPage',
          'GoBack', 'GoForward', 'Print', 'GoToPage', 'Find', 'FullScreen',
        ]);
        if (typeof actType === 'string' && namedKeywords.has(actType)) {
          (out as any)._action = { type: 'Named', name: actType };
        } else if (a.attachment || a.attachmentDest) {
          (out as any)._action = { type: 'GoToR', file: a.attachment, dest: a.attachmentDest };
        } else if (a.unsafeUrl && /^javascript:/i.test(a.unsafeUrl)) {
          // Refuse to execute embedded JS — it's a known attack vector. Surface
          // the fact for the UI but mark unsupported.
          (out as any)._action = { type: 'JavaScript', code: a.unsafeUrl, supported: false };
        } else {
          (out as any)._action = { type: actType ?? 'Unknown', raw: a };
        }
      }
    }

    // Line annotations: preserve actual endpoints from the /L array
    if (subtype === 'line' && (a as any).lineCoordinates) {
      const lc = (a as any).lineCoordinates;
      out.lineCoordinates = { x1: lc[0], y1: lc[1], x2: lc[2], y2: lc[3] };
    }

    return out as Annotation;
  }

  addHighlight(
    pageIndex: number,
    quadPoints: number[][],
    color: string = '#FFFF00',
    opacity: number = 0.4,
  ): Annotation {
    const bounds = this.quadPointsToBounds(quadPoints);
    return this.addAnnotation({
      type: 'highlight',
      pageIndex,
      rect: bounds,
      color,
      opacity,
      contents: '',
      author: '',
      quadPoints,
    });
  }

  addStickyNote(
    pageIndex: number,
    x: number,
    y: number,
    contents: string,
    color: string = '#FFFF00',
  ): Annotation {
    return this.addAnnotation({
      type: 'note',
      pageIndex,
      rect: { x, y, width: 24, height: 24 },
      color,
      opacity: 1,
      contents,
      author: '',
    });
  }

  addInkAnnotation(
    pageIndex: number,
    paths: Array<Array<{ x: number; y: number }>>,
    color: string = '#000000',
    lineWidth: number = 2,
  ): Annotation {
    const bounds = this.inkPathsToBounds(paths);
    return this.addAnnotation({
      type: 'ink',
      pageIndex,
      rect: bounds,
      color,
      opacity: 1,
      contents: '',
      author: '',
      inkPaths: paths,
      borderStyle: { width: lineWidth, style: 'solid' },
    });
  }

  addTextAnnotation(
    pageIndex: number,
    rect: { x: number; y: number; width: number; height: number },
    text: string,
    color: string = '#000000',
    fontSize: number = 12,
  ): Annotation {
    return this.addAnnotation({
      type: 'freetext',
      pageIndex,
      rect,
      color,
      opacity: 1,
      contents: text,
      author: '',
    });
  }

  addShapeAnnotation(
    type: 'square' | 'circle' | 'line',
    pageIndex: number,
    rect: { x: number; y: number; width: number; height: number },
    color: string = '#000000',
    lineWidth: number = 1,
  ): Annotation {
    return this.addAnnotation({
      type,
      pageIndex,
      rect,
      color,
      opacity: 1,
      contents: '',
      author: '',
      borderStyle: { width: lineWidth, style: 'solid' },
    });
  }

  /**
   * Serialize all in-memory annotations into proper PDF annotation dictionaries
   * attached to each page's /Annots array. Per ISO 32000-2 §12.5.6.
   * Imported annotations (those marked _imported) are left in place — they are
   * already part of the original page /Annots array.
   * Call this immediately before save().
   */
  serializeToDocument(options: { tagged?: boolean; structureManager?: any } = {}): void {
    const doc = this.model.getDocument();
    const ctx = doc.context;

    // Build per-page list of new annotations
    const byPage = new Map<number, Annotation[]>();
    for (const a of this.annotations.values()) {
      if ((a as any)._imported) continue; // leave imported in place
      const arr = byPage.get(a.pageIndex) ?? [];
      arr.push(a);
      byPage.set(a.pageIndex, arr);
    }

    if (options.tagged && options.structureManager) {
      options.structureManager.ensureStructTreeRoot('Document');
    }

    const annotTagFor: Record<string, string> = {
      highlight: 'Span',
      underline: 'Span',
      strikethrough: 'Span',
      squiggly: 'Span',
      freetext: 'P',
      ink: 'Figure',
      square: 'Figure',
      circle: 'Figure',
      line: 'Figure',
      note: 'Note',
      link: 'Link',
    };

    for (const [pageIndex, list] of byPage) {
      const page = doc.getPage(pageIndex);
      const refsAndAnnos = list.map((a) => ({ a, ref: this.makeAnnotDict(a, page) }));

      // Append to existing /Annots
      const existing = page.node.get(PDFName.of('Annots'));
      let arr: PDFArray;
      if (existing) {
        // Resolve indirect ref if needed
        let resolved: any = existing;
        try { resolved = ctx.lookup(existing); } catch {}
        if (resolved && typeof (resolved as PDFArray).push === 'function') {
          arr = resolved as PDFArray;
        } else {
          arr = PDFArray.withContext(ctx);
          if (resolved && Array.isArray((resolved as any).array)) {
            for (const item of (resolved as any).array) arr.push(item);
          }
        }
      } else {
        arr = PDFArray.withContext(ctx);
      }
      for (const { ref } of refsAndAnnos) arr.push(ref);
      page.node.set(PDFName.of('Annots'), arr);

      // Tag each annotation if requested
      if (options.tagged && options.structureManager) {
        for (const { a, ref } of refsAndAnnos) {
          const tag = annotTagFor[a.type] ?? 'Span';
          const alt = a.contents || (a.type === 'note' ? 'Note' : null);
          options.structureManager.tagAnnotation(tag, alt, ref, page.ref);
        }
      }
    }
  }

  private hexColorToPdfArray(ctx: any, hex: string): PDFArray {
    const clean = hex.replace('#', '');
    const r = parseInt(clean.substring(0, 2), 16) / 255;
    const g = parseInt(clean.substring(2, 4), 16) / 255;
    const b = parseInt(clean.substring(4, 6), 16) / 255;
    const arr = PDFArray.withContext(ctx);
    arr.push(PDFNumber.of(r));
    arr.push(PDFNumber.of(g));
    arr.push(PDFNumber.of(b));
    return arr;
  }

  private rectArray(ctx: any, x: number, y: number, w: number, h: number): PDFArray {
    const arr = PDFArray.withContext(ctx);
    arr.push(PDFNumber.of(x));
    arr.push(PDFNumber.of(y));
    arr.push(PDFNumber.of(x + w));
    arr.push(PDFNumber.of(y + h));
    return arr;
  }

  private subtypeOf(a: Annotation): string {
    const map: Record<string, string> = {
      highlight: 'Highlight',
      underline: 'Underline',
      strikethrough: 'StrikeOut',
      squiggly: 'Squiggly',
      freetext: 'FreeText',
      note: 'Text',
      ink: 'Ink',
      square: 'Square',
      circle: 'Circle',
      line: 'Line',
      polygon: 'Polygon',
      polyline: 'PolyLine',
      stamp: 'Stamp',
      caret: 'Caret',
      popup: 'Popup',
      link: 'Link',
      redact: 'Redact',
      fileattachment: 'FileAttachment',
    };
    return map[a.type] ?? 'Text';
  }

  private makeAnnotDict(a: Annotation, page: any): any {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const dictMap = new Map<any, any>();
    dictMap.set(PDFName.of('Type'), PDFName.of('Annot'));
    dictMap.set(PDFName.of('Subtype'), PDFName.of(this.subtypeOf(a)));
    dictMap.set(
      PDFName.of('Rect'),
      this.rectArray(ctx, a.rect.x, a.rect.y, a.rect.width, a.rect.height),
    );
    if (a.contents) dictMap.set(PDFName.of('Contents'), PDFString.of(a.contents));
    if (a.author) dictMap.set(PDFName.of('T'), PDFString.of(a.author));
    dictMap.set(PDFName.of('NM'), PDFString.of(a.id));
    // Modified date in PDF format: D:YYYYMMDDHHmmSSOHH'mm'
    const pad = (n: number) => String(n).padStart(2, '0');
    const fmtDate = (d: Date) =>
      `D:${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
      `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
    const m = a.modifiedAt instanceof Date ? a.modifiedAt : new Date();
    dictMap.set(PDFName.of('M'), PDFString.of(fmtDate(m)));
    // Markup annotation common entries (§12.5.6.2 Table 172). These are
    // optional — only emit when set so we don't bloat simple annotations.
    if (a.creationDate instanceof Date) {
      dictMap.set(PDFName.of('CreationDate'), PDFString.of(fmtDate(a.creationDate)));
    }
    if (a.subject) dictMap.set(PDFName.of('Subj'), PDFString.of(a.subject));
    if (a.replyType) dictMap.set(PDFName.of('RT'), PDFName.of(a.replyType));
    // /IRT must reference another annotation by its NM string; we accept the id
    // here and trust the caller to point at a valid annotation.
    if (a.inReplyTo) dictMap.set(PDFName.of('IRT'), PDFString.of(a.inReplyTo));
    // Text annotation state model (§12.5.6.3). State + StateModel must both be
    // present or both absent; reject inconsistent partials silently.
    if (a.state && a.stateModel) {
      dictMap.set(PDFName.of('State'), PDFString.of(a.state));
      dictMap.set(PDFName.of('StateModel'), PDFString.of(a.stateModel));
    }
    dictMap.set(PDFName.of('F'), PDFNumber.of(4)); // Print flag (bit 3)
    dictMap.set(PDFName.of('P'), page.ref);
    if (a.color) dictMap.set(PDFName.of('C'), this.hexColorToPdfArray(ctx, a.color));
    if (typeof a.opacity === 'number' && a.opacity !== 1) {
      dictMap.set(PDFName.of('CA'), PDFNumber.of(a.opacity));
    }

    // Subtype-specific entries
    switch (a.type) {
      case 'highlight':
      case 'underline':
      case 'strikethrough':
      case 'squiggly':
        if (a.quadPoints) {
          const qp = PDFArray.withContext(ctx);
          for (const quad of a.quadPoints) {
            for (const n of quad) qp.push(PDFNumber.of(n));
          }
          dictMap.set(PDFName.of('QuadPoints'), qp);
        }
        break;
      case 'ink':
        if (a.inkPaths) {
          const inkList = PDFArray.withContext(ctx);
          for (const path of a.inkPaths) {
            const pathArr = PDFArray.withContext(ctx);
            for (const pt of path) {
              pathArr.push(PDFNumber.of(pt.x));
              pathArr.push(PDFNumber.of(pt.y));
            }
            inkList.push(pathArr);
          }
          dictMap.set(PDFName.of('InkList'), inkList);
          // Border style with line width
          const bs = new Map<any, any>();
          bs.set(PDFName.of('Type'), PDFName.of('Border'));
          this.setBorderStyleEntries(bs, a, ctx);
          dictMap.set(PDFName.of('BS'), PDFDict.fromMapWithContext(bs, ctx));
        }
        break;
      case 'square':
      case 'circle':
      case 'line': {
        const bs = new Map<any, any>();
        bs.set(PDFName.of('Type'), PDFName.of('Border'));
        this.setBorderStyleEntries(bs, a, ctx);
        dictMap.set(PDFName.of('BS'), PDFDict.fromMapWithContext(bs, ctx));
        if (a.type === 'line') {
          const l = PDFArray.withContext(ctx);
          const lc = a.lineCoordinates;
          const pts = lc
            ? [lc.x1, lc.y1, lc.x2, lc.y2]
            : [a.rect.x, a.rect.y, a.rect.x + a.rect.width, a.rect.y + a.rect.height];
          pts.forEach((n) => l.push(PDFNumber.of(n)));
          dictMap.set(PDFName.of('L'), l);
        }
        break;
      }
      case 'freetext':
        // Default appearance: helvetica size 12 in the annotation color
        dictMap.set(
          PDFName.of('DA'),
          PDFString.of(`/Helv 12 Tf ${this.daColor(a.color)}`),
        );
        break;
      case 'note':
        dictMap.set(PDFName.of('Open'), this.bool(false));
        dictMap.set(PDFName.of('Name'), PDFName.of('Note'));
        break;
      case 'link': {
        // Action dispatch per §12.6.4. We support write of URI, GoTo (explicit
        // destination), Named, and GoToR (cross-document GoTo). Other types
        // are passed through if a raw structure was provided.
        const action = (a as any)._action;
        if (action) {
          const aMap = new Map<any, any>();
          aMap.set(PDFName.of('Type'), PDFName.of('Action'));
          if (action.type === 'URI' && action.uri) {
            aMap.set(PDFName.of('S'), PDFName.of('URI'));
            aMap.set(PDFName.of('URI'), PDFString.of(action.uri));
            dictMap.set(PDFName.of('A'), PDFDict.fromMapWithContext(aMap, ctx));
          } else if (action.type === 'GoTo' && action.dest !== undefined) {
            aMap.set(PDFName.of('S'), PDFName.of('GoTo'));
            // /D may be a name (for named destinations resolved via /Dests) or
            // an explicit destination array [pageRef, /XYZ left top zoom].
            if (typeof action.dest === 'string') {
              aMap.set(PDFName.of('D'), PDFString.of(action.dest));
            } else if (Array.isArray(action.dest)) {
              const dArr = PDFArray.withContext(ctx);
              for (const item of action.dest) {
                if (typeof item === 'number') dArr.push(PDFNumber.of(item));
                else if (typeof item === 'string') dArr.push(PDFName.of(item));
                else dArr.push(item);
              }
              aMap.set(PDFName.of('D'), dArr);
            }
            dictMap.set(PDFName.of('A'), PDFDict.fromMapWithContext(aMap, ctx));
          } else if (action.type === 'Named' && action.name) {
            // §12.6.4.11 — N: NextPage, PrevPage, FirstPage, LastPage (+ ext)
            aMap.set(PDFName.of('S'), PDFName.of('Named'));
            aMap.set(PDFName.of('N'), PDFName.of(action.name));
            dictMap.set(PDFName.of('A'), PDFDict.fromMapWithContext(aMap, ctx));
          } else if (action.type === 'GoToR' && action.file) {
            // §12.6.4.3 — go to a destination in another document
            aMap.set(PDFName.of('S'), PDFName.of('GoToR'));
            aMap.set(PDFName.of('F'), PDFString.of(String(action.file)));
            if (action.dest !== undefined) {
              if (typeof action.dest === 'string') {
                aMap.set(PDFName.of('D'), PDFString.of(action.dest));
              } else if (Array.isArray(action.dest)) {
                const dArr = PDFArray.withContext(ctx);
                for (const item of action.dest) {
                  if (typeof item === 'number') dArr.push(PDFNumber.of(item));
                  else if (typeof item === 'string') dArr.push(PDFName.of(item));
                  else dArr.push(item);
                }
                aMap.set(PDFName.of('D'), dArr);
              }
            }
            dictMap.set(PDFName.of('A'), PDFDict.fromMapWithContext(aMap, ctx));
          }
          // JavaScript action deliberately not emitted — security risk and
          // imported JS link annotations are flagged unsupported in the read path.
        }
        // Border 0 0 0 (invisible)
        const border = PDFArray.withContext(ctx);
        [0, 0, 0].forEach((n) => border.push(PDFNumber.of(n)));
        dictMap.set(PDFName.of('Border'), border);
        break;
      }
      case 'polygon':
      case 'polyline': {
        // Per ISO 32000-2 §12.5.6.9, Polygon and PolyLine REQUIRE /Vertices —
        // a flat array x1 y1 x2 y2 ... — without it the annotation is invalid.
        const vertices = a.vertices ?? [];
        const verts = PDFArray.withContext(ctx);
        for (const pt of vertices) {
          verts.push(PDFNumber.of(pt.x));
          verts.push(PDFNumber.of(pt.y));
        }
        dictMap.set(PDFName.of('Vertices'), verts);
        // Border style
        const bs = new Map<any, any>();
        bs.set(PDFName.of('Type'), PDFName.of('Border'));
        this.setBorderStyleEntries(bs, a, ctx);
        dictMap.set(PDFName.of('BS'), PDFDict.fromMapWithContext(bs, ctx));
        if (a.interiorColor) {
          dictMap.set(PDFName.of('IC'), this.hexColorToPdfArray(ctx, a.interiorColor));
        }
        break;
      }
      case 'stamp': {
        // /Name is a name object identifying the rubber-stamp icon
        // (Approved, Draft, Confidential, etc.). Default to "Draft".
        dictMap.set(PDFName.of('Name'), PDFName.of(a.stampName || 'Draft'));
        break;
      }
      case 'caret': {
        // /Sy is "P" (paragraph) or "None" per §12.5.6.11.
        if (a.caretSymbol === 'None') {
          dictMap.set(PDFName.of('Sy'), PDFName.of('None'));
        } else {
          dictMap.set(PDFName.of('Sy'), PDFName.of('P'));
        }
        break;
      }
      case 'redact': {
        if (a.interiorColor) {
          dictMap.set(PDFName.of('IC'), this.hexColorToPdfArray(ctx, a.interiorColor));
        } else {
          const icArr = PDFArray.withContext(ctx);
          icArr.push(PDFNumber.of(0));
          icArr.push(PDFNumber.of(0));
          icArr.push(PDFNumber.of(0));
          dictMap.set(PDFName.of('IC'), icArr);
        }
        break;
      }
      case 'fileattachment': {
        // /FS is required per §12.5.6.15 — points to a file specification
        // dictionary. We accept either a pre-registered ref or skip cleanly.
        if (a.fileSpec) {
          dictMap.set(PDFName.of('FS'), a.fileSpec);
        }
        // /Name is the icon: PushPin (default), Graph, Paperclip, Tag.
        dictMap.set(PDFName.of('Name'), PDFName.of(a.attachmentIcon || 'PushPin'));
        break;
      }
    }

    // Build /AP appearance stream so other PDF readers display the annotation visually.
    const apStreamRef = this.buildAppearanceStream(a);
    if (apStreamRef) {
      const apMap = new Map<any, any>();
      apMap.set(PDFName.of('N'), apStreamRef);
      dictMap.set(PDFName.of('AP'), PDFDict.fromMapWithContext(apMap, ctx));
    }

    const dict = PDFDict.fromMapWithContext(dictMap, ctx);
    return ctx.register(dict);
  }

  /**
   * Generate an appearance stream (Form XObject) per ISO 32000-2 §12.5.5.
   * The Form XObject's BBox matches the annotation's Rect so positioning works
   * automatically. Content stream draws the annotation visual using basic
   * graphics operators.
   */
  private buildAppearanceStream(a: Annotation): any | null {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const c = this.parseHex(a.color);

    let stream = '';

    switch (a.type) {
      case 'highlight': {
        // QuadPoints per ISO 32000-2 §12.5.6.10 Figure 84: 8 numbers per quad
        // in counter-clockwise order BL(x,y), BR(x,y), TR(x,y), TL(x,y).
        //   indices 0..1 = BL,  2..3 = BR,  4..5 = TR,  6..7 = TL
        // Drawing order to form a properly-wound closed path:
        //   BL -> BR -> TR -> TL -> close.
        stream += `q\n`;
        stream += `${c.r} ${c.g} ${c.b} rg\n`;
        if (a.quadPoints && a.quadPoints.length) {
          for (const quad of a.quadPoints) {
            const x = (idx: number) => quad[idx * 2] - a.rect.x;
            const y = (idx: number) => quad[idx * 2 + 1] - a.rect.y;
            stream += `${x(0)} ${y(0)} m ${x(1)} ${y(1)} l ${x(2)} ${y(2)} l ${x(3)} ${y(3)} l h f\n`;
          }
        } else {
          stream += `0 0 ${a.rect.width} ${a.rect.height} re f\n`;
        }
        stream += 'Q\n';
        break;
      }
      case 'underline':
      case 'strikethrough':
      case 'squiggly': {
        stream += `q\n${c.r} ${c.g} ${c.b} RG\n1 w\n`;
        if (a.quadPoints && a.quadPoints.length) {
          for (const quad of a.quadPoints) {
            // Quad in CCW order BL, BR, TR, TL: indices 0..1=BL, 2..3=BR, 4..5=TR, 6..7=TL.
            const blx = quad[0] - a.rect.x;
            const bly = quad[1] - a.rect.y;
            const brx = quad[2] - a.rect.x;
            const bry = quad[3] - a.rect.y;
            const trx = quad[4] - a.rect.x;
            const try_ = quad[5] - a.rect.y;
            const tlx = quad[6] - a.rect.x;
            const tly = quad[7] - a.rect.y;
            // Underline rides the baseline (BL→BR).
            // Strikethrough is at vertical midpoint between baseline and top.
            // Squiggly draws a sawtooth along the baseline.
            if (a.type === 'underline') {
              stream += `${blx} ${bly} m ${brx} ${bry} l S\n`;
            } else if (a.type === 'strikethrough') {
              const mx1 = (blx + tlx) / 2;
              const my1 = (bly + tly) / 2;
              const mx2 = (brx + trx) / 2;
              const my2 = (bry + try_) / 2;
              stream += `${mx1} ${my1} m ${mx2} ${my2} l S\n`;
            } else {
              // squiggly: small zigzag along baseline
              const dx = brx - blx;
              const dy = bry - bly;
              const len = Math.hypot(dx, dy) || 1;
              const ux = dx / len;
              const uy = dy / len;
              // perpendicular (point upward into the quad)
              const px = -uy;
              const py = ux;
              const amp = 1.5;
              const period = 4;
              const segs = Math.max(2, Math.floor(len / period));
              stream += `${blx} ${bly} m\n`;
              for (let i = 1; i <= segs; i++) {
                const t = i / segs;
                const sx = blx + dx * t;
                const sy = bly + dy * t;
                const off = i % 2 === 0 ? 0 : amp;
                stream += `${sx + px * off} ${sy + py * off} l\n`;
              }
              stream += `S\n`;
            }
          }
        }
        stream += 'Q\n';
        break;
      }
      case 'square': {
        const w = a.borderStyle?.width ?? 1;
        stream += `q\n${c.r} ${c.g} ${c.b} RG\n${w} w\n`;
        // Inset by half line width so stroke is inside Rect
        const inset = w / 2;
        stream += `${inset} ${inset} ${a.rect.width - 2 * inset} ${a.rect.height - 2 * inset} re S\nQ\n`;
        break;
      }
      case 'circle': {
        const w = a.borderStyle?.width ?? 1;
        const cx = a.rect.width / 2;
        const cy = a.rect.height / 2;
        const rx = a.rect.width / 2 - w / 2;
        const ry = a.rect.height / 2 - w / 2;
        // Bezier approximation of an ellipse
        const k = 0.5522847498;
        const ox = rx * k;
        const oy = ry * k;
        stream += `q\n${c.r} ${c.g} ${c.b} RG\n${w} w\n`;
        stream += `${cx - rx} ${cy} m\n`;
        stream += `${cx - rx} ${cy + oy} ${cx - ox} ${cy + ry} ${cx} ${cy + ry} c\n`;
        stream += `${cx + ox} ${cy + ry} ${cx + rx} ${cy + oy} ${cx + rx} ${cy} c\n`;
        stream += `${cx + rx} ${cy - oy} ${cx + ox} ${cy - ry} ${cx} ${cy - ry} c\n`;
        stream += `${cx - ox} ${cy - ry} ${cx - rx} ${cy - oy} ${cx - rx} ${cy} c\n`;
        stream += 'S\nQ\n';
        break;
      }
      case 'line': {
        const w = a.borderStyle?.width ?? 1;
        stream += `q\n${c.r} ${c.g} ${c.b} RG\n${w} w\n`;
        stream += `0 0 m ${a.rect.width} ${a.rect.height} l S\nQ\n`;
        break;
      }
      case 'ink': {
        if (!a.inkPaths || a.inkPaths.length === 0) return null;
        const w = a.borderStyle?.width ?? 2;
        stream += `q\n${c.r} ${c.g} ${c.b} RG\n${w} w\n1 J 1 j\n`; // round caps + joins
        for (const path of a.inkPaths) {
          if (path.length === 0) continue;
          stream += `${path[0].x - a.rect.x} ${path[0].y - a.rect.y} m\n`;
          for (let i = 1; i < path.length; i++) {
            stream += `${path[i].x - a.rect.x} ${path[i].y - a.rect.y} l\n`;
          }
          stream += 'S\n';
        }
        stream += 'Q\n';
        break;
      }
      case 'freetext': {
        // Use Helvetica from the standard 14 fonts. We rely on the page or
        // /AcroForm DR providing /Helv; otherwise the default appearance applies.
        const fontSize = 12;
        stream += `q\nBT\n${c.r} ${c.g} ${c.b} rg\n/Helv ${fontSize} Tf\n`;
        // Place baseline near top-left of Rect (text in PDF starts at baseline)
        stream += `2 ${a.rect.height - fontSize - 2} Td\n`;
        const escaped = (a.contents || '').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
        stream += `(${escaped}) Tj\nET\nQ\n`;
        break;
      }
      case 'note': {
        // Yellow speech-bubble-ish square
        stream += `q\n${c.r} ${c.g} ${c.b} rg\n0 0 ${a.rect.width} ${a.rect.height} re f\n0 0 0 RG\n0.5 w\n0 0 ${a.rect.width} ${a.rect.height} re S\nQ\n`;
        break;
      }
      case 'polygon': {
        // Filled + stroked polygon along /Vertices (relative to Rect origin).
        const verts = a.vertices ?? [];
        if (verts.length < 2) return null;
        const w = a.borderStyle?.width ?? 1;
        const fill = a.interiorColor ? this.parseHex(a.interiorColor) : null;
        stream += `q\n${c.r} ${c.g} ${c.b} RG\n${w} w\n`;
        if (fill) stream += `${fill.r} ${fill.g} ${fill.b} rg\n`;
        stream += `${verts[0].x - a.rect.x} ${verts[0].y - a.rect.y} m\n`;
        for (let i = 1; i < verts.length; i++) {
          stream += `${verts[i].x - a.rect.x} ${verts[i].y - a.rect.y} l\n`;
        }
        stream += fill ? 'b\n' : 's\n'; // close+fill+stroke or close+stroke
        stream += 'Q\n';
        break;
      }
      case 'polyline': {
        // Open polyline along /Vertices.
        const verts = a.vertices ?? [];
        if (verts.length < 2) return null;
        const w = a.borderStyle?.width ?? 1;
        stream += `q\n${c.r} ${c.g} ${c.b} RG\n${w} w\n1 J 1 j\n`;
        stream += `${verts[0].x - a.rect.x} ${verts[0].y - a.rect.y} m\n`;
        for (let i = 1; i < verts.length; i++) {
          stream += `${verts[i].x - a.rect.x} ${verts[i].y - a.rect.y} l\n`;
        }
        stream += 'S\n'; // stroke (no close)
        stream += 'Q\n';
        break;
      }
      case 'stamp': {
        // Minimal stamp appearance: bordered rectangle with the stamp name.
        const name = a.stampName || 'DRAFT';
        const fontSize = Math.max(8, Math.min(a.rect.height * 0.5, 36));
        stream += `q\n${c.r} ${c.g} ${c.b} RG\n2 w\n`;
        stream += `2 2 ${a.rect.width - 4} ${a.rect.height - 4} re S\n`;
        stream += `BT\n${c.r} ${c.g} ${c.b} rg\n/Helv ${fontSize} Tf\n`;
        // Roughly center the text horizontally (no metrics; approximate width)
        const approxWidth = name.length * fontSize * 0.55;
        const tx = Math.max(4, (a.rect.width - approxWidth) / 2);
        const ty = (a.rect.height - fontSize) / 2;
        const escaped = name.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
        stream += `${tx} ${ty} Td\n(${escaped}) Tj\nET\nQ\n`;
        break;
      }
      case 'caret': {
        // Small upward triangle marking the insertion point (§12.5.6.11).
        // Triangle in the bottom half of the rect.
        const w = a.rect.width;
        const h = a.rect.height;
        stream += `q\n${c.r} ${c.g} ${c.b} rg\n`;
        stream += `${w * 0.5} ${h * 0.6} m ${w * 0.2} 0 l ${w * 0.8} 0 l h f\nQ\n`;
        break;
      }
      case 'fileattachment': {
        // Simple paperclip-ish icon: filled rounded rectangle with diagonal.
        stream += `q\n${c.r} ${c.g} ${c.b} RG\n1 w\n${c.r} ${c.g} ${c.b} rg\n0.6 G\n`;
        const w = a.rect.width;
        const h = a.rect.height;
        // outline rect inset
        stream += `2 2 ${Math.max(4, w - 4)} ${Math.max(4, h - 4)} re S\n`;
        // diagonal slash to suggest a paperclip
        stream += `4 ${h - 6} m ${w - 6} 6 l S\nQ\n`;
        break;
      }
      case 'redact': {
        // Opaque black rectangle covering the area to be redacted.
        const ic = a.interiorColor ? this.parseHex(a.interiorColor) : { r: 0, g: 0, b: 1 };
        stream += `q\n${ic.r} ${ic.g} ${ic.b} rg\n0 0 ${a.rect.width} ${a.rect.height} re f\nQ\n`;
        break;
      }
      default:
        return null;
    }

    if (!stream) return null;

    // Build the Form XObject stream
    const formDict: any = {
      Type: 'XObject',
      Subtype: 'Form',
      FormType: 1,
      BBox: [0, 0, a.rect.width, a.rect.height],
      Resources:
        a.type === 'freetext' || a.type === 'stamp'
          ? this.buildFreeTextResources()
          : { ProcSet: ['PDF'] },
    };
    const formStream = (ctx as any).flateStream(stream, formDict);
    return ctx.register(formStream);
  }

  /** Provide /Helv font reference for FreeText annotation appearance streams. */
  private buildFreeTextResources(): any {
    const doc = this.model.getDocument();
    const ctx = doc.context;
    // Build a minimal Helvetica Type1 font reference
    const fontDict = {
      Type: 'Font',
      Subtype: 'Type1',
      BaseFont: 'Helvetica',
      Encoding: 'WinAnsiEncoding',
    };
    const fontRef = ctx.register(ctx.obj(fontDict));
    return {
      ProcSet: ['PDF', 'Text'],
      Font: { Helv: fontRef },
    };
  }

  private parseHex(hex: string): { r: number; g: number; b: number } {
    const clean = (hex || '#000000').replace('#', '');
    return {
      r: parseInt(clean.substring(0, 2), 16) / 255,
      g: parseInt(clean.substring(2, 4), 16) / 255,
      b: parseInt(clean.substring(4, 6), 16) / 255,
    };
  }

  /**
   * Map our `borderStyle.style` to the PDF `/S` name (Table 167):
   * S = Solid, D = Dashed, B = Beveled, I = Inset, U = Underline.
   * Our 'dotted' is also written as /S /D (no native PDF dotted).
   */
  private bsStyleName(style?: string): string {
    switch (style) {
      case 'dashed':
      case 'dotted': return 'D';
      case 'beveled': return 'B';
      case 'inset': return 'I';
      case 'underline': return 'U';
      case 'solid':
      default: return 'S';
    }
  }

  /**
   * Populate /BS map entries (W, S, optional D) from an annotation's
   * borderStyle. Caller must have set Type=/Border and inserted into
   * the parent dict. For `dashed` / `dotted` styles we derive a
   * width-relative dash array so the visual proportions track the
   * stroke width, matching what consumer tools (Acrobat etc.) emit.
   */
  private setBorderStyleEntries(
    bs: Map<any, any>,
    a: Annotation,
    ctx: any,
  ): void {
    const w = a.borderStyle?.width ?? 1;
    const style = a.borderStyle?.style;
    bs.set(PDFName.of('W'), PDFNumber.of(w));
    bs.set(PDFName.of('S'), PDFName.of(this.bsStyleName(style)));

    const dashArrayFor = (): number[] | null => {
      if (style === 'dotted') {
        // 0-length dash + round line cap renders as round dots of stroke-width
        // diameter; gap = 2× width keeps dots clearly separated.
        return [0, 2 * w];
      }
      if (style === 'dashed') {
        // Honour any custom array (e.g. preserved from imported PDFs);
        // otherwise fall back to a width-relative default.
        const custom = a.borderStyle?.dashArray;
        if (custom && custom.length > 0) return [...custom];
        return [3 * w, 3 * w];
      }
      return null;
    };
    const dash = dashArrayFor();
    if (dash) {
      const dArr = PDFArray.withContext(ctx);
      for (const n of dash) dArr.push(PDFNumber.of(n));
      bs.set(PDFName.of('D'), dArr);
    }
  }

  private daColor(hex: string): string {
    const clean = hex.replace('#', '');
    const r = (parseInt(clean.substring(0, 2), 16) / 255).toFixed(3);
    const g = (parseInt(clean.substring(2, 4), 16) / 255).toFixed(3);
    const b = (parseInt(clean.substring(4, 6), 16) / 255).toFixed(3);
    return `${r} ${g} ${b} rg`;
  }

  private bool(v: boolean): any {
    return v ? PDFBool.True : PDFBool.False;
  }

  private applyAnnotationToDocument(annotation: Annotation): void {
    const doc = this.model.getDocument();
    const page = doc.getPage(annotation.pageIndex);

    const colorRgb = this.hexToRgb(annotation.color);

    switch (annotation.type) {
      case 'highlight':
      case 'underline':
      case 'strikethrough':
      case 'squiggly':
        // Text markup annotations are rendered in the viewer overlay
        break;
      case 'freetext':
        page.drawText(annotation.contents, {
          x: annotation.rect.x,
          y: annotation.rect.y,
          size: 12,
          color: rgb(colorRgb.r, colorRgb.g, colorRgb.b),
          opacity: annotation.opacity,
        });
        break;
      case 'square':
        page.drawRectangle({
          x: annotation.rect.x,
          y: annotation.rect.y,
          width: annotation.rect.width,
          height: annotation.rect.height,
          borderColor: rgb(colorRgb.r, colorRgb.g, colorRgb.b),
          borderWidth: annotation.borderStyle?.width ?? 1,
          opacity: annotation.opacity,
        });
        break;
      case 'circle':
        page.drawEllipse({
          x: annotation.rect.x + annotation.rect.width / 2,
          y: annotation.rect.y + annotation.rect.height / 2,
          xScale: annotation.rect.width / 2,
          yScale: annotation.rect.height / 2,
          borderColor: rgb(colorRgb.r, colorRgb.g, colorRgb.b),
          borderWidth: annotation.borderStyle?.width ?? 1,
          opacity: annotation.opacity,
        });
        break;
      case 'line':
        page.drawLine({
          start: { x: annotation.rect.x, y: annotation.rect.y },
          end: {
            x: annotation.rect.x + annotation.rect.width,
            y: annotation.rect.y + annotation.rect.height,
          },
          color: rgb(colorRgb.r, colorRgb.g, colorRgb.b),
          thickness: annotation.borderStyle?.width ?? 1,
          opacity: annotation.opacity,
        });
        break;
      case 'ink':
        if (annotation.inkPaths) {
          for (const path of annotation.inkPaths) {
            for (let i = 1; i < path.length; i++) {
              page.drawLine({
                start: path[i - 1],
                end: path[i],
                color: rgb(colorRgb.r, colorRgb.g, colorRgb.b),
                thickness: annotation.borderStyle?.width ?? 2,
                opacity: annotation.opacity,
              });
            }
          }
        }
        break;
    }
  }

  private hexToRgb(hex: string): { r: number; g: number; b: number } {
    const clean = hex.replace('#', '');
    return {
      r: parseInt(clean.substring(0, 2), 16) / 255,
      g: parseInt(clean.substring(2, 4), 16) / 255,
      b: parseInt(clean.substring(4, 6), 16) / 255,
    };
  }

  private quadPointsToBounds(quadPoints: number[][]) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const quad of quadPoints) {
      if (typeof quad[0] === 'number') {
        for (let i = 0; i + 1 < quad.length; i += 2) {
          minX = Math.min(minX, quad[i]);
          minY = Math.min(minY, quad[i + 1]);
          maxX = Math.max(maxX, quad[i]);
          maxY = Math.max(maxY, quad[i + 1]);
        }
      } else {
        for (const p of quad) {
          const pt = p as unknown as number[];
          minX = Math.min(minX, pt[0]);
          minY = Math.min(minY, pt[1]);
          maxX = Math.max(maxX, pt[0]);
          maxY = Math.max(maxY, pt[1]);
        }
      }
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  private inkPathsToBounds(paths: Array<Array<{ x: number; y: number }>>) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const path of paths) {
      for (const pt of path) {
        minX = Math.min(minX, pt.x);
        minY = Math.min(minY, pt.y);
        maxX = Math.max(maxX, pt.x);
        maxY = Math.max(maxY, pt.y);
      }
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }
}
