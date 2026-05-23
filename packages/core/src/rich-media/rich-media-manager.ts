import { PDFName, PDFArray, PDFDict, PDFString, PDFHexString, PDFNumber, PDFBool, type PDFRef } from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Rich Media annotation per ISO 32000-2:2020 §13.7. New in PDF 2.0,
 * intended as the multimedia successor to the deprecated /Movie /Sound
 * /Screen annotations.
 *
 * Annotation /Subtype = RichMedia. Two sub-trees of dicts:
 *
 *   /RichMediaContent  — the actual media (assets + configurations)
 *     /Configurations [refs to RichMediaConfiguration dicts]
 *     /Assets <name tree of file specs>
 *
 *   /RichMediaSettings — viewer behaviour
 *     /Activation   { Condition: XA/PO/PV, Configuration, Animation,
 *                     View, Presentation, ScripsKey }
 *     /Deactivation { Condition: XD/PC/PI }
 *     /Position     { applied when Window present }
 *     /Animation    { Subtype: None/Linear/Oscillating, PlayCount, Speed }
 *     /Window       { Width, Height, Position }
 *
 * Each RichMediaConfiguration:
 *     /Subtype: 3D, Flash, Sound, Video
 *     /Name
 *     /Instances  [refs to RichMediaInstance dicts]
 *
 * Each RichMediaInstance:
 *     /Subtype: same set
 *     /Asset    file-spec ref into the /Assets name tree
 *     /Params { Settings, CuePoints }
 *       Settings: stream of XML key/value pairs
 *       CuePoints [{ Time, Name, A action }]
 */

export type RichMediaSubtype = '3D' | 'Flash' | 'Sound' | 'Video';

export interface RichMediaActivation {
  /** /Condition — XA (explicit), PO (page open), PV (page visible). */
  condition?: 'XA' | 'PO' | 'PV';
  /** /Configuration — Name string of the configuration to activate (or 0-based index). */
  configurationName?: string;
  /** /Animation override — same shape as the top-level Animation. */
  animation?: RichMediaAnimation;
  /** /View — name of the 3D view to bind to (when Subtype=3D). */
  view?: string;
  /** /Presentation — Type=RichMediaPresentation; Style=Embedded|Windowed; Window? */
  presentation?: RichMediaPresentation;
  /** /Scripts — array of file-spec refs to ECMAScript files. */
  scripts?: any[];
}

export interface RichMediaDeactivation {
  /** /Condition — XD (explicit), PC (page close), PI (page invisible). */
  condition?: 'XD' | 'PC' | 'PI';
}

export interface RichMediaAnimation {
  /** /Subtype — animation style. */
  subtype?: 'None' | 'Linear' | 'Oscillating';
  /** /PlayCount — negative = infinite, default 1. */
  playCount?: number;
  /** /Speed — playback speed multiplier, default 1. */
  speed?: number;
}

export interface RichMediaWindow {
  /** /Width — { Default, Min, Max } in points. */
  width?: { default?: number; min?: number; max?: number };
  /** /Height — same shape. */
  height?: { default?: number; min?: number; max?: number };
  /** /Position — { Type, HOffset, VOffset, HAlign, VAlign }. */
  position?: {
    hAlign?: 'Near' | 'Center' | 'Far';
    vAlign?: 'Near' | 'Center' | 'Far';
    hOffset?: number;
    vOffset?: number;
  };
}

export interface RichMediaPresentation {
  style?: 'Embedded' | 'Windowed';
  window?: RichMediaWindow;
  /** /Transparent — see-through alpha. */
  transparent?: boolean;
  /** /Toolbar — show toolbar. */
  toolbar?: boolean;
  /** /NavigationPane — show navigation pane. */
  navigationPane?: boolean;
}

export interface RichMediaPosition {
  hAlign?: 'Near' | 'Center' | 'Far';
  vAlign?: 'Near' | 'Center' | 'Far';
  hOffset?: number;
  vOffset?: number;
}

export interface RichMediaCuePoint {
  /** /Time — seconds from media start. */
  time: number;
  /** /Name — cue identifier. */
  name: string;
  /** /A — action ref (passed through opaquely; can be parsed via annotation manager's action helpers). */
  action?: any;
}

export interface RichMediaParams {
  /** /Settings — opaque key/value bag (stored as string per spec). */
  settings?: string;
  /** /CuePoints — array of cue points. */
  cuePoints?: RichMediaCuePoint[];
}

export interface RichMediaInstance {
  subtype: RichMediaSubtype;
  /** /Asset — file-spec ref (into /Assets name tree). Surfaced as the asset name. */
  assetName?: string;
  /** Raw asset ref when name resolution fails. */
  assetRef?: any;
  /** /Params — instance parameters. */
  params?: RichMediaParams;
}

export interface RichMediaConfiguration {
  subtype: RichMediaSubtype;
  /** /Name — user-visible config name. */
  name?: string;
  instances: RichMediaInstance[];
}

export interface RichMediaContent {
  configurations: RichMediaConfiguration[];
  /** /Assets — name → file-spec mapping for embedded media files. */
  assets: Array<{ name: string; ref: any }>;
}

export interface RichMediaSettings {
  activation?: RichMediaActivation;
  deactivation?: RichMediaDeactivation;
  position?: RichMediaPosition;
  animation?: RichMediaAnimation;
  window?: RichMediaWindow;
}

export interface RichMediaAnnotationInfo {
  pageIndex: number;
  annotationIndex: number;
  content: RichMediaContent | null;
  settings: RichMediaSettings | null;
}

export class RichMediaManager {
  constructor(private model: PDFDocumentModel) {}

  /** Read every Subtype=RichMedia annotation in the document. */
  list(): RichMediaAnnotationInfo[] {
    if (!this.model.isLoaded()) return [];
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const out: RichMediaAnnotationInfo[] = [];
    const pages = doc.getPages();
    for (let p = 0; p < pages.length; p++) {
      const annots = lookup(pages[p].node.get(PDFName.of('Annots')));
      if (!annots || !(annots as any).array) continue;
      const arr = (annots as any).array;
      for (let i = 0; i < arr.length; i++) {
        const aDict = lookup(arr[i]);
        if (!aDict?.entries) continue;
        const subtype = this.toName(this.dictGet(aDict, '/Subtype'));
        if (subtype !== 'RichMedia') continue;
        out.push({
          pageIndex: p,
          annotationIndex: i,
          content: this.parseContent(lookup(this.dictGet(aDict, '/RichMediaContent'))),
          settings: this.parseSettings(lookup(this.dictGet(aDict, '/RichMediaSettings'))),
        });
      }
    }
    return out;
  }

  /** Set or replace /RichMediaSettings on a RichMedia annotation. */
  setSettings(pageIndex: number, annotIndex: number, settings: RichMediaSettings | null): void {
    const annot = this.getAnnotationDict(pageIndex, annotIndex);
    if (!annot) return;
    if (settings === null) {
      annot.delete(PDFName.of('RichMediaSettings'));
      return;
    }
    annot.set(PDFName.of('RichMediaSettings'), this.buildSettings(settings));
  }

  /** Set or replace /RichMediaContent on a RichMedia annotation. */
  setContent(pageIndex: number, annotIndex: number, content: RichMediaContent | null): void {
    const annot = this.getAnnotationDict(pageIndex, annotIndex);
    if (!annot) return;
    if (content === null) {
      annot.delete(PDFName.of('RichMediaContent'));
      return;
    }
    annot.set(PDFName.of('RichMediaContent'), this.buildContent(content));
  }

  // ---------- private parsing ----------

  private parseContent(dict: any): RichMediaContent | null {
    if (!dict?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };

    // Assets: name tree
    const assets: Array<{ name: string; ref: any }> = [];
    const assetsRoot = lookup(this.dictGet(dict, '/Assets'));
    if (assetsRoot) {
      this.walkNameTree(assetsRoot, (name, value) => {
        assets.push({ name, ref: value });
      });
    }

    // Configurations
    const configs: RichMediaConfiguration[] = [];
    const cfgArr = lookup(this.dictGet(dict, '/Configurations'));
    if (cfgArr && (cfgArr as any).array) {
      for (const ref of (cfgArr as any).array) {
        const cfgDict = lookup(ref);
        const cfg = this.parseConfiguration(cfgDict, assets);
        if (cfg) configs.push(cfg);
      }
    }

    return { configurations: configs, assets };
  }

  private parseConfiguration(dict: any, assets: Array<{ name: string; ref: any }>): RichMediaConfiguration | null {
    if (!dict?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const subtype = this.toName(this.dictGet(dict, '/Subtype'));
    if (subtype !== '3D' && subtype !== 'Flash' && subtype !== 'Sound' && subtype !== 'Video') return null;
    const out: RichMediaConfiguration = {
      subtype,
      instances: [],
    };
    const name = this.toText(this.dictGet(dict, '/Name'));
    if (name) out.name = name;
    const instArr = lookup(this.dictGet(dict, '/Instances'));
    if (instArr && (instArr as any).array) {
      for (const ref of (instArr as any).array) {
        const inst = this.parseInstance(lookup(ref), assets);
        if (inst) out.instances.push(inst);
      }
    }
    return out;
  }

  private parseInstance(dict: any, assets: Array<{ name: string; ref: any }>): RichMediaInstance | null {
    if (!dict?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const subtype = this.toName(this.dictGet(dict, '/Subtype'));
    if (subtype !== '3D' && subtype !== 'Flash' && subtype !== 'Sound' && subtype !== 'Video') return null;
    const out: RichMediaInstance = { subtype };
    const assetRef = this.dictGet(dict, '/Asset');
    if (assetRef) {
      const assetRefStr = String(assetRef);
      const found = assets.find((a) => String(a.ref) === assetRefStr || a.ref === assetRef);
      if (found) out.assetName = found.name;
      else out.assetRef = assetRef;
    }
    const params = lookup(this.dictGet(dict, '/Params'));
    if (params?.entries) out.params = this.parseParams(params);
    return out;
  }

  private parseParams(dict: any): RichMediaParams {
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const out: RichMediaParams = {};
    const settings = this.toText(this.dictGet(dict, '/Settings'));
    if (settings) out.settings = settings;
    const cpArr = lookup(this.dictGet(dict, '/CuePoints'));
    if (cpArr && (cpArr as any).array) {
      const cps: RichMediaCuePoint[] = [];
      for (const cpRef of (cpArr as any).array) {
        const cp = lookup(cpRef);
        if (!cp?.entries) continue;
        const time = this.toNum(this.dictGet(cp, '/Time'));
        const name = this.toText(this.dictGet(cp, '/Name'));
        if (time === null || !name) continue;
        const action = this.dictGet(cp, '/A');
        cps.push({
          time,
          name,
          action,
        });
      }
      if (cps.length) out.cuePoints = cps;
    }
    return out;
  }

  private parseSettings(dict: any): RichMediaSettings | null {
    if (!dict?.entries) return null;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const out: RichMediaSettings = {};
    const act = lookup(this.dictGet(dict, '/Activation'));
    if (act?.entries) out.activation = this.parseActivation(act);
    const deact = lookup(this.dictGet(dict, '/Deactivation'));
    if (deact?.entries) out.deactivation = this.parseDeactivation(deact);
    const pos = lookup(this.dictGet(dict, '/Position'));
    if (pos?.entries) out.position = this.parsePosition(pos);
    const anim = lookup(this.dictGet(dict, '/Animation'));
    if (anim?.entries) out.animation = this.parseAnimation(anim);
    const win = lookup(this.dictGet(dict, '/Window'));
    if (win?.entries) out.window = this.parseWindow(win);
    return out;
  }

  private parseActivation(dict: any): RichMediaActivation {
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const out: RichMediaActivation = {};
    const cond = this.toName(this.dictGet(dict, '/Condition'));
    if (cond === 'XA' || cond === 'PO' || cond === 'PV') out.condition = cond;
    const cfgName = this.toText(this.dictGet(dict, '/Configuration'));
    if (cfgName) out.configurationName = cfgName;
    const anim = lookup(this.dictGet(dict, '/Animation'));
    if (anim?.entries) out.animation = this.parseAnimation(anim);
    const view = this.toText(this.dictGet(dict, '/View'));
    if (view) out.view = view;
    const pres = lookup(this.dictGet(dict, '/Presentation'));
    if (pres?.entries) out.presentation = this.parsePresentation(pres);
    const scripts = lookup(this.dictGet(dict, '/Scripts'));
    if (scripts && (scripts as any).array) out.scripts = (scripts as any).array;
    return out;
  }

  private parseDeactivation(dict: any): RichMediaDeactivation {
    const out: RichMediaDeactivation = {};
    const cond = this.toName(this.dictGet(dict, '/Condition'));
    if (cond === 'XD' || cond === 'PC' || cond === 'PI') out.condition = cond;
    return out;
  }

  private parsePosition(dict: any): RichMediaPosition {
    const out: RichMediaPosition = {};
    const ha = this.toName(this.dictGet(dict, '/HAlign'));
    if (ha === 'Near' || ha === 'Center' || ha === 'Far') out.hAlign = ha;
    const va = this.toName(this.dictGet(dict, '/VAlign'));
    if (va === 'Near' || va === 'Center' || va === 'Far') out.vAlign = va;
    const ho = this.toNum(this.dictGet(dict, '/HOffset')); if (ho !== null) out.hOffset = ho;
    const vo = this.toNum(this.dictGet(dict, '/VOffset')); if (vo !== null) out.vOffset = vo;
    return out;
  }

  private parseAnimation(dict: any): RichMediaAnimation {
    const out: RichMediaAnimation = {};
    const sub = this.toName(this.dictGet(dict, '/Subtype'));
    if (sub === 'None' || sub === 'Linear' || sub === 'Oscillating') out.subtype = sub;
    const pc = this.toNum(this.dictGet(dict, '/PlayCount'));
    if (pc !== null) out.playCount = pc;
    const speed = this.toNum(this.dictGet(dict, '/Speed'));
    if (speed !== null) out.speed = speed;
    return out;
  }

  private parseWindow(dict: any): RichMediaWindow {
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const out: RichMediaWindow = {};
    const w = lookup(this.dictGet(dict, '/Width'));
    if (w?.entries) {
      out.width = {
        default: this.toNum(this.dictGet(w, '/Default')) ?? undefined,
        min: this.toNum(this.dictGet(w, '/Min')) ?? undefined,
        max: this.toNum(this.dictGet(w, '/Max')) ?? undefined,
      };
    }
    const h = lookup(this.dictGet(dict, '/Height'));
    if (h?.entries) {
      out.height = {
        default: this.toNum(this.dictGet(h, '/Default')) ?? undefined,
        min: this.toNum(this.dictGet(h, '/Min')) ?? undefined,
        max: this.toNum(this.dictGet(h, '/Max')) ?? undefined,
      };
    }
    const pos = lookup(this.dictGet(dict, '/Position'));
    if (pos?.entries) out.position = this.parsePosition(pos);
    return out;
  }

  private parsePresentation(dict: any): RichMediaPresentation {
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const out: RichMediaPresentation = {};
    const style = this.toName(this.dictGet(dict, '/Style'));
    if (style === 'Embedded' || style === 'Windowed') out.style = style;
    const win = lookup(this.dictGet(dict, '/Window'));
    if (win?.entries) out.window = this.parseWindow(win);
    const trans = this.toBool(this.dictGet(dict, '/Transparent'));
    if (trans !== null) out.transparent = trans;
    const tb = this.toBool(this.dictGet(dict, '/Toolbar'));
    if (tb !== null) out.toolbar = tb;
    const np = this.toBool(this.dictGet(dict, '/NavigationPane'));
    if (np !== null) out.navigationPane = np;
    return out;
  }

  // ---------- private building ----------

  private buildContent(c: RichMediaContent): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('RichMediaContent'));

    // Build /Assets name tree from the asset list. Each asset is a {name, ref}.
    if (c.assets.length > 0) {
      const namesArr = PDFArray.withContext(ctx);
      for (const a of c.assets) {
        namesArr.push(PDFHexString.fromText(a.name));
        namesArr.push(a.ref);
      }
      const treeMap = new Map<any, any>();
      treeMap.set(PDFName.of('Names'), namesArr);
      m.set(PDFName.of('Assets'), PDFDict.fromMapWithContext(treeMap, ctx));
    }

    // Build /Configurations. Each config gets its own indirect ref so
    // /Activation /Configuration entries can resolve by name.
    if (c.configurations.length > 0) {
      const cfgArr = PDFArray.withContext(ctx);
      for (const cfg of c.configurations) {
        const cfgDict = this.buildConfiguration(cfg, c.assets);
        const ref = ctx.register(cfgDict);
        cfgArr.push(ref);
      }
      m.set(PDFName.of('Configurations'), cfgArr);
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildConfiguration(cfg: RichMediaConfiguration, assets: Array<{ name: string; ref: any }>): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('RichMediaConfiguration'));
    m.set(PDFName.of('Subtype'), PDFName.of(cfg.subtype));
    if (cfg.name) m.set(PDFName.of('Name'), PDFString.of(cfg.name));
    if (cfg.instances.length > 0) {
      const arr = PDFArray.withContext(ctx);
      for (const inst of cfg.instances) {
        arr.push(ctx.register(this.buildInstance(inst, assets)));
      }
      m.set(PDFName.of('Instances'), arr);
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildInstance(inst: RichMediaInstance, assets: Array<{ name: string; ref: any }>): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('RichMediaInstance'));
    m.set(PDFName.of('Subtype'), PDFName.of(inst.subtype));
    let assetRef: any = null;
    if (inst.assetName) {
      const found = assets.find((a) => a.name === inst.assetName);
      if (found) assetRef = found.ref;
    }
    if (!assetRef && inst.assetRef) assetRef = inst.assetRef;
    if (assetRef) m.set(PDFName.of('Asset'), assetRef);
    if (inst.params) m.set(PDFName.of('Params'), this.buildParams(inst.params));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildParams(p: RichMediaParams): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('RichMediaParams'));
    if (p.settings) m.set(PDFName.of('Settings'), PDFString.of(p.settings));
    if (p.cuePoints?.length) {
      const arr = PDFArray.withContext(ctx);
      for (const cp of p.cuePoints) {
        const cpMap = new Map<any, any>();
        cpMap.set(PDFName.of('Type'), PDFName.of('CuePoint'));
        cpMap.set(PDFName.of('Time'), PDFNumber.of(cp.time));
        cpMap.set(PDFName.of('Name'), PDFString.of(cp.name));
        if (cp.action) cpMap.set(PDFName.of('A'), cp.action);
        arr.push(PDFDict.fromMapWithContext(cpMap, ctx));
      }
      m.set(PDFName.of('CuePoints'), arr);
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildSettings(s: RichMediaSettings): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('RichMediaSettings'));
    if (s.activation) m.set(PDFName.of('Activation'), this.buildActivation(s.activation));
    if (s.deactivation) m.set(PDFName.of('Deactivation'), this.buildDeactivation(s.deactivation));
    if (s.position) m.set(PDFName.of('Position'), this.buildPosition(s.position));
    if (s.animation) m.set(PDFName.of('Animation'), this.buildAnimation(s.animation));
    if (s.window) m.set(PDFName.of('Window'), this.buildWindow(s.window));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildActivation(a: RichMediaActivation): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('RichMediaActivation'));
    if (a.condition) m.set(PDFName.of('Condition'), PDFName.of(a.condition));
    if (a.configurationName) m.set(PDFName.of('Configuration'), PDFString.of(a.configurationName));
    if (a.animation) m.set(PDFName.of('Animation'), this.buildAnimation(a.animation));
    if (a.view) m.set(PDFName.of('View'), PDFString.of(a.view));
    if (a.presentation) m.set(PDFName.of('Presentation'), this.buildPresentation(a.presentation));
    if (a.scripts?.length) {
      const arr = PDFArray.withContext(ctx);
      for (const s of a.scripts) arr.push(s);
      m.set(PDFName.of('Scripts'), arr);
    }
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildDeactivation(d: RichMediaDeactivation): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('RichMediaDeactivation'));
    if (d.condition) m.set(PDFName.of('Condition'), PDFName.of(d.condition));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildPosition(p: RichMediaPosition): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('RichMediaPosition'));
    if (p.hAlign) m.set(PDFName.of('HAlign'), PDFName.of(p.hAlign));
    if (p.vAlign) m.set(PDFName.of('VAlign'), PDFName.of(p.vAlign));
    if (typeof p.hOffset === 'number') m.set(PDFName.of('HOffset'), PDFNumber.of(p.hOffset));
    if (typeof p.vOffset === 'number') m.set(PDFName.of('VOffset'), PDFNumber.of(p.vOffset));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildAnimation(a: RichMediaAnimation): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('RichMediaAnimation'));
    if (a.subtype) m.set(PDFName.of('Subtype'), PDFName.of(a.subtype));
    if (typeof a.playCount === 'number') m.set(PDFName.of('PlayCount'), PDFNumber.of(a.playCount));
    if (typeof a.speed === 'number') m.set(PDFName.of('Speed'), PDFNumber.of(a.speed));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildWindow(w: RichMediaWindow): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('RichMediaWindow'));
    const dimDict = (d: { default?: number; min?: number; max?: number }): PDFDict => {
      const dm = new Map<any, any>();
      if (typeof d.default === 'number') dm.set(PDFName.of('Default'), PDFNumber.of(d.default));
      if (typeof d.min === 'number') dm.set(PDFName.of('Min'), PDFNumber.of(d.min));
      if (typeof d.max === 'number') dm.set(PDFName.of('Max'), PDFNumber.of(d.max));
      return PDFDict.fromMapWithContext(dm, ctx);
    };
    if (w.width) m.set(PDFName.of('Width'), dimDict(w.width));
    if (w.height) m.set(PDFName.of('Height'), dimDict(w.height));
    if (w.position) m.set(PDFName.of('Position'), this.buildPosition(w.position));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildPresentation(p: RichMediaPresentation): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('RichMediaPresentation'));
    if (p.style) m.set(PDFName.of('Style'), PDFName.of(p.style));
    if (p.window) m.set(PDFName.of('Window'), this.buildWindow(p.window));
    if (typeof p.transparent === 'boolean') m.set(PDFName.of('Transparent'), p.transparent ? PDFBool.True : PDFBool.False);
    if (typeof p.toolbar === 'boolean') m.set(PDFName.of('Toolbar'), p.toolbar ? PDFBool.True : PDFBool.False);
    if (typeof p.navigationPane === 'boolean') m.set(PDFName.of('NavigationPane'), p.navigationPane ? PDFBool.True : PDFBool.False);
    return PDFDict.fromMapWithContext(m, ctx);
  }

  // ---------- helpers ----------

  private getAnnotationDict(pageIndex: number, annotIndex: number): any | null {
    if (!this.model.isLoaded()) return null;
    const doc = this.model.getDocument();
    const ctx = doc.context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    let page: any;
    try { page = doc.getPage(pageIndex); } catch { return null; }
    const annots = lookup(page.node.get(PDFName.of('Annots')));
    if (!annots || !(annots as any).array) return null;
    const ref = (annots as any).array[annotIndex];
    if (!ref) return null;
    return lookup(ref);
  }

  private walkNameTree(tree: any, visit: (name: string, value: any) => void): void {
    if (!tree) return;
    const ctx = this.model.getDocument().context;
    const lookup = (o: any) => { try { return ctx.lookup(o); } catch { return o; } };
    const resolved = lookup(tree);
    if (!resolved) return;
    const get = (k: string) => resolved.entries?.()?.find((e: any[]) => e[0].toString() === k)?.[1];
    const names = lookup(get('/Names'));
    if (names && (names as any).array) {
      for (let i = 0; i + 1 < (names as any).array.length; i += 2) {
        const key = this.toText((names as any).array[i]);
        const value = (names as any).array[i + 1];
        visit(key, value);
      }
    }
    const kids = lookup(get('/Kids'));
    if (kids && (kids as any).array) {
      for (const kid of (kids as any).array) this.walkNameTree(kid, visit);
    }
  }

  private dictGet(dict: any, key: string): any {
    if (!dict?.entries) return undefined;
    return dict.entries().find((e: any[]) => e[0].toString() === key)?.[1];
  }

  private toName(o: any): string | null {
    if (!o) return null;
    return String(o).replace(/^\//, '') || null;
  }

  private toText(o: any): string {
    if (!o) return '';
    if (typeof (o as any).decodeText === 'function') return (o as any).decodeText();
    if (typeof (o as any).value === 'function') return (o as any).value();
    return String(o).replace(/^\((.*)\)$/, '$1').replace(/^<(.*)>$/, '$1');
  }

  private toNum(o: any): number | null {
    if (o === null || o === undefined) return null;
    if (typeof (o as any).asNumber === 'function') return (o as any).asNumber();
    const n = Number(String(o));
    return Number.isFinite(n) ? n : null;
  }

  private toBool(o: any): boolean | null {
    if (o === null || o === undefined) return null;
    const s = String(o);
    if (s === 'true') return true;
    if (s === 'false') return false;
    return null;
  }
}
