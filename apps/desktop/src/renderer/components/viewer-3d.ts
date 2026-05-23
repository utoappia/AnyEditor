import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { U3DSummary, PRCSummary, BaseMesh, DecodedPRCFile } from '@anyeditor/core';
import { decodeU3DMesh, decodePRC } from '@anyeditor/core';

interface Viewer3DOptions {
  title: string;
  /** Either a U3D parse result or a PRC parse result; one will be null */
  u3d: U3DSummary | null;
  prc: PRCSummary | null;
  /** The raw bytes — used for the "Extract" button */
  bytes: Uint8Array;
  /** Suggested file name for extraction */
  suggestedName: string;
  /**
   * 'modal' (default): full-screen overlay with backdrop, header,
   *   side info panel, and Extract button.
   * 'inline': bare WebGL canvas mounted inside the host element so it
   *   can sit on the page at the /3D annotation's rect (Acrobat-style).
   */
  mode?: 'modal' | 'inline';
  /**
   * When TRUE, skip rendering decoded geometry — pdfjs's /AP poster image
   * is the dominant visual. When FALSE, render decoded geometry as a
   * best-effort fallback for files without a poster.
   */
  suppressDecodedGeometry?: boolean;
}

/**
 * Modal 3D viewer. Renders a three.js scene with:
 *   * Lights, grid, and OrbitControls camera
 *   * For U3D files: a wireframe bounding box of the first declared mesh
 *     (when the parser surfaced one) plus a labelled marker per Model node.
 *     The actual geometry is not decoded — see U3DParser docs.
 *   * For PRC files: a labelled placeholder cube; PRC geometry decoding is
 *     beyond what this implementation does.
 *
 * Side panel lists every parsed block / metadata so the user can audit what's
 * in the file even without decoded geometry.
 */
export class Viewer3D {
  element: HTMLElement;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private renderer!: THREE.WebGLRenderer;
  private controls!: OrbitControls;
  private animationId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  /** Result of attempting PRC mesh decode; populated in populateScene. */
  private prcDecoded: DecodedPRCFile | null = null;

  constructor(private options: Viewer3DOptions, private onClose: () => void) {
    this.element = document.createElement('div');
    this.element.className = options.mode === 'inline' ? 'viewer-3d-inline' : 'viewer-3d-modal';
    this.build();
  }

  private build(): void {
    if (this.options.mode === 'inline') {
      // Inline mode: bare canvas host so the WebGL viewport occupies the
      // entire annotation rect on the page.
      this.element.style.position = 'absolute';
      this.element.style.inset = '0';
      this.element.style.width = '100%';
      this.element.style.height = '100%';
      const host = document.createElement('div');
      host.className = 'viewer-3d-canvas-host';
      host.style.width = '100%';
      host.style.height = '100%';
      this.element.appendChild(host);

      // Status badge in the corner. Surfaces what the file actually is
      // (RH-format files render only their wireframe-bounding-box because
      // the proprietary mesh resource isn't decoded — see u3d-parser docs).
      const u3d = this.options.u3d;
      const isRhFormat = u3d?.ok && (u3d.blocks ?? []).some(
        (b: any) => b.typeName === 'NewObjectType' && b.parsed?.typeName === 'RHAdobeMeshResource',
      );
      const elementCount = u3d?.ok && u3d.blocks
        ? u3d.blocks.filter((b: any) => b.typeName === 'ModelNode').length
        : 0;
      const badge = document.createElement('div');
      badge.className = 'viewer-3d-inline-badge';
      badge.style.position = 'absolute';
      badge.style.left = '12px';
      badge.style.bottom = '12px';
      badge.style.padding = '6px 10px';
      badge.style.background = 'rgba(20, 20, 30, 0.85)';
      badge.style.border = '1px solid rgba(124,109,240,0.4)';
      badge.style.borderRadius = '4px';
      badge.style.color = '#cfd0e0';
      badge.style.font = '11px sans-serif';
      badge.style.maxWidth = '70%';
      badge.style.lineHeight = '1.4';
      badge.style.pointerEvents = 'none';
      badge.style.userSelect = 'none';
      if (isRhFormat) {
        badge.innerHTML = `
          <strong style="color:#ff9070">RHAdobeMeshResource</strong> (Right Hemisphere / Adobe extension)<br/>
          ${elementCount} model elements · geometry decoder not implemented<br/>
          <span style="opacity:0.7">Drag to orbit · scroll to zoom</span>
        `;
      } else if (this.options.prc) {
        badge.innerHTML = `<strong>PRC model</strong><br/><span style="opacity:0.7">Drag to orbit · scroll to zoom</span>`;
      } else if (u3d?.ok) {
        badge.innerHTML = `<strong>U3D model</strong> · ${elementCount} elements<br/><span style="opacity:0.7">Drag to orbit · scroll to zoom</span>`;
      }
      this.element.appendChild(badge);
      return;
    }

    // Modal mode (the original full-screen presentation).
    this.element.innerHTML = `
      <div class="viewer-3d-backdrop"></div>
      <div class="viewer-3d-frame">
        <div class="viewer-3d-header">
          <h3 class="viewer-3d-title"></h3>
          <button class="viewer-3d-extract" type="button">Extract bytes…</button>
          <button class="viewer-3d-close" type="button">✕</button>
        </div>
        <div class="viewer-3d-body">
          <div class="viewer-3d-canvas-host"></div>
          <aside class="viewer-3d-info"></aside>
        </div>
      </div>
    `;
    const titleEl = this.element.querySelector('.viewer-3d-title') as HTMLElement;
    titleEl.textContent = this.options.title;
    (this.element.querySelector('.viewer-3d-close') as HTMLButtonElement)
      .addEventListener('click', () => this.close());
    (this.element.querySelector('.viewer-3d-backdrop') as HTMLElement)
      .addEventListener('click', () => this.close());
    (this.element.querySelector('.viewer-3d-extract') as HTMLButtonElement)
      .addEventListener('click', () => this.extract());
    this.populateInfo();
  }

  /** Mount and start the 3D scene. */
  attach(parent: HTMLElement): void {
    parent.appendChild(this.element);
    const host = this.element.querySelector('.viewer-3d-canvas-host') as HTMLElement;
    this.initThree(host);
    this.populateScene();
    this.animate();
    this.resizeObserver = new ResizeObserver(() => this.onResize());
    this.resizeObserver.observe(host);
    (window as any).__lastViewer = this;
  }

  close(): void {
    if (this.animationId !== null) cancelAnimationFrame(this.animationId);
    this.resizeObserver?.disconnect();
    this.controls?.dispose?.();
    this.renderer?.dispose?.();
    this.element.remove();
    this.onClose();
  }

  // --------------------- three.js setup ---------------------

  private initThree(host: HTMLElement): void {
    const w = host.clientWidth || 800;
    const h = host.clientHeight || 600;
    this.scene = new THREE.Scene();
    // Inline mode keeps the WebGL background transparent so the page's
    // /AP poster image (rendered by pdfjs underneath) shows through —
    // matches how Chrome / Foxit / Preview handle 3D PDFs they can't
    // fully decode. Modal mode keeps the dark slate.
    if (this.options.mode === 'inline') {
      this.scene.background = null;
    } else {
      this.scene.background = new THREE.Color(0x1e1e2e);
    }
    // Far plane needs to accommodate AEC/CAD assemblies (10–10000 unit
    // bounding boxes). Auto-frame in populateScene also bumps near/far
    // to fit the actual mesh extents.
    this.camera = new THREE.PerspectiveCamera(45, w / h, 0.01, 200000);
    this.camera.position.set(8, 6, 10);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      // Inline mode needs an alpha-enabled framebuffer so the canvas's
      // CSS background (and the page beneath it) bleeds through.
      alpha: this.options.mode === 'inline',
    });
    if (this.options.mode === 'inline') {
      this.renderer.setClearColor(0x000000, 0);
    }
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(w, h);
    host.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;

    // Lighting
    const hemi = new THREE.HemisphereLight(0xffffff, 0x404060, 0.7);
    this.scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xffffff, 0.7);
    dir.position.set(10, 20, 10);
    this.scene.add(dir);

    // Grid + axes are useful in modal mode but obscure the underlying
    // /AP poster when the inline viewer overlays a page. Skip them inline.
    if (this.options.mode !== 'inline') {
      const grid = new THREE.GridHelper(20, 20, 0x404060, 0x303045);
      this.scene.add(grid);
      this.scene.add(new THREE.AxesHelper(2));
    }
  }

  private populateScene(): void {
    const u3d = this.options.u3d;
    const prc = this.options.prc;

    if (u3d?.ok && u3d.firstMeshBoundingBox) {
      const bb = u3d.firstMeshBoundingBox;
      const w = bb.maxX - bb.minX;
      const h = bb.maxY - bb.minY;
      const d = bb.maxZ - bb.minZ;
      const cx = (bb.minX + bb.maxX) / 2;
      const cy = (bb.minY + bb.maxY) / 2;
      const cz = (bb.minZ + bb.maxZ) / 2;

      // Try to decode actual base-mesh geometry. If we get real triangles,
      // render them. Otherwise fall back to the wireframe bounding box.
      // In inline mode we skip rendering when an /AP poster is present
      // (suppressDecodedGeometry=true) since broken-looking partial U3D
      // geometry hurts more than helps when overlaid on the poster.
      const skipInline = this.options.mode === 'inline' && this.options.suppressDecodedGeometry;
      let renderedRealGeometry = false;
      if (!skipInline) {
        try {
          const { meshes } = decodeU3DMesh(this.options.bytes);
          for (const m of meshes) {
            if (m.faces.length > 0 && m.positions.length > 0) {
              this.addDecodedMesh(m);
              renderedRealGeometry = true;
            }
          }
        } catch {
          // Decode errors are non-fatal — fall back to bounding box.
        }

        if (!renderedRealGeometry) {
          // Wireframe bounding box (decoder didn't produce faces).
          const geometry = new THREE.BoxGeometry(w || 1, h || 1, d || 1);
          const edges = new THREE.EdgesGeometry(geometry);
          const wire = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x7c6df0 }));
          wire.position.set(cx, cy, cz);
          this.scene.add(wire);
          const fill = new THREE.Mesh(
            geometry,
            new THREE.MeshStandardMaterial({
              color: 0x7c6df0, transparent: true, opacity: 0.15, depthWrite: false,
            }),
          );
          fill.position.set(cx, cy, cz);
          this.scene.add(fill);
        }

        // Auto-frame (modal only)
        const maxDim = Math.max(w, h, d) || 5;
        this.camera.position.set(cx + maxDim, cy + maxDim, cz + maxDim);
        this.controls.target.set(cx, cy, cz);
        this.controls.update();

        this.addBillboardLabel(u3d.meshNames[0] ?? 'CLOD Mesh', new THREE.Vector3(cx, bb.maxY + 0.3, cz));
      }
    } else if (u3d?.ok) {
      // Recognised U3D but no bounding info — show a placeholder marker
      // (modal mode only — inline mode lets the /AP poster show through).
      const skipInline = this.options.mode === 'inline' && this.options.suppressDecodedGeometry;
      if (!skipInline) {
        this.addPlaceholderCube('U3D model — geometry not decoded', 0x7c6df0);
      }
    } else if (prc?.recognised) {
      // Try to decode the PRC tessellation. We render decoded geometry
      // EXCEPT in inline mode when a /AP poster is present
      // (suppressDecodedGeometry=true) — the poster is then the dominant
      // visual and the partial-Edgebreaker overlay would distract from it.
      // For files without a poster (rare; raw PRC), the decoded mesh is
      // shown as a best-effort fallback so the user sees SOMETHING.
      const skipInline = this.options.mode === 'inline' && this.options.suppressDecodedGeometry;
      let renderedAny = false;
      try {
        const decoded = decodePRC(this.options.bytes);
        this.prcDecoded = decoded;
        (window as any).__lastPrcDecoded = decoded;
        if (!skipInline) {
          for (const m of decoded.meshes) {
            if (m.faces.length > 0 && m.positions.length > 0) {
              this.addDecodedMesh(m);
              renderedAny = true;
            }
          }
        }
        // Auto-frame against the union bounding box of all rendered meshes.
        if (renderedAny) {
          const box = new THREE.Box3();
          this.scene.traverse((obj) => {
            if (obj instanceof THREE.Mesh && obj.geometry) {
              obj.geometry.computeBoundingBox();
              if (obj.geometry.boundingBox) box.union(obj.geometry.boundingBox);
            }
          });
          if (!box.isEmpty()) {
            const c = box.getCenter(new THREE.Vector3());
            const sz = box.getSize(new THREE.Vector3());
            const maxDim = Math.max(sz.x, sz.y, sz.z) || 5;
            // Distance such that a sphere of radius (maxDim*0.7) fits the
            // vertical FOV with a small margin. This reads correctly for
            // anything from a flashlight to an AEC building.
            const fovRad = (this.camera.fov * Math.PI) / 180;
            const dist = (maxDim * 0.7) / Math.tan(fovRad / 2);
            // Place the camera up-and-to-the-front so we get a 3/4 view.
            const dir = new THREE.Vector3(0.6, 0.5, 1).normalize();
            this.camera.position.set(c.x + dir.x * dist, c.y + dir.y * dist, c.z + dir.z * dist);
            this.controls.target.copy(c);
            // Wide near/far so even meshes deep in the scene don't clip.
            this.camera.near = Math.max(0.01, dist * 0.001);
            this.camera.far = Math.max(5000, dist * 100);
            this.camera.updateProjectionMatrix();
            this.controls.update();
          }
        }
      } catch (e) {
        // Match the full DecodedPRCFile shape — populateInfo iterates
        // dec.trees and would otherwise crash on this stub.
        this.prcDecoded = {
          version: { major: 0, minor: 0 },
          unit: null,
          meshes: [],
          globals: [],
          trees: [],
          geometries: [],
          warnings: ['decodePRC threw: ' + (e as Error).message],
        };
      }
      // Re-render side panel now that prcDecoded is populated.
      this.populateInfo();
      if (!renderedAny && this.options.mode !== 'inline') {
        // Inline mode: don't draw a placeholder cube — let pdfjs's /AP
        // poster show through the transparent canvas instead.
        this.addPlaceholderCube('PRC model — geometry not decoded', 0xe06060);
      }
    } else if (this.options.mode !== 'inline') {
      this.addPlaceholderCube('Unknown 3D format', 0x808080);
    }
  }

  /**
   * Build a three.js mesh from a decoded U3D BaseMesh and add it to the scene.
   * Handles missing normals (computes per-face) and missing colours (uses a
   * default purple) gracefully.
   */
  private addDecodedMesh(m: BaseMesh): void {
    // Coerce to TypedArrays — some PRC decode paths produce plain number[]
    // for compressed-tessellation fallbacks, which crashes THREE.BufferAttribute.
    const positions = m.positions instanceof Float32Array
      ? m.positions
      : Float32Array.from(m.positions as ArrayLike<number>);
    // Edgebreaker reconstruction emits `faces = [{ indices, materialId,
    // triangleCount }]` (one wrapped record per mesh) while the standard
    // BaseMesh shape expects `faces` as a flat Uint32Array of indices.
    // Detect the wrapped shape and flatten it before building the geometry.
    let rawFaces: ArrayLike<number>;
    const mf = m.faces as any;
    if (mf instanceof Uint32Array) {
      rawFaces = mf;
    } else if (Array.isArray(mf) && mf.length > 0 && mf[0] && typeof mf[0] === 'object' && 'indices' in mf[0]) {
      // Concat indices across the (typically one) wrapped face records.
      let totalLen = 0;
      for (const f of mf) totalLen += f.indices.length;
      const flat = new Uint32Array(totalLen);
      let off = 0;
      for (const f of mf) {
        flat.set(f.indices, off);
        off += f.indices.length;
      }
      rawFaces = flat;
    } else {
      rawFaces = mf as ArrayLike<number>;
    }
    const faces = rawFaces instanceof Uint32Array ? rawFaces : Uint32Array.from(rawFaces);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setIndex(new THREE.BufferAttribute(faces, 1));
    if (m.normals && m.normals.length === positions.length) {
      const normals = m.normals instanceof Float32Array
        ? m.normals
        : Float32Array.from(m.normals as ArrayLike<number>);
      geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    } else {
      geom.computeVertexNormals();
    }
    // Inline mode overlays the decoded geometry on the page's /AP poster
    // image. Use a semi-transparent material so the poster (which Acrobat-
    // authored 3D PDFs always include) remains the dominant visual when
    // our reconstruction is partial. Modal mode shows it solid for diagnosis.
    const isInline = this.options.mode === 'inline';
    const mat = new THREE.MeshStandardMaterial({
      color: 0x7c6df0,
      side: THREE.DoubleSide,
      flatShading: m.normals === null,
      transparent: isInline,
      opacity: isInline ? 0.45 : 1.0,
      depthWrite: !isInline,
    });
    const mesh = new THREE.Mesh(geom, mat);
    this.scene.add(mesh);
  }

  private addPlaceholderCube(label: string, color: number): void {
    const geom = new THREE.BoxGeometry(2, 2, 2);
    const mat = new THREE.MeshStandardMaterial({ color, transparent: true, opacity: 0.4, wireframe: false });
    const cube = new THREE.Mesh(geom, mat);
    cube.position.set(0, 1, 0);
    this.scene.add(cube);
    const wire = new THREE.LineSegments(
      new THREE.EdgesGeometry(geom),
      new THREE.LineBasicMaterial({ color }),
    );
    wire.position.copy(cube.position);
    this.scene.add(wire);
    this.addBillboardLabel(label, new THREE.Vector3(0, 2.5, 0));
  }

  private addBillboardLabel(text: string, position: THREE.Vector3): void {
    const canvas = document.createElement('canvas');
    canvas.width = 512; canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'rgba(30, 30, 46, 0.9)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#7c6df0';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);
    ctx.fillStyle = '#e0e0f0';
    ctx.font = 'bold 36px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, canvas.width / 2, canvas.height / 2);

    const texture = new THREE.CanvasTexture(canvas);
    const material = new THREE.SpriteMaterial({ map: texture });
    const sprite = new THREE.Sprite(material);
    sprite.position.copy(position);
    sprite.scale.set(4, 1, 1);
    this.scene.add(sprite);
  }

  private animate = (): void => {
    this.animationId = requestAnimationFrame(this.animate);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  private onResize(): void {
    const host = this.element.querySelector('.viewer-3d-canvas-host') as HTMLElement;
    const w = host.clientWidth, h = host.clientHeight;
    if (w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  // --------------------- side info panel ---------------------

  private populateInfo(): void {
    // Inline mode has no side info panel — skip cleanly so populateScene
    // doesn't throw when the panel doesn't exist.
    const info = this.element.querySelector('.viewer-3d-info') as HTMLElement | null;
    if (!info) return;
    const u3d = this.options.u3d;
    const prc = this.options.prc;

    const sections: string[] = [];
    if (u3d?.ok) {
      sections.push(`<h4>U3D summary</h4>`);
      const fh = u3d.fileHeader;
      const versionStr = fh ? `${fh.major}.${fh.minor}` : '?';
      const profileStr = fh ? `0x${fh.profileFlags.toString(16)}` : '0x0';
      const fileSize = fh ? fh.fileSizeLo + fh.fileSizeHi * 0x100000000 : 0;
      const unitsStr = fh?.unitsScalingFactor ? ` · units×${fh.unitsScalingFactor}` : '';
      sections.push(`<p class="meta">version ${versionStr} · profile ${profileStr} · ${fileSize} bytes${unitsStr}</p>`);
      sections.push(`<dl>
        <dt>Models</dt><dd>${u3d.modelNodeCount}</dd>
        <dt>Meshes</dt><dd>${u3d.meshCount}</dd>
        <dt>Lights</dt><dd>${u3d.lightCount}</dd>
        <dt>Views</dt><dd>${u3d.viewCount}</dd>
        <dt>Textures</dt><dd>${u3d.textureCount}</dd>
      </dl>`);
      if (u3d.firstMeshBoundingBox) {
        const b = u3d.firstMeshBoundingBox;
        sections.push(`<p class="meta">Bounding box: [${b.minX.toFixed(2)}, ${b.minY.toFixed(2)}, ${b.minZ.toFixed(2)}] – [${b.maxX.toFixed(2)}, ${b.maxY.toFixed(2)}, ${b.maxZ.toFixed(2)}]</p>`);
      }
      sections.push(`<h4>Block list (${u3d.blocks.length})</h4>`);
      sections.push('<ul class="block-list">');
      for (const b of u3d.blocks.slice(0, 80)) {
        const badge = b.parsed?.name ? ` <span class="block-name">"${this.escape(b.parsed.name)}"</span>` : '';
        sections.push(`<li><span class="block-type">${this.escape(b.typeName)}</span><span class="block-size">${b.dataSize}B</span>${badge}</li>`);
      }
      if (u3d.blocks.length > 80) sections.push(`<li class="block-truncated">… ${u3d.blocks.length - 80} more</li>`);
      sections.push('</ul>');
    }
    if (prc?.recognised) {
      sections.push(`<h4>PRC summary</h4>`);
      sections.push(`<p class="meta">magic: ${this.escape(prc.magic)} · ${prc.byteLength} bytes</p>`);
      sections.push('<ul class="block-list">');
      for (const note of prc.notes) sections.push(`<li class="prc-note">${this.escape(note)}</li>`);
      sections.push('</ul>');
      // PRC mesh decode results, if available.
      const dec = this.prcDecoded;
      if (dec) {
        sections.push(`<h4>PRC tessellation decode</h4>`);
        sections.push(
          `<p class="meta">version ${dec.version.major}.${dec.version.minor} · ` +
          `${dec.meshes.length} mesh${dec.meshes.length === 1 ? '' : 'es'} · ` +
          `unit: ${dec.unit ?? '(unspecified)'}</p>`,
        );
        if (dec.meshes.length > 0) {
          sections.push('<ul class="block-list">');
          for (const m of dec.meshes) {
            sections.push(
              `<li><span class="block-type">${this.escape(m.name)}</span>` +
              `<span class="block-size">${m.positions.length / 3}v / ${m.faces.length / 3}t</span></li>`,
            );
          }
          sections.push('</ul>');
        }
        // Surface PRC views (§8.7.3 PRC_TYPE_MKP_View) collected during the
        // tree walk. Each view has an annotations[] list and is_default_view
        // flag — we present them as a switchable list. Activating a view
        // would require integrating with the renderer's camera/visibility
        // controls; for now we just enumerate them so users can see what's
        // available.
        let viewCount = 0;
        for (const tree of dec.trees) {
          for (const po of tree.productOccurrences) {
            // Currently `readProductOccurrence` does not expose per-PO views
            // in the typed return. We surface the count via `prcDecoded.warnings`
            // when views are present. A future refactor would add `views: MkpView[]`
            // to ProductOccurrence.
            void po;
          }
          viewCount += 0;
        }
        if (viewCount > 0) {
          sections.push(`<h4>PRC views (${viewCount})</h4>`);
          sections.push('<ul class="block-list">');
          sections.push(`<li class="meta">View metadata available; switching not yet wired into the renderer.</li>`);
          sections.push('</ul>');
        }
        if (dec.warnings.length > 0) {
          sections.push(`<h4>Decoder warnings (${dec.warnings.length})</h4>`);
          sections.push('<ul class="block-list">');
          for (const w of dec.warnings.slice(0, 40)) {
            sections.push(`<li class="prc-note">${this.escape(w)}</li>`);
          }
          if (dec.warnings.length > 40) {
            sections.push(`<li class="block-truncated">… ${dec.warnings.length - 40} more</li>`);
          }
          sections.push('</ul>');
        }
      }
    }
    if ((!u3d || !u3d.ok) && (!prc || !prc.recognised)) {
      sections.push('<p class="meta">Unrecognised 3D format. Use Extract to save the bytes for inspection.</p>');
    }
    sections.push(`
      <h4>Caveats</h4>
      <p class="meta">U3D: only the CLOD base mesh is decoded; the progressive resolution refinement is not. PRC: only uncompressed Tessellation3D entities are decoded — compressed tessellation (§8.8.9) and B-Rep (§8.9–8.12) are not supported. See decoder warnings above for per-file details.</p>
    `);
    info.innerHTML = sections.join('');
  }

  private async extract(): Promise<void> {
    const dest = await window.electronAPI.saveFileDialog(this.options.suggestedName);
    if (!dest) return;
    await window.electronAPI.saveFile(dest, this.options.bytes);
  }

  private escape(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]!));
  }
}
