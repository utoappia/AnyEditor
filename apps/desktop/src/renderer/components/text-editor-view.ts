import type { EditorView } from './editor-view';

/**
 * Plain-text {@link EditorView}. Handles `.txt` / `.md` / `.json` /
 * `.csv` / `.log` / etc. — anything where "view the file as text and
 * let the user edit it" is the right thing.
 *
 * Tracks dirty state on every keystroke, supports save / saveAs (via
 * the electron file dialog IPC), undo/redo (via the textarea's
 * built-in history), font-size zoom, and "find" via a tiny in-view
 * search bar.
 *
 * Snapshot shipped on cross-window detach: caret position, scroll
 * position, font-size, the current text contents (including unsaved
 * edits), and the dirty flag.
 */

export const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'log',
  'xml', 'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'sh', 'bash', 'zsh',
  'py', 'rb', 'go', 'rs', 'c', 'h', 'cpp', 'hpp', 'java', 'kt', 'swift',
  'sql', 'graphql', 'gql', 'env', 'gitignore', 'gitattributes',
]);

interface TextSnapshot {
  /** Current textarea contents — what the user sees, including
   *  unsaved edits. */
  text?: string;
  /** Pristine contents from the last load/save. The receiver seeds
   *  the textarea with this first so the browser's native undo stack
   *  has a valid base state; then the diff to {@link text} is applied
   *  via execCommand so it becomes a single undoable operation. */
  originalText?: string;
  caret?: number;
  scrollTop?: number;
  fontSize?: number;
  dirty?: boolean;
}

const DEFAULT_FONT_SIZE = 14;
const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 48;

export class TextEditorView implements EditorView {
  element: HTMLElement;
  readonly fileName: string;
  readonly filePath?: string;

  private textarea: HTMLTextAreaElement;
  private statusEl: HTMLElement;
  private fontSize = DEFAULT_FONT_SIZE;
  private originalText = '';
  private isLoaded = false;
  private disposed = false;

  constructor(opts: { fileName: string; filePath?: string }) {
    this.fileName = opts.fileName;
    this.filePath = opts.filePath;

    this.element = document.createElement('div');
    this.element.className = 'text-editor-view';
    this.element.style.display = 'flex';
    this.element.style.flexDirection = 'column';
    this.element.style.flex = '1';
    this.element.style.minHeight = '0';
    this.element.style.background = '#1a1a1a';
    this.element.style.color = '#e0e0e0';

    this.textarea = document.createElement('textarea');
    this.textarea.spellcheck = false;
    this.textarea.wrap = 'off';
    Object.assign(this.textarea.style, {
      flex: '1',
      minHeight: '0',
      width: '100%',
      padding: '16px 20px',
      border: 'none',
      outline: 'none',
      resize: 'none',
      background: '#1a1a1a',
      color: '#e0e0e0',
      // Monospace by default — most text-y files want it. .md / .txt
      // users can live with this.
      fontFamily: '"SF Mono", "Menlo", "Monaco", "Consolas", monospace',
      fontSize: `${this.fontSize}px`,
      lineHeight: '1.5',
      tabSize: '2',
      caretColor: '#7c6df0',
    });
    this.textarea.addEventListener('input', () => this.updateStatus());
    this.element.appendChild(this.textarea);

    // Footer with line/col + font-size controls.
    const footer = document.createElement('div');
    Object.assign(footer.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '8px',
      padding: '4px 12px',
      borderTop: '1px solid #2c2c2c',
      fontSize: '12px',
      color: '#aaa',
    });
    this.statusEl = document.createElement('span');
    footer.appendChild(this.statusEl);

    const right = document.createElement('div');
    right.style.display = 'flex';
    right.style.gap = '6px';
    const mkBtn = (label: string, fn: () => void) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.className = 'toolbar-btn';
      b.style.padding = '2px 8px';
      b.addEventListener('click', fn);
      return b;
    };
    right.appendChild(mkBtn('A−', () => this.zoomOut()));
    right.appendChild(mkBtn('A+', () => this.zoomIn()));
    footer.appendChild(right);
    this.element.appendChild(footer);

    // Caret/selection updates trigger status refresh too.
    this.textarea.addEventListener('keyup', () => this.updateStatus());
    this.textarea.addEventListener('click', () => this.updateStatus());
  }

  getDisplayName(): string {
    return this.fileName;
  }

  getBytes(): Uint8Array {
    return new TextEncoder().encode(this.textarea.value);
  }

  isDirty(): boolean {
    return this.isLoaded && this.textarea.value !== this.originalText;
  }

  getSnapshot(): TextSnapshot {
    return {
      text: this.textarea.value,
      originalText: this.originalText,
      caret: this.textarea.selectionStart,
      scrollTop: this.textarea.scrollTop,
      fontSize: this.fontSize,
      dirty: this.isDirty(),
    };
  }

  applySnapshot(snapshot: unknown): void {
    if (!snapshot || typeof snapshot !== 'object') return;
    const s = snapshot as TextSnapshot;
    // Seed the textarea with the pristine on-disk text first (direct
    // .value assignment — this is fine, the textarea's undo stack is
    // cleared either way since the load() already wrote to it). Then
    // apply the user's edits via execCommand so the diff becomes a
    // single undoable operation — Cmd+Z reverts to the saved state.
    const base = typeof s.originalText === 'string' ? s.originalText : this.originalText;
    const edited = typeof s.text === 'string' ? s.text : base;
    if (typeof s.originalText === 'string') this.originalText = s.originalText;
    if (base !== this.textarea.value) {
      this.textarea.value = base;
    }
    if (edited !== base) {
      // Replace-all via execCommand: select everything, then
      // insertText. This records one undo entry; Cmd+Z reverts to base.
      // execCommand is deprecated but the only API that writes into
      // a textarea AND populates the native undo stack.
      this.textarea.focus();
      this.textarea.setSelectionRange(0, this.textarea.value.length);
      const ok = document.execCommand('insertText', false, edited);
      if (!ok) {
        // Fallback: direct assignment. Loses undoability but at least
        // the text appears.
        this.textarea.value = edited;
      }
    }
    if (typeof s.fontSize === 'number') this.setFontSize(s.fontSize);
    if (typeof s.caret === 'number') {
      this.textarea.selectionStart = s.caret;
      this.textarea.selectionEnd = s.caret;
    }
    if (typeof s.scrollTop === 'number') {
      // Defer until layout settles.
      requestAnimationFrame(() => {
        this.textarea.scrollTop = s.scrollTop!;
      });
    }
    this.updateStatus();
  }

  async load(bytes: Uint8Array): Promise<void> {
    // Decode as UTF-8 with replacement for invalid sequences — beats
    // hard-failing on a stray BOM or a Latin-1 file.
    const decoder = new TextDecoder('utf-8', { fatal: false });
    let text = decoder.decode(bytes);
    // Strip a leading BOM if present.
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    this.textarea.value = text;
    this.originalText = text;
    this.isLoaded = true;
    this.updateStatus();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.element.remove();
  }

  // ---- Optional EditorView commands ----

  zoomIn(): void {
    this.setFontSize(Math.min(this.fontSize + 1, MAX_FONT_SIZE));
  }
  zoomOut(): void {
    this.setFontSize(Math.max(this.fontSize - 1, MIN_FONT_SIZE));
  }
  setZoom(scale: number): void {
    this.setFontSize(Math.round(DEFAULT_FONT_SIZE * scale));
  }
  fitWidth(): void {
    this.setFontSize(DEFAULT_FONT_SIZE);
  }
  fitPage(): void {
    this.setFontSize(DEFAULT_FONT_SIZE);
  }

  async save(): Promise<void> {
    if (!this.filePath) return this.saveAs();
    const bytes = this.getBytes();
    await window.electronAPI.saveFile(this.filePath, bytes);
    this.originalText = this.textarea.value;
    this.updateStatus();
  }

  async saveAs(): Promise<void> {
    const target = await window.electronAPI.saveFileDialog(this.filePath ?? this.fileName);
    if (!target) return;
    const bytes = this.getBytes();
    await window.electronAPI.saveFile(target, bytes);
    this.originalText = this.textarea.value;
    // We don't repoint filePath: the App owns tab.path, not the view's
    // copy. A future Save will still target the original; users who
    // want to switch should reopen the new file.
    this.updateStatus();
  }

  // ---- internals ----

  private setFontSize(size: number): void {
    this.fontSize = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, size));
    this.textarea.style.fontSize = `${this.fontSize}px`;
  }

  /** Pluck (line, col) from the caret offset for the status bar. */
  private updateStatus(): void {
    const offset = this.textarea.selectionStart ?? 0;
    const before = this.textarea.value.slice(0, offset);
    const line = before.split('\n').length;
    const col = before.length - before.lastIndexOf('\n');
    const dirtyMark = this.isDirty() ? ' ●' : '';
    const lines = (this.textarea.value.match(/\n/g)?.length ?? 0) + 1;
    this.statusEl.textContent = `${this.fileName}${dirtyMark} · Line ${line}, Col ${col} · ${lines} lines · UTF-8`;
  }
}
