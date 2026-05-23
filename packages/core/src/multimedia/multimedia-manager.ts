import {
  PDFArray, PDFBool, PDFDict, PDFName, PDFNumber, PDFString, type PDFRef,
} from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Multimedia framework per ISO 32000-2:2020 §13. Most multimedia features
 * (Sound/Movie annotations, MovieAction, SoundAction) are deprecated in
 * PDF 2.0 in favour of the Rendition framework (§13.2) and RichMedia
 * annotations (§13.7), but they remain readable. This manager provides
 * structural read+write for:
 *
 *   - Rendition dict (§13.2.3 Table 277): /S MR or SR
 *   - Media rendition /MR (§13.2.3.2): /C clip, /P play params, /SP screen params
 *   - Selector rendition /SR (§13.2.3.3): /R rendition refs to choose from
 *   - Media clip dict (§13.2.4 Table 280): /S MCD (media clip data) or
 *     MCS (media clip section)
 *   - Sound object stream (§13.3 Table 297): Type=Sound + R/C/B/E/CO
 *   - Movie dict (§13.4 Table 305, deprecated): /F + /Aspect/Rotate/Poster
 *
 * Per §13.2.3 NOTE 3 a rendition may be played by a Rendition action
 * (built via ActionManager.Rendition) targeting a Screen annotation.
 */

export interface MediaPlayParams {
  /** /BE — best-effort params (preferred). */
  bestEffort?: { repeat?: number; duration?: 'I' | { v?: number } };
  /** /MH — must-honour params (subset of BE). */
  mustHonour?: { repeat?: number };
}

export interface MediaScreenParams {
  /** /W — window placement type: 0=floating, 1=fullscreen, 2=hidden, 3=annotation. */
  window?: 0 | 1 | 2 | 3;
  /** /B — background colour [r g b]. */
  background?: [number, number, number];
  /** /O — opacity 0..1. */
  opacity?: number;
  /** /M — controls visibility 0=never, 1=always, 2=hover. */
  controls?: 0 | 1 | 2;
}

export interface MediaClip {
  /** /S — MCD (data) or MCS (section). */
  subtype: 'MCD' | 'MCS';
  /** /N — display name. */
  name?: string;
  /**
   * /D — data (MCD only): file specification ref or stream ref.
   */
  data?: PDFRef;
  /** /CT — content type (MCD only): MIME type. */
  contentType?: string;
  /** /P — permissions dict {TF: TEMPACCESS|TEMPALWAYS|TEMPEXTRACT|TEMPNEVER}. */
  permissions?: { tempFile: 'TEMPACCESS' | 'TEMPALWAYS' | 'TEMPEXTRACT' | 'TEMPNEVER' };
  /** /Alt — alternate-text array of pairs (lang, text). */
  alt?: Array<[string, string]>;
  /** /PL — player list dict. */
  playerList?: any;
}

export interface MediaRendition {
  type: 'MR';
  /** /C — media clip object. */
  clip: MediaClip;
  /** /P — play parameters. */
  playParams?: MediaPlayParams;
  /** /SP — screen parameters. */
  screenParams?: MediaScreenParams;
  /** /N — display name. */
  name?: string;
}

export interface SelectorRendition {
  type: 'SR';
  /** /R — array of rendition refs to choose from. */
  renditions: PDFRef[];
  /** /N — display name. */
  name?: string;
}

export type Rendition = MediaRendition | SelectorRendition;

export interface SoundObject {
  /** /R required — sampling rate in samples/second. */
  rate: number;
  /** /C — number of channels (default 1). */
  channels?: number;
  /** /B — bits per sample (default 8). */
  bitsPerSample?: number;
  /** /E — encoding format. */
  encoding?: 'Raw' | 'Signed' | 'muLaw' | 'ALaw';
  /** /CO — sound compression format. */
  compression?: string;
  /** Sample data bytes. */
  samples: Uint8Array;
}

export interface MovieDict {
  /** /F — file specification (URL or file). */
  file: string | PDFRef;
  /** /Aspect — `[width height]` in pixels. */
  aspect?: [number, number];
  /** /Rotate — 0/90/180/270 degrees. */
  rotate?: 0 | 90 | 180 | 270;
  /** /Poster — true (auto-extract first frame), false (none), or image ref. */
  poster?: boolean | PDFRef;
}

export class MultimediaManager {
  constructor(private model: PDFDocumentModel) {}

  /**
   * Build a Rendition dict per §13.2.3 Table 277 and register it.
   * Returns the indirect ref ready for embedding in a Rendition action
   * or screen-annotation /R entry.
   */
  buildRendition(r: Rendition): PDFRef {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('Rendition'));
    m.set(PDFName.of('S'), PDFName.of(r.type));
    if (r.name) m.set(PDFName.of('N'), PDFString.of(r.name));

    if (r.type === 'MR') {
      m.set(PDFName.of('C'), this.buildMediaClip(r.clip, ctx));
      if (r.playParams) m.set(PDFName.of('P'), this.buildPlayParams(r.playParams, ctx));
      if (r.screenParams) m.set(PDFName.of('SP'), this.buildScreenParams(r.screenParams, ctx));
    } else {
      const arr = PDFArray.withContext(ctx);
      for (const ref of r.renditions) arr.push(ref);
      m.set(PDFName.of('R'), arr);
    }

    return ctx.register(PDFDict.fromMapWithContext(m, ctx));
  }

  /**
   * Build a Sound stream (deprecated in PDF 2.0 but spec-compliant).
   * Returns the indirect ref to the stream.
   */
  buildSound(sound: SoundObject): PDFRef {
    const ctx = this.model.getDocument().context;
    const dict: Record<string, any> = {
      Type: 'Sound',
      R: sound.rate,
    };
    if (typeof sound.channels === 'number') dict.C = sound.channels;
    if (typeof sound.bitsPerSample === 'number') dict.B = sound.bitsPerSample;
    if (sound.encoding) dict.E = sound.encoding;
    if (sound.compression) dict.CO = sound.compression;
    const stream = (ctx as any).flateStream(sound.samples, dict);
    return ctx.register(stream);
  }

  /** Build a Movie dict per §13.4 Table 305 (deprecated in PDF 2.0). */
  buildMovie(movie: MovieDict): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('F'), this.toFileSpec(movie.file));
    if (movie.aspect) {
      const arr = PDFArray.withContext(ctx);
      arr.push(PDFNumber.of(movie.aspect[0]));
      arr.push(PDFNumber.of(movie.aspect[1]));
      m.set(PDFName.of('Aspect'), arr);
    }
    if (typeof movie.rotate === 'number') m.set(PDFName.of('Rotate'), PDFNumber.of(movie.rotate));
    if (movie.poster !== undefined) {
      if (typeof movie.poster === 'boolean') {
        m.set(PDFName.of('Poster'), movie.poster ? PDFBool.True : PDFBool.False);
      } else {
        m.set(PDFName.of('Poster'), movie.poster);
      }
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  // ---------- private builders ----------

  private buildMediaClip(clip: MediaClip, ctx: any): PDFDict {
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('MediaClip'));
    m.set(PDFName.of('S'), PDFName.of(clip.subtype));
    if (clip.name) m.set(PDFName.of('N'), PDFString.of(clip.name));
    if (clip.data) m.set(PDFName.of('D'), clip.data);
    if (clip.contentType) m.set(PDFName.of('CT'), PDFString.of(clip.contentType));
    if (clip.permissions) {
      const pm = new Map<any, any>();
      pm.set(PDFName.of('TF'), PDFString.of(clip.permissions.tempFile));
      m.set(PDFName.of('P'), PDFDict.fromMapWithContext(pm, ctx));
    }
    if (clip.alt?.length) {
      const arr = PDFArray.withContext(ctx);
      for (const [lang, text] of clip.alt) {
        arr.push(PDFString.of(lang));
        arr.push(PDFString.of(text));
      }
      m.set(PDFName.of('Alt'), arr);
    }
    if (clip.playerList) m.set(PDFName.of('PL'), clip.playerList);
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildPlayParams(p: MediaPlayParams, ctx: any): PDFDict {
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('MediaPlayParams'));
    if (p.bestEffort) {
      const be = new Map<any, any>();
      if (typeof p.bestEffort.repeat === 'number') be.set(PDFName.of('RC'), PDFNumber.of(p.bestEffort.repeat));
      if (p.bestEffort.duration === 'I') be.set(PDFName.of('D'), PDFName.of('I'));
      else if (p.bestEffort.duration && typeof p.bestEffort.duration.v === 'number') {
        const dm = new Map<any, any>();
        dm.set(PDFName.of('S'), PDFName.of('T'));
        dm.set(PDFName.of('V'), PDFNumber.of(p.bestEffort.duration.v));
        be.set(PDFName.of('D'), PDFDict.fromMapWithContext(dm, ctx));
      }
      m.set(PDFName.of('BE'), PDFDict.fromMapWithContext(be, ctx));
    }
    if (p.mustHonour) {
      const mh = new Map<any, any>();
      if (typeof p.mustHonour.repeat === 'number') mh.set(PDFName.of('RC'), PDFNumber.of(p.mustHonour.repeat));
      m.set(PDFName.of('MH'), PDFDict.fromMapWithContext(mh, ctx));
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildScreenParams(s: MediaScreenParams, ctx: any): PDFDict {
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('MediaScreenParams'));
    const be = new Map<any, any>();
    if (typeof s.window === 'number') be.set(PDFName.of('W'), PDFNumber.of(s.window));
    if (s.background) {
      const arr = PDFArray.withContext(ctx);
      for (const n of s.background) arr.push(PDFNumber.of(n));
      be.set(PDFName.of('B'), arr);
    }
    if (typeof s.opacity === 'number') be.set(PDFName.of('O'), PDFNumber.of(s.opacity));
    if (typeof s.controls === 'number') be.set(PDFName.of('M'), PDFNumber.of(s.controls));
    if (be.size) m.set(PDFName.of('BE'), PDFDict.fromMapWithContext(be, ctx));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private toFileSpec(f: string | PDFRef): any {
    if (typeof f !== 'string') return f;
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('Filespec'));
    m.set(PDFName.of('F'), PDFString.of(f));
    m.set(PDFName.of('UF'), PDFString.of(f));
    return PDFDict.fromMapWithContext(m, ctx);
  }
}
