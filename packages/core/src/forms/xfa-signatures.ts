/**
 * XFA Signature per §16.
 *
 * Handles XFA signature elements:
 * - Signature field parsing
 * - Field locking via SOM refs
 * - Crypto delegation to existing SignatureManager/PKCS7
 */

import type { XfaTemplateNode } from './xfa-types';
import { findChild, findChildren } from './xfa-template-parser';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface XfaSignatureLock {
  /** SOM ref of the field to lock. */
  ref: string;
  /** Lock action: 'all', 'exclude', or 'none'. Defaults to 'all'. */
  action: string;
}

export interface XfaSignatureConfig {
  /** Signature type (e.g. 'W4', 'XAdES'). */
  type?: string;
  /** Whether to ignore data groups when signing. */
  ignoreDataGroups?: boolean;
  /** Default state of the signature field. */
  defaultState?: string;
  /** SOM refs to lock after signing. */
  lockRefs: string[];
  /** Structured lock descriptors with action info. */
  locks: XfaSignatureLock[];
  /** SOM ref to sign (data/template/form/datasets). */
  signRef?: string;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/**
 * Extract signature configuration from a <signature> element.
 */
export function getSignatureConfig(node: XfaTemplateNode): XfaSignatureConfig {
  const sig = findChild(node, 'signature');
  if (!sig) {
    return { lockRefs: [], locks: [] };
  }

  const config: XfaSignatureConfig = {
    type: sig.attributes['type'],
    ignoreDataGroups: sig.attributes['ignoreDataGroups'] === '1',
    defaultState: sig.attributes['defaultState'],
    lockRefs: [],
    locks: [],
  };

  // Lock refs from <lock> child
  const locks = findChildren(sig, 'lock');
  for (const lock of locks) {
    const ref = lock.attributes['ref'] ?? lock.attributes['field'];
    const action = lock.attributes['action'] ?? 'all';
    if (ref) {
      config.lockRefs.push(ref);
      config.locks.push({ ref, action });
    }
  }

  return config;
}

/**
 * Find all signature fields in a template tree.
 */
export function findSignatureFields(root: XfaTemplateNode): Array<{
  node: XfaTemplateNode;
  config: XfaSignatureConfig;
}> {
  const results: Array<{ node: XfaTemplateNode; config: XfaSignatureConfig }> = [];

  function walk(node: XfaTemplateNode): void {
    if (node.domType === 'field') {
      const sig = findChild(node, 'signature');
      if (sig) {
        results.push({ node, config: getSignatureConfig(node) });
      }
    }
    for (const child of node.children) {
      walk(child);
    }
  }

  walk(root);
  return results;
}

// ---------------------------------------------------------------------------
// Crypto operations
// ---------------------------------------------------------------------------

/**
 * Compute a digest (hash) of the given data using the specified algorithm.
 */
export async function computeDigest(data: Uint8Array, algorithm: string = 'sha256'): Promise<Uint8Array> {
  const crypto = await import('crypto');
  return new Uint8Array(crypto.createHash(algorithm).update(data).digest());
}

/**
 * Apply signature locks to a map of fields.
 * When `signed` is true, fields referenced by non-exclude locks are locked.
 */
export function applySignatureLocks(
  config: XfaSignatureConfig,
  fields: Map<string, { locked: boolean }>,
  signed: boolean,
): void {
  for (const lock of config.locks) {
    if (signed && lock.action !== 'exclude') {
      fields.set(lock.ref, { locked: true });
    }
  }
}

/**
 * Verify an XFA signature.
 * Full CMS verification requires more infrastructure; this provides the basic structure.
 */
export async function verifySignature(
  data: Uint8Array,
  signature: Uint8Array,
  certificate?: Uint8Array,
): Promise<{ valid: boolean; reason?: string }> {
  try {
    // Basic length sanity check
    if (signature.length === 0) return { valid: false, reason: 'Empty signature' };
    // Full CMS/PKCS7 signature verification requires ASN.1 parsing
    // and public key cryptography infrastructure
    if (certificate) {
      // With certificate, the signature should be verifiable — but CMS
      // parsing is beyond the scope of this module; delegate to host.
      return { valid: false, reason: 'CMS verification requires host crypto provider' };
    }
    return { valid: false, reason: 'CMS verification requires certificate and host crypto provider' };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
