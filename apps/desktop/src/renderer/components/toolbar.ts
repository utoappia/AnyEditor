interface ToolbarCallbacks {
  onOpen(): void;
  /** Switch to a different open file. */
  onSelectTab?(id: string): void;
  /** Close one open file (click on the tab's ✕). */
  onCloseTab?(id: string): void;
  /** Reorder: move tab `fromId` to be just before `toId`. */
  onReorderTabs?(fromId: string, toId: string): void;
  /** Drop a tab outside the tab strip (e.g. on the desktop) — detach
   *  it into a new window at the given screen coordinates. */
  onDetachTab?(id: string, screenX: number, screenY: number): void;
}

interface FileTab {
  id: string;
  name: string;
}

export class Toolbar {
  element: HTMLElement;
  private tabStrip!: HTMLElement;
  private tabs: FileTab[] = [];
  private activeId: string | null = null;
  /** True between dragstart and dragend on a tab whose drop landed on
   *  another tab (i.e. reorder happened). dragend uses this to decide
   *  whether to fire a detach. */
  private dragConsumed = false;

  constructor(private callbacks: ToolbarCallbacks) {
    this.element = document.createElement('div');
    this.element.className = 'toolbar';
    this.build();
  }

  private build(): void {
    // Open button on the left.
    const fileGroup = this.createGroup('file-group');
    this.addButton(fileGroup, 'Open', 'open-btn', () => this.callbacks.onOpen(), '📂');

    // Browser-style tab strip — one tab per open document.
    this.tabStrip = document.createElement('div');
    this.tabStrip.className = 'file-tab-strip';
    this.element.appendChild(this.tabStrip);
  }

  /** Sync the tab strip to the given list, with the given tab active.
   *  Pass `[]` (or `null` active) to clear all tabs. */
  setTabs(tabs: FileTab[], activeId: string | null): void {
    this.tabs = tabs.slice();
    this.activeId = activeId;
    this.renderTabs();
  }

  private renderTabs(): void {
    this.tabStrip.innerHTML = '';
    for (const t of this.tabs) {
      const el = document.createElement('div');
      el.className = 'file-tab' + (t.id === this.activeId ? ' active' : '');
      el.dataset.id = t.id;
      el.title = t.name;
      el.draggable = true;

      const label = document.createElement('span');
      label.className = 'file-tab-label';
      label.textContent = t.name;
      el.appendChild(label);

      const closeBtn = document.createElement('button');
      closeBtn.className = 'file-tab-close';
      closeBtn.title = 'Close file';
      closeBtn.textContent = '✕';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onCloseTab?.(t.id);
      });
      // Don't kick off a tab drag when the user grabs the ✕ button —
      // clicks were getting eaten by the drag handler otherwise.
      closeBtn.addEventListener('mousedown', (e) => e.stopPropagation());
      el.appendChild(closeBtn);

      el.addEventListener('click', () => {
        if (t.id !== this.activeId) this.callbacks.onSelectTab?.(t.id);
      });

      // Browser-style tab drag-and-drop:
      //   • dragging onto another tab → reorder
      //   • dropping outside the strip → detach to a new window
      el.addEventListener('dragstart', (ev) => {
        ev.dataTransfer?.setData('text/x-pdfeditor-tab-id', t.id);
        if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
        el.classList.add('dragging');
        this.dragConsumed = false;
      });
      el.addEventListener('dragend', (ev) => {
        el.classList.remove('dragging');
        this.tabStrip.querySelectorAll('.drop-target')
          .forEach((n) => n.classList.remove('drop-target'));
        // If no drop target inside the strip consumed the drag,
        // treat it as a detach: open this tab in a new window at the
        // cursor's screen position (Chrome-style tab tear-out).
        if (!this.dragConsumed) {
          this.callbacks.onDetachTab?.(t.id, ev.screenX, ev.screenY);
        }
      });
      el.addEventListener('dragover', (ev) => {
        const isTab = ev.dataTransfer?.types.includes('text/x-pdfeditor-tab-id');
        if (!isTab) return;
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
        el.classList.add('drop-target');
      });
      el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
      el.addEventListener('drop', (ev) => {
        ev.preventDefault();
        el.classList.remove('drop-target');
        const fromId = ev.dataTransfer?.getData('text/x-pdfeditor-tab-id');
        if (!fromId || fromId === t.id) return;
        this.dragConsumed = true;
        this.callbacks.onReorderTabs?.(fromId, t.id);
      });

      this.tabStrip.appendChild(el);
    }
  }

  private createGroup(className: string): HTMLElement {
    const group = document.createElement('div');
    group.className = `toolbar-group ${className}`;
    this.element.appendChild(group);
    return group;
  }

  private addButton(parent: HTMLElement, title: string, id: string, onClick: (e?: MouseEvent) => void, icon: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.className = 'toolbar-btn';
    btn.id = id;
    btn.title = title;
    btn.textContent = icon;
    btn.addEventListener('click', onClick as EventListener);
    parent.appendChild(btn);
    return btn;
  }
}
