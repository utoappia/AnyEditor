export class StatusBar {
  element: HTMLElement;
  private statusText!: HTMLSpanElement;
  private securityText!: HTMLSpanElement;

  constructor() {
    this.element = document.createElement('div');
    this.element.className = 'status-bar';
    this.build();
  }

  private build(): void {
    this.statusText = document.createElement('span');
    this.statusText.className = 'status-text';
    this.statusText.textContent = 'Ready';
    this.element.appendChild(this.statusText);

    this.securityText = document.createElement('span');
    this.securityText.className = 'status-security hidden';
    this.element.appendChild(this.securityText);
  }

  setStatus(text: string): void {
    this.statusText.textContent = text;
  }

  setSecurityInfo(info: { encrypted: boolean; algorithm?: string; permissions?: Record<string, boolean> }): void {
    if (!info.encrypted) {
      this.securityText.classList.add('hidden');
      return;
    }
    this.securityText.classList.remove('hidden');
    const denied: string[] = [];
    if (info.permissions) {
      for (const [key, val] of Object.entries(info.permissions)) {
        if (!val) denied.push(key);
      }
    }
    let text = '🔒 ';
    if (info.algorithm) text += info.algorithm;
    if (denied.length > 0) {
      text += ` (${denied.length} restricted)`;
    }
    this.securityText.textContent = text;
  }
}

interface PageNavBarCallbacks {
  onFirstPage(): void;
  onPrevPage(): void;
  onNextPage(): void;
  onLastPage(): void;
  onPageInput(page: number): void;
  onFitWidth?(): void;
  onFitPage?(): void;
}

interface PageNavBarState {
  currentPage?: number;
  pageCount?: number;
  scale?: number;
  fileSize?: number;
}

export class PageNavBar {
  element: HTMLElement;
  private pageInput!: HTMLInputElement;
  private pageCountLabel!: HTMLSpanElement;
  private zoomText!: HTMLSpanElement;
  private fileInfoText!: HTMLSpanElement;

  constructor(private callbacks: PageNavBarCallbacks) {
    this.element = document.createElement('div');
    this.element.className = 'page-nav-bar';
    this.build();
  }

  private build(): void {
    // Left: file size
    const leftGroup = document.createElement('div');
    leftGroup.className = 'page-nav-left';

    this.fileInfoText = document.createElement('span');
    this.fileInfoText.className = 'status-file-info';
    leftGroup.appendChild(this.fileInfoText);

    this.element.appendChild(leftGroup);

    // Center: page navigation
    const navGroup = document.createElement('div');
    navGroup.className = 'page-nav-group';

    const firstBtn = this.createNavBtn('⏮', 'First', () => this.callbacks.onFirstPage());
    const prevBtn = this.createNavBtn('◀', 'Previous', () => this.callbacks.onPrevPage());

    this.pageInput = document.createElement('input');
    this.pageInput.type = 'number';
    this.pageInput.className = 'status-page-input';
    this.pageInput.min = '1';
    this.pageInput.value = '1';
    this.pageInput.addEventListener('change', () => {
      const val = parseInt(this.pageInput.value);
      if (!isNaN(val)) this.callbacks.onPageInput(val);
    });
    this.pageInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const val = parseInt(this.pageInput.value);
        if (!isNaN(val)) this.callbacks.onPageInput(val);
      }
    });

    this.pageCountLabel = document.createElement('span');
    this.pageCountLabel.className = 'status-page-count';
    this.pageCountLabel.textContent = '/ 0';

    const nextBtn = this.createNavBtn('▶', 'Next', () => this.callbacks.onNextPage());
    const lastBtn = this.createNavBtn('⏭', 'Last', () => this.callbacks.onLastPage());

    navGroup.appendChild(firstBtn);
    navGroup.appendChild(prevBtn);
    navGroup.appendChild(this.pageInput);
    navGroup.appendChild(this.pageCountLabel);
    navGroup.appendChild(nextBtn);
    navGroup.appendChild(lastBtn);

    this.element.appendChild(navGroup);

    // Right: fit-buttons + zoom readout. Fit Width / Fit Page sit
    // just to the left of the zoom percentage so the zoom-related
    // controls are clustered together at the bottom-right of the
    // window (the global toolbar above the PDF no longer carries
    // them).
    const rightGroup = document.createElement('div');
    rightGroup.className = 'page-nav-right';

    const fitWidthBtn = this.createNavBtn('↔', 'Fit Width', () => this.callbacks.onFitWidth?.());
    const fitPageBtn = this.createNavBtn('⬜', 'Fit Page', () => this.callbacks.onFitPage?.());
    rightGroup.appendChild(fitWidthBtn);
    rightGroup.appendChild(fitPageBtn);

    this.zoomText = document.createElement('span');
    this.zoomText.className = 'status-zoom';
    this.zoomText.textContent = '100%';
    rightGroup.appendChild(this.zoomText);

    this.element.appendChild(rightGroup);
  }

  private createNavBtn(icon: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.className = 'status-nav-btn';
    btn.title = title;
    btn.textContent = icon;
    btn.addEventListener('click', onClick);
    return btn;
  }

  update(state: PageNavBarState): void {
    if (state.currentPage !== undefined) {
      this.pageInput.value = state.currentPage.toString();
    }
    if (state.pageCount !== undefined) {
      this.pageCountLabel.textContent = `/ ${state.pageCount}`;
      this.pageInput.max = state.pageCount.toString();
    }
    if (state.scale !== undefined) {
      this.zoomText.textContent = `${Math.round(state.scale * 100)}%`;
    }
    if (state.fileSize !== undefined) {
      const sizeStr = state.fileSize > 1024 * 1024
        ? `${(state.fileSize / (1024 * 1024)).toFixed(1)} MB`
        : `${(state.fileSize / 1024).toFixed(1)} KB`;
      this.fileInfoText.textContent = sizeStr;
    }
  }
}
