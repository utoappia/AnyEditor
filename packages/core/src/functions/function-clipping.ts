/**
 * Function clipping utilities per ISO 32000-2:2020 §7.10.1.
 *
 * All PDF function types clip their inputs and outputs:
 *   - Inputs outside the Domain are clipped to the nearest boundary value.
 *   - Outputs outside the Range are clipped to the nearest boundary value.
 *   - If Range is omitted, outputs are not clipped (but Type 4 requires Range).
 */

/**
 * Clip each input value to its corresponding [min, max] pair from the Domain array.
 * Domain is an array of 2*m values where m is the number of inputs:
 *   [min_0, max_0, min_1, max_1, ..., min_{m-1}, max_{m-1}]
 */
export function clipToDomain(input: number[], domain: number[]): number[] {
  const m = domain.length / 2;
  const result: number[] = new Array(Math.min(input.length, m));
  for (let i = 0; i < result.length; i++) {
    const lo = domain[2 * i];
    const hi = domain[2 * i + 1];
    const v = input[i];
    result[i] = v < lo ? lo : v > hi ? hi : v;
  }
  return result;
}

/**
 * Clip each output value to its corresponding [min, max] pair from the Range array.
 * Range is an array of 2*n values where n is the number of outputs:
 *   [min_0, max_0, min_1, max_1, ..., min_{n-1}, max_{n-1}]
 */
export function clipToRange(output: number[], range: number[]): number[] {
  const n = range.length / 2;
  const result: number[] = new Array(Math.min(output.length, n));
  for (let i = 0; i < result.length; i++) {
    const lo = range[2 * i];
    const hi = range[2 * i + 1];
    const v = output[i];
    result[i] = v < lo ? lo : v > hi ? hi : v;
  }
  return result;
}

/**
 * Validate Domain and Range arrays for a PDF function.
 *
 * Domain:
 *   - Required for all function types.
 *   - Length must be even (pairs of min/max).
 *   - Each min must be <= corresponding max.
 *
 * Range:
 *   - Required for Type 4 (PostScript calculator) functions (§7.10.5.3).
 *   - Length must be even (pairs of min/max).
 *   - Each min must be <= corresponding max.
 *   - Optional for other types (but when present must satisfy the same constraints).
 */
export function validateDomainRange(
  domain: number[],
  range: number[] | null | undefined,
  options?: { requireRange?: boolean },
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const requireRange = options?.requireRange ?? false;

  if (!Array.isArray(domain) || domain.length === 0) {
    errors.push('Domain is required and must be a non-empty array');
  } else if (domain.length % 2 !== 0) {
    errors.push('Domain length must be even (pairs of min/max), got ' + domain.length);
  } else {
    for (let i = 0; i < domain.length; i += 2) {
      if (domain[i] > domain[i + 1]) {
        errors.push(
          `Domain[${i}]=${domain[i]} > Domain[${i + 1}]=${domain[i + 1]}; min must be <= max`,
        );
      }
    }
  }

  if (requireRange) {
    if (range === null || range === undefined || !Array.isArray(range)) {
      errors.push('Range is required for this function type');
    } else if (range.length === 0) {
      errors.push('Range must be a non-empty array');
    } else if (range.length % 2 !== 0) {
      errors.push('Range length must be even (pairs of min/max), got ' + range.length);
    } else {
      for (let i = 0; i < range.length; i += 2) {
        if (range[i] > range[i + 1]) {
          errors.push(
            `Range[${i}]=${range[i]} > Range[${i + 1}]=${range[i + 1]}; min must be <= max`,
          );
        }
      }
    }
  } else if (range !== null && range !== undefined && Array.isArray(range) && range.length > 0) {
    if (range.length % 2 !== 0) {
      errors.push('Range length must be even (pairs of min/max), got ' + range.length);
    } else {
      for (let i = 0; i < range.length; i += 2) {
        if (range[i] > range[i + 1]) {
          errors.push(
            `Range[${i}]=${range[i]} > Range[${i + 1}]=${range[i + 1]}; min must be <= max`,
          );
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Determine the number of function inputs from a Domain array.
 */
export function inputCountFromDomain(domain: number[]): number {
  return Math.floor(domain.length / 2);
}

/**
 * Determine the number of function outputs from a Range array.
 * Returns 0 if Range is not provided (meaning unclipped outputs).
 */
export function outputCountFromRange(range: number[] | null | undefined): number {
  if (!range || !Array.isArray(range)) return 0;
  return Math.floor(range.length / 2);
}
