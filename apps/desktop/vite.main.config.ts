import { defineConfig } from 'vite';

export default defineConfig({
  resolve: {
    conditions: ['node'],
  },
  define: {
    MAIN_WINDOW_VITE_DEV_SERVER_URL: JSON.stringify(
      process.env.VITE_DEV_SERVER_URL ?? 'http://localhost:5173',
    ),
    MAIN_WINDOW_VITE_NAME: JSON.stringify(process.env.MAIN_WINDOW_VITE_NAME ?? 'main_window'),
  },
  build: {
    rollupOptions: {
      output: { format: 'cjs', entryFileNames: '[name].js' },
    },
  },
});
