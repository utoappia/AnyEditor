import type {
  EmbeddedFile,
  DocumentStructure,
  StructNode,
  OcgLayer,
  SpecializedFeatureSummary,
  XfaField,
} from '@anyeditor/core';
import type { ExtractedImage } from '@anyeditor/core';
import type { ConformanceReport, ConformanceRule } from '../types';
import type { Tool } from '../app';

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]!));
}

interface SidebarCallbacks {
  onPageClick(index: number): void;
  onBookmarkClick(bookmark: { pageIndex: number; title: string }): void;
  onAttachmentExtract?(file: EmbeddedFile): void;
  onAttachmentOpen?(file: EmbeddedFile): void;
  onLayerToggle?(id: string, visible: boolean): void;
  onMultimediaPlay?(item: { pageIndex: number; kind: string; bytes: Uint8Array | null; contentType: string | null }): void;
  onModelExtract?(model: { suggestedName: string; bytes: Uint8Array }): void;
  onModelView?(model: { suggestedName: string; bytes: Uint8Array; modelKind: string; pageIndex: number }): void;
  onPageReorder?(fromIndex: number, toIndex: number): void;
  /** Rotate a single page by ±90°, fired from the thumbnail right-click menu. */
  onPageRotate?(index: number, delta: 90 | -90): void;
  /** Insert a new blank page at the given index, fired from the thumbnail right-click menu. */
  onPageInsert?(insertAt: number): void;
  /** Delete a single page, fired from the thumbnail right-click menu. */
  onPageDelete?(index: number): void;
  /**
   * Fired when the user edits an XFA form field. The renderer is expected
   * to update the in-memory dataset; saving is up to the user (toolbar).
   */
  onXfaFieldEdit?(bindingPath: string, value: string): void;
  /**
   * Fired when the user clicks "Read" on an article thread. The thread's
   * resolved beads (page index + rect in default user space) are passed
   * so the renderer can drive Next/Prev navigation.
   */
  onArticleStart?(thread: {
    title: string | null;
    beads: Array<{ pageIndex: number; rect: [number, number, number, number] }>;
  }): void;
  onCheckConformance?(): void;
  onToolChange?(tool: Tool): void;
  /**
   * Fired only when the user explicitly clicks an Edit-tab tool button
   * (distinct from `onToolChange`, which also fires on sidebar tab
   * switches). Lets the app drop the current annotation selection so
   * it doesn't fight a fresh draw operation.
   */
  onUserPickedDrawTool?(tool: Tool): void;
  onToolStyleChange?(tool: Tool, color: string, opacity: number, width: number, fontSize: number): void;
  /**
   * Fired when the user changes line-ending dropdowns while a draw tool
   * (`line`) is active, so the next created line picks up the new defaults.
   */
  onToolEndingsChange?(tool: Tool, endings: [string, string]): void;
  /**
   * Fired when the user changes the Stroke "Style" dropdown (Solid /
   * Dashed / Dotted) while a draw tool is active.
   */
  onToolStrokeKindChange?(tool: Tool, style: 'solid' | 'dashed' | 'dotted'): void;
  /**
   * Fired when the user changes the caret Symbol dropdown (`/Sy`)
   * while the caret tool is active. Stored on `toolStyles.caret.caretSymbol`
   * so the next-created caret picks it up.
   */
  onToolSymbolChange?(tool: Tool, symbol: 'None' | 'P'): void;
  /**
   * Fired when the style controls are used while an annotation is selected,
   * so the change applies to that annotation rather than the next-creation
   * default. Fields are omitted when the corresponding control isn't
   * interacted with. Pass `dashArray: null` to clear an existing dash array.
   */
  onSelectedAnnotationStyleChange?(patch: {
    color?: string;
    opacity?: number;
    width?: number;
    lineEndings?: [string, string];
    strokeStyle?: 'solid' | 'dashed' | 'dotted';
    dashArray?: number[] | null;
    caretSymbol?: 'None' | 'P';
  }): void;
  /**
   * Fired when the user edits the Label text input on a selected annotation
   * (fileattachment so far). Carries the raw input value; the app maps it
   * to `annotation.contents`. Empty string clears the label so the on-page
   * icon falls back to its default glyph.
   */
  onSelectedAnnotationLabelChange?(label: string): void;
  onImageSave?(image: ExtractedImage): void;
  onStamp?(): void;
  onSign?(): void;
}

type SidebarTab = 'thumbnails' | 'bookmarks' | 'attachments' | 'images' | 'structure' | 'layers' | 'conformance' | 'form' | 'more' | 'edit';

export class Sidebar {
  element: HTMLElement;
  private thumbnailContainer!: HTMLElement;
  private bookmarkContainer!: HTMLElement;
  private attachmentContainer!: HTMLElement;
  private imagesContainer!: HTMLElement;
  private structureContainer!: HTMLElement;
  private layersContainer!: HTMLElement;
  private moreContainer!: HTMLElement;
  private formContainer!: HTMLElement;
  private conformanceContainer!: HTMLElement;
  private editContainer!: HTMLElement;
  private formTabBtn!: HTMLElement;
  private tabButtons!: HTMLElement;
  private activeTab: SidebarTab = 'thumbnails';
  private editTool: Tool = 'select';
  private activePage = 0;

  constructor(private callbacks: SidebarCallbacks) {
    this.element = document.createElement('div');
    this.element.className = 'sidebar';
    this.build();
  }

  private build(): void {
    // Tab bar — CSS grid with auto-fill columns based on --sidebar-tab-target
    this.tabButtons = document.createElement('div');
    this.tabButtons.className = 'sidebar-tabs';

    const tabs: Array<{ key: SidebarTab; label: string; hidden?: boolean }> = [
      { key: 'thumbnails', label: 'Pages' },
      { key: 'edit', label: 'Edit' },
      { key: 'bookmarks', label: 'Bookmarks' },
      { key: 'attachments', label: 'Attachments' },
      { key: 'images', label: 'Images' },
      { key: 'structure', label: 'Tags' },
      { key: 'layers', label: 'Layers' },
      { key: 'conformance', label: 'Conformance' },
      { key: 'more', label: 'More' },
      { key: 'form', label: 'Form', hidden: true },
    ];

    for (const t of tabs) {
      const btn = document.createElement('button');
      btn.className = 'sidebar-tab';
      if (t.hidden) btn.classList.add('hidden');
      if (t.key === 'thumbnails') btn.classList.add('active');
      if (t.key === 'more') btn.style.order = '999';
      btn.dataset.tab = t.key;
      btn.textContent = t.label;
      btn.addEventListener('click', () => this.switchTab(t.key));
      this.tabButtons.appendChild(btn);
    }
    this.formTabBtn = this.tabButtons.querySelector('[data-tab="form"]');
    this.element.appendChild(this.tabButtons);

    // Thumbnail panel
    this.thumbnailContainer = document.createElement('div');
    this.thumbnailContainer.className = 'sidebar-panel thumbnail-panel';
    this.element.appendChild(this.thumbnailContainer);

    // Bookmark panel
    this.bookmarkContainer = document.createElement('div');
    this.bookmarkContainer.className = 'sidebar-panel bookmark-panel hidden';
    this.element.appendChild(this.bookmarkContainer);

    // Attachments panel
    this.attachmentContainer = document.createElement('div');
    this.attachmentContainer.className = 'sidebar-panel attachment-panel hidden';
    this.element.appendChild(this.attachmentContainer);

    // Images panel
    this.imagesContainer = document.createElement('div');
    this.imagesContainer.className = 'sidebar-panel images-panel hidden';
    this.element.appendChild(this.imagesContainer);

    // Structure (tags) panel
    this.structureContainer = document.createElement('div');
    this.structureContainer.className = 'sidebar-panel structure-panel hidden';
    this.element.appendChild(this.structureContainer);

    // Layers panel
    this.layersContainer = document.createElement('div');
    this.layersContainer.className = 'sidebar-panel layers-panel hidden';
    this.element.appendChild(this.layersContainer);

    // Edit (tools) panel
    this.editContainer = document.createElement('div');
    this.editContainer.className = 'sidebar-panel edit-panel hidden';
    const tools: Array<{ tool: Tool; label: string; icon: string }> = [
      { tool: 'highlight', label: 'Highlight', icon: '🖍️' },
      { tool: 'underline', label: 'Underline', icon: 'U̲' },
      { tool: 'strikethrough', label: 'Strikethrough', icon: 'S̶' },
      { tool: 'squiggly', label: 'Squiggly', icon: '~' },
      { tool: 'note', label: 'Sticky Note', icon: '📝' },
      { tool: 'freetext', label: 'Text', icon: 'T' },
      { tool: 'ink', label: 'Draw', icon: '✏️' },
      { tool: 'square', label: 'Rectangle', icon: '▭' },
      { tool: 'circle', label: 'Circle', icon: '○' },
      { tool: 'line', label: 'Line', icon: '╱' },
      { tool: 'polygon', label: 'Polygon', icon: '⬠' },
      { tool: 'polyline', label: 'PolyLine', icon: '⟋' },
      { tool: 'redact', label: 'Redact', icon: '█' },
      { tool: 'fileattachment', label: 'Attachment', icon: '📎' },
      { tool: 'caret', label: 'Caret', icon: '‸' },
      { tool: 'link', label: 'Link', icon: '🔗' },
      { tool: 'stamp', label: 'Stamp', icon: '📌' },
      { tool: 'sign', label: 'Sign', icon: '🔏' },
    ];
    const toolsScroll = document.createElement('div');
    toolsScroll.className = 'edit-tools-scroll';
    const actionTools = new Set<string>(['stamp', 'sign']);
    for (const t of tools) {
      const btn = document.createElement('button');
      btn.className = 'edit-tool-btn';
      btn.dataset.tool = t.tool;
      btn.title = t.label;
      btn.innerHTML = `<span class="edit-tool-icon">${t.icon}</span><span class="edit-tool-label">${t.label}</span>`;
      if (actionTools.has(t.tool)) {
        btn.classList.add('edit-action-btn');
        btn.addEventListener('click', () => {
          if (t.tool === 'stamp') this.callbacks.onStamp?.();
          else if (t.tool === 'sign') this.callbacks.onSign?.();
        });
      } else {
        btn.addEventListener('click', () => {
          const newTool = this.editTool === t.tool ? 'select' as Tool : t.tool;
          this.editTool = newTool;
          this.callbacks.onUserPickedDrawTool?.(newTool);
          this.callbacks.onToolChange?.(newTool);
        });
      }
      toolsScroll.appendChild(btn);
    }
    this.editContainer.appendChild(toolsScroll);

    // Style options for text markup tools (highlight, underline, strikethrough)
    this.buildStyleOptions();
    this.element.appendChild(this.editContainer);

    // Conformance panel
    this.conformanceContainer = document.createElement('div');
    this.conformanceContainer.className = 'sidebar-panel conformance-panel hidden';
    this.conformanceContainer.innerHTML = `
      <p class="conformance-intro">Run a conformance check to validate PDF/A, PDF/UA, WTPDF, and security rules.</p>
      <button class="conformance-run-btn">Run Check</button>
    `;
    (this.conformanceContainer.querySelector('.conformance-run-btn') as HTMLButtonElement)
      .addEventListener('click', () => this.callbacks.onCheckConformance?.());
    this.element.appendChild(this.conformanceContainer);

    // More (specialized features) panel
    this.moreContainer = document.createElement('div');
    this.moreContainer.className = 'sidebar-panel more-panel hidden';
    this.element.appendChild(this.moreContainer);

    // Form (XFA) panel
    this.formContainer = document.createElement('div');
    this.formContainer.className = 'sidebar-panel form-panel hidden';
    this.element.appendChild(this.formContainer);
  }

  private switchTab(tab: SidebarTab): void {
    const prevTab = this.activeTab;
    this.activeTab = tab;
    for (const btn of this.tabButtons.querySelectorAll('.sidebar-tab')) {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    }
    this.thumbnailContainer.classList.toggle('hidden', tab !== 'thumbnails');
    this.bookmarkContainer.classList.toggle('hidden', tab !== 'bookmarks');
    this.attachmentContainer.classList.toggle('hidden', tab !== 'attachments');
    this.imagesContainer.classList.toggle('hidden', tab !== 'images');
    this.structureContainer.classList.toggle('hidden', tab !== 'structure');
    this.layersContainer.classList.toggle('hidden', tab !== 'layers');
    this.editContainer.classList.toggle('hidden', tab !== 'edit');
    this.conformanceContainer.classList.toggle('hidden', tab !== 'conformance');
    this.moreContainer.classList.toggle('hidden', tab !== 'more');
    this.formContainer.classList.toggle('hidden', tab !== 'form');

    // Switching to Edit restores the last edit tool; switching away resets to Select
    if (tab === 'edit') {
      this.callbacks.onToolChange?.(this.editTool);
    } else if (prevTab === 'edit') {
      this.editTool = 'select';
      this.setActiveTool('select');
      this.callbacks.onToolChange?.('select');
    }
  }

  /**
   * Populate the Form tab from a list of XFA fields. Hides the tab when
   * the list is empty (no XFA in the file). Each field becomes an editable
   * row that fires onXfaFieldEdit on change.
   *
   * UI strategy: keep a flat scrollable list grouped by the topmost
   * non-root binding-path segment ("Requestor", "Responsible", "Comments",
   * etc.), with one row per field. Buttons / signatures are rendered
   * read-only with a small badge.
   */
  showFormTab(): void {
    this.formTabBtn.classList.remove('hidden');
  }

  loadXfa(fields: XfaField[]): void {
    this.formContainer.innerHTML = '';
    if (fields.length === 0) {
      this.formTabBtn.classList.add('hidden');
      return;
    }
    this.formTabBtn.classList.remove('hidden');

    // Group by leading subform. Fields whose path has only one segment
    // (top-level field) go into a synthetic "Form" group. Repeating
    // subforms (occurrenceCount > 1) get one group per occurrence.
    const groups = new Map<string, XfaField[]>();
    for (const f of fields) {
      const segs = f.bindingPath.split('/').filter(Boolean);
      let groupKey = segs.length > 1 ? segs[0] : 'Form';
      // Strip the [N] index from the group label when present, but
      // include it in the heading for repeating subforms.
      if (f.occurrenceIndex != null) {
        const baseGroup = groupKey.replace(/\[\d+\]$/, '');
        groupKey = `${baseGroup} #${f.occurrenceIndex + 1}`;
      }
      const list = groups.get(groupKey) ?? [];
      list.push(f);
      groups.set(groupKey, list);
    }

    const intro = document.createElement('p');
    intro.className = 'form-intro';
    intro.innerHTML =
      `<strong>XFA form (${fields.length} field${fields.length === 1 ? '' : 's'})</strong>` +
      `<br/><span class="form-hint">PDF 2.0 deprecated XFA. We surface the fields as a flat list — ` +
      `the page itself shows Adobe&rsquo;s &ldquo;please wait&rdquo; stub instead of the form.</span>`;
    this.formContainer.appendChild(intro);

    for (const [groupName, list] of groups) {
      const sec = document.createElement('div');
      sec.className = 'form-group';
      const h = document.createElement('h4');
      h.className = 'form-group-h';
      h.textContent = groupName;
      sec.appendChild(h);

      for (const f of list) {
        // Skip presence='inactive' is rendered as disabled (not skipped).
        const row = document.createElement('div');
        row.className = 'form-field-row';
        if (f.tooltip) row.title = f.tooltip;

        const label = document.createElement('label');
        label.className = 'form-field-label';
        label.textContent = f.caption || f.name || f.bindingPath;
        if (f.required) {
          const star = document.createElement('span');
          star.className = 'form-field-required';
          star.textContent = ' *';
          star.title = 'Required';
          label.appendChild(star);
        }
        if (f.caption && f.name && f.caption !== f.name) {
          const sub = document.createElement('span');
          sub.className = 'form-field-name';
          sub.textContent = ` (${f.name})`;
          label.appendChild(sub);
        }
        if (f.displayValue && f.displayValue !== f.value) {
          const disp = document.createElement('span');
          disp.className = 'form-field-display';
          disp.title = `Locale-formatted display value (raw: ${f.value})`;
          disp.textContent = ` → ${f.displayValue}`;
          label.appendChild(disp);
        }

        let input: HTMLElement;
        const readOnly = f.readOnly || f.bindMatchNone || f.ui === 'button' || f.ui === 'signature' || f.presence === 'inactive';
        if (f.ui === 'choiceList' && f.options && f.options.length) {
          const sel = document.createElement('select');
          sel.className = 'form-field-input';
          if (readOnly) sel.disabled = true;
          // Include current value as a top option even if it's not in the list.
          const seen = new Set<string>();
          for (const o of f.options) { sel.appendChild(option(o)); seen.add(o); }
          if (f.value && !seen.has(f.value)) sel.appendChild(option(f.value));
          sel.value = f.value;
          sel.addEventListener('change', () => this.callbacks.onXfaFieldEdit?.(f.bindingPath, sel.value));
          input = sel;
        } else if (f.ui === 'checkButton') {
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.className = 'form-field-input';
          cb.checked = /^(1|true|on|yes)$/i.test(f.value);
          if (readOnly) cb.disabled = true;
          cb.addEventListener('change', () => this.callbacks.onXfaFieldEdit?.(f.bindingPath, cb.checked ? '1' : '0'));
          input = cb;
        } else if (f.ui === 'dateTimeEdit') {
          const dt = document.createElement('input');
          dt.type = 'date';
          dt.className = 'form-field-input';
          dt.value = f.value || '';
          if (readOnly) dt.disabled = true;
          dt.addEventListener('change', () => this.callbacks.onXfaFieldEdit?.(f.bindingPath, dt.value));
          input = dt;
        } else if (f.ui === 'numericEdit') {
          const num = document.createElement('input');
          num.type = 'number';
          num.className = 'form-field-input';
          num.value = f.value || '';
          if (readOnly) num.disabled = true;
          num.addEventListener('change', () => this.callbacks.onXfaFieldEdit?.(f.bindingPath, num.value));
          input = num;
        } else if (f.ui === 'button' || f.ui === 'signature') {
          const span = document.createElement('span');
          span.className = 'form-field-meta';
          span.textContent = f.ui === 'button' ? '(button)' : '(signature)';
          input = span;
        } else {
          const txt = document.createElement('input');
          txt.type = 'text';
          txt.className = 'form-field-input';
          txt.value = f.value || '';
          if (readOnly) txt.disabled = true;
          txt.addEventListener('change', () => this.callbacks.onXfaFieldEdit?.(f.bindingPath, txt.value));
          input = txt;
        }

        row.appendChild(label);
        row.appendChild(input);
        sec.appendChild(row);
      }
      this.formContainer.appendChild(sec);
    }

    function option(s: string): HTMLOptionElement {
      const o = document.createElement('option');
      o.value = s; o.textContent = s;
      return o;
    }
  }

  loadSpecialized(s: SpecializedFeatureSummary): void {
    this.moreContainer.innerHTML = '';
    const total =
      s.threeD.length + s.multimedia.length + s.capturedUrls.length +
      s.geospatial.length + s.prepress.outputIntents.length +
      s.prepress.separationColorants.length + s.prepress.trapNetPages.length +
      (s.prepress.hasOPI ? 1 : 0) + (s.alternatePresentations.present ? 1 : 0) +
      (s.postScriptXObjects > 0 ? 1 : 0) + s.threads.length;
    if (total === 0) {
      this.moreContainer.innerHTML = '<p class="empty-message">No specialized features detected</p>';
      return;
    }

    const section = (title: string) => {
      const h = document.createElement('h3');
      h.className = 'more-section-h';
      h.textContent = title;
      this.moreContainer.appendChild(h);
    };

    if (s.threeD.length > 0) {
      section(`3D Models (${s.threeD.length})`);
      const ul = document.createElement('ul');
      ul.className = 'more-list';
      for (const m of s.threeD) {
        const li = document.createElement('li');
        li.className = 'more-item';
        li.innerHTML = `
          <div class="more-row"><span class="more-label">${escapeHtml(m.suggestedName)}</span>
            <span class="more-meta">${escapeHtml(m.modelKind)} · page ${m.pageIndex + 1} · ${m.bytes.length} bytes</span>
          </div>
        `;
        const viewBtn = document.createElement('button');
        viewBtn.className = 'attachment-extract-btn';
        viewBtn.textContent = 'View 3D…';
        viewBtn.addEventListener('click', () =>
          this.callbacks.onModelView?.({
            suggestedName: m.suggestedName,
            bytes: m.bytes,
            modelKind: m.modelKind,
            pageIndex: m.pageIndex,
          }),
        );
        li.appendChild(viewBtn);
        const extractBtn = document.createElement('button');
        extractBtn.className = 'attachment-extract-btn';
        extractBtn.textContent = 'Extract…';
        extractBtn.style.marginTop = '4px';
        extractBtn.addEventListener('click', () => this.callbacks.onModelExtract?.({ suggestedName: m.suggestedName, bytes: m.bytes }));
        li.appendChild(extractBtn);
        ul.appendChild(li);
      }
      this.moreContainer.appendChild(ul);
    }

    if (s.multimedia.length > 0) {
      section(`Multimedia (${s.multimedia.length})`);
      const ul = document.createElement('ul');
      ul.className = 'more-list';
      for (const m of s.multimedia) {
        const li = document.createElement('li');
        li.className = 'more-item';
        li.innerHTML = `
          <div class="more-row"><span class="more-label">${escapeHtml(m.kind)} · page ${m.pageIndex + 1}</span>
            <span class="more-meta">${escapeHtml(m.contentType ?? 'unknown')} · ${m.bytes ? m.bytes.length + ' bytes' : 'no stream'}</span>
          </div>
        `;
        if (m.bytes && m.kind !== 'RichMedia') {
          const btn = document.createElement('button');
          btn.className = 'attachment-extract-btn';
          btn.textContent = m.kind === 'Sound' ? '▶ Play' : '▶ Open';
          btn.addEventListener('click', () => this.callbacks.onMultimediaPlay?.(m));
          li.appendChild(btn);
        }
        ul.appendChild(li);
      }
      this.moreContainer.appendChild(ul);
    }

    if (s.capturedUrls.length > 0) {
      section(`Captured URLs (${s.capturedUrls.length})`);
      const ul = document.createElement('ul');
      ul.className = 'more-list';
      for (const u of s.capturedUrls) {
        const li = document.createElement('li');
        li.className = 'more-item';
        li.innerHTML = `<div class="more-label url-label" title="${escapeHtml(u.url)}">${escapeHtml(u.url)}</div>`;
        ul.appendChild(li);
      }
      this.moreContainer.appendChild(ul);
    }

    if (s.geospatial.length > 0) {
      section(`Geospatial (${s.geospatial.length})`);
      const ul = document.createElement('ul');
      ul.className = 'more-list';
      for (const g of s.geospatial) {
        const li = document.createElement('li');
        li.className = 'more-item';
        const parts = [
          `page ${g.pageIndex + 1}`,
          g.projection,
          g.gcs,
          g.epsg ? `EPSG:${g.epsg}` : null,
          g.bounds ? `[${g.bounds.lat1.toFixed(2)}, ${g.bounds.lon1.toFixed(2)}]…[${g.bounds.lat2.toFixed(2)}, ${g.bounds.lon2.toFixed(2)}]` : null,
        ].filter(Boolean);
        li.innerHTML = `<div class="more-meta">${escapeHtml(parts.join(' · '))}</div>`;
        ul.appendChild(li);
      }
      this.moreContainer.appendChild(ul);
    }

    if (s.prepress.outputIntents.length > 0 || s.prepress.separationColorants.length > 0 || s.prepress.trapNetPages.length > 0 || s.prepress.hasOPI) {
      section('Prepress');
      const ul = document.createElement('ul');
      ul.className = 'more-list';
      for (const oi of s.prepress.outputIntents) {
        const li = document.createElement('li');
        li.className = 'more-item';
        const parts = [oi.subtype, oi.outputCondition, oi.outputConditionIdentifier, oi.registryName].filter(Boolean);
        li.innerHTML = `
          <div class="more-row"><span class="more-label">Output intent</span>
            <span class="more-meta">${escapeHtml(parts.join(' · ') || 'unnamed')}${oi.hasIccProfile ? ' · ICC' : ''}</span>
          </div>
        `;
        ul.appendChild(li);
      }
      if (s.prepress.separationColorants.length > 0) {
        const li = document.createElement('li');
        li.className = 'more-item';
        li.innerHTML = `<div class="more-row"><span class="more-label">Spot colors</span><span class="more-meta">${escapeHtml(s.prepress.separationColorants.join(', '))}</span></div>`;
        ul.appendChild(li);
      }
      if (s.prepress.trapNetPages.length > 0) {
        const li = document.createElement('li');
        li.className = 'more-item';
        li.innerHTML = `<div class="more-row"><span class="more-label">Trap nets</span><span class="more-meta">pages ${s.prepress.trapNetPages.map(p => p + 1).join(', ')}</span></div>`;
        ul.appendChild(li);
      }
      if (s.prepress.hasOPI) {
        const li = document.createElement('li');
        li.className = 'more-item';
        li.innerHTML = `<div class="more-row"><span class="more-label">OPI</span><span class="more-meta">Open Prepress Interface</span></div>`;
        ul.appendChild(li);
      }
      this.moreContainer.appendChild(ul);
    }

    if (s.alternatePresentations.present) {
      section(`Alternate Presentations (${s.alternatePresentations.count})`);
      const ul = document.createElement('ul');
      ul.className = 'more-list';
      const note = document.createElement('li');
      note.className = 'more-item';
      note.innerHTML =
        '<div class="more-meta">PDF 2.0 deprecated alternate presentations (slideshow mode). ' +
        'Listed for archival; playback isn’t implemented.</div>';
      ul.appendChild(note);
      for (const item of s.alternatePresentations.items) {
        const li = document.createElement('li');
        li.className = 'more-item';
        li.innerHTML = `
          <div class="more-row">
            <span class="more-label">${escapeHtml(item.name)}</span>
            <span class="more-meta">${escapeHtml(item.type ?? 'unknown')}</span>
          </div>`;
        ul.appendChild(li);
      }
      this.moreContainer.appendChild(ul);
    }

    if (s.postScriptXObjects > 0) {
      section('PostScript XObjects');
      const ul = document.createElement('ul');
      ul.className = 'more-list';
      const li = document.createElement('li');
      li.className = 'more-item';
      li.innerHTML =
        `<div class="more-row"><span class="more-label">${s.postScriptXObjects} occurrence(s)</span>` +
        '<span class="more-meta">Deprecated PDF 1.4+, removed PDF 2.0 — not rendered.</span></div>';
      ul.appendChild(li);
      this.moreContainer.appendChild(ul);
    }

    if (s.threads.length > 0) {
      section(`Article Threads (${s.threads.length})`);
      const ul = document.createElement('ul');
      ul.className = 'more-list';
      for (const t of s.threads) {
        const li = document.createElement('li');
        li.className = 'more-item';
        const pagesStr = t.pages.length > 0 ? `pages ${t.pages.map(p => p + 1).join(', ')}` : '';
        li.innerHTML = `
          <div class="more-row">
            <span class="more-label">${escapeHtml(t.title || '(untitled)')}</span>
            <span class="more-meta">${t.beadCount} bead(s) · ${escapeHtml(pagesStr)}</span>
          </div>`;
        if (t.beads && t.beads.length > 0) {
          const readBtn = document.createElement('button');
          readBtn.className = 'attachment-extract-btn';
          readBtn.textContent = '▶ Follow article';
          readBtn.style.marginTop = '4px';
          readBtn.addEventListener('click', () => this.callbacks.onArticleStart?.({
            title: t.title,
            beads: t.beads,
          }));
          li.appendChild(readBtn);
        }
        ul.appendChild(li);
      }
      this.moreContainer.appendChild(ul);
    }

    if (s.requirements.length > 0) {
      section(`Document Requirements (${s.requirements.length})`);
      const ul = document.createElement('ul');
      ul.className = 'more-list';
      for (const r of s.requirements) {
        const li = document.createElement('li');
        li.className = 'more-item';
        const meta = [
          r.penalty !== null ? `penalty ${r.penalty}` : null,
          r.rh.length ? `RH: ${r.rh.join(', ')}` : null,
        ].filter(Boolean).join(' · ');
        li.innerHTML = `
          <div class="more-row">
            <span class="more-label">${escapeHtml(r.handler)}</span>
            ${meta ? `<span class="more-meta">${escapeHtml(meta)}</span>` : ''}
          </div>`;
        ul.appendChild(li);
      }
      this.moreContainer.appendChild(ul);
    }

    if (s.associatedFiles.length > 0) {
      section(`Associated Files (${s.associatedFiles.length})`);
      const ul = document.createElement('ul');
      ul.className = 'more-list';
      for (const af of s.associatedFiles) {
        const li = document.createElement('li');
        li.className = 'more-item';
        const sizeStr = af.size != null ? ` · ${af.size} B` : '';
        li.innerHTML = `
          <div class="more-row">
            <span class="more-label">${escapeHtml(af.fileName ?? '(unnamed)')}</span>
            <span class="more-meta">${escapeHtml(af.owner)}${af.relationship ? ' · ' + escapeHtml(af.relationship) : ''}${escapeHtml(sizeStr)}</span>
            ${af.description ? `<span class="more-meta">${escapeHtml(af.description)}</span>` : ''}
          </div>`;
        ul.appendChild(li);
      }
      this.moreContainer.appendChild(ul);
    }

    if (s.documentParts) {
      section('Document Parts');
      const ul = document.createElement('ul');
      ul.className = 'more-list';
      const renderPart = (node: typeof s.documentParts, depth: number): HTMLElement => {
        const li = document.createElement('li');
        li.className = 'more-item';
        li.style.marginLeft = `${depth * 12}px`;
        li.innerHTML = `
          <div class="more-row">
            <span class="more-label">${escapeHtml(node!.type)}</span>
            ${node!.name ? `<span class="more-meta">${escapeHtml(node!.name)}</span>` : ''}
          </div>`;
        return li;
      };
      const walk = (node: any, depth: number) => {
        ul.appendChild(renderPart(node, depth));
        for (const child of node.children) walk(child, depth + 1);
      };
      walk(s.documentParts, 0);
      this.moreContainer.appendChild(ul);
    }

    if (s.trapped) {
      section('Trapped');
      const ul = document.createElement('ul');
      ul.className = 'more-list';
      const li = document.createElement('li');
      li.className = 'more-item';
      li.innerHTML = `<div class="more-meta">${escapeHtml(s.trapped)}</div>`;
      ul.appendChild(li);
      this.moreContainer.appendChild(ul);
    }
  }

  loadConformance(report: ConformanceReport): void {
    this.conformanceContainer.innerHTML = '';
    if ((report as any).error) {
      this.conformanceContainer.innerHTML = `<p class="empty-message">${escapeHtml((report as any).error)}</p><button class="conformance-run-btn">Retry</button>`;
      (this.conformanceContainer.querySelector('.conformance-run-btn') as HTMLButtonElement)
        .addEventListener('click', () => this.callbacks.onCheckConformance?.());
      return;
    }

    const renderSection = (title: string, summary: string, rules: ConformanceRule[]): void => {
      if (rules.length === 0 && summary === 'not-claimed') return;
      const h = document.createElement('h3');
      h.className = 'more-section-h';
      const summaryBadge = summary === 'pass' ? ' ✓' : summary === 'fail' ? ' ✗' : '';
      h.textContent = `${title}${summaryBadge}`;
      this.conformanceContainer.appendChild(h);

      if (rules.length === 0) {
        const p = document.createElement('p');
        p.className = 'empty-message';
        p.textContent = summary === 'not-claimed' ? 'Not claimed in this document' : 'No rules checked';
        this.conformanceContainer.appendChild(p);
        return;
      }

      const list = document.createElement('ul');
      list.className = 'conformance-list';
      for (const rule of rules) {
        const li = document.createElement('li');
        li.className = `conformance-item ${rule.pass ? 'pass' : 'fail'}`;
        const icon = rule.pass ? '✓' : '✗';
        let html = `<span class="conformance-icon ${rule.pass ? 'icon-pass' : 'icon-fail'}">${icon}</span>`;
        html += `<div class="conformance-detail"><span class="conformance-id">${escapeHtml(rule.id)}</span>`;
        html += `<span class="conformance-desc">${escapeHtml(rule.description)}</span>`;
        if (rule.detail) {
          html += `<span class="conformance-detail-text">${escapeHtml(rule.detail)}</span>`;
        }
        html += '</div>';
        li.innerHTML = html;
        list.appendChild(li);
      }
      this.conformanceContainer.appendChild(list);
    };

    renderSection('PDF/A', report.pdfaSummary, report.pdfa);
    renderSection('PDF/UA', report.pdfuaSummary, report.pdfua);
    renderSection('WTPDF', report.wtpdfSummary, report.wtpdf);
    renderSection('Security', report.securitySummary, report.security);

    if (report.pdfa.length === 0 && report.pdfua.length === 0 && report.wtpdf.length === 0 && report.security.length === 0) {
      this.conformanceContainer.innerHTML = '<p class="empty-message">No conformance rules checked</p>';
    }

    const reRunBtn = document.createElement('button');
    reRunBtn.className = 'conformance-run-btn';
    reRunBtn.textContent = 'Re-run Check';
    reRunBtn.style.marginTop = '12px';
    reRunBtn.addEventListener('click', () => this.callbacks.onCheckConformance?.());
    this.conformanceContainer.appendChild(reRunBtn);
  }

  loadLayers(layers: OcgLayer[]): void {
    this.layersContainer.innerHTML = '';
    if (!layers || layers.length === 0) {
      this.layersContainer.innerHTML = '<p class="empty-message">No layers</p>';
      return;
    }
    const list = document.createElement('ul');
    list.className = 'layer-list';
    for (const layer of layers) {
      const li = document.createElement('li');
      li.className = 'layer-item';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = layer.visible;
      cb.addEventListener('change', () => {
        this.callbacks.onLayerToggle?.(layer.id, cb.checked);
      });
      const label = document.createElement('label');
      label.className = 'layer-label';
      label.appendChild(cb);
      const span = document.createElement('span');
      span.textContent = layer.name;
      label.appendChild(span);
      li.appendChild(label);
      if (layer.group) {
        const meta = document.createElement('span');
        meta.className = 'layer-meta';
        meta.textContent = `(${layer.group})`;
        li.appendChild(meta);
      }
      list.appendChild(li);
    }
    this.layersContainer.appendChild(list);
  }

  loadStructure(structure: DocumentStructure): void {
    this.structureContainer.innerHTML = '';
    if (!structure.hasStructTree || !structure.root) {
      this.structureContainer.innerHTML = '<p class="empty-message">Document is not tagged</p>';
      return;
    }
    const header = document.createElement('div');
    header.className = 'structure-header';
    const langStr = structure.documentLang ? ` · lang=${structure.documentLang}` : '';
    header.textContent = `${structure.nodeCount} elements${langStr}`;
    this.structureContainer.appendChild(header);
    const tree = this.buildStructureTree(structure.root);
    this.structureContainer.appendChild(tree);
  }

  private buildStructureTree(node: StructNode): HTMLElement {
    const ul = document.createElement('ul');
    ul.className = 'structure-list';
    const li = document.createElement('li');
    li.className = 'structure-item';
    const meta: string[] = [];
    if (node.lang) meta.push(`lang=${node.lang}`);
    if (node.alt) meta.push(`alt="${node.alt}"`);
    if (node.actualText) meta.push(`text="${node.actualText}"`);
    li.innerHTML = `
      <span class="structure-role">${escapeHtml(node.role)}</span>
      ${meta.length ? `<span class="structure-meta">${escapeHtml(meta.join(' '))}</span>` : ''}
    `;
    if (node.children.length > 0) {
      const childList = document.createElement('ul');
      childList.className = 'structure-list';
      for (const child of node.children) {
        childList.appendChild(this.buildStructureTree(child).querySelector('.structure-item')!);
      }
      li.appendChild(childList);
    }
    ul.appendChild(li);
    return ul;
  }

  loadAttachments(files: EmbeddedFile[]): void {
    this.attachmentContainer.innerHTML = '';
    if (!files || files.length === 0) {
      this.attachmentContainer.innerHTML = '<p class="empty-message">No attachments</p>';
      return;
    }
    const list = document.createElement('ul');
    list.className = 'attachment-list';
    for (const f of files) {
      const li = document.createElement('li');
      li.className = 'attachment-item';
      const sizeStr = f.size > 1024 ? `${(f.size / 1024).toFixed(1)} KB` : `${f.size} B`;
      li.innerHTML = `
        <div class="attachment-name">${escapeHtml(f.fileName)}</div>
        <div class="attachment-meta">${escapeHtml(sizeStr)}${f.mimeType ? ' · ' + escapeHtml(f.mimeType) : ''}</div>
        ${f.description ? `<div class="attachment-desc">${escapeHtml(f.description)}</div>` : ''}
      `;
      const btnRow = document.createElement('div');
      btnRow.className = 'attachment-btn-row';
      const openBtn = document.createElement('button');
      openBtn.className = 'attachment-extract-btn';
      openBtn.textContent = 'Open';
      openBtn.title = 'Open with the OS default application';
      openBtn.addEventListener('click', () => this.callbacks.onAttachmentOpen?.(f));
      btnRow.appendChild(openBtn);
      const saveBtn = document.createElement('button');
      saveBtn.className = 'attachment-extract-btn';
      saveBtn.textContent = 'Save as…';
      saveBtn.addEventListener('click', () => this.callbacks.onAttachmentExtract?.(f));
      btnRow.appendChild(saveBtn);
      li.appendChild(btnRow);
      list.appendChild(li);
    }
    this.attachmentContainer.appendChild(list);
  }

  loadImages(images: ExtractedImage[]): void {
    this.imagesContainer.innerHTML = '';
    if (images.length === 0) {
      this.imagesContainer.innerHTML = '<p class="empty-message">No images found</p>';
      return;
    }

    const list = document.createElement('div');
    list.className = 'images-list';

    for (const img of images) {
      const item = document.createElement('div');
      item.className = 'image-item';

      const thumb = document.createElement('div');
      thumb.className = 'image-thumb';

      if (img.suggestedExtension === 'jpg' || img.suggestedExtension === 'jp2') {
        const blob = new Blob([img.bytes], { type: img.suggestedExtension === 'jpg' ? 'image/jpeg' : 'image/jp2' });
        const url = URL.createObjectURL(blob);
        const imgEl = document.createElement('img');
        imgEl.src = url;
        imgEl.className = 'image-thumb-img';
        imgEl.onload = () => URL.revokeObjectURL(url);
        thumb.appendChild(imgEl);
      } else {
        thumb.innerHTML = `<span class="image-thumb-placeholder">${img.width}×${img.height}</span>`;
      }
      item.appendChild(thumb);

      const meta = document.createElement('div');
      meta.className = 'image-meta';

      const nameLine = document.createElement('div');
      nameLine.className = 'image-name';
      nameLine.textContent = img.resourceName;
      meta.appendChild(nameLine);

      const filterLabel: Record<string, string> = {
        DCTDecode: 'JPEG',
        JPXDecode: 'JPEG 2000',
        CCITTFaxDecode: 'CCITT',
        JBIG2Decode: 'JBIG2',
        FlateDecode: 'Flate',
      };
      const details: string[] = [`page ${img.pageIndex + 1}`];
      details.push(`${img.width}×${img.height}`);
      const fmt = filterLabel[img.filter ?? ''] || img.filter || 'Raw';
      const csLabel = img.colorSpace === 'DeviceRGB' ? '' : img.colorSpace === 'DeviceCMYK' ? 'CMYK' : img.colorSpace === 'DeviceGray' ? 'Grayscale' : img.colorSpace || '';
      if (csLabel) details.push(csLabel);
      details.push(fmt);
      const sizeStr = img.bytes.length > 1024 ? `${(img.bytes.length / 1024).toFixed(1)} KB` : `${img.bytes.length} B`;
      details.push(sizeStr);

      const detailLine = document.createElement('div');
      detailLine.className = 'image-detail';
      detailLine.textContent = details.join(' · ');
      meta.appendChild(detailLine);

      const saveBtn = document.createElement('button');
      saveBtn.className = 'attachment-extract-btn';
      saveBtn.textContent = 'Download';
      saveBtn.addEventListener('click', () => this.callbacks.onImageSave?.(img));
      meta.appendChild(saveBtn);

      item.appendChild(meta);
      list.appendChild(item);
    }

    this.imagesContainer.appendChild(list);
  }

  /**
   * Refresh a thumbnail from a captured screen image of the rendered
   * viewer's page wrapper. Used for dynamic XFA where pdfjs's rendered
   * page is just the "Please open in Acrobat" stub and doesn't reflect
   * the actual form content the user sees.
   */
  async refreshThumbnailFromCapture(pageIndex: number, _pageWrapper: HTMLElement): Promise<void> {
    const wrapper = this.thumbnailContainer.querySelector(
      `.thumbnail-wrapper[data-page-index="${pageIndex}"]`,
    ) as HTMLElement | null;
    if (!wrapper) return;
    const canvas = wrapper.querySelector('canvas.thumbnail-canvas') as HTMLCanvasElement | null;
    if (!canvas) return;
    // Use printToPDF (via flattenViewToPdf) instead of webContents.capturePage:
    // capturePage clips at the viewport so a page taller than the visible
    // area gets cut off, while printToPDF renders the full document.
    const flat = await window.electronAPI.flattenViewToPdf();
    if (!flat.ok || !flat.pdfBytes) return;
    const pdfjsLib = await import('pdfjs-dist');
    try {
      const pdfDoc = await pdfjsLib.getDocument({ data: flat.pdfBytes.slice() }).promise;
      const targetIdx = pageIndex < pdfDoc.numPages ? pageIndex : 0;
      const page = await pdfDoc.getPage(targetIdx + 1);
      const baseViewport = page.getViewport({ scale: 1 });
      // Render to a full-page off-screen canvas first, then crop trailing
      // blank rows. XFA forms typically reserve the bottom of A4 for an
      // empty contentArea + footer band, which leaves a tall white
      // strip the user perceives as "huge blank space" — crop it so
      // the thumbnail only covers the visible form content.
      const renderWidth = canvas.width;
      const fullScale = renderWidth / baseViewport.width;
      const fullViewport = page.getViewport({ scale: fullScale });
      const tmp = document.createElement('canvas');
      tmp.width = Math.ceil(fullViewport.width);
      tmp.height = Math.ceil(fullViewport.height);
      const tctx = tmp.getContext('2d');
      if (!tctx) return;
      tctx.fillStyle = '#fff';
      tctx.fillRect(0, 0, tmp.width, tmp.height);
      await page.render({ canvasContext: tctx, viewport: fullViewport }).promise;
      // Scan rows from bottom up, find the first row that has non-white
      // pixels. That marks the content's lower edge.
      const data = tctx.getImageData(0, 0, tmp.width, tmp.height).data;
      const nearWhite = (r: number, g: number, b: number): boolean => r > 245 && g > 245 && b > 245;
      let contentBottom = tmp.height;
      for (let y = tmp.height - 1; y >= 0; y--) {
        let rowEmpty = true;
        for (let x = 0; x < tmp.width; x += 4) {
          const i = (y * tmp.width + x) * 4;
          if (!nearWhite(data[i], data[i + 1], data[i + 2])) {
            rowEmpty = false;
            break;
          }
        }
        if (!rowEmpty) {
          contentBottom = y + 1;
          break;
        }
      }
      // Add a small bottom margin so content doesn't touch the edge.
      const margin = Math.round(tmp.width * 0.02);
      const cropHeight = Math.min(tmp.height, contentBottom + margin);
      // Resize the thumbnail canvas to the cropped aspect, then blit.
      const targetHeight = Math.max(1, Math.round((cropHeight / tmp.width) * renderWidth));
      if (targetHeight !== canvas.height) canvas.height = targetHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(tmp, 0, 0, tmp.width, cropHeight, 0, 0, canvas.width, canvas.height);
    } catch (e) {
      console.warn('XFA thumbnail render failed:', e);
    }
  }

  async loadThumbnails(pdfjsDoc: any): Promise<void> {
    this.thumbnailContainer.innerHTML = '';
    const numPages = pdfjsDoc.numPages;

    for (let i = 0; i < numPages; i++) {
      const page = await pdfjsDoc.getPage(i + 1);
      const viewport = page.getViewport({ scale: 0.2 });

      const thumbWrapper = document.createElement('div');
      thumbWrapper.className = 'thumbnail-wrapper';
      if (i === 0) thumbWrapper.classList.add('active');
      thumbWrapper.dataset.pageIndex = i.toString();

      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.className = 'thumbnail-canvas';

      const ctx = canvas.getContext('2d')!;
      await page.render({ canvasContext: ctx, viewport }).promise;

      const label = document.createElement('span');
      label.className = 'thumbnail-label';
      label.textContent = `${i + 1}`;

      thumbWrapper.appendChild(canvas);
      thumbWrapper.appendChild(label);
      thumbWrapper.addEventListener('click', () => this.callbacks.onPageClick(i));
      thumbWrapper.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.showThumbnailContextMenu(e.clientX, e.clientY, i);
      });

      // Drag-and-drop page reorder
      thumbWrapper.draggable = true;
      thumbWrapper.addEventListener('dragstart', (e) => {
        e.dataTransfer?.setData('text/x-pdfeditor-page-index', String(i));
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        thumbWrapper.classList.add('dragging');
      });
      thumbWrapper.addEventListener('dragend', () => {
        thumbWrapper.classList.remove('dragging');
        this.thumbnailContainer.querySelectorAll('.drop-target')
          .forEach((el) => el.classList.remove('drop-target'));
      });
      thumbWrapper.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        thumbWrapper.classList.add('drop-target');
      });
      thumbWrapper.addEventListener('dragleave', () => {
        thumbWrapper.classList.remove('drop-target');
      });
      thumbWrapper.addEventListener('drop', (e) => {
        e.preventDefault();
        thumbWrapper.classList.remove('drop-target');
        const fromIndex = parseInt(e.dataTransfer?.getData('text/x-pdfeditor-page-index') ?? '');
        if (Number.isFinite(fromIndex) && fromIndex !== i) {
          this.callbacks.onPageReorder?.(fromIndex, i);
        }
      });
      this.thumbnailContainer.appendChild(thumbWrapper);
    }
  }

  /** Show a right-click menu anchored at (x,y) with page-level actions:
   *  rotate left / rotate right / insert before / insert after / delete.
   *  Dismissed on the next click anywhere or Escape. */
  private showThumbnailContextMenu(x: number, y: number, pageIndex: number): void {
    // Drop any prior menu first so successive right-clicks don't stack.
    document.querySelectorAll('.thumbnail-context-menu').forEach((n) => n.remove());

    const menu = document.createElement('div');
    menu.className = 'thumbnail-context-menu';
    menu.style.position = 'fixed';
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    menu.style.zIndex = '1000';

    const page = pageIndex + 1; // user-facing page number
    const items: Array<{ icon: string; label: string; action: () => void }> = [
      { icon: '↺', label: 'Rotate Left',                action: () => this.callbacks.onPageRotate?.(pageIndex, -90) },
      { icon: '↻', label: 'Rotate Right',               action: () => this.callbacks.onPageRotate?.(pageIndex, 90) },
      { icon: '⤒', label: `Insert Before Page ${page}`, action: () => this.callbacks.onPageInsert?.(pageIndex) },
      { icon: '⤓', label: `Insert After Page ${page}`,  action: () => this.callbacks.onPageInsert?.(pageIndex + 1) },
      { icon: '🗑', label: `Delete Page ${page}`,        action: () => this.callbacks.onPageDelete?.(pageIndex) },
    ];

    for (const it of items) {
      const row = document.createElement('div');
      row.className = 'thumbnail-context-menu-item';
      const iconSpan = document.createElement('span');
      iconSpan.className = 'thumbnail-context-menu-icon';
      iconSpan.textContent = it.icon;
      const labelSpan = document.createElement('span');
      labelSpan.className = 'thumbnail-context-menu-label';
      labelSpan.textContent = it.label;
      row.appendChild(iconSpan);
      row.appendChild(labelSpan);
      row.addEventListener('click', () => {
        it.action();
        menu.remove();
      });
      menu.appendChild(row);
    }

    document.body.appendChild(menu);

    // Nudge the menu back inside the viewport if it spills past the
    // right/bottom edges.
    const r = menu.getBoundingClientRect();
    if (r.right > window.innerWidth) menu.style.left = `${window.innerWidth - r.width - 4}px`;
    if (r.bottom > window.innerHeight) menu.style.top = `${window.innerHeight - r.height - 4}px`;

    const dismiss = (ev: Event) => {
      if (ev.type === 'keydown' && (ev as KeyboardEvent).key !== 'Escape') return;
      // Don't dismiss when clicking INSIDE the menu — let the item's
      // own click handler run first. mousedown fires before click, so
      // without this guard the menu disappears before the action
      // fires and nothing happens.
      if (ev.type === 'mousedown' && menu.contains(ev.target as Node)) return;
      menu.remove();
      document.removeEventListener('mousedown', dismiss, true);
      document.removeEventListener('keydown', dismiss, true);
    };
    setTimeout(() => {
      document.addEventListener('mousedown', dismiss, true);
      document.addEventListener('keydown', dismiss, true);
    }, 0);
  }

  loadBookmarks(outline: any[]): void {
    this.bookmarkContainer.innerHTML = '';
    if (!outline || outline.length === 0) {
      this.bookmarkContainer.innerHTML = '<p class="empty-message">No bookmarks</p>';
      return;
    }
    const list = this.buildBookmarkList(outline);
    this.bookmarkContainer.appendChild(list);
  }

  private buildBookmarkList(items: any[]): HTMLElement {
    const ul = document.createElement('ul');
    ul.className = 'bookmark-list';
    for (const item of items) {
      const li = document.createElement('li');
      li.className = 'bookmark-item';
      const link = document.createElement('a');
      link.textContent = item.title;
      link.href = '#';
      link.addEventListener('click', (e) => {
        e.preventDefault();
        this.callbacks.onBookmarkClick({ title: item.title, pageIndex: 0, _raw: item } as any);
      });
      li.appendChild(link);
      if (item.items && item.items.length > 0) {
        li.appendChild(this.buildBookmarkList(item.items));
      }
      ul.appendChild(li);
    }
    return ul;
  }

  setActivePage(index: number): void {
    this.activePage = index;
    const wrappers = this.thumbnailContainer.querySelectorAll('.thumbnail-wrapper');
    wrappers.forEach((w, i) => {
      w.classList.toggle('active', i === index);
    });
    // Scroll thumbnail into view
    const active = wrappers[index] as HTMLElement;
    if (active) {
      active.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  toggle(visible: boolean): void {
    this.element.classList.toggle('collapsed', !visible);
  }

  private styleOptions!: HTMLElement;
  private styleSwatches!: HTMLElement;
  private styleColorInput!: HTMLInputElement;
  private styleColorHex!: HTMLInputElement;
  private styleOpacityRange!: HTMLInputElement;
  private styleOpacityValue!: HTMLElement;
  private styleWidthRange!: HTMLInputElement;
  private styleWidthValue!: HTMLElement;
  private styleWidthSection!: HTMLElement;
  private styleWidthLabel!: HTMLElement;
  /** Header shown above the style controls when editing a selected annotation. */
  private styleSelectionHeader!: HTMLElement;
  /** Non-null while a selected annotation owns the style controls. */
  private selectionStyleType: string | null = null;
  /** Tab bar + per-tab content panels. */
  private styleTabBar!: HTMLElement;
  private styleColorPanel!: HTMLElement;
  private styleEndingsPanel!: HTMLElement;
  private styleLineStartSelect!: HTMLSelectElement;
  private styleLineEndSelect!: HTMLSelectElement;
  /** Label panel for fileattachment (`/Contents`). */
  private styleLabelPanel!: HTMLElement;
  private styleLabelInput!: HTMLInputElement;
  private styleLabelHint!: HTMLElement;
  /** Symbol panel for caret (`/Sy`). */
  private styleSymbolPanel!: HTMLElement;
  private styleCaretSymbolSelect!: HTMLSelectElement;
  /** "Solid / Dashed / Dotted" stroke style. */
  private styleStrokeKindSelect!: HTMLSelectElement;
  private styleStrokeKindRow!: HTMLElement;
  /** Currently applicable tab ids and the active one. */
  private styleTabs: string[] = ['color'];
  private styleActiveTab: string = 'color';

  /** Standard PDF 1.5+ line-ending styles (ISO 32000-2 §12.5.6.7, Table 179). */
  private static readonly LINE_ENDING_OPTIONS: Array<{ value: string; label: string }> = [
    { value: 'None', label: 'None' },
    { value: 'OpenArrow', label: 'Open Arrow' },
    { value: 'ClosedArrow', label: 'Closed Arrow' },
    { value: 'ROpenArrow', label: 'R. Open Arrow' },
    { value: 'RClosedArrow', label: 'R. Closed Arrow' },
    { value: 'Square', label: 'Square' },
    { value: 'Circle', label: 'Circle' },
    { value: 'Diamond', label: 'Diamond' },
    { value: 'Butt', label: 'Butt' },
    { value: 'Slash', label: 'Slash' },
  ];

  private buildStyleOptions(): void {
    this.styleOptions = document.createElement('div');
    this.styleOptions.className = 'edit-style-options hidden';

    // Header (only visible when editing a selected annotation).
    this.styleSelectionHeader = document.createElement('div');
    this.styleSelectionHeader.className = 'edit-style-selection-header hidden';
    this.styleOptions.appendChild(this.styleSelectionHeader);

    // Tab bar (hidden when only one tab applies)
    this.styleTabBar = document.createElement('div');
    this.styleTabBar.className = 'edit-style-tabs hidden';
    this.styleOptions.appendChild(this.styleTabBar);

    // === Color panel: swatches + hex/picker + opacity ===
    this.styleColorPanel = document.createElement('div');
    this.styleColorPanel.className = 'edit-style-panel';
    this.styleColorPanel.dataset.tab = 'color';

    const swatches = [
      { color: '#FFFF00', label: 'Yellow' },
      { color: '#00FF00', label: 'Green' },
      { color: '#FF0000', label: 'Red' },
      { color: '#0000FF', label: 'Blue' },
      { color: '#9C27B0', label: 'Purple' },
      { color: '#FF9800', label: 'Orange' },
    ];

    this.styleSwatches = document.createElement('div');
    this.styleSwatches.className = 'edit-color-swatches';
    for (const s of swatches) {
      const swatch = document.createElement('div');
      swatch.className = 'edit-color-swatch';
      swatch.style.background = s.color;
      swatch.title = s.label;
      swatch.dataset.color = s.color;
      swatch.addEventListener('click', () => this.emitStyleChange(s.color));
      this.styleSwatches.appendChild(swatch);
    }
    this.styleColorPanel.appendChild(this.styleSwatches);

    const colorRow = document.createElement('div');
    colorRow.className = 'edit-color-row';

    this.styleColorInput = document.createElement('input');
    this.styleColorInput.type = 'color';
    this.styleColorInput.className = 'edit-color-input';
    this.styleColorInput.value = '#FFFF00';
    this.styleColorInput.addEventListener('input', () => this.emitStyleChange(this.styleColorInput.value));
    colorRow.appendChild(this.styleColorInput);

    this.styleColorHex = document.createElement('input');
    this.styleColorHex.type = 'text';
    this.styleColorHex.className = 'edit-color-hex';
    this.styleColorHex.value = '#FFFF00';
    this.styleColorHex.addEventListener('change', () => {
      let hex = this.styleColorHex.value.trim();
      if (!hex.startsWith('#')) hex = '#' + hex;
      if (/^#[0-9a-fA-F]{6}$/.test(hex)) {
        this.styleColorHex.value = hex;
        this.styleColorInput.value = hex;
        this.emitStyleChange(hex);
      }
    });
    colorRow.appendChild(this.styleColorHex);
    this.styleColorPanel.appendChild(colorRow);

    const opacityLabel = document.createElement('div');
    opacityLabel.className = 'edit-style-label';
    opacityLabel.textContent = 'Opacity';
    this.styleColorPanel.appendChild(opacityLabel);

    const opacityRow = document.createElement('div');
    opacityRow.className = 'edit-opacity-row';

    this.styleOpacityRange = document.createElement('input');
    this.styleOpacityRange.type = 'range';
    this.styleOpacityRange.className = 'edit-opacity-range';
    this.styleOpacityRange.min = '0';
    this.styleOpacityRange.max = '100';
    this.styleOpacityRange.value = '40';
    this.styleOpacityRange.addEventListener('input', () => {
      this.styleOpacityValue.textContent = `${this.styleOpacityRange.value}%`;
      this.emitStyleChange(this.styleColorInput.value);
    });
    opacityRow.appendChild(this.styleOpacityRange);

    this.styleOpacityValue = document.createElement('span');
    this.styleOpacityValue.className = 'edit-opacity-value';
    this.styleOpacityValue.textContent = '40%';
    opacityRow.appendChild(this.styleOpacityValue);
    this.styleColorPanel.appendChild(opacityRow);

    this.styleOptions.appendChild(this.styleColorPanel);

    // === Stroke / Font panel: style + width-or-fontSize slider ===
    this.styleWidthSection = document.createElement('div');
    this.styleWidthSection.className = 'edit-style-panel hidden';
    this.styleWidthSection.dataset.tab = 'stroke';

    // Style row (Solid / Dashed / Dotted) — hidden in Font mode.
    this.styleStrokeKindRow = document.createElement('div');
    this.styleStrokeKindRow.className = 'edit-stroke-kind-row';
    const styleKindLabel = document.createElement('div');
    styleKindLabel.className = 'edit-style-label';
    styleKindLabel.textContent = 'Style';
    this.styleStrokeKindRow.appendChild(styleKindLabel);
    this.styleStrokeKindSelect = document.createElement('select');
    this.styleStrokeKindSelect.className = 'edit-line-ending-select';
    for (const opt of [
      { value: 'solid', label: 'Solid' },
      { value: 'dashed', label: 'Dashed' },
      { value: 'dotted', label: 'Dotted' },
    ]) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      this.styleStrokeKindSelect.appendChild(o);
    }
    this.styleStrokeKindSelect.addEventListener('change', () => this.emitStrokeKindChange());
    this.styleStrokeKindRow.appendChild(this.styleStrokeKindSelect);
    this.styleWidthSection.appendChild(this.styleStrokeKindRow);

    this.styleWidthLabel = document.createElement('div');
    this.styleWidthLabel.className = 'edit-style-label edit-width-label';
    this.styleWidthLabel.textContent = 'Width';
    this.styleWidthSection.appendChild(this.styleWidthLabel);

    const widthRow = document.createElement('div');
    widthRow.className = 'edit-opacity-row';

    this.styleWidthRange = document.createElement('input');
    this.styleWidthRange.type = 'range';
    this.styleWidthRange.className = 'edit-opacity-range';
    this.styleWidthRange.min = '1';
    this.styleWidthRange.max = '12';
    this.styleWidthRange.value = '2';
    this.styleWidthRange.addEventListener('input', () => {
      this.styleWidthValue.textContent = `${this.styleWidthRange.value}`;
      this.emitStyleChange(this.styleColorInput.value);
    });
    widthRow.appendChild(this.styleWidthRange);

    this.styleWidthValue = document.createElement('span');
    this.styleWidthValue.className = 'edit-opacity-value';
    this.styleWidthValue.textContent = '2';
    widthRow.appendChild(this.styleWidthValue);

    this.styleWidthSection.appendChild(widthRow);
    this.styleOptions.appendChild(this.styleWidthSection);

    // === Endings panel: two dropdowns for line-end styles ===
    this.styleEndingsPanel = document.createElement('div');
    this.styleEndingsPanel.className = 'edit-style-panel hidden';
    this.styleEndingsPanel.dataset.tab = 'endings';

    const startLabel = document.createElement('div');
    startLabel.className = 'edit-style-label';
    startLabel.textContent = 'Start';
    this.styleEndingsPanel.appendChild(startLabel);
    this.styleLineStartSelect = this.buildLineEndingSelect('None', () => this.emitEndingsChange());
    this.styleEndingsPanel.appendChild(this.styleLineStartSelect);

    const endLabel = document.createElement('div');
    endLabel.className = 'edit-style-label';
    endLabel.textContent = 'End';
    this.styleEndingsPanel.appendChild(endLabel);
    this.styleLineEndSelect = this.buildLineEndingSelect('None', () => this.emitEndingsChange());
    this.styleEndingsPanel.appendChild(this.styleLineEndSelect);

    this.styleOptions.appendChild(this.styleEndingsPanel);

    // === Label panel: free-text label for fileattachment ===
    this.styleLabelPanel = document.createElement('div');
    this.styleLabelPanel.className = 'edit-style-panel hidden';
    this.styleLabelPanel.dataset.tab = 'label';

    const labelHeader = document.createElement('div');
    labelHeader.className = 'edit-style-label';
    labelHeader.textContent = 'Label';
    this.styleLabelPanel.appendChild(labelHeader);

    this.styleLabelInput = document.createElement('input');
    this.styleLabelInput.type = 'text';
    this.styleLabelInput.className = 'edit-text-input';
    this.styleLabelInput.placeholder = 'Use filename';
    this.styleLabelInput.addEventListener('input', () => {
      this.callbacks.onSelectedAnnotationLabelChange?.(this.styleLabelInput.value);
    });
    this.styleLabelPanel.appendChild(this.styleLabelInput);

    this.styleLabelHint = document.createElement('div');
    this.styleLabelHint.className = 'edit-style-hint';
    this.styleLabelHint.textContent = '';
    this.styleLabelPanel.appendChild(this.styleLabelHint);

    this.styleOptions.appendChild(this.styleLabelPanel);

    // === Symbol panel: caret /Sy (None or P) ===
    this.styleSymbolPanel = document.createElement('div');
    this.styleSymbolPanel.className = 'edit-style-panel hidden';
    this.styleSymbolPanel.dataset.tab = 'symbol';
    const symHeader = document.createElement('div');
    symHeader.className = 'edit-style-label';
    symHeader.textContent = 'Symbol';
    this.styleSymbolPanel.appendChild(symHeader);
    this.styleCaretSymbolSelect = document.createElement('select');
    this.styleCaretSymbolSelect.className = 'edit-line-ending-select';
    for (const opt of [
      { value: 'None', label: 'Caret (▲)' },
      { value: 'P', label: 'Paragraph (¶)' },
    ]) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      this.styleCaretSymbolSelect.appendChild(o);
    }
    this.styleCaretSymbolSelect.addEventListener('change', () => this.emitSymbolChange());
    this.styleSymbolPanel.appendChild(this.styleCaretSymbolSelect);
    const symHint = document.createElement('div');
    symHint.className = 'edit-style-hint';
    symHint.textContent = 'PDF /Sy — spec defines only None and P.';
    this.styleSymbolPanel.appendChild(symHint);
    this.styleOptions.appendChild(this.styleSymbolPanel);

    this.editContainer.appendChild(this.styleOptions);
  }

  private buildLineEndingSelect(initial: string, onChange: () => void): HTMLSelectElement {
    const sel = document.createElement('select');
    sel.className = 'edit-line-ending-select';
    for (const opt of Sidebar.LINE_ENDING_OPTIONS) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      sel.appendChild(o);
    }
    sel.value = initial;
    sel.addEventListener('change', onChange);
    return sel;
  }

  private emitEndingsChange(): void {
    const endings: [string, string] = [this.styleLineStartSelect.value, this.styleLineEndSelect.value];
    if (this.selectionStyleType) {
      this.callbacks.onSelectedAnnotationStyleChange?.({ lineEndings: endings });
    } else if (this.editTool === 'line') {
      this.callbacks.onToolEndingsChange?.('line', endings);
    }
  }

  /** Inverse: derive UI value from a stored borderStyle. */
  private static borderToStrokeKind(border?: { style?: string; dashArray?: number[]; width?: number }): string {
    if (!border) return 'solid';
    if (border.style === 'dotted') return 'dotted';
    if (border.style === 'dashed') {
      // Imported PDFs land here as 'dashed' with a literal custom array;
      // surface a tight pattern (first dash ≤ width) as 'dotted' in the UI.
      const dash = border.dashArray;
      if (dash && dash.length >= 2 && dash[0] <= Math.max(1, (border.width ?? 1))) {
        return 'dotted';
      }
      return 'dashed';
    }
    return 'solid';
  }

  private emitSymbolChange(): void {
    const sym = this.styleCaretSymbolSelect.value as 'None' | 'P';
    if (this.selectionStyleType) {
      this.callbacks.onSelectedAnnotationStyleChange?.({ caretSymbol: sym });
    } else if (this.editTool === 'caret') {
      this.callbacks.onToolSymbolChange?.('caret', sym);
    }
  }

  private emitStrokeKindChange(): void {
    const kind = this.styleStrokeKindSelect.value as 'solid' | 'dashed' | 'dotted';
    if (this.selectionStyleType) {
      this.callbacks.onSelectedAnnotationStyleChange?.({
        strokeStyle: kind,
        // Clear any custom dashArray so the renderer/writer derives
        // a width-relative pattern.
        dashArray: null,
      });
    } else if (this.editTool && this.isWidthTool(this.editTool) && !this.isFontTool(this.editTool)) {
      this.callbacks.onToolStrokeKindChange?.(this.editTool, kind);
    }
  }

  /**
   * Show only the requested tabs. Pass an array of `{id, label}`. If only
   * one tab applies the bar is hidden and that tab's content shows.
   */
  private setApplicableTabs(tabs: Array<{ id: string; label: string }>): void {
    this.styleTabs = tabs.map(t => t.id);
    this.styleTabBar.innerHTML = '';
    if (tabs.length <= 1) {
      this.styleTabBar.classList.add('hidden');
    } else {
      this.styleTabBar.classList.remove('hidden');
      for (const tab of tabs) {
        const btn = document.createElement('button');
        btn.className = 'edit-style-tab';
        btn.dataset.tabTarget = tab.id;
        btn.textContent = tab.label;
        btn.addEventListener('click', () => this.activateTab(tab.id));
        this.styleTabBar.appendChild(btn);
      }
    }
    if (!this.styleTabs.includes(this.styleActiveTab)) {
      this.styleActiveTab = this.styleTabs[0];
    }
    this.activateTab(this.styleActiveTab);
  }

  private activateTab(tabId: string): void {
    this.styleActiveTab = tabId;
    this.styleTabBar.querySelectorAll<HTMLElement>('.edit-style-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tabTarget === tabId);
    });
    this.styleOptions.querySelectorAll<HTMLElement>('.edit-style-panel').forEach((panel) => {
      const tab = panel.dataset.tab!;
      panel.classList.toggle('hidden', !(this.styleTabs.includes(tab) && tab === tabId));
    });
  }

  /** Decide which tabs apply for a given tool/annotation type. */
  private tabsFor(typeOrTool: string): Array<{ id: string; label: string }> {
    const tabs: Array<{ id: string; label: string }> = [{ id: 'color', label: 'Color' }];
    if (typeOrTool === 'freetext') {
      tabs.push({ id: 'stroke', label: 'Font' });
    } else if (['ink', 'square', 'circle', 'line', 'polygon', 'polyline'].includes(typeOrTool)) {
      tabs.push({ id: 'stroke', label: 'Stroke' });
    }
    if (typeOrTool === 'line') {
      tabs.push({ id: 'endings', label: 'Endings' });
    }
    if (typeOrTool === 'fileattachment' || typeOrTool === 'link') {
      tabs.push({ id: 'label', label: 'Label' });
    }
    if (typeOrTool === 'caret') {
      tabs.push({ id: 'symbol', label: 'Symbol' });
    }
    return tabs;
  }

  private emitStyleChange(color: string): void {
    const opacity = parseInt(this.styleOpacityRange.value, 10) / 100;
    const width = parseInt(this.styleWidthRange.value, 10);
    this.styleColorInput.value = color;
    this.styleColorHex.value = color.toUpperCase();
    this.styleSwatches.querySelectorAll('.edit-color-swatch').forEach((s) => {
      (s as HTMLElement).classList.toggle('active', (s as HTMLElement).dataset.color?.toUpperCase() === color.toUpperCase());
    });

    if (this.selectionStyleType) {
      const widthVisible = !this.styleWidthSection.classList.contains('hidden');
      this.callbacks.onSelectedAnnotationStyleChange?.({
        color,
        opacity,
        ...(widthVisible ? { width } : {}),
      });
      return;
    }

    const tool = this.editTool;
    if (!this.isColoredTool(tool)) return;
    const isFreeText = tool === 'freetext';
    const fontSize = isFreeText ? width : 0;
    this.callbacks.onToolStyleChange?.(tool, color, opacity, isFreeText ? 0 : width, fontSize);
  }

  private isColoredTool(tool: Tool): boolean {
    return tool !== 'select' && tool !== 'hand' && tool !== 'eraser';
  }

  private isWidthTool(tool: Tool): boolean {
    return tool === 'ink' || tool === 'square' || tool === 'circle' || tool === 'line' || tool === 'freetext' || tool === 'polygon' || tool === 'polyline';
  }

  private isFontTool(tool: Tool): boolean {
    return tool === 'freetext';
  }

  updateStyleOptions(
    tool: Tool,
    color: string,
    opacity: number,
    width?: number,
    fontSize?: number,
    endings?: [string, string],
    strokeStyle?: 'solid' | 'dashed' | 'dotted',
    caretSymbol?: 'None' | 'P',
  ): void {
    if (!this.isColoredTool(tool)) {
      this.styleOptions.classList.add('hidden');
      return;
    }
    this.styleOptions.classList.remove('hidden');
    this.styleColorInput.value = color;
    this.styleColorHex.value = color.toUpperCase();
    this.styleOpacityRange.value = String(Math.round(opacity * 100));
    this.styleOpacityValue.textContent = `${Math.round(opacity * 100)}%`;
    this.styleSwatches.querySelectorAll('.edit-color-swatch').forEach((s) => {
      s.classList.toggle('active', (s as HTMLElement).dataset.color?.toUpperCase() === color.toUpperCase());
    });

    if (this.isWidthTool(tool)) {
      if (this.isFontTool(tool)) {
        this.styleWidthLabel.textContent = 'Font Size';
        this.styleWidthRange.min = '6';
        this.styleWidthRange.max = '72';
        const val = fontSize ?? 14;
        this.styleWidthRange.value = String(val);
        this.styleWidthValue.textContent = `${val}`;
        this.styleStrokeKindRow.classList.add('hidden');
      } else {
        this.styleWidthLabel.textContent = 'Width';
        this.styleWidthRange.min = '1';
        this.styleWidthRange.max = '12';
        const val = width ?? 2;
        this.styleWidthRange.value = String(val);
        this.styleWidthValue.textContent = `${val}`;
        this.styleStrokeKindRow.classList.remove('hidden');
        this.styleStrokeKindSelect.value = Sidebar.borderToStrokeKind({ style: strokeStyle, width });
      }
    }

    if (tool === 'line') {
      const [start, end] = endings ?? ['None', 'None'];
      this.styleLineStartSelect.value = start;
      this.styleLineEndSelect.value = end;
    }

    if (tool === 'caret') {
      this.styleCaretSymbolSelect.value = caretSymbol ?? 'None';
    }

    this.setApplicableTabs(this.tabsFor(tool));
  }

  setActiveTool(tool: Tool): void {
    this.editTool = tool;
    this.editContainer.querySelectorAll('.edit-tool-btn').forEach((btn) => {
      btn.classList.toggle('active', (btn as HTMLElement).dataset.tool === tool && tool !== 'select');
    });
    if (this.selectionStyleType) {
      // Selection mode wins over tool-default mode; nothing else to do.
      return;
    }
    if (this.isColoredTool(tool)) {
      this.styleOptions.classList.remove('hidden');
      this.updateStyleOptions(tool, this.styleColorInput.value, parseInt(this.styleOpacityRange.value, 10) / 100);
    } else {
      this.styleOptions.classList.add('hidden');
    }
  }

  /** Width section is meaningful for these annotation types (stroked shapes). */
  private static readonly WIDTH_TYPES = new Set(['square', 'circle', 'line', 'polygon', 'polyline', 'ink']);

  /**
   * Switch the style controls between "next-creation default" mode and
   * "edit selected annotation" mode. Pass null to revert to defaults.
   */
  setSelectedAnnotationStyle(
    annotation: { type: string; color?: string; opacity?: number; borderStyle?: { width?: number; style?: string; dashArray?: number[] }; lineEndings?: [string, string]; contents?: string; attachmentFileName?: string; caretSymbol?: 'None' | 'P' } | null,
  ): void {
    if (!annotation) {
      if (!this.selectionStyleType) return;
      this.selectionStyleType = null;
      this.styleSelectionHeader.classList.add('hidden');
      // Re-apply tool defaults for the active tool.
      this.setActiveTool(this.editTool);
      return;
    }

    this.selectionStyleType = annotation.type;
    this.styleSelectionHeader.classList.remove('hidden');
    this.styleSelectionHeader.textContent = `Editing ${annotation.type}`;
    this.styleOptions.classList.remove('hidden');

    const color = annotation.color ?? '#000000';
    const opacity = annotation.opacity ?? 1;
    this.styleColorInput.value = color;
    this.styleColorHex.value = color.toUpperCase();
    this.styleOpacityRange.value = String(Math.round(opacity * 100));
    this.styleOpacityValue.textContent = `${Math.round(opacity * 100)}%`;
    this.styleSwatches.querySelectorAll('.edit-color-swatch').forEach((s) => {
      s.classList.toggle('active', (s as HTMLElement).dataset.color?.toUpperCase() === color.toUpperCase());
    });

    if (Sidebar.WIDTH_TYPES.has(annotation.type)) {
      this.styleWidthLabel.textContent = 'Width';
      this.styleWidthRange.min = '1';
      this.styleWidthRange.max = '12';
      const w = annotation.borderStyle?.width ?? 2;
      this.styleWidthRange.value = String(w);
      this.styleWidthValue.textContent = String(w);
      this.styleStrokeKindRow.classList.remove('hidden');
      this.styleStrokeKindSelect.value = Sidebar.borderToStrokeKind(annotation.borderStyle);
    }

    if (annotation.type === 'line') {
      const [start, end] = annotation.lineEndings ?? ['None', 'None'];
      this.styleLineStartSelect.value = start;
      this.styleLineEndSelect.value = end;
    }

    if (annotation.type === 'fileattachment') {
      this.styleLabelInput.value = annotation.contents ?? '';
      const fname = annotation.attachmentFileName;
      this.styleLabelInput.placeholder = fname ? `Use filename (${fname})` : 'Use filename';
      this.styleLabelHint.textContent = fname
        ? 'Leave blank to show the filename on the page.'
        : '';
    } else if (annotation.type === 'link') {
      this.styleLabelInput.value = annotation.contents ?? '';
      const uri = (annotation as any)._action?.uri as string | undefined;
      this.styleLabelInput.placeholder = uri ? `Use URL (${uri})` : 'Use URL';
      this.styleLabelHint.textContent = uri
        ? 'Leave blank to show the URL on the page.'
        : '';
    }

    if (annotation.type === 'caret') {
      this.styleCaretSymbolSelect.value = annotation.caretSymbol ?? 'None';
    }

    this.setApplicableTabs(this.tabsFor(annotation.type));
  }
}
