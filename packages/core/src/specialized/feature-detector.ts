/**
 * Detects PDF features we don't fully render but want to surface.
 * Per ISO 32000-2 §13 (multimedia / 3D / rich media), §14.10 / §14.11 / §12.10
 * (web capture / prepress / geospatial).
 *
 * Every detected feature is exposed via the specialized-features sidebar tab so
 * users know what's in the document; full implementations of each section are
 * tracked in DevNotes.md as multi-week niche tracks.
 */

import { decodePDFRawStream } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

export interface ThreeDModelInfo {
  pageIndex: number;
  /** Annotation rect in PDF user space */
  rect: { x: number; y: number; width: number; height: number };
  /** Subtype: U3D or PRC */
  modelKind: 'U3D' | 'PRC' | 'unknown';
  /** Bytes of the 3D stream (decompressed) */
  bytes: Uint8Array;
  /** File name suggested for extract */
  suggestedName: string;
}

export interface MultimediaItem {
  pageIndex: number;
  /** 'Sound' | 'Movie' | 'RichMedia' */
  kind: 'Sound' | 'Movie' | 'RichMedia';
  /** Stream bytes if extractable */
  bytes: Uint8Array | null;
  /** MIME type or PDF /Subtype info */
  contentType: string | null;
  /** Display rect on the page */
  rect: { x: number; y: number; width: number; height: number };
  /** Suggested file name */
  suggestedName: string;
}

export interface CapturedUrl {
  url: string;
  /** When this URL was captured */
  date: string | null;
  /** /SubmittedAt timestamp etc */
  size: number | null;
}

export interface GeospatialInfo {
  pageIndex: number;
  /** WKT identifier or projection name */
  projection: string | null;
  /** Geographic coord system (WGS84 etc) */
  gcs: string | null;
  /** Display coord system */
  dcs: string | null;
  /** Bounds (lat/lon) if surfaced */
  bounds: { lat1: number; lon1: number; lat2: number; lon2: number } | null;
  /** EPSG code if available */
  epsg: number | null;
}

export interface PrepressInfo {
  outputIntents: Array<{
    subtype: string | null;
    outputCondition: string | null;
    outputConditionIdentifier: string | null;
    registryName: string | null;
    info: string | null;
    hasIccProfile: boolean;
  }>;
  separationColorants: string[];
  trapNetPages: number[];
  hasOPI: boolean;
}

export interface ArticleThread {
  /** Thread title (T) if present */
  title: string | null;
  /** Approx number of beads in the thread */
  beadCount: number;
  /** Pages covered by the thread, in order */
  pages: number[];
  /**
   * Resolved beads in order, each with the page index (0-based) and the
   * bead rect in default user space (`[llx, lly, urx, ury]`). Empty when
   * we couldn't resolve the chain. Used by the renderer to drive
   * "follow article" navigation.
   */
  beads: Array<{ pageIndex: number; rect: [number, number, number, number] }>;
}

export interface DocumentRequirement {
  /** Handler S — usually one of EnableJavaScripts, AcceptedSignaturesPADES, etc */
  handler: string;
  /** Penalty (1-10, optional) */
  penalty: number | null;
  /** RH (required handlers) — sub-handlers if a hierarchy */
  rh: string[];
}

export interface AssociatedFile {
  /** Owner: 'Catalog' | 'Page N' | 'Annot' */
  owner: string;
  /** Relationship: Source, Data, Alternative, Supplement, EncryptedPayload, FormData, Schema, Unspecified */
  relationship: string | null;
  /** File spec details — name + size if EmbeddedFile present */
  fileName: string | null;
  size: number | null;
  description: string | null;
}

export interface DocumentPartNode {
  type: 'Root' | 'Part';
  /** Display name from /DPartType or /DocPartType */
  name: string | null;
  /** Children */
  children: DocumentPartNode[];
}

export interface SpecializedFeatureSummary {
  threeD: ThreeDModelInfo[];
  multimedia: MultimediaItem[];
  capturedUrls: CapturedUrl[];
  geospatial: GeospatialInfo[];
  prepress: PrepressInfo;
  alternatePresentations: {
    present: boolean;
    count: number;
    /**
     * Per-alternate metadata when resolvable: name from the AlternatePresentations
     * names tree, plus type (e.g. 'SlideShow') from the alternate dict.
     */
    items: Array<{ name: string; type: string | null }>;
  };
  threads: ArticleThread[];
  requirements: DocumentRequirement[];
  associatedFiles: AssociatedFile[];
  documentParts: DocumentPartNode | null;
  trapped: 'True' | 'False' | 'Unknown' | null;
  /**
   * Count of PostScript form XObjects (`/Subtype /PS`) found across page
   * resources. PDF 2.0 fully deprecated PostScript XObjects; conforming
   * 2.0 readers must not render them. Surfacing the count tells users why
   * a PS-laden PDF 1.7 file shows blanks where Adobe (older versions)
   * would have rendered.
   */
  postScriptXObjects: number;
}

export class FeatureDetector {
  constructor(private model: PDFDocumentModel) {}

  detect(): SpecializedFeatureSummary {
    const empty = this.empty();
    if (!this.model.isLoaded()) return empty;

    const doc = this.model.getDocument();
    const ctx = doc.context;
    const summary = empty;

    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const getEntry = (dict: any, key: string) =>
      dict?.entries?.().find((e: any[]) => e[0].toString() === key)?.[1];
    const toText = (o: any): string => {
      if (o === null || o === undefined) return '';
      if (typeof o === 'string') return o;
      if (typeof o.decodeText === 'function') return o.decodeText();
      if (typeof o.value === 'function') return o.value();
      return String(o).replace(/^\((.*)\)$/, '$1').replace(/^<(.*)>$/, '$1').replace(/^\//, '');
    };
    const toNum = (o: any): number | null => {
      if (o === null || o === undefined) return null;
      if (typeof o.asNumber === 'function') return o.asNumber();
      const n = Number(String(o));
      return Number.isFinite(n) ? n : null;
    };

    // ---- catalog level ----
    const catalog = doc.catalog;
    const catEntries = catalog.entries();
    const catKey = (k: string) => catEntries.find(([key]) => key.toString() === k)?.[1];

    const names = lookup(catKey('/Names'));
    if (names && (names as any).entries) {
      const altPres = lookup(getEntry(names, '/AlternatePresentations'));
      if (altPres) {
        const namesArr = lookup(getEntry(altPres, '/Names'));
        const items: Array<{ name: string; type: string | null }> = [];
        if (namesArr?.array) {
          for (let i = 0; i + 1 < namesArr.array.length; i += 2) {
            const name = toText(namesArr.array[i]) ?? `(presentation ${i / 2 + 1})`;
            const dict = lookup(namesArr.array[i + 1]);
            const type = toText(getEntry(dict, '/Type')) ?? toText(getEntry(dict, '/Subtype'));
            items.push({ name, type });
          }
        }
        summary.alternatePresentations = { present: true, count: items.length, items };
      }
      const urls = lookup(getEntry(names, '/URLS'));
      if (urls?.array) {
        for (let i = 0; i + 1 < urls.array.length; i += 2) {
          const url = toText(urls.array[i]);
          if (url) summary.capturedUrls.push({ url, date: null, size: null });
        }
      }
    }

    // /SpiderInfo at catalog level (web capture root info)
    const spider = lookup(catKey('/SpiderInfo'));
    if (spider?.entries) {
      const v = toText(getEntry(spider, '/V'));
      if (v) summary.capturedUrls.push({ url: `(SpiderInfo V=${v})`, date: null, size: null });
    }

    // /OutputIntents
    const oi = lookup(catKey('/OutputIntents'));
    if (oi?.array) {
      for (const item of oi.array) {
        const oiDict = lookup(item);
        if (!oiDict?.entries) continue;
        const dest = lookup(getEntry(oiDict, '/DestOutputProfile'));
        summary.prepress.outputIntents.push({
          subtype: toText(getEntry(oiDict, '/S')) || null,
          outputCondition: toText(getEntry(oiDict, '/OutputCondition')) || null,
          outputConditionIdentifier: toText(getEntry(oiDict, '/OutputConditionIdentifier')) || null,
          registryName: toText(getEntry(oiDict, '/RegistryName')) || null,
          info: toText(getEntry(oiDict, '/Info')) || null,
          hasIccProfile: !!dest,
        });
      }
    }

    // ---- per-page ----
    const pages = doc.getPages();
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      const pageEntries = page.node.entries();
      const pageKey = (k: string) => pageEntries.find(([key]) => key.toString() === k)?.[1];

      // Geospatial: /Measure on page or /VP viewports
      const measure = lookup(pageKey('/Measure'));
      if (measure?.entries) {
        const subtype = toText(getEntry(measure, '/Subtype'));
        if (subtype === 'GEO') {
          summary.geospatial.push(this.parseGeoMeasure(measure, i, ctx));
        }
      }
      const vps = lookup(pageKey('/VP'));
      if (vps?.array) {
        for (const vp of vps.array) {
          const vpDict = lookup(vp);
          if (!vpDict?.entries) continue;
          const vpMeasure = lookup(getEntry(vpDict, '/Measure'));
          if (vpMeasure?.entries) {
            summary.geospatial.push(this.parseGeoMeasure(vpMeasure, i, ctx));
          }
        }
      }

      // Walk /Annots
      const annots = lookup(pageKey('/Annots'));
      if (annots?.array) {
        for (const ann of annots.array) {
          const a = lookup(ann);
          if (!a?.entries) continue;
          const subtype = toText(getEntry(a, '/Subtype'));
          const rectArr = lookup(getEntry(a, '/Rect'));
          const rect = this.rectFromArr(rectArr);

          if (subtype === '3D') {
            const threeD = this.extract3DModel(a, i, rect, ctx);
            if (threeD) summary.threeD.push(threeD);
          } else if (subtype === 'RichMedia') {
            const mm = this.extractRichMedia(a, i, rect, ctx);
            if (mm) summary.multimedia.push(mm);
          } else if (subtype === 'Sound') {
            summary.multimedia.push(this.extractSound(a, i, rect, ctx));
          } else if (subtype === 'Movie') {
            summary.multimedia.push(this.extractMovie(a, i, rect, ctx));
          } else if (subtype === 'TrapNet') {
            summary.prepress.trapNetPages.push(i);
          }
        }
      }

      // Page resources → look for separation/DeviceN colourants and
      // PostScript-form XObjects (`/Subtype /PS`). PS XObjects were
      // PDF 1.1 only, deprecated in 1.4, removed in 2.0; we count them
      // so users see why a PS-laden legacy PDF renders blank in modern
      // viewers (no spec-conforming reader executes the embedded PS).
      const resources = lookup(pageKey('/Resources'));
      const xobjRes = lookup(getEntry(resources, '/XObject'));
      if (xobjRes?.entries) {
        for (const [, xref] of xobjRes.entries()) {
          const x = lookup(xref);
          if (x?.dict) {
            const sub = toText(getEntry(x.dict, '/Subtype'));
            if (sub === 'PS') summary.postScriptXObjects++;
          }
          if (x?.entries) {
            const sub = toText(getEntry(x, '/Subtype'));
            if (sub === 'PS') summary.postScriptXObjects++;
          }
        }
      }
      const csRes = lookup(getEntry(resources, '/ColorSpace'));
      if (csRes?.entries) {
        for (const [, csValue] of csRes.entries()) {
          const csObj = lookup(csValue);
          if (csObj?.array && csObj.array.length >= 2) {
            const csName = toText(csObj.array[0]);
            if (csName === 'Separation') {
              const colorant = toText(csObj.array[1]);
              if (colorant && !summary.prepress.separationColorants.includes(colorant)) {
                summary.prepress.separationColorants.push(colorant);
              }
            } else if (csName === 'DeviceN') {
              const colorants = lookup(csObj.array[1]);
              if (colorants?.array) {
                for (const c of colorants.array) {
                  const cName = toText(c);
                  if (cName && !summary.prepress.separationColorants.includes(cName)) {
                    summary.prepress.separationColorants.push(cName);
                  }
                }
              }
            }
          }
        }
      }

      // OPI on resources / XObject indicates Open Prepress Interface
      if (csRes?.entries?.()?.some?.((e: any[]) => e[0].toString() === '/OPI')) {
        summary.prepress.hasOPI = true;
      }
    }

    // ---- threads ----
    const threadsArr = lookup(catKey('/Threads'));
    if (threadsArr?.array) {
      for (const tref of threadsArr.array) {
        const t = lookup(tref);
        if (!t?.entries) continue;
        const info = lookup(getEntry(t, '/I'));
        const title = info ? toText(getEntry(info, '/Title')) : null;
        const firstBead = lookup(getEntry(t, '/F'));
        // Walk bead chain via /N until we loop back to the first.
        const pages = new Set<number>();
        const beads: Array<{ pageIndex: number; rect: [number, number, number, number] }> = [];
        let bead = firstBead;
        let safety = 0;
        const seen = new Set<string>();
        while (bead && safety < 1000) {
          const beadStr = String(bead);
          if (seen.has(beadStr)) break;
          seen.add(beadStr);
          const pageRef = getEntry(bead, '/P');
          const pages2 = doc.getPages();
          let pageIndex = -1;
          if (pageRef) {
            pageIndex = pages2.findIndex(
              (p: any) => p.ref === pageRef
                || p.ref?.toString() === (pageRef as any)?.toString(),
            );
          }
          // Pull the rect — array of 4 numbers in default user space.
          const rRaw = lookup(getEntry(bead, '/R'));
          let rect: [number, number, number, number] = [0, 0, 0, 0];
          if (rRaw && (rRaw as any).array && (rRaw as any).array.length === 4) {
            rect = (rRaw as any).array.map((x: any) => {
              const n = typeof x.asNumber === 'function' ? x.asNumber() : Number(String(x));
              return Number.isFinite(n) ? n : 0;
            }) as [number, number, number, number];
          }
          if (pageIndex >= 0) {
            pages.add(pageIndex);
            beads.push({ pageIndex, rect });
          }
          bead = lookup(getEntry(bead, '/N'));
          if (bead === firstBead) break;
          safety++;
        }
        summary.threads.push({
          title,
          beadCount: seen.size,
          pages: Array.from(pages).sort((a, b) => a - b),
          beads,
        });
      }
    }

    // ---- document requirements ----
    const reqArr = lookup(catKey('/Requirements'));
    if (reqArr?.array) {
      for (const r of reqArr.array) {
        const rd = lookup(r);
        if (!rd?.entries) continue;
        const handler = toText(getEntry(rd, '/S'));
        const penalty = toNum(getEntry(rd, '/Penalty'));
        const rhArr = lookup(getEntry(rd, '/RH'));
        const rh = rhArr?.array
          ? rhArr.array.map((x: any) => toText(lookup(x)?.entries?.().find?.((e: any[]) => e[0].toString() === '/S')?.[1])).filter(Boolean)
          : [];
        summary.requirements.push({ handler, penalty, rh });
      }
    }

    // ---- associated files ----
    const collectAFs = (afsRef: any, owner: string) => {
      const afs = lookup(afsRef);
      if (!afs?.array) return;
      for (const af of afs.array) {
        const fs = lookup(af);
        if (!fs?.entries) continue;
        const rel = toText(getEntry(fs, '/AFRelationship')) || null;
        const fileName = toText(getEntry(fs, '/UF')) || toText(getEntry(fs, '/F')) || null;
        const desc = toText(getEntry(fs, '/Desc')) || null;
        const ef = lookup(getEntry(fs, '/EF'));
        const efStream = lookup(ef?.entries?.().find?.((e: any[]) => e[0].toString() === '/F')?.[1]
          ?? ef?.entries?.().find?.((e: any[]) => e[0].toString() === '/UF')?.[1]);
        let size: number | null = null;
        if (efStream) {
          const params = lookup(efStream.entries?.().find?.((e: any[]) => e[0].toString() === '/Params')?.[1]);
          const sizeNum = params ? getEntry(params, '/Size') : null;
          size = sizeNum ? toNum(sizeNum) : null;
        }
        summary.associatedFiles.push({ owner, relationship: rel, fileName, size, description: desc });
      }
    };
    collectAFs(catKey('/AF'), 'Catalog');
    pages.forEach((p, i) => {
      const pAF = p.node.entries().find(([k]) => k.toString() === '/AF')?.[1];
      if (pAF) collectAFs(pAF, `Page ${i + 1}`);
    });

    // ---- document parts (PDF 2.0 §14.12) ----
    const dpartRoot = lookup(catKey('/DPartRoot'));
    if (dpartRoot?.entries) {
      summary.documentParts = this.parseDPartNode(dpartRoot, 'Root', ctx);
    }

    // ---- Trapped ----
    const info = lookup((doc.context as any).trailerInfo?.Info);
    if (info?.entries) {
      const trappedVal = toText(getEntry(info, '/Trapped'));
      if (trappedVal === 'True' || trappedVal === 'False' || trappedVal === 'Unknown') {
        summary.trapped = trappedVal as any;
      }
    }

    return summary;
  }

  private parseDPartNode(node: any, type: 'Root' | 'Part', ctx: any): DocumentPartNode {
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (k: string) => node.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
    const toText = (o: any) => o ? String(o).replace(/^\((.*)\)$/, '$1').replace(/^<(.*)>$/, '$1').replace(/^\//, '') : '';
    const dPartType = toText(get('/DPartType')) || toText(get('/DocPartType'));
    const out: DocumentPartNode = { type, name: dPartType || null, children: [] };
    const dParts = lookup(get('/DParts'));
    if (dParts?.array) {
      for (const child of dParts.array) {
        const c = lookup(child);
        if (c) out.children.push(this.parseDPartNode(c, 'Part', ctx));
      }
    }
    return out;
  }

  // ---- detail extractors ----

  private extract3DModel(annotDict: any, pageIndex: number, rect: ThreeDModelInfo['rect'], ctx: any): ThreeDModelInfo | null {
    const get = (k: string) => annotDict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const td = lookup(get('/3DD'));
    if (!td) return null;
    // /3DD can be a stream directly or a 3D Reference dict pointing to a stream
    let streamObj: any = td;
    if (td.entries) {
      // It's a dict; find the 3D stream
      const sub = lookup(td.entries().find((e: any[]) => e[0].toString() === '/3DD')?.[1]);
      if (sub) streamObj = sub;
    }
    if (!streamObj) return null;
    let bytes = new Uint8Array();
    try {
      bytes = decodePDFRawStream(streamObj).decode();
    } catch {
      const raw = streamObj.getContents?.() ?? streamObj.contents;
      if (raw instanceof Uint8Array) bytes = raw;
    }

    // Detect U3D vs PRC by header magic
    let kind: 'U3D' | 'PRC' | 'unknown' = 'unknown';
    if (bytes.length >= 4) {
      const sig = new TextDecoder('latin1').decode(bytes.subarray(0, 4));
      if (sig === 'U3D\0' || sig === 'U3D ') kind = 'U3D';
      else if (sig === 'PRC ' || (bytes[0] === 0x50 && bytes[1] === 0x52 && bytes[2] === 0x43)) kind = 'PRC';
    }
    return {
      pageIndex,
      rect,
      modelKind: kind,
      bytes,
      suggestedName: `model-page${pageIndex + 1}.${kind === 'U3D' ? 'u3d' : kind === 'PRC' ? 'prc' : '3d'}`,
    };
  }

  private extractRichMedia(annotDict: any, pageIndex: number, rect: MultimediaItem['rect'], ctx: any): MultimediaItem | null {
    const get = (k: string) => annotDict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const content = lookup(get('/RichMediaContent'));
    let bytes: Uint8Array | null = null;
    let contentType: string | null = null;
    if (content?.entries) {
      const assets = lookup(content.entries().find((e: any[]) => e[0].toString() === '/Assets')?.[1]);
      if (assets?.entries) {
        const namesArr = lookup(assets.entries().find((e: any[]) => e[0].toString() === '/Names')?.[1]);
        if (namesArr?.array && namesArr.array.length >= 2) {
          const fileSpec = lookup(namesArr.array[1]);
          if (fileSpec?.entries) {
            const ef = lookup(fileSpec.entries().find((e: any[]) => e[0].toString() === '/EF')?.[1]);
            const stream = lookup(ef?.entries?.().find((e: any[]) => e[0].toString() === '/F')?.[1]);
            if (stream) {
              try { bytes = decodePDFRawStream(stream).decode(); } catch {}
              contentType = String(stream.entries?.().find((e: any[]) => e[0].toString() === '/Subtype')?.[1] ?? '').replace(/^\//, '');
            }
          }
        }
      }
    }
    return {
      pageIndex,
      kind: 'RichMedia',
      bytes,
      contentType,
      rect,
      suggestedName: `richmedia-page${pageIndex + 1}.bin`,
    };
  }

  private extractSound(annotDict: any, pageIndex: number, rect: MultimediaItem['rect'], ctx: any): MultimediaItem {
    const get = (k: string) => annotDict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const sound = lookup(get('/Sound'));
    let bytes: Uint8Array | null = null;
    let contentType: string | null = 'audio/raw';
    if (sound) {
      try { bytes = decodePDFRawStream(sound).decode(); } catch {}
      const e = sound.entries?.().find((x: any[]) => x[0].toString() === '/E')?.[1];
      const enc = String(e ?? '').replace(/^\//, '');
      if (enc) contentType = `audio/${enc.toLowerCase()}`;
    }
    return { pageIndex, kind: 'Sound', bytes, contentType, rect, suggestedName: `sound-page${pageIndex + 1}.raw` };
  }

  private extractMovie(annotDict: any, pageIndex: number, rect: MultimediaItem['rect'], ctx: any): MultimediaItem {
    const get = (k: string) => annotDict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const movie = lookup(get('/Movie'));
    let bytes: Uint8Array | null = null;
    if (movie?.entries) {
      const fRef = lookup(movie.entries().find((e: any[]) => e[0].toString() === '/F')?.[1]);
      if (fRef && fRef instanceof Uint8Array) bytes = fRef;
    }
    return { pageIndex, kind: 'Movie', bytes, contentType: null, rect, suggestedName: `movie-page${pageIndex + 1}.bin` };
  }

  private parseGeoMeasure(measure: any, pageIndex: number, ctx: any): GeospatialInfo {
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const get = (k: string) => measure.entries?.().find((e: any[]) => e[0].toString() === k)?.[1];
    const toText = (o: any): string => o ? String(o).replace(/^\//, '').replace(/^\((.*)\)$/, '$1') : '';
    const gcs = lookup(get('/GCS'));
    const dcs = lookup(get('/DCS'));
    const bounds = lookup(get('/Bounds'));
    let boundsOut: GeospatialInfo['bounds'] = null;
    if (bounds?.array && bounds.array.length === 8) {
      // Per spec, /Bounds is [x1 y1 x2 y2 x3 y3 x4 y4] in viewport coords
      // and /GPTS gives the corresponding lat/lon. We'd need /GPTS for real coords.
    }
    const gpts = lookup(get('/GPTS'));
    if (gpts?.array && gpts.array.length >= 4) {
      const arr = gpts.array.map((n: any) => typeof n.asNumber === 'function' ? n.asNumber() : 0);
      boundsOut = { lat1: arr[0], lon1: arr[1], lat2: arr[2], lon2: arr[3] };
    }
    return {
      pageIndex,
      projection: toText(get('/Subtype')) || 'GEO',
      gcs: gcs ? toText(gcs.entries?.().find?.((e: any[]) => e[0].toString() === '/Type')?.[1]) || 'PROJCS' : null,
      dcs: dcs ? toText(dcs.entries?.().find?.((e: any[]) => e[0].toString() === '/Type')?.[1]) || 'GEOGCS' : null,
      bounds: boundsOut,
      epsg: gcs?.entries?.().find?.((e: any[]) => e[0].toString() === '/EPSG')?.[1] ? Number(String(gcs.entries().find((e: any[]) => e[0].toString() === '/EPSG')[1])) : null,
    };
  }

  private rectFromArr(arr: any): { x: number; y: number; width: number; height: number } {
    if (!arr?.array || arr.array.length < 4) return { x: 0, y: 0, width: 0, height: 0 };
    const a = arr.array.map((n: any) => typeof n.asNumber === 'function' ? n.asNumber() : 0);
    const [x1, y1, x2, y2] = a;
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
  }

  private empty(): SpecializedFeatureSummary {
    return {
      threeD: [],
      multimedia: [],
      capturedUrls: [],
      geospatial: [],
      prepress: { outputIntents: [], separationColorants: [], trapNetPages: [], hasOPI: false },
      postScriptXObjects: 0,
      alternatePresentations: { present: false, count: 0, items: [] },
      threads: [],
      requirements: [],
      associatedFiles: [],
      documentParts: null,
      trapped: null,
    };
  }

  static warningsFromSummary(s: SpecializedFeatureSummary): string[] {
    const warns: string[] = [];
    if (s.threeD.length > 0) warns.push(`${s.threeD.length} 3D model(s)`);
    if (s.multimedia.length > 0) warns.push(`${s.multimedia.length} multimedia annotation(s)`);
    if (s.capturedUrls.length > 0) warns.push(`${s.capturedUrls.length} web-captured URL(s)`);
    if (s.geospatial.length > 0) warns.push(`geospatial on ${s.geospatial.length} page(s)`);
    if (s.prepress.outputIntents.length > 0) warns.push(`${s.prepress.outputIntents.length} output intent(s)`);
    if (s.prepress.separationColorants.length > 0) warns.push(`spot colors: ${s.prepress.separationColorants.join(', ')}`);
    if (s.prepress.trapNetPages.length > 0) warns.push(`trap nets on ${s.prepress.trapNetPages.length} page(s)`);
    if (s.alternatePresentations.present) warns.push(`${s.alternatePresentations.count} alternate presentation(s)`);
    if (s.threads.length > 0) warns.push(`${s.threads.length} article thread(s)`);
    if (s.requirements.length > 0) warns.push(`${s.requirements.length} document requirement(s)`);
    if (s.associatedFiles.length > 0) warns.push(`${s.associatedFiles.length} associated file(s)`);
    if (s.documentParts) warns.push('document parts hierarchy present');
    if (s.trapped) warns.push(`Trapped: ${s.trapped}`);
    return warns;
  }
}
