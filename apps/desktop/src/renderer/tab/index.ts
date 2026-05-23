/**
 * Tab renderer entry — one document per WebContentsView.
 *
 * Sub-phase 6b: this renderer instantiates the same {@link App} class
 * the frame uses, but in `tabMode` — toolbar, menu binding, drag-drop
 * and welcome view are suppressed. The result is a full document
 * controller (with the existing PDF parse pipeline, sidebar, viewer,
 * status bar, page-nav, search bar) scoped to exactly one file.
 *
 * tab:load → app.loadDocument (PDF) or app.openInTab (text/image)
 * Menu accelerators arrive via tab:command and are dispatched through
 * App.runViewCommand.
 */
import '../styles/main.css';
import './styles.css';
import { App } from '../app';
import { TEXT_EXTENSIONS } from '../components/text-editor-view';
import { IMAGE_EXTENSIONS } from '../components/image-editor-view';
import type { PDFSnapshot } from '../components/pdf-editor-view';
import type { ViewCommand } from '../components/editor-view';

const params = new URLSearchParams(location.search);
const tabId = params.get('id') ?? 'unknown';

const root = document.getElementById('tab')!;
const app = new App();
app.mount(root, { tabMode: true });

const api = (window as any).tabAPI;
if (api) {
  // Push dirty changes up to the frame's tab strip.
  app.onDirtyChange = (dirty) => { try { api.setDirty(dirty); } catch {} };

  api.onLoad(async (
    _event: any,
    payload: { bytes: Uint8Array; name: string; path?: string; snapshot?: unknown },
  ) => {
    const ext = payload.name.split('.').pop()?.toLowerCase() ?? '';
    const bytes = new Uint8Array(payload.bytes);
    try {
      if (TEXT_EXTENSIONS.has(ext) || IMAGE_EXTENSIONS.has(ext)) {
        const view = await app.openInTab(bytes, payload.name, payload.path);
        if (payload.snapshot != null) {
          try { await view.applySnapshot(payload.snapshot); } catch (e) {
            console.warn('snapshot apply failed:', e);
          }
        }
        try { api.setTitle(view.getDisplayName()); } catch {}
      } else {
        // PDF — route through the full parse pipeline. The snapshot
        // shape is the PDF-specific record; map it into loadDocument's
        // opts so the form/annotation overlays see the restored
        // state on first render.
        const snap = payload.snapshot as PDFSnapshot | undefined;
        await app.loadDocument(bytes, payload.path, payload.name, {
          initialPage: snap?.currentPage,
          initialScale: snap?.scale,
          formFieldValues: snap?.formFieldValues,
          xfaFieldValues: snap?.xfaFieldValues,
          annotations: snap?.annotations,
          isDirty: snap?.isDirty,
        });
        // After load, push the parsed title up. The fileTabs array
        // is private; reach in via any-cast since we know we're
        // hosting this App.
        const tab = (app as any).fileTabs?.[0];
        try { api.setTitle(tab?.name ?? payload.name); } catch {}
      }
    } catch (e: any) {
      console.error('Tab load failed:', e);
    }
  });

  // Menu accelerators forwarded from main — dispatch via the App's
  // public command runner.
  api.onCommand?.((_event: any, command: string) => {
    try { app.runViewCommand(command as ViewCommand); }
    catch (e) { console.warn(`Tab command "${command}" failed:`, e); }
  });

  api.ready();
}

// Surface for ad-hoc CDP probing.
(window as any).tab = { id: tabId, app };
