import { defineConfig } from 'vite';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@anyeditor/core': path.resolve(__dirname, '../../packages/core/src'),
    },
  },
  optimizeDeps: {
    exclude: ['@anyeditor/core'],
  },
  build: {
    rollupOptions: {
      // Three HTML entries — the frame's main window, the per-tab
      // WebContentsView, and the transient print window. Vite picks
      // them all up automatically in dev mode (anything in the project
      // root is served), but production needs explicit declaration.
      input: {
        main: path.resolve(__dirname, 'index.html'),
        tab: path.resolve(__dirname, 'tab.html'),
        print: path.resolve(__dirname, 'print.html'),
      },
    },
  },
});
