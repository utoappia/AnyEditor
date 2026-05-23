# 3D PDF — PRC and U3D

PDF 2.0 supports embedded 3D models as `/3D` annotations. Two
container formats are defined:

- **U3D** — Universal 3D, ECMA-363. Older, simpler. Subset of MPEG-4 BIFS.
- **PRC** — Product Representation Compact, ISO 14739-1:2014. Newer,
  designed for CAD interchange. Supports BRep (boundary
  representation — exact NURBS surfaces) + tessellation (triangle
  meshes).

AnyEditor parses both, can extract models to disk, and renders them
in an inline viewer via Three.js. Read-only — we don't author 3D
content, only consume.

## Parsers

`packages/core/src/3d/`:

### U3D — 8 files

| File | Purpose |
|---|---|
| `u3d-parser.ts` | Block-by-block parser, builds a U3D context |
| `u3d-bitstream.ts` | Bit-level reader (U3D uses unaligned bit fields) |
| `u3d-clod-decoder.ts` | CLOD (continuous level-of-detail) chain decoding |
| `u3d-progressive.ts` | Progressive mesh refinement |
| `u3d-runtime.ts` | Render-time geometry assembly |
| `u3d-freeform.ts` | NURBS / Bézier surface decoding |
| `u3d-types.ts` | Block types + structures |
| `u3d-tests.ts` | Test harness that walks `__fixtures__/u3d-samples/*.u3d` |

The 21 sample files in `__fixtures__/u3d-samples/` are stable
fixtures used by `u3d-tests.ts`. Real-world coverage:

- `box.u3d`, `simpleBox.u3d` — minimal meshes
- `box_base.u3d`, `box_2shaders.u3d`, `box_ba.u3d`, `box_ga.u3d`,
  `box_va.u3d` — base, ambient, vertex/color attribute variants
- `ColorChannels.u3d`, `VertexColor.u3d` — per-vertex / per-channel
  color
- `FileRefTest_*.u3d` — external file references (discard vs replace)
- `lineset.u3d`, `pointset.u3d` — non-triangular geometry
- `metadata.u3d` — metadata blocks
- `multiparent_anim.u3d` — skeleton with shared joints
- `shading2.u3d` — shader modifier chains
- `sphere_ta_subdivmod.u3d` — subdivision modifier
- `surface.u3d` — NURBS surface
- `views.u3d` — saved camera views

### PRC — 19 files

| File | Purpose |
|---|---|
| `prc-parser.ts` | Top-level parser, walks file-structure sections |
| `prc-decoder.ts` | High-level entry: parse + tessellate + return mesh |
| `prc-schema.ts` | Type definitions for PRC objects |
| `prc-fs-sections.ts` | Globals / Tree / Tessellation / Geometry sections |
| `prc-huffman.ts` | Huffman tree + lookup |
| `prc-acofdoe.ts` | acofdoe (adaptive coding for floats and doubles) |
| `prc-acofdoe-table.ts` | acofdoe lookup tables |
| `prc-math.ts` | Vector/matrix helpers |
| `prc-entities.ts` | Geometry, topology, markup entity definitions |
| `prc-entity-writers.ts` | Per-entity serializers (for round-trip tests) |
| `prc-evaluate.ts` | Evaluate a parameterised entity (curve, surface) at a point |
| `prc-curves.ts` | All curve types (line, circle, NURBS, etc.) |
| `prc-surfaces.ts` | All surface types (plane, sphere, NURBS, blend, etc.) |
| `prc-surfaces-shared.ts` | Shared surface state |
| `prc-topology.ts` | BRep topology (edge, face, shell, region) |
| `prc-brep-compressed.ts` | Compressed BRep decoding |
| `prc-brep-tessellator.ts` | BRep → triangle-mesh tessellator |
| `prc-tess-compressed.ts` | Compressed-tessellation decoding |
| `prc-tess-markup.ts` | Markup (annotations on the 3D model) |
| `prc-writer.ts` | Encoder (mostly for round-trip testing) |

### What "acofdoe" is

PRC's adaptive coding scheme for floats and doubles. Compact bit
representation chosen per-block based on the data's value range and
precision needs. The 2026-05-02 fix for real-world PRC files (the
"acofdoe Huffman doubles" entry in the memory) added support for the
double-precision variant.

## Reading from a PDF

`PRCParser.parse(bytes)` / `U3DParser.parse(bytes)` return:

```ts
{
  ok: boolean,
  mesh?: { vertices: number[], indices: number[], normals?: number[], colors?: number[] },
  markup?: Array<{ type, geometry, color, label }>,
  views?: Array<{ name, camera }>,
  metadata?: Record<string, string>,
  diagnostics?: string[],
}
```

Both parsers are designed to gracefully degrade — if a block fails
to parse, the parser continues and adds a diagnostic instead of
crashing.

## In-app flow

1. `FeatureDetector.detect()` walks the loaded PDF for /3D annotations.
   Each `/3D` annot's `/3DD` is the data stream — U3D or PRC bytes.
2. For each detected model, App pre-parses via the appropriate parser:
   ```ts
   if (m.modelKind === 'U3D') u3d = new U3DParser().parse(m.bytes);
   else if (m.modelKind === 'PRC') prc = new PRCParser().parse(m.bytes);
   ```
3. The parsed model is passed to the viewer:
   `this.viewer.setThreeDModels(enriched)`.
4. When the user clicks a 3D placeholder on the page, the inline 3D
   viewer (`viewer-3d.ts`) mounts a Three.js scene with the parsed
   mesh.

## Inline 3D viewer

`apps/desktop/src/renderer/components/viewer-3d.ts` (the file
isn't currently part of this doc's scope but it's small) creates a
Three.js scene, mesh, lights, orbit controls. The default view comes
from the model's saved views or a fitted-to-bounds camera.

UI affordances:
- Orbit (left-click + drag)
- Pan (right-click + drag, or middle-click)
- Zoom (scroll wheel)
- "Reset view" button
- View selector if the model has `/3DV` entries

## Sidebar — Specialized tab

For files with embedded 3D, the "Specialized" sidebar tab lists each
model with:
- Name + type (U3D / PRC)
- "View" button (mount inline viewer)
- "Extract" button (save the raw `.u3d` or `.prc` bytes to disk)

## Round-trip & writers

`prc-writer.ts` / U3D round-trip support exists primarily for
parser-correctness testing — encode our parsed structures back to
bytes and diff against the source. Not used in the main app today
but documents the spec coverage.

## Known limits

- PRC's *exact* BRep rendering (NURBS surfaces evaluated at high
  precision) goes through the tessellator before rendering — we
  don't have a real-time surface evaluator that could be used for
  cross-section / measurement at exact precision. The tessellated
  mesh is what Three.js renders.
- U3D's animation tracks (`multiparent_anim.u3d`) are parsed but the
  viewer doesn't expose playback controls.
- Adobe-specific extensions (Acrobat's `/3D` activation logic with
  embedded JavaScript) aren't fully implemented — activation
  triggers fire but interactive walkthroughs aren't supported.
- Markup (PMI — Product Manufacturing Information: dimensions,
  GD&T, surface finish callouts) is parsed but the inline viewer
  doesn't render labelled callouts.

## Reference standards

- **U3D** — ECMA-363, 4th edition (June 2007). Universal 3D file
  format, originally drafted by the 3D Industry Forum.
- **PRC** — ISO 14739-1:2014. Product Representation Compact, a
  compact 3D format designed for engineering / CAD interchange.

Both are public standards — search the names to find current PDFs.
