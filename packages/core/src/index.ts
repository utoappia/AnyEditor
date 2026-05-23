export { PDFEngine } from './engine';
export { PDFDocumentModel } from './parser/document-model';
export { PDFPageManager } from './pages/page-manager';
export type { PageTransition, TransitionStyle, AlternatePresentation, ProcSetName, ProcSetValidation } from './pages/page-manager';
export { PageLabels } from './pages/page-labels';
export type { PageLabelRange, PageLabelStyle } from './pages/page-labels';
export { AnnotationManager } from './annotations/annotation-manager';
export { FormManager } from './forms/form-manager';
export { XfaManager, setDatasetValue } from './forms/xfa-manager';
export type { XfaPacket, XfaField } from './forms/xfa-manager';
export { parseLocaleSet, resolveLocale, DEFAULT_LOCALE } from './forms/xfa-locale';
export type { LocaleData } from './forms/xfa-locale';
export { formatPicture } from './forms/xfa-picture';
export type { PictureCategory, PictureContext } from './forms/xfa-picture';
export { detectVersion, classifyForm, classifyFormFromDom } from './forms/xfa-version';
export type { XfaVersion, XfaFormKind } from './forms/xfa-types';
export { parseMeasurement, measurementToPoints, formatMeasurement } from './forms/xfa-measurements';
export type { XfaMeasurement, XfaMeasurementUnit } from './forms/xfa-types';
export * from './forms/xfa-types';
export { attrAt, attrAtAll, decodeXmlEntities, encodeXmlEntities, escapeRegex, findMatchingClose, findElement, splitTopLevelChildren, walkElements } from './forms/xfa-xml-walker';
export { exportFdf, importFdf } from './forms/fdf-io';
export type { FdfExportOptions } from './forms/fdf-io';
export { exportXfdf, importXfdf } from './forms/xfdf-io';
export type { XfdfExportOptions } from './forms/xfdf-io';
export { TextExtractor } from './text/text-extractor';
export { BookmarkManager } from './bookmarks/bookmark-manager';
export { MetadataManager } from './metadata/metadata-manager';
export { SecurityManager } from './security/security-manager';
export { encryptPdfNative } from './security/encryption-writer';
export type { EncryptOptions } from './security/encryption-writer';
export { decryptPdfNative } from './security/decryption-reader';
export type { DecryptOptions, DecryptResult } from './security/decryption-reader';
export { DeveloperExtensionsManager, TS_EXTENSIONS } from './extensions/developer-extensions-manager';
export type { DeveloperExtension } from './extensions/developer-extensions-manager';
export {
  PERM_BIT_REQUIRES_INTEGRITY,
  deriveMacKey, computeMacOverByteRange, generateKdfSalt,
  buildAuthCodeDict, emitAuthCodeFields, wrapMacAsAuthData,
  buildPdfMacToken, pdfFileDigest, verifyPdfMac,
} from './security/pdf-mac';
export type { PdfMacVerifyResult } from './security/pdf-mac';
export { AttachmentManager } from './attachments/attachment-manager';
export type { EmbeddedFile, AFRelationship, AttachmentTarget } from './attachments/attachment-manager';
export { DocumentPartsManager } from './parts/document-parts-manager';
export type { DPartTree, DPartNode, DPartMetadata } from './parts/document-parts-manager';
export { OutputIntentsManager } from './output-intents/output-intents-manager';
export type { OutputIntent, OutputIntentSubtype } from './output-intents/output-intents-manager';
export { GeospatialManager } from './geospatial/geospatial-manager';
export type { ViewportRect, RLMeasure, GEOMeasure, NumberFormat, PointData } from './geospatial/geospatial-manager';
export { DocumentJavaScriptManager } from './javascript/document-js-manager';
export type { DocumentScript, FieldActions } from './javascript/document-js-manager';
export { JsRuntime } from './javascript/js-runtime';
export type { JsExecResult, RunCalculationsOptions } from './javascript/js-runtime';
export { Three3DAnnotationManager } from './three-d/three-d-annotation-manager';
export type {
  Three3DActivation, Three3DCrossSection, Three3DView, Three3DMeasurement,
  Three3DAnnotationInfo, Three3DProjection, Three3DBackground,
  Three3DRenderMode, Three3DRenderModeSubtype,
  Three3DLighting, Three3DLightingScheme,
  Three3DNode, Three3DNodeState, Three3DAnimationStyle, Three3DRef,
  Three3DMarkupExData, Three3DStreamResource, Three3DColorSpace,
} from './three-d/three-d-annotation-manager';
export {
  linearAnimationValue, oscillatingAnimationValue,
} from './three-d/three-d-annotation-manager';
export { WebCaptureManager } from './web-capture/web-capture-manager';
export type {
  SpiderInfo, SpiderContentSet, SpiderContentSetSubtype,
  SpiderSourceInfo, SpiderCommand,
} from './web-capture/web-capture-manager';
export { RichMediaManager } from './rich-media/rich-media-manager';
export type {
  RichMediaSubtype, RichMediaActivation, RichMediaDeactivation,
  RichMediaAnimation, RichMediaWindow, RichMediaPresentation,
  RichMediaPosition, RichMediaCuePoint, RichMediaParams,
  RichMediaInstance, RichMediaConfiguration, RichMediaContent,
  RichMediaSettings, RichMediaAnnotationInfo,
} from './rich-media/rich-media-manager';
export { HalftoneManager } from './halftones/halftone-manager';
export type {
  HalftoneObject, HalftoneType1, HalftoneType5, HalftoneType6,
  HalftoneType10, HalftoneType16, SpotFunctionName,
  HalftoneOrigin, HalftoneValidationResult,
} from './halftones/halftone-manager';
export { clipToDomain, clipToRange, validateDomainRange, inputCountFromDomain, outputCountFromRange } from './functions/function-clipping';
export { validatePostScriptFunctionBody, validateType4Function } from './functions/postscript-function-validator';
export type { PostScriptFunctionValidation } from './functions/postscript-function-validator';
export {
  applyTransferFunction, applyTransferFunctions, identityTransferFunction, defaultTransferConfig,
  cmykToRgbNoBGUCR, cmykToRgbWithBGUCR, applyBGFunction, applyUCRFunction,
} from './renderer/transfer-functions';
export type {
  TransferFunctionConfig, TransferFunctionEntry, BGFunction, UCRFunction,
} from './renderer/transfer-functions';
export {
  validateFlatness, validateSmoothness, validateGraphicsState,
  analyzeStrokeAdjustment, analyzeImageScanConversion, validateRenderPipeline,
} from './renderer/render-service';
export type {
  GraphicsStateValidation, RenderPipelineValidation,
  ImageScanConversionResult, StrokeAdjustmentResult,
} from './renderer/render-service';
export { PublicKeyEncryptionManager } from './security/public-key-encryption-manager';
export type { PubSecEncryptionInfo, PubSecRecipient, PubSecSubFilter } from './security/public-key-encryption-manager';
export { StructureManager } from './structure/structure-manager';
export type { DocumentStructure, StructNode } from './structure/structure-manager';
export { SignatureManager } from './signatures/signature-manager';
export type { SignatureInfo, DocumentSecurityStore } from './signatures/signature-manager';
export { fetchTimeStampToken } from './signatures/tsp-client';
export type { TspRequestOptions, TimeStampToken } from './signatures/tsp-client';
export { OcgManager } from './ocg/ocg-manager';
export type { OcgLayer } from './ocg/ocg-manager';
export { FeatureDetector } from './specialized/feature-detector';
export type { SpecializedFeatureSummary } from './specialized/feature-detector';
export { ImageExtractor } from './images/image-extractor';
export type { ExtractedImage } from './images/image-extractor';
export { ViewerPreferencesManager } from './preferences/viewer-preferences-manager';
export type { ViewerPreferences } from './preferences/viewer-preferences-manager';
export { PdfComparator } from './compare/pdf-comparator';
export type { PdfDiff } from './compare/pdf-comparator';
export { ConformanceChecker } from './conformance/conformance-checker';
export type { ConformanceReport, ConformanceRule } from './conformance/conformance-checker';
export {
  U3DParser, parseKeyAttributeString,
  validateFileHeader, validateLightResource, validateBoneWeightModifier,
} from './3d/u3d-parser';
export type {
  U3DSummary, U3DBlock, U3DMetaDataPair, U3DKeyAttribute,
  U3DBoundingSphere, U3DBoundingBox, U3DFileHeader,
  U3DGroupNode, U3DModelNode, U3DLightNode, U3DViewNode,
  U3DLightResource, U3DViewResource, U3DLitTextureShader, U3DMaterialResource,
  U3DTextureDeclaration, U3DTextureContinuation, U3DMotionResource,
  U3DFileReference, U3DModifierChain, U3DPriorityUpdate, U3DNewObjectType,
  U3DGlyphModifier, U3DSubdivisionModifier, U3DAnimationModifier,
  U3DBoneWeightModifier, U3DShadingModifier, U3DCLODModifier,
  U3DParserOptions,
} from './3d/u3d-parser';
export { U3DDecodeError } from './3d/u3d-bitstream';
export {
  decodeU3DMesh, decodeBaseMesh, parseCLODMeshDeclaration,
  parsePointSetDeclaration, parseLineSetDeclaration,
  decodeProgressiveMeshUpdate, decodePointSetContinuation, decodeLineSetContinuation,
  extractTextureImages,
} from './3d/u3d-clod-decoder';
export type {
  BaseMesh, CLODMeshDeclaration, PointSet, PointSetDeclaration,
  LineSet, LineSetDeclaration, SkeletonDescription, BoneRecord,
  ExtractedTextureImage,
} from './3d/u3d-clod-decoder';
export {
  parseFreeFormDeclaration, decodeFreeFormContinuation, decodeFreeFormObjects,
  evaluateSurface, expandKnots, validateKnotArray, validateSurfaceKnots,
  FREEFORM_EXTENSION_GUID,
} from './3d/u3d-freeform';
export {
  U3DRuntime, Palette, SceneGraph, ModifierChain, DID,
  multiply4x4ColumnMajor,
} from './3d/u3d-runtime';
export type {
  RuntimeNode, Modifier, DataPacket, DataElementId,
} from './3d/u3d-runtime';
export type {
  FreeFormObject, FreeFormDeclaration, FreeFormShadingDescription,
  SurfaceDescription, SurfaceControlPoint, CurveControlPoint,
  TrimCurveSegment, TrimCurveLoop, FaceDescription, EdgeDescription, EdgeRange,
  KnotArray, UniformKnots, GeneralKnots, KnotEntry,
} from './3d/u3d-freeform';
export { PRCParser } from './3d/prc-parser';
export type { PRCSummary } from './3d/prc-parser';
export { decodePRC } from './3d/prc-decoder';
export type { DecodedPRCFile } from './3d/prc-decoder';

// XFA extended modules
export { parseTemplate, findChild, findChildren, walkPath, getSomPath, getBindRef, getFieldValue, getCalculateScript, getValidateProps, getFormatPicture, getOccurProps, getEventHandlers } from './forms/xfa-template-parser';
export { resolveSom, resolveSomFrom, parseSom, getDataRef, resolveDataSom, buildSom } from './forms/xfa-som';
export { parseDataDom, findByPath as dataFindByPath, ensurePath as dataEnsurePath, setValue as dataSetValue, serialize as dataSerialize, getModifications, applyModifications } from './forms/xfa-data-dom';
export { resolveBinding, resolveAllBindings, coerceValue, isNullValue, nullForType } from './forms/xfa-data-binding';
export { parseCanonicalInput } from './forms/xfa-canonical';
export { renderRichText, renderExData, type RichTextOutput } from './forms/xfa-rich-text';
export { collectEventHandlers, collectBubblingHandlers, dispatchEvent, DOCUMENT_EVENTS, FIELD_EVENTS, PROCESSING_EVENTS, getEventPropagationOrder, type XfaEvent, type XfaEventHandler, type EventDispatchResult } from './forms/xfa-events';
export { buildCalcGraph, executeCalculations, evaluateAggregate, setCalcContext } from './forms/xfa-calculate';
export type { CalcContext } from './forms/xfa-calculate';
export { validateField, validateAllFields, setValidationDataRoot, type FieldValidationOptions } from './forms/xfa-validate';
export { addInstance, removeInstance, moveInstance, expandFromData, getOccurrenceInfo, type OccurrenceInfo } from './forms/xfa-occur';
export { computeLayout, type LayoutOptions } from './forms/xfa-layout';
export { flowLayoutTemplate, xfaToFormFields, type XfaPositionedField } from './forms/xfa-flow-layout';
export { encodeBarcode, type BarcodeResult, type BarcodeOptions } from './forms/xfa-barcode';
export { getSubmitConfig, buildSubmitPayload, type SubmitConfig, type SubmitPayload } from './forms/xfa-submit';
export { extractUXProps, buildTraversalOrder, type XfaUXProperties } from './forms/xfa-ux';
export { parseConfigPacket, type XfaConfigData, type XfaPresentConfig, type XfaPdfConfig, type XfaAgentConfig } from './forms/xfa-config';
export { getSignatureConfig, findSignatureFields, type XfaSignatureConfig } from './forms/xfa-signatures';
export { parseConnectionSet, parseSourceSet, type XfaConnection, type XfaSourceSetItem } from './forms/xfa-connection-set';
export { parseDataDescription, validateAgainstType, getEnumerationValues, type XfaTypeFacet, type XfaSimpleType, type XfaDataDescription } from './forms/xfa-data-description';
export { XfaErrorCollector, XFA_ERRORS, type XfaError } from './forms/xfa-errors';
export { findProtos, mergeProtos } from './forms/xfa-form-merge';
export { FormCalcParser, FormCalcEvaluator, type EvalContext, type FormCalcExternalFn } from './forms/xfa-formcalc';
export { createJsBridge, executeXfaScript, XfaNodeProxy, XfaHostObject, XfaAppObject, XfaUtilObject, XfaDataNodeProxy } from './forms/xfa-javascript-bridge';
export type { XfaJsBridgeConfig } from './forms/xfa-javascript-bridge';
export { somToDataPath, resolveMappingRef, ensureMappingRef, executeMappings, executeReverseMappings, applyInlineTransform, applyXsltTransform, buildInputMappings, applyOutputMappings, cloneDataNode, mergeDataInto, diffDataNodes } from './forms/xfa-xml-transform';
export type { SomDataMapping, TransformRule, MappingResult } from './forms/xfa-xml-transform';

export type {
  PDFDocumentInfo,
  PDFPageInfo,
  Annotation,
  AnnotationType,
  FormField,
  FormFieldType,
  FormFieldAction,
  Bookmark,
  TextSelection,
  SearchResult,
  ViewportSize,
  PageRenderOptions,
  SecurityPermissions,
} from './types';
