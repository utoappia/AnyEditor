import * as pdfjsLib from 'pdfjs-dist';
import type { PageRenderOptions } from '../types';

/** Validated graphics state parameters for the rendering pipeline. */
export interface GraphicsStateValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
  flatness?: number;
  smoothness?: number;
  lineWidth?: number;
  strokeAdjust?: boolean;
}

/** Rendering pipeline validation result. */
export interface RenderPipelineValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
  graphicsState: GraphicsStateValidation;
  imageScanConversion: ImageScanConversionResult | null;
  strokeAdjustment: StrokeAdjustmentResult | null;
}

/** Image scan conversion parameters per §10.7.4. */
export interface ImageScanConversionResult {
  /** Only pixels whose centres lie inside the image region are painted. */
  centerRule: boolean;
  /** Whether interpolation is enabled. */
  interpolate: boolean;
}

/** Stroke adjustment analysis per §10.7.5. */
export interface StrokeAdjustmentResult {
  /** Whether automatic stroke adjustment is enabled (SA flag). */
  enabled: boolean;
  /** Original line width in user space units. */
  lineWidth: number;
  /** Line width in device pixels. */
  lineWidthPixels: number;
  /** Whether the line would be rendered as a single-pixel line (< 0.5 pixel). */
  isSinglePixel: boolean;
  /** Whether stroke adjustment would alter the width to achieve uniform thickness. */
  wouldAdjust: boolean;
}

/**
 * Validate flatness parameter per §10.6.2.
 *
 * Flatness controls the maximum permitted deviation of the device path
 * from the ideal curve when approximating curved segments with straight
 * line segments. Range is 0.0 to 100.0; default is 1.0.
 * Lower values produce more accurate but slower rendering.
 */
export function validateFlatness(flatness: number): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!Number.isFinite(flatness)) {
    errors.push('Flatness must be a finite number');
  } else if (flatness < 0) {
    errors.push('Flatness must be >= 0, got ' + flatness);
  } else if (flatness > 100) {
    errors.push('Flatness must be <= 100, got ' + flatness);
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Validate smoothness parameter (PDF 2.0) per §10.6.2.
 *
 * Smoothness controls the precision with which stroke adjustment is
 * performed. Range is 0.0 to 1.0; default is implementation-dependent.
 */
export function validateSmoothness(smoothness: number): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!Number.isFinite(smoothness)) {
    errors.push('Smoothness must be a finite number');
  } else if (smoothness < 0) {
    errors.push('Smoothness must be >= 0, got ' + smoothness);
  } else if (smoothness > 1) {
    errors.push('Smoothness must be <= 1, got ' + smoothness);
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Analyze automatic stroke adjustment per §10.7.5.
 *
 * When stroke adjustment is enabled (SA flag in ExtGState), the renderer
 * adjusts the device-space line width so that strokes have uniform thickness
 * within half a pixel. A line with width < 0.5 pixel in device space is
 * rendered as a single-pixel line.
 *
 * Halftones are defined in device space and are unaffected by the CTM (§10.6.1).
 * However, stroke adjustment affects the device-space representation of the
 * stroke path, not the halftone itself.
 *
 * @param lineWidth Line width in user space.
 * @param ctmScale The effective scale factor from the CTM (pixels per user unit).
 * @param strokeAdjustEnabled The SA flag value.
 */
export function analyzeStrokeAdjustment(
  lineWidth: number,
  ctmScale: number,
  strokeAdjustEnabled: boolean,
): StrokeAdjustmentResult {
  const lineWidthPixels = lineWidth * ctmScale;
  const isSinglePixel = lineWidthPixels < 0.5;
  const wouldAdjust = strokeAdjustEnabled && !isSinglePixel && lineWidthPixels > 0;

  return {
    enabled: strokeAdjustEnabled,
    lineWidth,
    lineWidthPixels,
    isSinglePixel,
    wouldAdjust,
  };
}

/**
 * Determine image scan conversion behaviour per §10.7.4.
 *
 * When painting an image, only those pixels whose centres lie inside the
 * image region are painted. Pixels whose centres lie outside are not painted,
 * even if the image region partially covers them.
 *
 * @param interpolate The /Interpolate flag from the image dictionary.
 */
export function analyzeImageScanConversion(interpolate: boolean): ImageScanConversionResult {
  return {
    centerRule: true,
    interpolate,
  };
}

/**
 * Validate the graphics state parameters for the rendering pipeline.
 *
 * @param flatness The flatness value (default 1.0).
 * @param smoothness The smoothness value (PDF 2.0, undefined if not set).
 * @param lineWidth The current line width (default 1.0).
 * @param strokeAdjust The SA stroke adjustment flag.
 */
export function validateGraphicsState(options: {
  flatness?: number;
  smoothness?: number;
  lineWidth?: number;
  strokeAdjust?: boolean;
}): GraphicsStateValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const flatness = options.flatness ?? 1.0;
  const smoothness = options.smoothness;
  const lineWidth = options.lineWidth ?? 1.0;
  const strokeAdjust = options.strokeAdjust ?? false;

  const flatResult = validateFlatness(flatness);
  errors.push(...flatResult.errors);

  if (smoothness !== undefined) {
    const smoothResult = validateSmoothness(smoothness);
    errors.push(...smoothResult.errors);
  }

  if (lineWidth < 0) {
    errors.push('Line width must be >= 0, got ' + lineWidth);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    flatness,
    smoothness,
    lineWidth,
    strokeAdjust,
  };
}

/**
 * Validate the complete rendering pipeline.
 *
 * Combines graphics state validation with scan conversion and stroke
 * adjustment analysis.
 */
export function validateRenderPipeline(options: {
  flatness?: number;
  smoothness?: number;
  lineWidth?: number;
  strokeAdjust?: boolean;
  ctmScale?: number;
  imageInterpolate?: boolean;
}): RenderPipelineValidation {
  const graphicsState = validateGraphicsState({
    flatness: options.flatness,
    smoothness: options.smoothness,
    lineWidth: options.lineWidth,
    strokeAdjust: options.strokeAdjust,
  });

  const errors = [...graphicsState.errors];
  const warnings = [...graphicsState.warnings];

  let imageScanConversion: ImageScanConversionResult | null = null;
  if (options.imageInterpolate !== undefined) {
    imageScanConversion = analyzeImageScanConversion(options.imageInterpolate);
  }

  let strokeAdjustment: StrokeAdjustmentResult | null = null;
  if (options.lineWidth !== undefined && options.ctmScale !== undefined) {
    strokeAdjustment = analyzeStrokeAdjustment(
      options.lineWidth,
      options.ctmScale,
      options.strokeAdjust ?? false,
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    graphicsState,
    imageScanConversion,
    strokeAdjustment,
  };
}

export class RenderService {
  private pdfjsDoc: any = null;

  async load(data: Uint8Array): Promise<void> {
    const loadingTask = pdfjsLib.getDocument({ data });
    this.pdfjsDoc = await loadingTask.promise;
  }

  async renderPageToCanvas(
    pageIndex: number,
    canvas: any,
    options: PageRenderOptions = { scale: 1, rotation: 0 },
  ): Promise<void> {
    if (!this.pdfjsDoc) throw new Error('No document loaded');

    const page = await this.pdfjsDoc.getPage(pageIndex + 1);
    const viewport = page.getViewport({
      scale: options.scale,
      rotation: options.rotation,
    });

    canvas.width = viewport.width;
    canvas.height = viewport.height;

    const context = canvas.getContext('2d');
    if (options.background) {
      context.fillStyle = options.background;
      context.fillRect(0, 0, canvas.width, canvas.height);
    }

    await page.render({
      canvasContext: context,
      viewport,
      annotationMode: options.renderAnnotations ? 2 : 0,
    }).promise;
  }

  getPageCount(): number {
    return this.pdfjsDoc?.numPages ?? 0;
  }

  async getPageDimensions(pageIndex: number, scale: number = 1): Promise<{ width: number; height: number }> {
    if (!this.pdfjsDoc) throw new Error('No document loaded');
    const page = await this.pdfjsDoc.getPage(pageIndex + 1);
    const viewport = page.getViewport({ scale });
    return { width: viewport.width, height: viewport.height };
  }
}
