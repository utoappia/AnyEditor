// PRC FileStructure section readers (§8.3): Globals, Tree, Geometry,
// ExtraGeometry. Each section starts with an entity-type tag, has a
// ContentPRCBase header, then per-section payload, ending with UserData.

import type { PRCBitReaderLike } from './prc-acofdoe';
import { readPrcDouble } from './prc-acofdoe';
import {
  PRC_TYPE_GRAPH_Style,
  PRC_TYPE_GRAPH_Material,
  PRC_TYPE_GRAPH_Picture,
  PRC_TYPE_GRAPH_TextureDefinition,
  PRC_TYPE_GRAPH_LinePattern,
  PRC_TYPE_GRAPH_FillPattern,
  PRC_TYPE_GRAPH_DottingPattern,
  PRC_TYPE_GRAPH_HatchingPattern,
  PRC_TYPE_GRAPH_SolidPattern,
  PRC_TYPE_GRAPH_VPicturePattern,
  readGraphVPicturePattern,
  PRC_TYPE_RI_CoordinateSystem,
  PRC_TYPE_RI_BrepModel,
  PRC_TYPE_RI_Curve,
  PRC_TYPE_RI_Direction,
  PRC_TYPE_RI_Plane,
  PRC_TYPE_RI_PointSet,
  PRC_TYPE_RI_PolyBrepModel,
  PRC_TYPE_RI_PolyWire,
  PRC_TYPE_RI_Set,
  PRC_TYPE_MISC_EntityReference,
  PRC_TYPE_MKP_Leader,
  PRC_TYPE_MKP_Markup,
  PRC_TYPE_MKP_View,
  PRC_TYPE_MKP_AnnotationItem,
  PRC_TYPE_MKP_AnnotationSet,
  PRC_TYPE_MKP_AnnotationReference,
  readGraphStyle, type GraphStyle,
  readGraphMaterial, type GraphMaterial,
  readGraphPicture, type GraphPicture,
  readGraphLinePattern,
  readGraphFillPattern,
  readGraphDottingPattern,
  readGraphHatchingPattern,
  readGraphSolidPattern,
  readGraphTextureDefinition,
  readRICoordinateSystem,
  readRIBrepModel,
  readRICurve,
  readRIDirection,
  readRIPlane,
  readRIPointSet,
  readRIPolyBrepModel,
  readRIPolyWire,
  readRISet,
  readMkpView,
  readMkpMarkup,
  readMkpLeader,
  readMkpAnnotationItem,
  readMkpAnnotationSet,
  readMkpAnnotationReference,
  skipMiscEntityReference,
} from './prc-entities';
import { readTopoContext, type TopoContext, PRC_TYPE_TOPO_Context } from './prc-topology';

interface BR extends PRCBitReaderLike {
  readBoolean(): boolean;
  readCharacter(): number;
  readUnsignedInteger(): number;
  readInteger(): number;
  readString(): string | null;
}

// Re-exported from prc-decoder; duplicating constants here for self-containment.
const PRC_TYPE_ASM_FileStructureGlobals = 303;
const PRC_TYPE_ASM_FileStructureTree = 304;
const PRC_TYPE_ASM_FileStructureGeometry = 306;
const PRC_TYPE_ASM_FileStructureExtraGeometry = 307;
const PRC_TYPE_ASM_PartDefinition = 309;
const PRC_TYPE_ASM_ProductOccurrence = 308;
const PRC_TYPE_ASM_Filter = 310;

// ---------------------------------------------------------------------------
//  FileStructureGlobals (§8.3.5)
// ---------------------------------------------------------------------------

export interface RgbColor { r: number; g: number; b: number }

export interface FileStructureGlobals {
  fileCount: number;
  uniqueIds: [number, number, number, number][];
  tessChord: number;
  tessAngle: number;
  colors: RgbColor[];
  pictures: GraphPicture[];
  textureDefinitionCount: number;
  materials: GraphMaterial[];
  linePatternCount: number;
  styles: GraphStyle[];
  fillPatternCount: number;
  refCoordCount: number;
}

export function readFileStructureGlobals(br: BR, warnings: string[]): FileStructureGlobals {
  const t = br.readUnsignedInteger();
  if (t !== PRC_TYPE_ASM_FileStructureGlobals) {
    throw new Error(`Globals: expected ${PRC_TYPE_ASM_FileStructureGlobals}, got ${t}`);
  }
  // ContentPRCBase
  skipAttributeData(br, warnings);
  skipName(br);
  const fileCount = br.readUnsignedInteger();
  if (fileCount > 1024) throw new Error(`Globals: implausible file_count ${fileCount}`);
  const uniqueIds: [number, number, number, number][] = [];
  for (let i = 0; i < fileCount; i++) {
    uniqueIds.push([br.readUnsignedInteger(), br.readUnsignedInteger(), br.readUnsignedInteger(), br.readUnsignedInteger()]);
  }
  // FileStructureInternalGlobalData
  const tessChord = readPrcDouble(br);
  const tessAngle = readPrcDouble(br);
  // serialize_help (MarkupSerializationHelper) — skip generically: 1 boolean
  // followed by font-keys array; the spec has fairly involved details. We
  // adopt a simple skipper: read a count and skip count*8 bytes of
  // placeholder. If this is wrong, the cursor will desync — we warn.
  // For files without markups this typically has count=0 and is a single bit.
  try {
    const fontCount = br.readUnsignedInteger();
    if (fontCount > 0) {
      warnings.push(`Globals: MarkupSerializationHelper has ${fontCount} font keys; field-level skip not implemented (cursor may desync).`);
      // Best-effort: read fontCount FontKeysSameFont records. Each record per
      // §8.3.5.2.3: same_attributes, font_name (String), char_set (Integer),
      // attributes (UnsignedInteger), size (Double), then is_used (Boolean).
      for (let i = 0; i < fontCount; i++) {
        br.readBoolean(); // same_attributes
        br.readString();  // font_name
        br.readInteger(); // char_set
        br.readUnsignedInteger(); // attributes
        readPrcDouble(br);        // size
        br.readBoolean();         // is_used
      }
    }
  } catch (e) {
    warnings.push(`Globals: MarkupSerializationHelper skip failed: ${(e as Error).message}`);
  }
  const colorCount = br.readUnsignedInteger();
  if (colorCount > 1 << 16) throw new Error(`Globals: implausible color_count ${colorCount}`);
  const colors: RgbColor[] = [];
  for (let i = 0; i < colorCount; i++) {
    colors.push({ r: readPrcDouble(br), g: readPrcDouble(br), b: readPrcDouble(br) });
  }
  const pictureCount = br.readUnsignedInteger();
  const pictures: GraphPicture[] = [];
  for (let i = 0; i < pictureCount; i++) {
    const tt = br.readUnsignedInteger();
    if (tt !== PRC_TYPE_GRAPH_Picture) throw new Error(`Globals: pictures[${i}] tag ${tt} != ${PRC_TYPE_GRAPH_Picture}`);
    pictures.push(readGraphPicture(br, warnings));
  }
  const textureDefinitionCount = br.readUnsignedInteger();
  for (let i = 0; i < textureDefinitionCount; i++) {
    const tt = br.readUnsignedInteger();
    if (tt !== PRC_TYPE_GRAPH_TextureDefinition) throw new Error(`Globals: textures[${i}] tag ${tt}`);
    readGraphTextureDefinition(br, warnings);
  }
  const materialCount = br.readUnsignedInteger();
  const materials: GraphMaterial[] = [];
  for (let i = 0; i < materialCount; i++) {
    const tt = br.readUnsignedInteger();
    if (tt !== PRC_TYPE_GRAPH_Material) throw new Error(`Globals: materials[${i}] tag ${tt}`);
    materials.push(readGraphMaterial(br, warnings));
  }
  const linePatternCount = br.readUnsignedInteger();
  for (let i = 0; i < linePatternCount; i++) {
    const tt = br.readUnsignedInteger();
    if (tt !== PRC_TYPE_GRAPH_LinePattern) throw new Error(`Globals: line_patterns[${i}] tag ${tt}`);
    readGraphLinePattern(br, warnings);
  }
  const styleCount = br.readUnsignedInteger();
  const styles: GraphStyle[] = [];
  for (let i = 0; i < styleCount; i++) {
    const tt = br.readUnsignedInteger();
    if (tt !== PRC_TYPE_GRAPH_Style) throw new Error(`Globals: styles[${i}] tag ${tt}`);
    styles.push(readGraphStyle(br, warnings));
  }
  const fillCount = br.readUnsignedInteger();
  for (let i = 0; i < fillCount; i++) {
    const tt = br.readUnsignedInteger();
    switch (tt) {
      case PRC_TYPE_GRAPH_FillPattern: readGraphFillPattern(br, warnings); break;
      case PRC_TYPE_GRAPH_DottingPattern: readGraphDottingPattern(br, warnings); break;
      case PRC_TYPE_GRAPH_HatchingPattern: readGraphHatchingPattern(br, warnings); break;
      case PRC_TYPE_GRAPH_SolidPattern: readGraphSolidPattern(br, warnings); break;
      case PRC_TYPE_GRAPH_VPicturePattern:
        readGraphVPicturePattern(br, warnings);
        break;
      default:
        throw new Error(`Globals: fills[${i}] unknown tag ${tt}`);
    }
  }
  const refCoordCount = br.readUnsignedInteger();
  for (let i = 0; i < refCoordCount; i++) {
    const tt = br.readUnsignedInteger();
    if (tt !== PRC_TYPE_RI_CoordinateSystem) throw new Error(`Globals: ref_coords[${i}] tag ${tt}`);
    readRICoordinateSystem(br, warnings);
  }
  // Globals UserData
  skipUserData(br);
  return {
    fileCount, uniqueIds, tessChord, tessAngle, colors, pictures,
    textureDefinitionCount, materials, linePatternCount, styles, fillPatternCount: fillCount, refCoordCount,
  };
}

// ---------------------------------------------------------------------------
//  FileStructureTree (§8.3.6)
// ---------------------------------------------------------------------------

export interface PartDefinition {
  boundingBox: { min: number[]; max: number[] };
  representationItemTypes: number[];
}

export interface ProductOccurrence {
  productBehavior: number;
  productInformationFlags: number;
  unitFromCAD: boolean;
  unit: number;
  productLoadStatus: number;
  hasTransform: boolean;
  biasedIndexPart: number;
  biasedIndexPrototype: number;
  biasedIndexExternalData: number;
  childOccurrences: number[];
}

export interface FileStructureTree {
  partDefinitions: PartDefinition[];
  productOccurrences: ProductOccurrence[];
}

export function readFileStructureTree(br: BR, warnings: string[]): FileStructureTree {
  const t = br.readUnsignedInteger();
  if (t !== PRC_TYPE_ASM_FileStructureTree) {
    throw new Error(`Tree: expected ${PRC_TYPE_ASM_FileStructureTree}, got ${t}`);
  }
  skipAttributeData(br, warnings);
  skipName(br);
  // PartDefinitions
  const nParts = br.readUnsignedInteger();
  if (nParts > 1 << 16) throw new Error(`Tree: implausible part count ${nParts}`);
  const partDefinitions: PartDefinition[] = [];
  for (let i = 0; i < nParts; i++) {
    const pt = br.readUnsignedInteger();
    if (pt !== PRC_TYPE_ASM_PartDefinition) throw new Error(`Tree: parts[${i}] tag ${pt}`);
    partDefinitions.push(readPartDefinition(br, warnings));
  }
  // ProductOccurrences
  const nPOs = br.readUnsignedInteger();
  if (nPOs > 1 << 16) throw new Error(`Tree: implausible PO count ${nPOs}`);
  const productOccurrences: ProductOccurrence[] = [];
  for (let i = 0; i < nPOs; i++) {
    const pt = br.readUnsignedInteger();
    if (pt !== PRC_TYPE_ASM_ProductOccurrence) throw new Error(`Tree: POs[${i}] tag ${pt}`);
    productOccurrences.push(readProductOccurrence(br, warnings));
  }
  skipUserData(br);
  return { partDefinitions, productOccurrences };
}

function readPartDefinition(br: BR, warnings: string[]): PartDefinition {
  // PRC_TYPE_ROOT_PRCBaseWithGraphics base
  skipContentPRCRefBase(br, warnings);
  const sameGraphics = br.readBoolean();
  if (!sameGraphics) {
    br.readUnsignedInteger();
    br.readCharacter(); br.readCharacter(); // 16-bit behaviour bit field
  }
  // bounding_box
  const min: number[] = [readPrcDouble(br), readPrcDouble(br), readPrcDouble(br)];
  const max: number[] = [readPrcDouble(br), readPrcDouble(br), readPrcDouble(br)];
  // representation items
  const nRIs = br.readUnsignedInteger();
  if (nRIs > 1 << 16) throw new Error(`PartDef: implausible RI count ${nRIs}`);
  const representationItemTypes: number[] = [];
  for (let i = 0; i < nRIs; i++) {
    const rit = br.readUnsignedInteger();
    representationItemTypes.push(rit);
    if (!dispatchRI(br, rit, warnings)) {
      warnings.push(`PartDef: representation_items[${i}] type ${rit} — unknown RI; aborting.`);
      return { boundingBox: { min, max }, representationItemTypes };
    }
  }
  skipMarkupData(br, warnings);
  const nViews = br.readUnsignedInteger();
  for (let i = 0; i < nViews; i++) {
    const vt = br.readUnsignedInteger();
    if (vt !== PRC_TYPE_MKP_View) {
      warnings.push(`PartDef: views[${i}] tag ${vt}`);
      return { boundingBox: { min, max }, representationItemTypes };
    }
    readMkpView(br, warnings);
  }
  skipUserData(br);
  return { boundingBox: { min, max }, representationItemTypes };
}

/** Dispatch a single representation-item body to the right per-RI reader.
 *  Returns true if we recognised the type, false otherwise. */
function dispatchRI(br: BR, rit: number, warnings: string[]): boolean {
  switch (rit) {
    case PRC_TYPE_RI_BrepModel: readRIBrepModel(br, warnings); return true;
    case PRC_TYPE_RI_Curve: readRICurve(br, warnings); return true;
    case PRC_TYPE_RI_Direction: readRIDirection(br, warnings); return true;
    case PRC_TYPE_RI_Plane: readRIPlane(br, warnings); return true;
    case PRC_TYPE_RI_PointSet: readRIPointSet(br, warnings); return true;
    case PRC_TYPE_RI_PolyBrepModel: readRIPolyBrepModel(br, warnings); return true;
    case PRC_TYPE_RI_PolyWire: readRIPolyWire(br, warnings); return true;
    case PRC_TYPE_RI_CoordinateSystem: readRICoordinateSystem(br, warnings); return true;
    case PRC_TYPE_RI_Set: {
      // RI_Set has nested item types we need to dispatch recursively.
      readRISet(br, warnings);
      return true;
    }
    default:
      return false;
  }
}

function readProductOccurrence(br: BR, warnings: string[]): ProductOccurrence {
  skipContentPRCRefBase(br, warnings);
  const sameGraphics = br.readBoolean();
  if (!sameGraphics) {
    br.readUnsignedInteger();
    br.readCharacter(); br.readCharacter();
  }
  // ReferencesOfProductOccurrence
  const biasedIndexPart = br.readUnsignedInteger();
  const biasedIndexPrototype = br.readUnsignedInteger();
  if (biasedIndexPrototype !== 0) {
    // FileIdentifier
    const flag = br.readBoolean();
    if (!flag) {
      br.readUnsignedInteger(); br.readUnsignedInteger();
      br.readUnsignedInteger(); br.readUnsignedInteger();
    }
  }
  const biasedIndexExternalData = br.readUnsignedInteger();
  if (biasedIndexExternalData !== 0) {
    const flag = br.readBoolean();
    if (!flag) {
      br.readUnsignedInteger(); br.readUnsignedInteger();
      br.readUnsignedInteger(); br.readUnsignedInteger();
    }
  }
  const nChildren = br.readUnsignedInteger();
  const childOccurrences: number[] = [];
  for (let i = 0; i < nChildren; i++) childOccurrences.push(br.readUnsignedInteger());
  // product_behavior
  const productBehavior = br.readCharacter();
  // ProductInformation: unit_from_CAD_file, unit, flags, load_status
  const unitFromCAD = br.readBoolean();
  const unit = readPrcDouble(br);
  const productInformationFlags = br.readCharacter();
  const productLoadStatus = br.readInteger();
  const hasTransform = br.readBoolean();
  if (hasTransform) {
    // Transformation
    const flag = br.readCharacter();
    if ((flag & 0x01) !== 0) { readPrcDouble(br); readPrcDouble(br); readPrcDouble(br); }
    if ((flag & 0x02) !== 0) {
      for (let i = 0; i < 9; i++) readPrcDouble(br);
    }
    if ((flag & 0x04) !== 0) br.readBoolean();
    if ((flag & 0x08) !== 0) readPrcDouble(br);
    if ((flag & 0x10) !== 0) { readPrcDouble(br); readPrcDouble(br); readPrcDouble(br); }
  }
  const nEntityRefs = br.readUnsignedInteger();
  for (let i = 0; i < nEntityRefs; i++) {
    const t = br.readUnsignedInteger();
    if (t !== PRC_TYPE_MISC_EntityReference) {
      warnings.push(`PO: entity_reference[${i}] tag ${t}`);
    }
    skipMiscEntityReference(br, warnings);
  }
  // MarkupData
  skipMarkupData(br, warnings);
  // Views
  const nViews = br.readUnsignedInteger();
  for (let i = 0; i < nViews; i++) {
    const vt = br.readUnsignedInteger();
    if (vt !== PRC_TYPE_MKP_View) {
      warnings.push(`PO: view[${i}] tag ${vt}`);
      return {
        productBehavior, productInformationFlags, unitFromCAD, unit,
        productLoadStatus, hasTransform,
        biasedIndexPart, biasedIndexPrototype, biasedIndexExternalData,
        childOccurrences,
      };
    }
    readMkpView(br, warnings);
  }
  // has_filter + entity_filter + display_filters
  const hasFilter = br.readBoolean();
  if (hasFilter) {
    const ft = br.readUnsignedInteger();
    if (ft !== PRC_TYPE_ASM_Filter) warnings.push(`PO: filter tag ${ft}`);
    skipFilter(br, warnings);
  }
  const nDispFilters = br.readUnsignedInteger();
  for (let i = 0; i < nDispFilters; i++) {
    const ft = br.readUnsignedInteger();
    if (ft !== PRC_TYPE_ASM_Filter) warnings.push(`PO: display_filter[${i}] tag ${ft}`);
    skipFilter(br, warnings);
  }
  const nSceneParams = br.readUnsignedInteger();
  for (let i = 0; i < nSceneParams; i++) {
    const _t = br.readUnsignedInteger();
    void _t;
    skipContentPRCRefBase(br, warnings);
    readPrcDouble(br); readPrcDouble(br); readPrcDouble(br);
  }
  skipUserData(br);
  return {
    productBehavior, productInformationFlags, unitFromCAD, unit,
    productLoadStatus, hasTransform,
    biasedIndexPart, biasedIndexPrototype, biasedIndexExternalData,
    childOccurrences,
  };
}

function skipFilter(br: BR, warnings: string[]): void {
  skipAttributeData(br, warnings);
  skipName(br);
  br.readBoolean(); // is_active
  // ContentLayerFilterItems
  br.readBoolean(); // b_is_inclusive
  const nLayers = br.readUnsignedInteger();
  for (let l = 0; l < nLayers; l++) br.readUnsignedInteger();
  // ContentEntityFilterItems
  br.readBoolean(); // b_is_inclusive
  const nEntities = br.readUnsignedInteger();
  for (let e = 0; e < nEntities; e++) {
    const t = br.readUnsignedInteger();
    if (t !== PRC_TYPE_MISC_EntityReference) {
      warnings.push(`Filter: entity[${e}] tag ${t}`);
    }
    skipMiscEntityReference(br, warnings);
  }
  skipUserData(br);
}

function skipMarkupData(br: BR, warnings: string[]): void {
  // number_of_linked_items + linked_items[] of MarkupLinkedItem
  const nLinked = br.readUnsignedInteger();
  for (let i = 0; i < nLinked; i++) {
    const t = br.readUnsignedInteger();
    if (t !== 204 /* PRC_TYPE_MISC_MarkupLinkedItem */) {
      warnings.push(`MarkupData: linked_items[${i}] tag ${t}`);
    }
    skipMiscEntityReference(br, warnings);
  }
  // number_of_leaders + leaders[]
  const nLeaders = br.readUnsignedInteger();
  for (let i = 0; i < nLeaders; i++) {
    const t = br.readUnsignedInteger();
    if (t !== PRC_TYPE_MKP_Leader) {
      warnings.push(`MarkupData: leaders[${i}] tag ${t}`);
      return;
    }
    readMkpLeader(br, warnings);
  }
  // number_of_markups + markups[]
  const nMarkups = br.readUnsignedInteger();
  for (let i = 0; i < nMarkups; i++) {
    const t = br.readUnsignedInteger();
    if (t !== PRC_TYPE_MKP_Markup) {
      warnings.push(`MarkupData: markups[${i}] tag ${t}`);
      return;
    }
    readMkpMarkup(br, warnings);
  }
  // number_of_annotation_entities + annotation_entities[]
  const nAnnots = br.readUnsignedInteger();
  for (let i = 0; i < nAnnots; i++) {
    const t = br.readUnsignedInteger();
    switch (t) {
      case PRC_TYPE_MKP_AnnotationItem: readMkpAnnotationItem(br, warnings); break;
      case PRC_TYPE_MKP_AnnotationSet: readMkpAnnotationSet(br, warnings); break;
      case PRC_TYPE_MKP_AnnotationReference: readMkpAnnotationReference(br, warnings); break;
      default:
        warnings.push(`MarkupData: annotation_entities[${i}] tag ${t} unknown`);
        return;
    }
  }
}

// ---------------------------------------------------------------------------
//  FileStructureGeometry (§8.3.8)
// ---------------------------------------------------------------------------

export interface FileStructureGeometry {
  topologyContexts: TopoContext[];
}

export function readFileStructureGeometry(br: BR, warnings: string[]): FileStructureGeometry {
  const t = br.readUnsignedInteger();
  if (t !== PRC_TYPE_ASM_FileStructureGeometry) {
    throw new Error(`Geometry: expected ${PRC_TYPE_ASM_FileStructureGeometry}, got ${t}`);
  }
  skipAttributeData(br, warnings);
  skipName(br);
  // FileStructureExactGeometry: number_of_contexts + contexts[]
  const nCtx = br.readUnsignedInteger();
  if (nCtx > 1 << 14) throw new Error(`Geometry: implausible context count ${nCtx}`);
  const topologyContexts: TopoContext[] = [];
  for (let i = 0; i < nCtx; i++) {
    const ct = br.readUnsignedInteger();
    if (ct !== PRC_TYPE_TOPO_Context) throw new Error(`Geometry: contexts[${i}] tag ${ct}`);
    topologyContexts.push(readTopoContext(br, warnings, ct));
  }
  skipUserData(br);
  return { topologyContexts };
}

// ---------------------------------------------------------------------------
//  FileStructureExtraGeometry (§8.3.9) — partial-load support
// ---------------------------------------------------------------------------

export function readFileStructureExtraGeometry(br: BR, warnings: string[]): { geometryCount: number } {
  const t = br.readUnsignedInteger();
  if (t !== PRC_TYPE_ASM_FileStructureExtraGeometry) {
    throw new Error(`ExtraGeometry: expected ${PRC_TYPE_ASM_FileStructureExtraGeometry}, got ${t}`);
  }
  skipAttributeData(br, warnings);
  skipName(br);
  // ExactGeometry summary: count + per-body bounding-box info — we don't
  // surface this for partial loads; just count contexts and exit.
  const nCtx = br.readUnsignedInteger();
  warnings.push('ExtraGeometry: only context count surfaced; field-level summary not decoded.');
  return { geometryCount: nCtx };
}

// ---------------------------------------------------------------------------
//  Local helpers
// ---------------------------------------------------------------------------

function skipName(br: BR): void {
  const sameName = br.readBoolean();
  if (!sameName) br.readString();
}

function skipAttributeData(br: BR, warnings: string[]): void {
  const attrCount = br.readUnsignedInteger();
  if (attrCount > 1 << 16) {
    warnings.push(`prc-fs-sections: implausible attribute_count ${attrCount}`);
    return;
  }
  for (let i = 0; i < attrCount; i++) {
    const t = br.readUnsignedInteger();
    if (t !== 201) {
      warnings.push(`prc-fs-sections: AttributeData[${i}]: expected MISC_Attribute, got ${t}`);
      return;
    }
    skipMiscAttribute(br, warnings);
  }
}

function skipMiscAttribute(br: BR, warnings: string[]): void {
  const titleIsInt = br.readBoolean();
  if (titleIsInt) br.readUnsignedInteger();
  else br.readString();
  const nKv = br.readUnsignedInteger();
  if (nKv > 1 << 16) return;
  for (let i = 0; i < nKv; i++) {
    const kvTitleIsInt = br.readBoolean();
    if (kvTitleIsInt) br.readUnsignedInteger();
    else br.readString();
    const t = br.readUnsignedInteger();
    switch (t) {
      case 1: br.readInteger(); break;
      case 2: readPrcDouble(br); break;
      case 3: br.readInteger(); break;
      case 4: br.readString(); break;
      case 5: br.readInteger(); br.readUnsignedInteger(); break;
      default: br.readString(); break;
    }
  }
  void warnings;
}

function skipContentPRCRefBase(br: BR, warnings: string[]): void {
  skipAttributeData(br, warnings);
  skipName(br);
  br.readUnsignedInteger();
  br.readUnsignedInteger();
}

function skipUserData(br: BR): void {
  try {
    const userDataBits = br.readUnsignedInteger();
    if (userDataBits > 0) {
      let remaining = userDataBits;
      while (remaining > 0) {
        const chunk = Math.min(24, remaining);
        br.readBits(chunk);
        remaining -= chunk;
      }
    }
  } catch { /* end of section */ }
}
