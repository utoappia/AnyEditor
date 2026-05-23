interface SearchCallbacks {
  onSearch(query: string, options?: { caseSensitive?: boolean }): void;
  onNextResult?(): void;
  onPrevResult?(): void;
  onClose(): void;
}

export class SearchBar {
  element: HTMLElement;
  private input!: HTMLInputElement;
  private caseSensitiveBtn!: HTMLButtonElement;
  private resultInfo!: HTMLSpanElement;
  private visible = false;
  private caseSensitive = false;
  private results: Array<{ pageIndex: number; text: string }> = [];
  private currentResultIndex = 0;

  constructor(private callbacks: SearchCallbacks) {
    this.element = document.createElement('div');
    this.element.className = 'search-bar hidden';
    this.build();
  }

  private build(): void {
    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.className = 'search-input';
    this.input.placeholder = 'Search...';
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        this.callbacks.onSearch(this.input.value, { caseSensitive: this.caseSensitive });
      } else if (e.key === 'Escape') {
        this.hide();
      }
    });

    this.caseSensitiveBtn = document.createElement('button');
    this.caseSensitiveBtn.className = 'search-btn';
    this.caseSensitiveBtn.textContent = 'Aa';
    this.caseSensitiveBtn.title = 'Case Sensitive';
    this.caseSensitiveBtn.addEventListener('click', () => {
      this.caseSensitive = !this.caseSensitive;
      this.caseSensitiveBtn.classList.toggle('active', this.caseSensitive);
    });

    const prevBtn = document.createElement('button');
    prevBtn.className = 'search-btn';
    prevBtn.textContent = '▲';
    prevBtn.addEventListener('click', () => this.prevResult());

    const nextBtn = document.createElement('button');
    nextBtn.className = 'search-btn';
    nextBtn.textContent = '▼';
    nextBtn.addEventListener('click', () => this.nextResult());

    this.resultInfo = document.createElement('span');
    this.resultInfo.className = 'search-result-info';

    const closeBtn = document.createElement('button');
    closeBtn.className = 'search-btn search-close';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => this.hide());

    // Layout: [ input (flex) ][ result-info ][ Aa ][ ▲ ][ ▼ ][ ✕ ]
    // Result-info sits just before the button cluster so the four
    // buttons stay grouped on the right with no gap between them.
    this.element.appendChild(this.input);
    this.element.appendChild(this.resultInfo);
    this.element.appendChild(this.caseSensitiveBtn);
    this.element.appendChild(prevBtn);
    this.element.appendChild(nextBtn);
    this.element.appendChild(closeBtn);
  }

  toggle(): void {
    this.visible = !this.visible;
    this.element.classList.toggle('hidden', !this.visible);
    if (this.visible) {
      this.input.focus();
      this.input.select();
    }
  }

  show(): void {
    this.visible = true;
    this.element.classList.remove('hidden');
    this.input.focus();
  }

  hide(): void {
    this.visible = false;
    this.element.classList.add('hidden');
    this.callbacks.onClose();
  }

  setResults(results: Array<{ pageIndex: number; text: string }>): void {
    this.results = results;
    this.currentResultIndex = 0;
    this.updateResultInfo();
  }

  private prevResult(): void {
    if (this.results.length === 0) return;
    this.currentResultIndex = (this.currentResultIndex - 1 + this.results.length) % this.results.length;
    this.updateResultInfo();
    this.callbacks.onPrevResult?.();
  }

  private nextResult(): void {
    if (this.results.length === 0) return;
    this.currentResultIndex = (this.currentResultIndex + 1) % this.results.length;
    this.updateResultInfo();
    this.callbacks.onNextResult?.();
  }

  private updateResultInfo(): void {
    if (this.results.length === 0) {
      this.resultInfo.textContent = 'No results';
    } else {
      this.resultInfo.textContent = `${this.currentResultIndex + 1} of ${this.results.length}`;
    }
  }
}
