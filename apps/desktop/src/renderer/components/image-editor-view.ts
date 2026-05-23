import type { EditorView } from './editor-view';

/**
 * Minimal image viewer — proof that the {@link EditorView} contract
 * accommodates non-PDF formats. Renders an `<img>` inside a pan/zoom
 * shell with a footer for zoom controls. No edits, no managers, no
 * dependency on the App.
 *
 * Add new image extensions by listing them in
 * {@link IMAGE_EXTENSIONS}; everything else is self-contained.
 */

export const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg']);

interface ImageSnapshot {
  scale?: number;
  scrollLeft?: number;
  scrollTop?: number;
}

export class ImageEditorView implements EditorView {
  element: HTMLElement;
  readonly fileName: string;
  readonly filePath?: string;

  private scroll: HTMLElement;
  private img: HTMLImageElement;
  private footer: HTMLElement;
  private zoomLabel: HTMLElement;
  private scale = 1;
  private objectUrl: string | null = null;
  private disposed = false;

  constructor(opts: { fileName: string; filePath?: string }) {
    this.fileName = opts.fileName;
    this.filePath = opts.filePath;

    this.element = document.createElement('div');
    this.element.className = 'image-editor-view';
    // Lay out as a column: image scroll area on top, zoom bar below.
    this.element.style.display = 'flex';
    this.element.style.flexDirection = 'column';
    this.element.style.flex = '1';
    this.element.style.minHeight = '0';
    this.element.style.background = '#1a1a1a';

    this.scroll = document.createElement('div');
    this.scroll.className = 'image-editor-scroll';
    this.scroll.style.flex = '1';
    this.scroll.style.overflow = 'auto';
    this.scroll.style.display = 'flex';
    this.scroll.style.alignItems = 'center';
    this.scroll.style.justifyContent = 'center';
    this.scroll.style.padding = '24px';
    this.element.appendChild(this.scroll);

    this.img = document.createElement('img');
    this.img.style.transformOrigin = 'center center';
    this.img.style.transition = 'transform 0.12s ease-out';
    this.img.style.maxWidth = 'none';
    this.img.style.boxShadow = '0 8px 32px rgba(0,0,0,0.5)';
    this.scroll.appendChild(this.img);

    this.footer = document.createElement('div');
    this.footer.className = 'image-editor-footer';
    this.footer.style.display = 'flex';
    this.footer.style.alignItems = 'center';
    this.footer.style.justifyContent = 'flex-end';
    this.footer.style.gap = '6px';
    this.footer.style.padding = '4px 12px';
    this.footer.style.borderTop = '1px solid #2c2c2c';
    this.footer.style.fontSize = '12px';
    this.footer.style.color = '#aaa';

    const mkBtn = (label: string, fn: () => void) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.className = 'toolbar-btn';
      b.style.padding = '2px 8px';
      b.addEventListener('click', fn);
      return b;
    };
    this.footer.appendChild(mkBtn('−', () => this.setScale(this.scale * 0.8)));
    this.zoomLabel = document.createElement('span');
    this.zoomLabel.textContent = '100%';
    this.zoomLabel.style.minWidth = '48px';
    this.zoomLabel.style.textAlign = 'center';
    this.footer.appendChild(this.zoomLabel);
    this.footer.appendChild(mkBtn('+', () => this.setScale(this.scale * 1.25)));
    this.footer.appendChild(mkBtn('Fit', () => this.fitToScreen()));
    this.footer.appendChild(mkBtn('1:1', () => this.setScale(1)));
    this.element.appendChild(this.footer);
  }

  getDisplayName(): string {
    return this.fileName;
  }

  getBytes(): Uint8Array {
    return this.lastBytes ?? new Uint8Array(0);
  }

  isDirty(): boolean {
    return false;
  }

  getSnapshot(): ImageSnapshot {
    return {
      scale: this.scale,
      scrollLeft: this.scroll.scrollLeft,
      scrollTop: this.scroll.scrollTop,
    };
  }

  applySnapshot(snapshot: unknown): void {
    if (!snapshot || typeof snapshot !== 'object') return;
    const s = snapshot as ImageSnapshot;
    if (typeof s.scale === 'number') this.setScale(s.scale);
    // Defer scroll restore until the image has laid out.
    if (this.img.complete) {
      this.restoreScroll(s);
    } else {
      this.img.addEventListener('load', () => this.restoreScroll(s), { once: true });
    }
  }

  private restoreScroll(s: ImageSnapshot): void {
    if (typeof s.scrollLeft === 'number') this.scroll.scrollLeft = s.scrollLeft;
    if (typeof s.scrollTop === 'number') this.scroll.scrollTop = s.scrollTop;
  }

  private lastBytes: Uint8Array | null = null;

  async load(bytes: Uint8Array): Promise<void> {
    this.lastBytes = bytes;
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    const ext = this.fileName.split('.').pop()?.toLowerCase() ?? '';
    const mime = ext === 'svg' ? 'image/svg+xml'
      : ext === 'jpg' ? 'image/jpeg'
      : `image/${ext || 'png'}`;
    // Copy into a fresh ArrayBuffer so Blob doesn't pin the original
    // Uint8Array (which may share memory across IPC handlers).
    const ab = bytes.slice().buffer;
    const blob = new Blob([ab], { type: mime });
    this.objectUrl = URL.createObjectURL(blob);
    this.img.src = this.objectUrl;
    await new Promise<void>((resolve, reject) => {
      this.img.onload = () => resolve();
      this.img.onerror = () => reject(new Error(`Could not decode image: ${this.fileName}`));
    });
    this.fitToScreen();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.element.remove();
  }

  // ---- Optional EditorView commands ----

  zoomIn(): void { this.setScale(this.scale * 1.25); }
  zoomOut(): void { this.setScale(this.scale * 0.8); }
  setZoom(scale: number): void { this.setScale(scale); }
  fitWidth(): void { this.fitToScreen(); }
  fitPage(): void { this.fitToScreen(); }

  private setScale(s: number): void {
    this.scale = Math.max(0.05, Math.min(20, s));
    this.img.style.transform = `scale(${this.scale})`;
    this.zoomLabel.textContent = `${Math.round(this.scale * 100)}%`;
  }

  private fitToScreen(): void {
    if (!this.img.naturalWidth || !this.img.naturalHeight) return;
    const availW = this.scroll.clientWidth - 48;
    const availH = this.scroll.clientHeight - 48;
    if (availW <= 0 || availH <= 0) return;
    const fit = Math.min(availW / this.img.naturalWidth, availH / this.img.naturalHeight, 1);
    this.setScale(fit);
  }
}
