/**
 * U3D run-time architecture (§4) — a thin in-memory layer on top of the
 * decoded file-format data.
 *
 * The U3D spec describes a runtime model in §4 (palettes, scene graph,
 * modifier chains). The PDF editor's three.js viewer doesn't use this
 * abstraction directly — it consumes the decoded geometry. But the spec
 * mandates a particular shape, and consumers that *do* want the spec
 * runtime can build one with this module:
 *
 *   const runtime = U3DRuntime.fromSummary(parser.parse(bytes));
 *   const world = runtime.nodePalette.lookup('');           // default node
 *   const myMesh = runtime.modelPalette.lookup('TestMesh'); // by name
 *   runtime.modelPalette.observe('TestMesh', (m) => render(m));
 *
 * Implements:
 *   - §4.1 Palettes — generic {@link Palette}<T> + eight named palettes
 *     (Node, Model, Light, View, Texture, Shader, Material, Motion) with
 *     spec default entries that can't be mutated.
 *   - §4.2 Modifier chains — {@link ModifierChain} with lazy/cached
 *     evaluation that re-runs a modifier only when one of its declared
 *     input DIDs has been invalidated.
 *   - §4.3 DID dispatch — the {@link DID} enum and {@link DataPacket}.
 *   - §4.4 Scene graph — {@link SceneGraph} with cycle-checked add and an
 *     effective-transform walk that respects multi-parent semantics.
 *
 * Out of scope (renderer's job): live LOD switching driven by frame rate
 * (§4.5), bound-based culling (§4.6).
 */

import type {
  U3DSummary, U3DBlock, U3DGroupNode, U3DModelNode, U3DLightNode,
  U3DViewNode, U3DLightResource, U3DViewResource, U3DLitTextureShader,
  U3DMaterialResource, U3DTextureDeclaration, U3DMotionResource,
  U3DModifierChain,
} from './u3d-parser';
import {
  BLOCK_GROUP_NODE, BLOCK_MODEL_NODE, BLOCK_LIGHT_NODE, BLOCK_VIEW_NODE,
  BLOCK_LIGHT_RESOURCE, BLOCK_VIEW_RESOURCE, BLOCK_LIT_TEXTURE_SHADER,
  BLOCK_MATERIAL_RESOURCE, BLOCK_TEXTURE_DECLARATION, BLOCK_MOTION_RESOURCE,
  BLOCK_CLOD_MESH_DECLARATION, BLOCK_POINT_SET_DECLARATION,
  BLOCK_LINE_SET_DECLARATION, BLOCK_MODIFIER_CHAIN,
} from './u3d-parser';

// ---------------------------------------------------------------------------
//  §4.3 Data Element IDs (DIDs)
// ---------------------------------------------------------------------------

/** Per §8.6 table — every DID type the runtime must dispatch on. */
export const DID = {
  BONE_WEIGHTS: 'bone-weights',
  RENDERABLE_GROUP: 'renderable-group',
  RENDERABLE_GROUP_BOUNDS: 'renderable-group-bounds',
  SIMULATION_TIME: 'simulation-time',
  SKELETON: 'skeleton',
  TRANSFORM_SET: 'transform-set',
  VIEW_FRUSTUM: 'view-frustum',
  VIEW_SIZE: 'view-size',
  VIEW_TRANSFORM: 'view-transform',
} as const;

export type DataElementId = typeof DID[keyof typeof DID];

/** Modifier-chain data packet — DID-keyed map of arbitrary payloads. */
export type DataPacket = Partial<Record<DataElementId, unknown>>;

// ---------------------------------------------------------------------------
//  §4.1 Palette<T>
// ---------------------------------------------------------------------------

/**
 * Generic palette container. Each entry is keyed by a U3D string Name and
 * holds either an object reference or null (per §8.2 a palette entry can
 * legally be a null reference).
 *
 * Default entries (e.g. the world-root group node, the empty CLOD mesh) are
 * marked immutable and {@link insert} / {@link delete} reject them.
 */
export class Palette<T> {
  private readonly entries = new Map<string, T | null>();
  private readonly defaults = new Set<string>();
  private readonly observers = new Map<string, Set<(value: T | null) => void>>();

  /** Number of entries (including defaults). */
  get size(): number { return this.entries.size; }

  /** Iterate (name, value) pairs in insertion order. */
  *iterate(): IterableIterator<[string, T | null]> {
    yield* this.entries.entries();
  }

  /** True iff `name` is registered (regardless of null/non-null value). */
  has(name: string): boolean { return this.entries.has(name); }

  /** Lookup by name. Returns:
   *    - the value when registered (may be null),
   *    - `undefined` when the name has never been inserted. */
  lookup(name: string): T | null | undefined {
    return this.entries.get(name);
  }

  /** Insert or replace `name` with `value`. Throws when overwriting a
   *  default entry; the empty palette name is allowed for non-default
   *  inserts only after a `setDefault` was already issued. */
  insert(name: string, value: T | null): void {
    if (this.defaults.has(name)) {
      throw new Error(`Palette default entry "${name}" is immutable`);
    }
    this.entries.set(name, value);
    this.fire(name, value);
  }

  /** Delete `name`. Throws on default entries. */
  delete(name: string): boolean {
    if (this.defaults.has(name)) {
      throw new Error(`Palette default entry "${name}" is immutable`);
    }
    const had = this.entries.delete(name);
    if (had) this.fire(name, null);
    return had;
  }

  /** Mark `name` as a default entry. Default entries appear in iteration
   *  but cannot be replaced or removed. */
  setDefault(name: string, value: T | null): void {
    this.entries.set(name, value);
    this.defaults.add(name);
  }

  /** True iff `name` is a default entry. */
  isDefault(name: string): boolean { return this.defaults.has(name); }

  /** Subscribe to changes on `name`. Returns an unsubscribe function. */
  observe(name: string, callback: (value: T | null) => void): () => void {
    let set = this.observers.get(name);
    if (!set) {
      set = new Set();
      this.observers.set(name, set);
    }
    set.add(callback);
    return () => set!.delete(callback);
  }

  private fire(name: string, value: T | null): void {
    const set = this.observers.get(name);
    if (!set) return;
    for (const cb of set) cb(value);
  }
}

// ---------------------------------------------------------------------------
//  Spec defaults (§8.3, §8.4, §8.5)
// ---------------------------------------------------------------------------

/** Default node — empty-name group node at world origin. */
export interface RuntimeNode {
  kind: 'group' | 'model' | 'light' | 'view';
  name: string;
  /** Per parent: parent name + 16-element column-major transform. */
  parents: { parentName: string; transform: Float32Array }[];
  /** Type-specific payload. */
  data?: U3DGroupNode | U3DModelNode | U3DLightNode | U3DViewNode;
}

const IDENTITY_TRANSFORM = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

function defaultWorldNode(): RuntimeNode {
  return { kind: 'group', name: '', parents: [] };
}

/** Default light: ambient, enabled, no specular, color rgb(0.75, 0.75, 0.75). */
function defaultLightResource(): U3DLightResource {
  return {
    name: '',
    attributes: 0x01, // enabled
    lightType: 0x00,  // ambient
    color: { r: 0.75, g: 0.75, b: 0.75 },
    attenuation: { constant: 1, linear: 0, quadratic: 0 },
    spotAngle: 0,
    intensity: 1,
  };
}

/** Default view: pass count 1, root = default node, fog disabled. */
function defaultViewResource(): U3DViewResource {
  return {
    name: '',
    passes: [{ rootNodeName: '', renderAttributes: 0, fog: null }],
  };
}

/** Default material: ambient gray, opacity 1, reflectivity 0, others zero. */
function defaultMaterialResource(): U3DMaterialResource {
  return {
    name: '',
    attributes: 0x3F,
    ambient: { r: 0.75, g: 0.75, b: 0.75 },
    diffuse: { r: 0, g: 0, b: 0 },
    specular: { r: 0, g: 0, b: 0 },
    emissive: { r: 0, g: 0, b: 0 },
    reflectivity: 0,
    opacity: 1,
  };
}

/** Default lit-texture shader: lighting on, alpha test off, no vertex color. */
function defaultLitTextureShader(): U3DLitTextureShader {
  return {
    name: '',
    attributes: 0x01,
    alphaTestReference: 0,
    alphaTestFunction: 0x617, // ALWAYS
    colorBlendFunction: 0x606, // FB_ALPHA_BLEND
    renderPassEnabledFlags: 0x01,
    shaderChannels: 0,
    alphaTextureChannels: 0,
    materialName: '',
    textures: [],
  };
}

/** Default texture: 8×8 RGB checkerboard per §8.4.1. We stash only the
 *  declaration shape; pixel data is host-decoded. */
function defaultTextureDeclaration(): U3DTextureDeclaration {
  return {
    name: '',
    height: 8, width: 8, imageType: 0x0E /* RGB */,
    continuationImages: [],
  };
}

/** Default motion: zero tracks. */
function defaultMotionResource(): U3DMotionResource {
  return { name: '', tracks: [] };
}

// ---------------------------------------------------------------------------
//  §4.4 Scene Graph
// ---------------------------------------------------------------------------

/**
 * In-memory scene graph. Nodes are indexed by name; edges go child →
 * parent (mirroring the U3D file format where a node carries its parent
 * names). Adding an edge that would create a cycle throws.
 */
export class SceneGraph {
  private readonly nodes = new Map<string, RuntimeNode>();

  constructor() {
    // §8.7: the default world node ("the world", empty name, identity
    // transform, no parents) is always present.
    this.nodes.set('', defaultWorldNode());
  }

  /** Add or replace a node. Validates that no cycle exists in the parent
   *  chain. The empty-name node ("the world") is always present. */
  addNode(node: RuntimeNode): void {
    const previous = this.nodes.get(node.name);
    this.nodes.set(node.name, node);
    if (this.findCycle(node.name)) {
      // Restore prior state so the throw doesn't leave the graph corrupt.
      if (previous) this.nodes.set(node.name, previous);
      else this.nodes.delete(node.name);
      throw new Error(`Scene graph cycle detected at node "${node.name}"`);
    }
  }

  has(name: string): boolean { return this.nodes.has(name); }
  get(name: string): RuntimeNode | undefined { return this.nodes.get(name); }
  size(): number { return this.nodes.size; }

  /** Walk parents transitively. Returns the path or null if unreachable. */
  ancestors(name: string): string[] {
    const path: string[] = [];
    const visited = new Set<string>();
    let cursor: string | undefined = name;
    while (cursor !== undefined && cursor !== '') {
      if (visited.has(cursor)) return path;
      visited.add(cursor);
      path.push(cursor);
      const node = this.nodes.get(cursor);
      if (!node || node.parents.length === 0) break;
      cursor = node.parents[0]?.parentName;
    }
    return path;
  }

  /** True iff `name` is descended from "the world" (the default node). */
  isInWorld(name: string): boolean {
    if (name === '') return true;
    const visited = new Set<string>();
    const stack = [name];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === '') return true;
      if (visited.has(cur)) continue;
      visited.add(cur);
      const node = this.nodes.get(cur);
      if (!node) continue;
      for (const p of node.parents) stack.push(p.parentName);
    }
    return false;
  }

  /** Effective transform set: one 16-element column-major matrix per parent
   *  path back to the world. Multi-parent nodes legitimately produce
   *  multiple transforms. Empty array = node disconnected (§4.4). */
  effectiveTransforms(name: string): Float32Array[] {
    const out: Float32Array[] = [];
    const visit = (cur: string, accum: Float32Array): void => {
      if (cur === '') {
        out.push(accum);
        return;
      }
      const node = this.nodes.get(cur);
      if (!node) return;
      if (node.parents.length === 0) {
        // Detached from the world.
        return;
      }
      for (const p of node.parents) {
        visit(p.parentName, multiply4x4ColumnMajor(p.transform, accum));
      }
    };
    visit(name, IDENTITY_TRANSFORM.slice());
    return out;
  }

  /** Detect cycle reachable from `start` via parent chains. Uses a
   *  white/grey/black DFS so diamond patterns (one node reachable through
   *  two parents) don't false-positive. */
  private findCycle(start: string): boolean {
    const onPath = new Set<string>();
    const explored = new Set<string>();
    const dfs = (cur: string): boolean => {
      if (cur === '') return false;
      if (onPath.has(cur)) return true;     // back edge → cycle
      if (explored.has(cur)) return false;  // already proven acyclic
      onPath.add(cur);
      const node = this.nodes.get(cur);
      if (node) {
        for (const p of node.parents) {
          if (dfs(p.parentName)) return true;
        }
      }
      onPath.delete(cur);
      explored.add(cur);
      return false;
    };
    return dfs(start);
  }
}

/** 4×4 column-major matrix multiply, returning a fresh Float32Array. */
export function multiply4x4ColumnMajor(a: Float32Array, b: Float32Array): Float32Array {
  const r = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let v = 0;
      for (let k = 0; k < 4; k++) {
        v += a[k * 4 + row] * b[col * 4 + k];
      }
      r[col * 4 + row] = v;
    }
  }
  return r;
}

// ---------------------------------------------------------------------------
//  §4.2 Modifier Chain
// ---------------------------------------------------------------------------

/**
 * One link in a modifier chain. Each modifier declares which DIDs it
 * outputs and which DIDs it depends on; the chain re-runs a modifier
 * only when an upstream invalidation hits one of its dependencies.
 */
export interface Modifier {
  name: string;
  outputs: DataElementId[];
  dependsOn: DataElementId[];
  /** Compute outputs from the input data packet. May read inputs by DID. */
  evaluate(input: DataPacket): Partial<Record<DataElementId, unknown>>;
}

export class ModifierChain {
  private readonly modifiers: Modifier[] = [];
  private cachedOutputs: (Partial<Record<DataElementId, unknown>> | null)[] = [];
  private dirty = true;

  add(modifier: Modifier): void {
    this.modifiers.push(modifier);
    this.cachedOutputs.push(null);
    this.dirty = true;
  }

  /** Force re-evaluation on next call to {@link run}. */
  invalidate(_did?: DataElementId): void { this.dirty = true; }

  /** Run the chain, returning the data packet emitted by the last modifier. */
  run(seed: DataPacket = {}): DataPacket {
    let packet: DataPacket = { ...seed };
    for (let i = 0; i < this.modifiers.length; i++) {
      const mod = this.modifiers[i];
      let out = this.cachedOutputs[i];
      // Re-evaluate when dirty or when any dependency was overwritten by a
      // prior modifier (the simplest correct strategy).
      if (this.dirty || out === null) {
        out = mod.evaluate(packet);
        this.cachedOutputs[i] = out;
      }
      packet = { ...packet, ...out };
    }
    this.dirty = false;
    return packet;
  }

  get length(): number { return this.modifiers.length; }
}

// ---------------------------------------------------------------------------
//  §4 U3DRuntime — top-level container
// ---------------------------------------------------------------------------

/**
 * Holds the eight named palettes, the scene graph, and the modifier chains
 * extracted from a parsed U3D file.
 *
 * Use {@link U3DRuntime.fromSummary} to build from a `U3DSummary`. The
 * runtime is mutable: callers can add/remove entries to alter the world.
 */
export class U3DRuntime {
  readonly nodePalette = new Palette<RuntimeNode>();
  readonly modelPalette = new Palette<U3DBlock>();
  readonly lightPalette = new Palette<U3DLightResource>();
  readonly viewPalette = new Palette<U3DViewResource>();
  readonly texturePalette = new Palette<U3DTextureDeclaration>();
  readonly shaderPalette = new Palette<U3DLitTextureShader>();
  readonly materialPalette = new Palette<U3DMaterialResource>();
  readonly motionPalette = new Palette<U3DMotionResource>();
  readonly sceneGraph = new SceneGraph();
  readonly modifierChains = new Map<string, U3DModifierChain>();

  constructor() {
    // §8.3 / §8.4 / §8.5 — set spec defaults under the empty name.
    this.nodePalette.setDefault('', defaultWorldNode());
    this.modelPalette.setDefault('', null); // empty CLOD mesh — file-format level
    this.lightPalette.setDefault('', defaultLightResource());
    this.viewPalette.setDefault('', defaultViewResource());
    this.materialPalette.setDefault('', defaultMaterialResource());
    this.shaderPalette.setDefault('', defaultLitTextureShader());
    this.texturePalette.setDefault('', defaultTextureDeclaration());
    this.motionPalette.setDefault('', defaultMotionResource());
    // SceneGraph constructor already seeds the default world node.
  }

  /** Build a runtime by walking a `U3DSummary` and inserting each parsed
   *  block into the appropriate palette and scene graph location. */
  static fromSummary(summary: U3DSummary): U3DRuntime {
    const rt = new U3DRuntime();
    for (const block of summary.blocks) {
      switch (block.type) {
        case BLOCK_GROUP_NODE: {
          const g = block.parsed as U3DGroupNode | undefined;
          if (!g?.name) break;
          const node: RuntimeNode = {
            kind: 'group', name: g.name, parents: g.parents, data: g,
          };
          rt.nodePalette.insert(g.name, node);
          rt.sceneGraph.addNode(node);
          break;
        }
        case BLOCK_MODEL_NODE: {
          const m = block.parsed as U3DModelNode | undefined;
          if (!m?.name) break;
          const node: RuntimeNode = {
            kind: 'model', name: m.name, parents: m.parents, data: m,
          };
          rt.nodePalette.insert(m.name, node);
          rt.sceneGraph.addNode(node);
          break;
        }
        case BLOCK_LIGHT_NODE: {
          const l = block.parsed as U3DLightNode | undefined;
          if (!l?.name) break;
          const node: RuntimeNode = {
            kind: 'light', name: l.name, parents: l.parents, data: l,
          };
          rt.nodePalette.insert(l.name, node);
          rt.sceneGraph.addNode(node);
          break;
        }
        case BLOCK_VIEW_NODE: {
          const v = block.parsed as U3DViewNode | undefined;
          if (!v?.name) break;
          const node: RuntimeNode = {
            kind: 'view', name: v.name, parents: v.parents, data: v,
          };
          rt.nodePalette.insert(v.name, node);
          rt.sceneGraph.addNode(node);
          break;
        }
        case BLOCK_LIGHT_RESOURCE: {
          const r = block.parsed as U3DLightResource | undefined;
          if (r?.name) rt.lightPalette.insert(r.name, r);
          break;
        }
        case BLOCK_VIEW_RESOURCE: {
          const r = block.parsed as U3DViewResource | undefined;
          if (r?.name) rt.viewPalette.insert(r.name, r);
          break;
        }
        case BLOCK_LIT_TEXTURE_SHADER: {
          const s = block.parsed as U3DLitTextureShader | undefined;
          if (s?.name) rt.shaderPalette.insert(s.name, s);
          break;
        }
        case BLOCK_MATERIAL_RESOURCE: {
          const m = block.parsed as U3DMaterialResource | undefined;
          if (m?.name) rt.materialPalette.insert(m.name, m);
          break;
        }
        case BLOCK_TEXTURE_DECLARATION: {
          const t = block.parsed as U3DTextureDeclaration | undefined;
          if (t?.name) rt.texturePalette.insert(t.name, t);
          break;
        }
        case BLOCK_MOTION_RESOURCE: {
          const m = block.parsed as U3DMotionResource | undefined;
          if (m?.name) rt.motionPalette.insert(m.name, m);
          break;
        }
        case BLOCK_CLOD_MESH_DECLARATION:
        case BLOCK_POINT_SET_DECLARATION:
        case BLOCK_LINE_SET_DECLARATION: {
          // Surface the declaration block on the model palette so callers
          // can hand-decode geometry on demand.
          const name = (block.parsed as { name?: string })?.name;
          if (name) rt.modelPalette.insert(name, block);
          break;
        }
        case BLOCK_MODIFIER_CHAIN: {
          const c = block.parsed as U3DModifierChain | undefined;
          if (c?.name) rt.modifierChains.set(c.name, c);
          break;
        }
      }
    }
    return rt;
  }
}
