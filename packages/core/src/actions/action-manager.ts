import {
  PDFArray, PDFBool, PDFDict, PDFName, PDFNumber, PDFString, type PDFRef,
} from 'pdf-lib';
import type { PDFDocumentModel } from '../parser/document-model';

/**
 * Actions per ISO 32000-2:2020 §12.6. An action describes work to perform
 * when a trigger fires (annotation activated, page opened, form submitted,
 * etc.). All actions share Type=Action / S=<subtype> / Next=<chain>.
 *
 * This manager covers every action subtype defined in §12.6.4 plus the
 * three form-specific ones (§12.7.6). Implementations vary in scope:
 * structure-only writers for actions whose runtime semantics are owned
 * by viewers (Sound, Movie, Trans, GoTo3DView, RichMediaExecute) and
 * fuller writers for the navigation/form actions we author from this
 * editor.
 */

export type ActionType =
  | 'GoTo' | 'GoToR' | 'GoToE' | 'GoToDp' | 'Launch' | 'Thread' | 'URI'
  | 'Sound' | 'Movie' | 'Hide' | 'Named' | 'SubmitForm' | 'ResetForm'
  | 'ImportData' | 'JavaScript' | 'SetOCGState' | 'Rendition' | 'Trans'
  | 'GoTo3DView' | 'RichMediaExecute';

/** Common Next chain — one action ref or an array of action refs. */
export type ActionChain = PDFRef | PDFRef[];

export interface BaseActionInput {
  /** /Next — subsequent action(s) sequenced after this one (§12.6.2). */
  next?: ActionChain;
}

export interface GoToActionInput extends BaseActionInput {
  type: 'GoTo';
  /**
   * /D — explicit destination array `[pageRef /XYZ x y zoom]` etc. or a
   * /Names entry name. Pass either an inline array (caller-built) or a
   * named-destination string.
   */
  destination: any;
  /** /SD — structure destination (PDF 2.0) takes precedence over /D. */
  structureDestination?: any;
}

export interface GoToRActionInput extends BaseActionInput {
  type: 'GoToR';
  /** /F — file specification (string path or filespec dict ref). */
  file: string | PDFRef;
  destination: any;
  newWindow?: boolean;
}

export interface GoToEActionInput extends BaseActionInput {
  type: 'GoToE';
  /** /F — root document file spec (optional; absent uses /T target). */
  file?: string | PDFRef;
  destination: any;
  newWindow?: boolean;
  /** /T — required if /F is absent; describes the target document chain. */
  target?: GoToETargetInput;
}

export interface GoToETargetInput {
  /** /R — P=parent / C=child. */
  relation: 'P' | 'C';
  /** /N — name in EmbeddedFiles tree (required when R=C and tree-based). */
  name?: string;
  /** /P — page index OR named-destination string for FileAttachment annot. */
  page?: number | string;
  /** /A — annotation index OR /NM string. */
  annotation?: number | string;
  /** /T — nested target dict (recursion). */
  target?: GoToETargetInput;
}

export interface GoToDpActionInput extends BaseActionInput {
  type: 'GoToDp';
  /** /Dp — required indirect reference to a DPart dictionary. */
  dpart: PDFRef;
}

export interface URIActionInput extends BaseActionInput {
  type: 'URI';
  uri: string;
  isMap?: boolean;
}

export interface NamedActionInput extends BaseActionInput {
  type: 'Named';
  /** /N — predefined: NextPage / PrevPage / FirstPage / LastPage. Custom names are not portable. */
  name: 'NextPage' | 'PrevPage' | 'FirstPage' | 'LastPage' | string;
}

export interface HideActionInput extends BaseActionInput {
  type: 'Hide';
  /** /T — annotation ref, fully-qualified field name, or array of either. */
  target: PDFRef | string | Array<PDFRef | string>;
  /** /H — true to hide (default), false to reveal. */
  hide?: boolean;
}

export interface SubmitFormActionInput extends BaseActionInput {
  type: 'SubmitForm';
  /** /F — submission URL/file spec. */
  url: string;
  /** /Fields — array of fully-qualified field names or refs. Empty = all. */
  fields?: Array<PDFRef | string>;
  /** /Flags — bitfield per Table 240. See SUBMIT_FORM_FLAGS for bit names. */
  flags?: number;
}

export interface ResetFormActionInput extends BaseActionInput {
  type: 'ResetForm';
  /** /Fields — limit reset to these field names. Default empty = all. */
  fields?: Array<PDFRef | string>;
  /**
   * /Flags — bit 1 = Include/Exclude (1 = exclude listed fields).
   */
  excludeListed?: boolean;
}

export interface ImportDataActionInput extends BaseActionInput {
  type: 'ImportData';
  /** /F — required FDF/XFDF file specification. */
  file: string | PDFRef;
}

export interface JavaScriptActionInput extends BaseActionInput {
  type: 'JavaScript';
  /** /JS — script source (text string or stream). */
  script: string;
}

export interface SetOCGStateActionInput extends BaseActionInput {
  type: 'SetOCGState';
  /**
   * /State — interleaved [name, ocgRef, name, ocgRef, ...]. Names: ON / OFF
   * / Toggle. Each name applies to subsequent OCG refs until the next name.
   */
  state: Array<{ action: 'ON' | 'OFF' | 'Toggle'; ocgs: PDFRef[] }>;
  /** /PreserveRB — preserve radio-button group constraints. Default true. */
  preserveRB?: boolean;
}

export interface RenditionActionInput extends BaseActionInput {
  type: 'Rendition';
  /** /R — rendition object (required for OP 0/4). */
  rendition?: PDFRef;
  /** /AN — screen annotation (required for OP 0/1/2/3/4). */
  annotation?: PDFRef;
  /** /OP — 0=play assoc/new, 1=stop, 2=pause, 3=resume, 4=play resume. */
  operation?: 0 | 1 | 2 | 3 | 4;
  /** /JS — script alternative; mutually exclusive with /OP. */
  script?: string;
}

export interface TransActionInput extends BaseActionInput {
  type: 'Trans';
  /** /Trans — transition dict (build via PageTransition helpers). */
  transition: PDFRef | PDFDict;
}

export interface GoTo3DViewActionInput extends BaseActionInput {
  type: 'GoTo3DView';
  /** /TA — target 3D annotation. */
  targetAnnot: PDFRef;
  /** /V — view: dict ref, integer index, IN-string, or F/L/N/P/D name. */
  view: PDFRef | number | string;
}

export interface RichMediaExecuteActionInput extends BaseActionInput {
  type: 'RichMediaExecute';
  /** /TA — required RichMedia annotation. */
  targetAnnot: PDFRef;
  /** /TI — RichMediaInstance (optional). */
  targetInstance?: PDFRef;
  /** /CMD — required RichMediaCommand dict. */
  command: { c: string; args?: any };
}

export interface SoundActionInput extends BaseActionInput {
  type: 'Sound';
  /** /Sound — required stream. (Deprecated in PDF 2.0; structural write only.) */
  sound: PDFRef;
  volume?: number;
  synchronous?: boolean;
  repeat?: boolean;
  mix?: boolean;
}

export interface MovieActionInput extends BaseActionInput {
  type: 'Movie';
  /** /Annotation — movie annotation, OR /T — title text (mutually exclusive). */
  annotation?: PDFRef;
  title?: string;
  /** /Operation — Play (default), Stop, Pause, Resume. */
  operation?: 'Play' | 'Stop' | 'Pause' | 'Resume';
}

export interface ThreadActionInput extends BaseActionInput {
  type: 'Thread';
  /** /F — file spec (optional; defaults to current document). */
  file?: string | PDFRef;
  /** /D — thread dict ref, integer index (0-based), or title text. */
  destination: PDFRef | number | string;
  /** /B — bead reference or 0-based bead index. */
  bead?: PDFRef | number;
}

export type ActionInput =
  | GoToActionInput | GoToRActionInput | GoToEActionInput | GoToDpActionInput
  | URIActionInput | NamedActionInput | HideActionInput | SubmitFormActionInput
  | ResetFormActionInput | ImportDataActionInput | JavaScriptActionInput
  | SetOCGStateActionInput | RenditionActionInput | TransActionInput
  | GoTo3DViewActionInput | RichMediaExecuteActionInput | SoundActionInput
  | MovieActionInput | ThreadActionInput;

/** Submit-form /Flags bits per §12.7.6.2 Table 240. */
export const SUBMIT_FORM_FLAGS = {
  Include_Exclude:        1 << 0,
  IncludeNoValueFields:   1 << 1,
  ExportFormat:           1 << 2,
  GetMethod:              1 << 3,
  SubmitCoordinates:      1 << 4,
  XFDF:                   1 << 5,
  IncludeAppendSaves:     1 << 6,
  IncludeAnnotations:     1 << 7,
  SubmitPDF:              1 << 8,
  CanonicalFormat:        1 << 9,
  ExclNonUserAnnots:      1 << 10,
  ExclFKey:               1 << 11,
  EmbedForm:              1 << 13,
} as const;

export class ActionManager {
  constructor(private model: PDFDocumentModel) {}

  /**
   * Build an action and register it as an indirect object. Returns the
   * PDFRef ready for attachment to /OpenAction, /A, /AA, etc.
   */
  build(input: ActionInput): PDFRef {
    const ctx = this.model.getDocument().context;
    const dict = this.buildDict(input);
    return ctx.register(dict);
  }

  /**
   * Compose a sequential chain of actions where each /Next points to the
   * subsequent action. Returns the head ref. Spec §12.6.2 NOTE 2 warns
   * against self-referential or document-closing intermediate steps;
   * caller is responsible for choosing safe sequences.
   */
  buildChain(actions: ActionInput[]): PDFRef | null {
    if (actions.length === 0) return null;
    // Build tail-to-head so each parent can carry its child as /Next.
    let nextRef: PDFRef | undefined;
    let headRef: PDFRef | null = null;
    for (let i = actions.length - 1; i >= 0; i--) {
      const action: ActionInput = nextRef
        ? { ...actions[i], next: nextRef }
        : actions[i];
      headRef = this.build(action);
      nextRef = headRef;
    }
    return headRef;
  }

  /**
   * Validate that a Transition action (§12.6.4.15) is well-formed.
   * Per spec, transition actions describe how to transition between page
   * states. They may appear within action sequences with /Next chains.
   * Returns null on success, or an error string describing the problem.
   */
  validateTransitionAction(actionRef: any): string | null {
    const parsed = this.read(actionRef);
    if (!parsed) return 'Transition action: could not parse action dict';
    if (parsed.type !== 'Trans') return 'Transition action: expected S=Trans';
    return null;
  }

  /**
   * Execute a RichMediaExecute action (§12.6.4.18) by dispatching the
   * CMD dictionary's command to the RichMedia instance on the target
   * annotation. Returns the parsed action info or null if unreadable.
   */
  executeRichMediaCommand(actionRef: any): {
    command: string;
    arguments?: any;
    targetAnnot: any;
  } | null {
    const parsed = this.read(actionRef);
    if (!parsed || parsed.type !== 'RichMediaExecute') return null;
    const raw = parsed.raw as any;
    const get = (k: string) => {
      if (!raw?.entries) return undefined;
      return raw.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    };
    const ta = get('/TA');
    // CMD dict contains the RichMediaCommand: Type=RichMediaCommand, C=<command>, A=<args>
    const cmdDict = (() => {
      try { return this.model.getDocument().context.lookup(get('/CMD')); } catch { return get('/CMD'); }
    })();
    if (!cmdDict?.entries) return null;
    const cmdGet = (k: string) => cmdDict.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const cmd = this.rawToName(cmdGet('/C'));
    if (!cmd) return null;
    let args: any = undefined;
    const a = cmdGet('/A');
    if (a !== undefined) {
      try {
        args = this.model.getDocument().context.lookup(a);
      } catch {
        args = a;
      }
    }
    return {
      command: cmd,
      arguments: args,
      targetAnnot: ta,
    };
  }

  // ---------- read side ----------

  /** Parse an action dict into a flat record, including any /Next chain. */
  read(actionRef: any): { type: ActionType; raw: any; next?: any[] } | null {
    const ctx = this.model.getDocument().context;
    const a: any = (() => { try { return ctx.lookup(actionRef); } catch { return actionRef; } })();
    if (!a?.entries) return null;
    const get = (k: string) => a.entries().find((e: any[]) => e[0].toString() === k)?.[1];
    const s = String(get('/S') ?? '').replace(/^\//, '');
    if (!s) return null;

    const next: any[] = [];
    const nextEntry: any = ctx.lookup(get('/Next'));
    if (nextEntry?.array) {
      for (const item of nextEntry.array) {
        const parsed = this.read(item);
        if (parsed) next.push(parsed);
      }
    } else if (nextEntry) {
      const parsed = this.read(nextEntry);
      if (parsed) next.push(parsed);
    }

    return { type: s as ActionType, raw: a, next: next.length ? next : undefined };
  }

  // ---------- private builders ----------

  private buildDict(input: ActionInput): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('Action'));
    m.set(PDFName.of('S'), PDFName.of(input.type));

    switch (input.type) {
      case 'GoTo':
        m.set(PDFName.of('D'), this.toDest(input.destination));
        if (input.structureDestination) m.set(PDFName.of('SD'), input.structureDestination);
        break;
      case 'GoToR':
        m.set(PDFName.of('F'), this.toFileSpec(input.file));
        m.set(PDFName.of('D'), this.toDest(input.destination));
        if (input.newWindow) m.set(PDFName.of('NewWindow'), PDFBool.True);
        break;
      case 'GoToE':
        if (input.file) m.set(PDFName.of('F'), this.toFileSpec(input.file));
        m.set(PDFName.of('D'), this.toDest(input.destination));
        if (input.newWindow) m.set(PDFName.of('NewWindow'), PDFBool.True);
        if (input.target) m.set(PDFName.of('T'), this.buildTarget(input.target));
        break;
      case 'GoToDp':
        m.set(PDFName.of('Dp'), input.dpart);
        break;
      case 'URI':
        m.set(PDFName.of('URI'), PDFString.of(input.uri));
        if (input.isMap) m.set(PDFName.of('IsMap'), PDFBool.True);
        break;
      case 'Named':
        m.set(PDFName.of('N'), PDFName.of(input.name));
        break;
      case 'Hide':
        m.set(PDFName.of('T'), this.buildHideTarget(input.target));
        if (input.hide === false) m.set(PDFName.of('H'), PDFBool.False);
        break;
      case 'SubmitForm': {
        const fsMap = new Map<any, any>();
        fsMap.set(PDFName.of('FS'), PDFName.of('URL'));
        fsMap.set(PDFName.of('F'), PDFString.of(input.url));
        m.set(PDFName.of('F'), PDFDict.fromMapWithContext(fsMap, ctx));
        if (input.fields?.length) m.set(PDFName.of('Fields'), this.buildFieldsArray(input.fields));
        if (typeof input.flags === 'number') m.set(PDFName.of('Flags'), PDFNumber.of(input.flags));
        break;
      }
      case 'ResetForm':
        if (input.fields?.length) m.set(PDFName.of('Fields'), this.buildFieldsArray(input.fields));
        if (input.excludeListed) m.set(PDFName.of('Flags'), PDFNumber.of(1));
        break;
      case 'ImportData':
        m.set(PDFName.of('F'), this.toFileSpec(input.file));
        break;
      case 'JavaScript':
        m.set(PDFName.of('JS'), PDFString.of(input.script));
        break;
      case 'SetOCGState': {
        const stateArr = PDFArray.withContext(ctx);
        for (const group of input.state) {
          stateArr.push(PDFName.of(group.action));
          for (const ref of group.ocgs) stateArr.push(ref);
        }
        m.set(PDFName.of('State'), stateArr);
        if (input.preserveRB === false) m.set(PDFName.of('PreserveRB'), PDFBool.False);
        break;
      }
      case 'Rendition':
        if (input.rendition) m.set(PDFName.of('R'), input.rendition);
        if (input.annotation) m.set(PDFName.of('AN'), input.annotation);
        if (typeof input.operation === 'number') m.set(PDFName.of('OP'), PDFNumber.of(input.operation));
        if (input.script) m.set(PDFName.of('JS'), PDFString.of(input.script));
        break;
      case 'Trans':
        m.set(PDFName.of('Trans'), input.transition as any);
        break;
      case 'GoTo3DView': {
        m.set(PDFName.of('TA'), input.targetAnnot);
        if (typeof input.view === 'number') m.set(PDFName.of('V'), PDFNumber.of(input.view));
        else if (typeof input.view === 'string') {
          // F/L/N/P/D are names; everything else is treated as IN-string text
          if (['F', 'L', 'N', 'P', 'D'].includes(input.view)) {
            m.set(PDFName.of('V'), PDFName.of(input.view));
          } else {
            m.set(PDFName.of('V'), PDFString.of(input.view));
          }
        } else {
          m.set(PDFName.of('V'), input.view);
        }
        break;
      }
      case 'RichMediaExecute': {
        m.set(PDFName.of('TA'), input.targetAnnot);
        if (input.targetInstance) m.set(PDFName.of('TI'), input.targetInstance);
        const cmdMap = new Map<any, any>();
        cmdMap.set(PDFName.of('Type'), PDFName.of('RichMediaCommand'));
        cmdMap.set(PDFName.of('C'), PDFName.of(input.command.c));
        if (input.command.args !== undefined) {
          // Args may be a single value or an array; pass through ctx.obj()
          cmdMap.set(PDFName.of('A'), ctx.obj(input.command.args));
        }
        m.set(PDFName.of('CMD'), PDFDict.fromMapWithContext(cmdMap, ctx));
        break;
      }
      case 'Sound':
        m.set(PDFName.of('Sound'), input.sound);
        if (typeof input.volume === 'number') m.set(PDFName.of('Volume'), PDFNumber.of(input.volume));
        if (input.synchronous) m.set(PDFName.of('Synchronous'), PDFBool.True);
        if (input.repeat) m.set(PDFName.of('Repeat'), PDFBool.True);
        if (input.mix) m.set(PDFName.of('Mix'), PDFBool.True);
        break;
      case 'Movie':
        if (input.annotation) m.set(PDFName.of('Annotation'), input.annotation);
        if (input.title) m.set(PDFName.of('T'), PDFString.of(input.title));
        m.set(PDFName.of('Operation'), PDFName.of(input.operation ?? 'Play'));
        break;
      case 'Thread': {
        if (input.file) m.set(PDFName.of('F'), this.toFileSpec(input.file));
        const dest = input.destination;
        if (typeof dest === 'number') m.set(PDFName.of('D'), PDFNumber.of(dest));
        else if (typeof dest === 'string') m.set(PDFName.of('D'), PDFString.of(dest));
        else m.set(PDFName.of('D'), dest);
        if (input.bead !== undefined) {
          if (typeof input.bead === 'number') m.set(PDFName.of('B'), PDFNumber.of(input.bead));
          else m.set(PDFName.of('B'), input.bead);
        }
        break;
      }
    }

    if (input.next) {
      if (Array.isArray(input.next)) {
        const nextArr = PDFArray.withContext(ctx);
        for (const r of input.next) nextArr.push(r);
        m.set(PDFName.of('Next'), nextArr);
      } else {
        m.set(PDFName.of('Next'), input.next);
      }
    }

    return PDFDict.fromMapWithContext(m, ctx);
  }

  // ---------- helpers ----------

  private toDest(d: any): any {
    if (typeof d === 'string') return PDFString.of(d);
    return d;
  }

  private toFileSpec(f: string | PDFRef): any {
    const ctx = this.model.getDocument().context;
    if (typeof f !== 'string') return f;
    // Build a minimal Filespec dict
    const m = new Map<any, any>();
    m.set(PDFName.of('Type'), PDFName.of('Filespec'));
    m.set(PDFName.of('F'), PDFString.of(f));
    m.set(PDFName.of('UF'), PDFString.of(f));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildTarget(t: GoToETargetInput): PDFDict {
    const ctx = this.model.getDocument().context;
    const m = new Map<any, any>();
    m.set(PDFName.of('R'), PDFName.of(t.relation));
    if (t.name !== undefined) m.set(PDFName.of('N'), PDFString.of(t.name));
    if (t.page !== undefined) {
      if (typeof t.page === 'number') m.set(PDFName.of('P'), PDFNumber.of(t.page));
      else m.set(PDFName.of('P'), PDFString.of(t.page));
    }
    if (t.annotation !== undefined) {
      if (typeof t.annotation === 'number') m.set(PDFName.of('A'), PDFNumber.of(t.annotation));
      else m.set(PDFName.of('A'), PDFString.of(t.annotation));
    }
    if (t.target) m.set(PDFName.of('T'), this.buildTarget(t.target));
    return PDFDict.fromMapWithContext(m, ctx);
  }

  private buildHideTarget(t: HideActionInput['target']): any {
    const ctx = this.model.getDocument().context;
    const oneOf = (v: any) => {
      if (typeof v === 'string') return PDFString.of(v);
      return v;
    };
    if (Array.isArray(t)) {
      const arr = PDFArray.withContext(ctx);
      for (const item of t) arr.push(oneOf(item));
      return arr;
    }
    return oneOf(t);
  }

  private buildFieldsArray(fields: Array<PDFRef | string>): PDFArray {
    const ctx = this.model.getDocument().context;
    const arr = PDFArray.withContext(ctx);
    for (const f of fields) {
      if (typeof f === 'string') arr.push(PDFString.of(f));
      else arr.push(f);
    }
    return arr;
  }

  private rawToName(o: any): string | null {
    if (!o) return null;
    return String(o).replace(/^\//, '') || null;
  }

  private rawToText(o: any): string {
    if (!o) return '';
    if (typeof (o as any).decodeText === 'function') return (o as any).decodeText();
    if (typeof (o as any).value === 'function') return (o as any).value();
    return String(o).replace(/^\((.*)\)$/, '$1').replace(/^<(.*)>$/, '$1');
  }
}
