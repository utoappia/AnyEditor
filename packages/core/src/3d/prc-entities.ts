// PRC §8.4 (MISC) + §8.5 (GRAPH) + §8.6 (RI) + §8.7 (MKP) entity readers.
//
// Each module reads the on-disk fields per the spec table. Where rendering
// would be needed (textures, lights, materials), we deserialise the metadata
// and stop short of evaluation.

import type { PRCBitReaderLike } from './prc-acofdoe';
import { readPrcDouble } from './prc-acofdoe';
import { readVector3d, readTransformation, type Vector3d, type Transformation } from './prc-surfaces-shared';

interface BR extends PRCBitReaderLike {
  readBoolean(): boolean;
  readCharacter(): number;
  readUnsignedInteger(): number;
  readInteger(): number;
  readString(): string | null;
}

// ---------------------------------------------------------------------------
//  MISC entity-type tags (§8.4.1 Table 70)
// ---------------------------------------------------------------------------

export const PRC_TYPE_MISC = 200;
export const PRC_TYPE_MISC_Attribute = 201;
export const PRC_TYPE_MISC_CartesianTransformation = 202;
export const PRC_TYPE_MISC_EntityReference = 203;
export const PRC_TYPE_MISC_MarkupLinkedItem = 204;
export const PRC_TYPE_MISC_ReferenceOnPRCBase = 205;
export const PRC_TYPE_MISC_ReferenceOnTopology = 206;
export const PRC_TYPE_MISC_GeneralTransformation = 207;

// ---------------------------------------------------------------------------
//  GRAPH entity-type tags (§8.5.1 Table 89)
// ---------------------------------------------------------------------------

export const PRC_TYPE_GRAPH = 700;
export const PRC_TYPE_GRAPH_Style = 701;
export const PRC_TYPE_GRAPH_Material = 702;
export const PRC_TYPE_GRAPH_Picture = 703;
export const PRC_TYPE_GRAPH_TextureApplication = 711;
export const PRC_TYPE_GRAPH_TextureDefinition = 712;
export const PRC_TYPE_GRAPH_TextureTransformation = 713;
export const PRC_TYPE_GRAPH_LinePattern = 721;
export const PRC_TYPE_GRAPH_FillPattern = 722;
export const PRC_TYPE_GRAPH_DottingPattern = 723;
export const PRC_TYPE_GRAPH_HatchingPattern = 724;
export const PRC_TYPE_GRAPH_SolidPattern = 725;
export const PRC_TYPE_GRAPH_VPicturePattern = 726;
export const PRC_TYPE_GRAPH_AmbientLight = 731;
export const PRC_TYPE_GRAPH_PointLight = 732;
export const PRC_TYPE_GRAPH_DirectionalLight = 733;
export const PRC_TYPE_GRAPH_SpotLight = 734;
export const PRC_TYPE_GRAPH_SceneDisplayParameters = 741;
export const PRC_TYPE_GRAPH_Camera = 742;

// ---------------------------------------------------------------------------
//  RI entity-type tags (§8.6.1 Table 115)
// ---------------------------------------------------------------------------

export const PRC_TYPE_RI = 230;
export const PRC_TYPE_RI_RepresentationItem = 231;
export const PRC_TYPE_RI_BrepModel = 232;
export const PRC_TYPE_RI_Curve = 233;
export const PRC_TYPE_RI_Direction = 234;
export const PRC_TYPE_RI_Plane = 235;
export const PRC_TYPE_RI_PointSet = 236;
export const PRC_TYPE_RI_PolyBrepModel = 237;
export const PRC_TYPE_RI_PolyWire = 238;
export const PRC_TYPE_RI_Set = 239;
export const PRC_TYPE_RI_CoordinateSystem = 240;

// ---------------------------------------------------------------------------
//  MKP entity-type tags (§8.7.1 Table 126)
// ---------------------------------------------------------------------------

export const PRC_TYPE_MKP = 500;
export const PRC_TYPE_MKP_View = 501;
export const PRC_TYPE_MKP_Markup = 502;
export const PRC_TYPE_MKP_Leader = 503;
export const PRC_TYPE_MKP_AnnotationItem = 504;
export const PRC_TYPE_MKP_AnnotationSet = 505;
export const PRC_TYPE_MKP_AnnotationReference = 506;

// ---------------------------------------------------------------------------
//  Predefined attribute title lookup (§8.4.3.2 Table 72)
// ---------------------------------------------------------------------------

/** Map an integer-encoded attribute title to its spec-defined string name.
 *  Returns null for values outside the 2..19 predefined range. */
export function attributeTitleName(integerTitle: number): string | null {
  switch (integerTitle) {
    case 2: return 'Title';
    case 3: return 'Subject';
    case 4: return 'Author';
    case 5: return 'Keywords';
    case 6: return 'Comments';
    case 7: return 'Template';
    case 8: return 'Last Saved By';
    case 9: return 'Revision Number';
    case 10: return 'Total Editing Time';
    case 11: return 'Last Printed';
    case 12: return 'Create Time/Date';
    case 13: return 'Last saved Time/Date';
    case 14: return 'Number of Pages';
    case 15: return 'Number of Words';
    case 16: return 'Number of Characters';
    case 17: return 'Thumbnail';
    case 18: return 'Name of Creating Application';
    case 19: return 'Security';
    default: return null;
  }
}

// ---------------------------------------------------------------------------
//  Common helpers
// ---------------------------------------------------------------------------

function skipName(br: BR): void {
  const sameName = br.readBoolean();
  if (!sameName) br.readString();
}

function skipAttributeData(br: BR, warnings: string[]): void {
  const attrCount = br.readUnsignedInteger();
  if (attrCount > 1 << 16) {
    warnings.push(`prc-entities: implausible attribute_count ${attrCount}`);
    return;
  }
  for (let i = 0; i < attrCount; i++) {
    const t = br.readUnsignedInteger();
    if (t !== PRC_TYPE_MISC_Attribute) {
      warnings.push(`prc-entities: AttributeData[${i}]: expected MISC_Attribute, got ${t}`);
      return;
    }
    skipMiscAttribute(br, warnings);
  }
}

/** Read ContentPRCBase (AttributeData + Name). */
function skipContentPRCBase(br: BR, warnings: string[]): void {
  skipAttributeData(br, warnings);
  skipName(br);
}

/** Read ContentPRCRefBase (AttributeData + Name + unique_id_cad + unique_id). */
function skipContentPRCRefBase(br: BR, warnings: string[]): void {
  skipAttributeData(br, warnings);
  skipName(br);
  br.readUnsignedInteger(); // unique_id_cad
  br.readUnsignedInteger(); // unique_id
}

/** Read GraphicsContent (when same_graphics is FALSE). */
function readGraphicsContent(br: BR): { lineStyleIdx: number; behaviourBitField: number } {
  const lineStyleIdx = br.readUnsignedInteger();
  // behaviour_bit_field is a 16-bit unsigned short
  const behaviourBitField = (br.readCharacter() << 8) | br.readCharacter();
  return { lineStyleIdx, behaviourBitField };
}

/** Read PRC_TYPE_ROOT_PRCBaseWithGraphics. */
function skipPRCBaseWithGraphics(br: BR, warnings: string[]): void {
  skipContentPRCRefBase(br, warnings);
  const sameGraphics = br.readBoolean();
  if (!sameGraphics) readGraphicsContent(br);
}

// ---------------------------------------------------------------------------
//  MISC entities
// ---------------------------------------------------------------------------

export interface MiscAttribute {
  titleIsInt: boolean;
  integerTitle?: number;
  stringTitle?: string;
  kvs: { titleIsInt: boolean; integerTitle?: number; stringTitle?: string; type: number; value: unknown }[];
}

/** Read a single PRC_TYPE_MISC_Attribute body (entity-type already consumed). */
export function skipMiscAttribute(br: BR, warnings: string[]): MiscAttribute {
  const titleIsInt = br.readBoolean();
  const out: MiscAttribute = { titleIsInt, kvs: [] };
  if (titleIsInt) out.integerTitle = br.readUnsignedInteger();
  else out.stringTitle = br.readString() ?? undefined;
  const nKv = br.readUnsignedInteger();
  if (nKv > 1 << 16) {
    warnings.push(`MISC_Attribute: implausible kv count ${nKv}`);
    return out;
  }
  for (let i = 0; i < nKv; i++) {
    const kvTitleIsInt = br.readBoolean();
    let kv: MiscAttribute['kvs'][number] = { titleIsInt: kvTitleIsInt, type: 0, value: null };
    if (kvTitleIsInt) kv.integerTitle = br.readUnsignedInteger();
    else kv.stringTitle = br.readString() ?? undefined;
    const t = br.readUnsignedInteger();
    kv.type = t;
    switch (t) {
      case 1: kv.value = br.readInteger(); break;
      case 2: kv.value = readPrcDouble(br); break;
      case 3: kv.value = br.readInteger(); break;
      case 4: kv.value = br.readString(); break;
      case 5: {
        const msp = br.readInteger();
        const lsp = br.readUnsignedInteger();
        kv.value = msp * 0x100000000 + lsp;
        break;
      }
      case 0: warnings.push(`MISC_Attribute kv[${i}]: invalid type 0`); break;
      default:
        warnings.push(`MISC_Attribute kv[${i}]: unknown type ${t}; treating as String`);
        kv.value = br.readString();
        break;
    }
    out.kvs.push(kv);
  }
  return out;
}

export function skipMiscCartesianTransformation(br: BR): { name: number; transform: Transformation } {
  const name = br.readUnsignedInteger();
  const transform = readTransformation(br);
  return { name, transform };
}

export function skipMiscEntityReference(br: BR, warnings: string[]): void {
  // ContentEntityReference + UserData
  // ContentEntityReference per §8.4.10:
  //   reference_in_same_file_structure : Boolean
  //   target_file_structure : CompressedUniqueId (when above false)
  //   unique_id : UnsignedInteger
  //   has_*: optional override flags + payloads
  const sameFS = br.readBoolean();
  if (!sameFS) {
    // CompressedUniqueId = 4 × UnsignedInteger
    br.readUnsignedInteger(); br.readUnsignedInteger(); br.readUnsignedInteger(); br.readUnsignedInteger();
  }
  br.readUnsignedInteger(); // unique_id
  // ReferenceData: optional line style / visibility / position
  const hasLineStyle = br.readBoolean();
  if (hasLineStyle) br.readUnsignedInteger();
  const hasVisibility = br.readBoolean();
  if (hasVisibility) br.readBoolean();
  const hasTransform = br.readBoolean();
  if (hasTransform) readTransformation(br);
  skipUserData(br, warnings);
}

export function skipMiscGeneralTransformation(br: BR): number[] {
  const m: number[] = [];
  for (let i = 0; i < 16; i++) m.push(readPrcDouble(br));
  return m;
}

export function skipMiscReferenceOnPRCBase(br: BR): void {
  // type, reference_in_same_file_structure, optional target_file_structure, unique_id
  br.readUnsignedInteger(); // type
  const sameFS = br.readBoolean();
  if (!sameFS) {
    br.readUnsignedInteger(); br.readUnsignedInteger();
    br.readUnsignedInteger(); br.readUnsignedInteger();
  }
  br.readUnsignedInteger(); // unique_id
}

export function skipMiscReferenceOnTopology(br: BR, warnings: string[]): void {
  // type, reference_in_same_file_structure, optional target_file_structure, unique_id
  br.readUnsignedInteger(); // type tag of target
  const sameFS = br.readBoolean();
  if (!sameFS) {
    br.readUnsignedInteger(); br.readUnsignedInteger();
    br.readUnsignedInteger(); br.readUnsignedInteger();
  }
  br.readUnsignedInteger(); // body unique_id
  // AdditionalTargetData (face / loop / coedge / edge index)
  const hasAdditional = br.readBoolean();
  if (hasAdditional) {
    const targetType = br.readUnsignedInteger();
    void targetType;
    br.readUnsignedInteger(); // index in body
    if (targetType !== 0) br.readUnsignedInteger();
    if (targetType >= 2) br.readUnsignedInteger();
    if (targetType >= 3) br.readUnsignedInteger();
  }
  void warnings;
}

export function skipMiscMarkupLinkedItem(br: BR, warnings: string[]): void {
  // ContentExtendedEntityReference: reference + extra topology context
  skipMiscEntityReference(br, warnings);
}

// ---------------------------------------------------------------------------
//  GRAPH entities
// ---------------------------------------------------------------------------

export interface GraphStyle {
  lineWidth: number;
  isVPicture: boolean;
  biasedPatternIndex: number;
  isMaterial: boolean;
  biasedColorIndex: number;
  transparency: number | null;
  renderingParameters: number | null;
  flag1: boolean;
  flag2: boolean;
}

export function readGraphStyle(br: BR, warnings: string[]): GraphStyle {
  skipContentPRCRefBase(br, warnings);
  const lineWidth = readPrcDouble(br);
  const isVPicture = br.readBoolean();
  const biasedPatternIndex = br.readUnsignedInteger();
  const isMaterial = br.readBoolean();
  const biasedColorIndex = br.readUnsignedInteger();
  const isTransparency = br.readBoolean();
  const transparency = isTransparency ? br.readCharacter() : null;
  const isRendering = br.readBoolean();
  const renderingParameters = isRendering ? br.readCharacter() : null;
  const flag1 = br.readBoolean();
  const flag2 = br.readBoolean();
  return { lineWidth, isVPicture, biasedPatternIndex, isMaterial, biasedColorIndex, transparency, renderingParameters, flag1, flag2 };
}

export interface GraphMaterial {
  ambientIndex: number; diffuseIndex: number; emissiveIndex: number; specularIndex: number;
  ambientAlpha: number; diffuseAlpha: number; emissiveAlpha: number; specularAlpha: number;
  shininess: number;
}

export function readGraphMaterial(br: BR, warnings: string[]): GraphMaterial {
  skipContentPRCRefBase(br, warnings);
  const ambientIndex = br.readUnsignedInteger();
  const diffuseIndex = br.readUnsignedInteger();
  const emissiveIndex = br.readUnsignedInteger();
  const specularIndex = br.readUnsignedInteger();
  const ambientAlpha = readPrcDouble(br);
  const diffuseAlpha = readPrcDouble(br);
  const emissiveAlpha = readPrcDouble(br);
  const specularAlpha = readPrcDouble(br);
  const shininess = readPrcDouble(br);
  return { ambientIndex, diffuseIndex, emissiveIndex, specularIndex, ambientAlpha, diffuseAlpha, emissiveAlpha, specularAlpha, shininess };
}

export interface GraphPicture {
  format: number;
  uncompressedFileIndex: number;
  pixelWidth: number;
  pixelHeight: number;
}

export function readGraphPicture(br: BR, warnings: string[]): GraphPicture {
  // PRC_TYPE_GRAPH_Picture is non-referenceable: ContentPRCBase + format + index + dims
  skipContentPRCBase(br, warnings);
  const format = br.readUnsignedInteger();
  const uncompressedFileIndex = br.readUnsignedInteger();
  const pixelWidth = br.readUnsignedInteger();
  const pixelHeight = br.readUnsignedInteger();
  return { format, uncompressedFileIndex, pixelWidth, pixelHeight };
}

export function readGraphLinePattern(br: BR, warnings: string[]): { lengths: number[]; phase: number } {
  skipContentPRCRefBase(br, warnings);
  const n = br.readUnsignedInteger();
  if (n > 1024) throw new Error(`GRAPH_LinePattern: implausible length count ${n}`);
  const lengths: number[] = [];
  for (let i = 0; i < n; i++) lengths.push(readPrcDouble(br));
  const phase = readPrcDouble(br);
  return { lengths, phase };
}

export function readGraphFillPattern(br: BR, warnings: string[]): { kind: 'fill' } {
  // FillPattern is the abstract base; sub-types follow. We just skip the
  // common header.
  skipContentPRCBase(br, warnings);
  return { kind: 'fill' };
}

export function readGraphDottingPattern(br: BR, warnings: string[]): { spacing: number; colorIndex: number } {
  skipContentPRCRefBase(br, warnings);
  const spacing = readPrcDouble(br);
  const colorIndex = br.readUnsignedInteger();
  return { spacing, colorIndex };
}

export function readGraphHatchingPattern(br: BR, warnings: string[]): { angle: number; spacing: number; colorIndex: number; lineWidth: number } {
  skipContentPRCRefBase(br, warnings);
  const angle = readPrcDouble(br);
  const spacing = readPrcDouble(br);
  const colorIndex = br.readUnsignedInteger();
  const lineWidth = readPrcDouble(br);
  return { angle, spacing, colorIndex, lineWidth };
}

export function readGraphSolidPattern(br: BR, warnings: string[]): { colorIndex: number } {
  skipContentPRCRefBase(br, warnings);
  const colorIndex = br.readUnsignedInteger();
  return { colorIndex };
}

/**
 * §8.5.14 PRC_TYPE_GRAPH_VPicturePattern body decoder.
 * Layout per Table 108:
 *   biased_next_pattern_index : UnsignedInteger
 *   pattern_dimensions       : Array<Double>[2] (x, y dimensions)
 *   markup                    : PRC_TYPE_TESS_Markup (restricted subset)
 *
 * The markup body is the same TESS_Markup layout as §8.8.8; we read its
 * coordinates / codes / strings / label / behavior fields. The actual
 * per-entity drawing-command decoder lives in `prc-tess-markup.ts`.
 */
export function readGraphVPicturePattern(br: BR, warnings: string[]): {
  biasedNextPatternIndex: number;
  patternDimensions: [number, number];
  markupCoords: number[];
  markupCodes: number[];
} {
  skipContentPRCRefBase(br, warnings);
  const biasedNextPatternIndex = br.readUnsignedInteger();
  const patternDimensions: [number, number] = [readPrcDouble(br), readPrcDouble(br)];
  // Embedded TESS_Markup entity — reads entity tag (176) then standard
  // ContentBaseTessData + codes/strings/label/behavior.
  const tessTag = br.readUnsignedInteger();
  if (tessTag !== 176 /* PRC_TYPE_TESS_Markup */) {
    warnings.push(`VPicturePattern: expected TESS_Markup (176), got ${tessTag}`);
  }
  // ContentBaseTessData
  br.readBoolean(); // is_calculated
  const nCoords = br.readUnsignedInteger();
  const markupCoords: number[] = [];
  for (let i = 0; i < nCoords; i++) markupCoords.push(readPrcDouble(br));
  const nCodes = br.readUnsignedInteger();
  const markupCodes: number[] = [];
  for (let i = 0; i < nCodes; i++) markupCodes.push(br.readUnsignedInteger());
  const nStrings = br.readUnsignedInteger();
  for (let i = 0; i < nStrings; i++) br.readString();
  br.readString(); // tessellation_label
  br.readCharacter(); // behavior
  return { biasedNextPatternIndex, patternDimensions, markupCoords, markupCodes };
}

export function readGraphAmbientLight(br: BR, warnings: string[]): { color: number[]; intensity: number } {
  skipContentPRCRefBase(br, warnings);
  const color = [readPrcDouble(br), readPrcDouble(br), readPrcDouble(br)];
  const intensity = readPrcDouble(br);
  return { color, intensity };
}

export function readGraphPointLight(br: BR, warnings: string[]): { position: Vector3d; constantAttenuation: number; linearAttenuation: number; quadraticAttenuation: number; color: number[]; intensity: number } {
  skipContentPRCRefBase(br, warnings);
  const position = readVector3d(br);
  const constantAttenuation = readPrcDouble(br);
  const linearAttenuation = readPrcDouble(br);
  const quadraticAttenuation = readPrcDouble(br);
  const color = [readPrcDouble(br), readPrcDouble(br), readPrcDouble(br)];
  const intensity = readPrcDouble(br);
  return { position, constantAttenuation, linearAttenuation, quadraticAttenuation, color, intensity };
}

export function readGraphDirectionalLight(br: BR, warnings: string[]): { direction: Vector3d; color: number[]; intensity: number } {
  skipContentPRCRefBase(br, warnings);
  const direction = readVector3d(br);
  const color = [readPrcDouble(br), readPrcDouble(br), readPrcDouble(br)];
  const intensity = readPrcDouble(br);
  return { direction, color, intensity };
}

export function readGraphSpotLight(br: BR, warnings: string[]): { position: Vector3d; direction: Vector3d; coneAngle: number; falloff: number; color: number[]; intensity: number } {
  skipContentPRCRefBase(br, warnings);
  const position = readVector3d(br);
  const direction = readVector3d(br);
  const coneAngle = readPrcDouble(br);
  const falloff = readPrcDouble(br);
  const color = [readPrcDouble(br), readPrcDouble(br), readPrcDouble(br)];
  const intensity = readPrcDouble(br);
  return { position, direction, coneAngle, falloff, color, intensity };
}

export function readGraphCamera(br: BR, warnings: string[]): { eye: Vector3d; target: Vector3d; up: Vector3d; isOrthographic: boolean; fovOrZoom: number; aspectRatio: number; nearPlane: number; farPlane: number } {
  skipContentPRCRefBase(br, warnings);
  const eye = readVector3d(br);
  const target = readVector3d(br);
  const up = readVector3d(br);
  const isOrthographic = br.readBoolean();
  const fovOrZoom = readPrcDouble(br);
  const aspectRatio = readPrcDouble(br);
  const nearPlane = readPrcDouble(br);
  const farPlane = readPrcDouble(br);
  return { eye, target, up, isOrthographic, fovOrZoom, aspectRatio, nearPlane, farPlane };
}

export function readGraphSceneDisplayParameters(br: BR, warnings: string[]): { backgroundColor: number[] } {
  skipContentPRCRefBase(br, warnings);
  const backgroundColor = [readPrcDouble(br), readPrcDouble(br), readPrcDouble(br)];
  return { backgroundColor };
}

export function readGraphTextureDefinition(br: BR, warnings: string[]): { biasedPictureIndex: number; textureDimension: number; textureMappingType: number } {
  skipContentPRCRefBase(br, warnings);
  const biasedPictureIndex = br.readUnsignedInteger();
  const textureDimension = br.readCharacter();
  const textureMappingType = br.readInteger();
  // Conditional fields skipped — we just record the headline fields.
  return { biasedPictureIndex, textureDimension, textureMappingType };
}

export function readGraphTextureApplication(br: BR, warnings: string[]): { textureDefinitionIndex: number; nextTextureIndex: number; uvCoordinateIndex: number } {
  skipContentPRCRefBase(br, warnings);
  const textureDefinitionIndex = br.readUnsignedInteger();
  const nextTextureIndex = br.readUnsignedInteger();
  const uvCoordinateIndex = br.readUnsignedInteger();
  return { textureDefinitionIndex, nextTextureIndex, uvCoordinateIndex };
}

export function readGraphTextureTransformation(br: BR): { invertS: boolean; invertT: boolean; transform: Transformation } {
  const invertS = br.readBoolean();
  const invertT = br.readBoolean();
  const transform = readTransformation(br);
  return { invertS, invertT, transform };
}

// ---------------------------------------------------------------------------
//  RI entities (read RepresentationItemContent + per-subtype fields)
// ---------------------------------------------------------------------------

export interface RepresentationItemContent {
  biasedIndexLocalCoordinateSystem: number;
  biasedIndexTessellation: number;
}

function readRepresentationItemContent(br: BR, warnings: string[]): RepresentationItemContent {
  skipPRCBaseWithGraphics(br, warnings);
  return {
    biasedIndexLocalCoordinateSystem: br.readUnsignedInteger(),
    biasedIndexTessellation: br.readUnsignedInteger(),
  };
}

export function readRIBrepModel(br: BR, warnings: string[]): { itemContent: RepresentationItemContent; exactGeometry: boolean; indexTopologicalContext: number; indexBody: number; isClosed: boolean } {
  const itemContent = readRepresentationItemContent(br, warnings);
  const exactGeometry = br.readBoolean();
  let indexTopologicalContext = 0; let indexBody = 0;
  if (exactGeometry) {
    indexTopologicalContext = br.readUnsignedInteger();
    indexBody = br.readUnsignedInteger();
  }
  const isClosed = br.readBoolean();
  skipUserData(br, warnings);
  return { itemContent, exactGeometry, indexTopologicalContext, indexBody, isClosed };
}

export function readRICurve(br: BR, warnings: string[]): { itemContent: RepresentationItemContent; exactGeometry: boolean; indexTopologicalContext: number; indexBody: number } {
  const itemContent = readRepresentationItemContent(br, warnings);
  const exactGeometry = br.readBoolean();
  let indexTopologicalContext = 0; let indexBody = 0;
  if (exactGeometry) {
    indexTopologicalContext = br.readUnsignedInteger();
    indexBody = br.readUnsignedInteger();
  }
  skipUserData(br, warnings);
  return { itemContent, exactGeometry, indexTopologicalContext, indexBody };
}

export function readRIDirection(br: BR, warnings: string[]): { itemContent: RepresentationItemContent; hasOrigin: boolean; origin: Vector3d | null; direction: Vector3d } {
  const itemContent = readRepresentationItemContent(br, warnings);
  const hasOrigin = br.readBoolean();
  const origin = hasOrigin ? readVector3d(br) : null;
  const direction = readVector3d(br);
  skipUserData(br, warnings);
  return { itemContent, hasOrigin, origin, direction };
}

export function readRIPlane(br: BR, warnings: string[]): { itemContent: RepresentationItemContent; exactGeometry: boolean; indexTopologicalContext: number; indexBody: number } {
  const itemContent = readRepresentationItemContent(br, warnings);
  const exactGeometry = br.readBoolean();
  let indexTopologicalContext = 0; let indexBody = 0;
  if (exactGeometry) {
    indexTopologicalContext = br.readUnsignedInteger();
    indexBody = br.readUnsignedInteger();
  }
  skipUserData(br, warnings);
  return { itemContent, exactGeometry, indexTopologicalContext, indexBody };
}

export function readRIPointSet(br: BR, warnings: string[]): { itemContent: RepresentationItemContent; points: Vector3d[] } {
  const itemContent = readRepresentationItemContent(br, warnings);
  const n = br.readUnsignedInteger();
  if (n > 1 << 22) throw new Error(`RI_PointSet: implausible point count ${n}`);
  const points: Vector3d[] = [];
  for (let i = 0; i < n; i++) points.push(readVector3d(br));
  skipUserData(br, warnings);
  return { itemContent, points };
}

export function readRIPolyBrepModel(br: BR, warnings: string[]): { itemContent: RepresentationItemContent; isClosed: boolean } {
  const itemContent = readRepresentationItemContent(br, warnings);
  const isClosed = br.readBoolean();
  skipUserData(br, warnings);
  return { itemContent, isClosed };
}

export function readRIPolyWire(br: BR, warnings: string[]): { itemContent: RepresentationItemContent } {
  const itemContent = readRepresentationItemContent(br, warnings);
  skipUserData(br, warnings);
  return { itemContent };
}

export function readRISet(br: BR, warnings: string[]): { itemContent: RepresentationItemContent; itemCount: number; itemTypes: number[] } {
  const itemContent = readRepresentationItemContent(br, warnings);
  const n = br.readUnsignedInteger();
  if (n > 1 << 16) throw new Error(`RI_Set: implausible item count ${n}`);
  const itemTypes: number[] = [];
  // Recursively dispatch per-item bodies so the bit cursor stays correct.
  for (let i = 0; i < n; i++) {
    const t = br.readUnsignedInteger();
    itemTypes.push(t);
    switch (t) {
      case PRC_TYPE_RI_BrepModel: readRIBrepModel(br, warnings); break;
      case PRC_TYPE_RI_Curve: readRICurve(br, warnings); break;
      case PRC_TYPE_RI_Direction: readRIDirection(br, warnings); break;
      case PRC_TYPE_RI_Plane: readRIPlane(br, warnings); break;
      case PRC_TYPE_RI_PointSet: readRIPointSet(br, warnings); break;
      case PRC_TYPE_RI_PolyBrepModel: readRIPolyBrepModel(br, warnings); break;
      case PRC_TYPE_RI_PolyWire: readRIPolyWire(br, warnings); break;
      case PRC_TYPE_RI_Set: readRISet(br, warnings); break; // recursive
      case PRC_TYPE_RI_CoordinateSystem: readRICoordinateSystem(br, warnings); break;
      default:
        warnings.push(`RI_Set[${i}]: unknown item type ${t} — cursor likely desyncs`);
        return { itemContent, itemCount: n, itemTypes };
    }
  }
  skipUserData(br, warnings);
  return { itemContent, itemCount: n, itemTypes };
}

export function readRICoordinateSystem(br: BR, warnings: string[]): { itemContent: RepresentationItemContent; transform: Transformation } {
  const itemContent = readRepresentationItemContent(br, warnings);
  const transform = readTransformation(br);
  skipUserData(br, warnings);
  return { itemContent, transform };
}

// ---------------------------------------------------------------------------
//  MKP entities
// ---------------------------------------------------------------------------

export interface ReferenceUniqueIdentifier {
  type: number;
  referenceInSameFileStructure: boolean;
  uniqueId: number;
}

function readReferenceUniqueIdentifier(br: BR): ReferenceUniqueIdentifier {
  const type = br.readUnsignedInteger();
  const referenceInSameFileStructure = br.readBoolean();
  if (!referenceInSameFileStructure) {
    br.readUnsignedInteger(); br.readUnsignedInteger();
    br.readUnsignedInteger(); br.readUnsignedInteger();
  }
  const uniqueId = br.readUnsignedInteger();
  return { type, referenceInSameFileStructure, uniqueId };
}

export interface MkpView {
  numberOfAnnotations: number;
  annotations: ReferenceUniqueIdentifier[];
  isAnnotationView: boolean;
  isDefaultView: boolean;
  isDirection: boolean;
}

export function readMkpView(br: BR, warnings: string[]): MkpView {
  skipPRCBaseWithGraphics(br, warnings);
  const n = br.readUnsignedInteger();
  if (n > 1 << 16) throw new Error(`MKP_View: implausible annotation count ${n}`);
  const annotations: ReferenceUniqueIdentifier[] = [];
  for (let i = 0; i < n; i++) annotations.push(readReferenceUniqueIdentifier(br));
  // annotation_plane is a SURF_Plane entity. We skip its bytes by reading a
  // placeholder: peek the entity type and warn — the surface reader knows how.
  const planeType = br.readUnsignedInteger();
  void planeType; // We don't fully decode the plane here.
  // Instead of reading the full plane, we acknowledge and advance via a
  // ContentSurface header + transformation + 4-double UV domain + 4 doubles
  // (u_coeff_a, v_coeff_a, u_coeff_b, v_coeff_b). This is fragile but matches
  // SURF_Plane Table 305.
  // ContentSurface
  const hasBaseGeometry = br.readBoolean();
  if (hasBaseGeometry) {
    skipAttributeData(br, warnings);
    skipName(br);
    br.readUnsignedInteger();
  }
  br.readUnsignedInteger(); // extension_type
  // Transformation
  readTransformation(br);
  // UV domain
  readPrcDouble(br); readPrcDouble(br); readPrcDouble(br); readPrcDouble(br);
  // u/v coeff a/b
  readPrcDouble(br); readPrcDouble(br); readPrcDouble(br); readPrcDouble(br);
  const hasParameters = br.readBoolean();
  if (hasParameters) {
    // SceneDisplayParameters — skip via header + 3 doubles
    skipContentPRCRefBase(br, warnings);
    readPrcDouble(br); readPrcDouble(br); readPrcDouble(br);
  }
  const isAnnotationView = br.readBoolean();
  const isDefaultView = br.readBoolean();
  const isDirection = br.readBoolean();
  const nLinkedItems = br.readUnsignedInteger();
  for (let i = 0; i < nLinkedItems; i++) readReferenceUniqueIdentifier(br);
  const nFilters = br.readUnsignedInteger();
  for (let i = 0; i < nFilters; i++) {
    // Filter: skip via type + ContentPRCBase + is_active + filter items + UserData
    const ftype = br.readUnsignedInteger();
    if (ftype !== 210 /* PRC_TYPE_ASM_Filter */) {
      warnings.push(`MKP_View: expected ASM_Filter (210), got ${ftype}`);
    }
    skipContentPRCBase(br, warnings);
    br.readBoolean(); // is_active
    // ContentLayerFilterItems
    br.readBoolean(); // b_is_inclusive
    const nLayers = br.readUnsignedInteger();
    for (let l = 0; l < nLayers; l++) br.readUnsignedInteger();
    // ContentEntityFilterItems
    br.readBoolean(); // b_is_inclusive
    const nEntities = br.readUnsignedInteger();
    for (let e = 0; e < nEntities; e++) {
      const et = br.readUnsignedInteger();
      if (et !== PRC_TYPE_MISC_EntityReference) {
        warnings.push(`MKP_View filter[${e}]: expected MISC_EntityReference, got ${et}`);
      }
      skipMiscEntityReference(br, warnings);
    }
    skipUserData(br, warnings);
  }
  skipUserData(br, warnings);
  return { numberOfAnnotations: n, annotations, isAnnotationView, isDefaultView, isDirection };
}

export interface MkpMarkup {
  markupType: number;
  markupSubtype: number;
  linkedItems: ReferenceUniqueIdentifier[];
  leaders: ReferenceUniqueIdentifier[];
  biasedIndexTessellation: number;
}

export function readMkpMarkup(br: BR, warnings: string[]): MkpMarkup {
  skipPRCBaseWithGraphics(br, warnings);
  const markupType = br.readUnsignedInteger();
  const markupSubtype = br.readUnsignedInteger();
  const nLinkedItems = br.readUnsignedInteger();
  const linkedItems: ReferenceUniqueIdentifier[] = [];
  for (let i = 0; i < nLinkedItems; i++) linkedItems.push(readReferenceUniqueIdentifier(br));
  const nLeaders = br.readUnsignedInteger();
  const leaders: ReferenceUniqueIdentifier[] = [];
  for (let i = 0; i < nLeaders; i++) leaders.push(readReferenceUniqueIdentifier(br));
  const biasedIndexTessellation = br.readUnsignedInteger();
  skipUserData(br, warnings);
  return { markupType, markupSubtype, linkedItems, leaders, biasedIndexTessellation };
}

export function readMkpLeader(br: BR, warnings: string[]): { firstLinkedItem: ReferenceUniqueIdentifier; secondLinkedItem: ReferenceUniqueIdentifier | null; biasedIndexTessellation: number } {
  skipPRCBaseWithGraphics(br, warnings);
  const firstLinkedItem = readReferenceUniqueIdentifier(br);
  const isSecond = br.readBoolean();
  const secondLinkedItem = isSecond ? readReferenceUniqueIdentifier(br) : null;
  const biasedIndexTessellation = br.readUnsignedInteger();
  skipUserData(br, warnings);
  return { firstLinkedItem, secondLinkedItem, biasedIndexTessellation };
}

export function readMkpAnnotationItem(br: BR, warnings: string[]): { uniqueId: ReferenceUniqueIdentifier } {
  skipPRCBaseWithGraphics(br, warnings);
  const uniqueId = readReferenceUniqueIdentifier(br);
  skipUserData(br, warnings);
  return { uniqueId };
}

export function readMkpAnnotationSet(br: BR, warnings: string[]): { count: number; entityTypes: number[] } {
  skipPRCBaseWithGraphics(br, warnings);
  const n = br.readUnsignedInteger();
  if (n > 1 << 16) throw new Error(`MKP_AnnotationSet: implausible count ${n}`);
  // Each entry is an AnnotationEntity (MKP_AnnotationItem | Set | Reference) which
  // starts with its own entity-type tag. We dispatch in the pipeline.
  const entityTypes: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = br.readUnsignedInteger();
    entityTypes.push(t);
    // We need to consume the body to keep the cursor honest. Dispatch:
    if (t === PRC_TYPE_MKP_AnnotationItem) readMkpAnnotationItem(br, warnings);
    else if (t === PRC_TYPE_MKP_AnnotationReference) readMkpAnnotationReference(br, warnings);
    else if (t === PRC_TYPE_MKP_AnnotationSet) readMkpAnnotationSet(br, warnings);
    else warnings.push(`MKP_AnnotationSet[${i}]: unknown annotation type ${t}`);
  }
  skipUserData(br, warnings);
  return { count: n, entityTypes };
}

export function readMkpAnnotationReference(br: BR, warnings: string[]): { linkedItems: ReferenceUniqueIdentifier[] } {
  skipPRCBaseWithGraphics(br, warnings);
  const n = br.readUnsignedInteger();
  if (n > 1 << 16) throw new Error(`MKP_AnnotationReference: implausible linked-item count ${n}`);
  const linkedItems: ReferenceUniqueIdentifier[] = [];
  for (let i = 0; i < n; i++) linkedItems.push(readReferenceUniqueIdentifier(br));
  // Per spec there's no UserData on AnnotationReference.
  return { linkedItems };
}

// ---------------------------------------------------------------------------
//  UserData skip — duplicated from prc-decoder to avoid circular imports
// ---------------------------------------------------------------------------

function skipUserData(br: BR, _warnings: string[]): void {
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
  } catch {
    // EOF or already-consumed — fine, the section is over.
  }
}
