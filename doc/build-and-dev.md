# Build and Development

## Stack

- **Electron 33** with `contextIsolation: true`, `nodeIntegration: false`,
  `sandbox: false` (sandbox off because we need `child_process` and
  `fs` in main; the renderers are isolated via context bridges).
- **Vite 6** as the bundler, with Electron Forge's Vite plugin
  orchestrating main + preload + renderer builds.
- **TypeScript** end-to-end (renderer + main + core package).
- **npm workspaces** monorepo: `apps/*` + `packages/*`.

## Workspace layout

```
PDFEditor/
├── package.json               # workspaces: ['apps/*', 'packages/*']
├── package-lock.json
├── tsconfig.base.json
├── packages/core/             # @anyeditor/core — PDF library, headless
│   ├── package.json
│   ├── tsconfig.json
│   └── src/                   # see core sub-doc
├── apps/desktop/              # The Electron app
│   ├── package.json
│   ├── tsconfig.json
│   ├── forge.config.ts        # Electron Forge config
│   ├── vite.main.config.ts    # Vite config for main process
│   ├── vite.preload.config.ts # Vite config for preloads
│   ├── vite.renderer.config.ts# Vite config for renderers
│   ├── index.html             # Frame entrypoint
│   ├── tab.html               # Tab entrypoint
│   └── src/
│       ├── main/              # Main-process source
│       └── renderer/          # Renderer source
└── apps/mobile/               # Future Expo app (placeholder)
```

## Running in development

The standard way:

```bash
npm install
npm run dev:desktop
# or, from apps/desktop:
npx electron-forge start
```

This spawns Vite's dev server (port 5173) and launches Electron with
the main bundle. Frame renderer hot-reloads via Vite HMR; main +
preload bundles get watched + recompiled by Forge's plugin.

## Agent-driven launch

Electron Forge's `start` exits and tears down Electron when stdin
isn't a TTY (e.g. when run from a Claude Code agent). For headless
testing, launch the two pieces separately:

```bash
# Terminal 1 (or background, from apps/desktop):
npx vite

# Terminal 2 (or background):
npx electron --remote-debugging-port=9223 .vite/build/index.js
```

The dev server runs on `:5173`. Electron loads `.vite/build/index.js`
(the bundled main process) which itself points at
`http://localhost:5173` (via `MAIN_WINDOW_VITE_DEV_SERVER_URL`
substituted at bundle time).

The `--remote-debugging-port=9223` exposes Chrome DevTools Protocol
for headless poking. The `mcp__native-devtools__cdp_*` tools attach
via this port.

## The multi-renderer build

Forge's `VitePlugin` config (`forge.config.ts`):

```ts
new VitePlugin({
  build: [
    { entry: 'src/main/index.ts',     config: 'vite.main.config.ts',     target: 'main'    },
    { entry: 'src/main/preload.ts',   config: 'vite.preload.config.ts',  target: 'preload' },
    { entry: 'src/main/tab-preload.ts', config: 'vite.preload.config.ts', target: 'preload' },  // ← added in sub-phase 1
  ],
  renderer: [
    { name: 'main_window', config: 'vite.renderer.config.ts' },
  ],
})
```

Three preload entry points might be a more natural way to express the
three different renderer surfaces, but for the moment the renderer is
unified — Vite serves both `index.html` (frame) and `tab.html` (tab)
out of the same dev server, just at different URLs:

- `http://localhost:5173/` → frame
- `http://localhost:5173/tab.html?id=t-N&type=pdf` → tab

In production (`electron-forge package`), both HTML files end up in
`.vite/renderer/main_window/` and are loaded via `loadFile()`.

## Vite renderer config

`vite.renderer.config.ts` is short:

```ts
export default defineConfig({
  resolve: {
    alias: {
      '@anyeditor/core': path.resolve(__dirname, '../../packages/core/src'),
    },
  },
  optimizeDeps: {
    exclude: ['@anyeditor/core'],
  },
});
```

The alias makes `@anyeditor/core` resolve to the source files, not a
built artifact. This means: edit a file in `packages/core/src/` →
Vite HMR fires in the renderers that import it. No build step.

`optimizeDeps.exclude` keeps Vite from pre-bundling `@anyeditor/core`
into a single chunk — the renderer code-splits per-import.

## Vite main + preload configs

`vite.main.config.ts` / `vite.preload.config.ts` are mostly empty:

```ts
export default defineConfig({
  resolve: { conditions: ['node'] },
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
```

CJS output because Electron's main process is CJS by default. The two
`define` substitutions get baked into the main bundle so it knows the
dev-server URL + the renderer build directory name.

## Doing a bare main/preload rebuild (agent-mode)

Forge handles main/preload rebuilds during `electron-forge start`,
but with the agent-driven split-launch you need to rebuild manually
when changing main or preload source. The pattern (used throughout
the development session):

```js
// build-main.tmp.mjs
import { build } from 'vite';
import path from 'path';
const cwd = '/Users/daniel/Desktop/PDFEditor/apps/desktop';
await build({
  configFile: path.join(cwd, 'vite.main.config.ts'),
  root: cwd,
  build: {
    outDir: path.join(cwd, '.vite/build'),
    emptyOutDir: false,
    ssr: true,
    rollupOptions: {
      input: path.join(cwd, 'src/main/index.ts'),
      output: { format: 'cjs', entryFileNames: 'index.js' },
    },
    minify: true,
  },
});
// repeat for preload.ts and tab-preload.ts
```

Then `node build-main.tmp.mjs` and restart Electron. `ssr: true` tells
Vite this is for Node, not the browser — externalises `electron`,
`fs`, `path`, etc.

## Production package

```bash
cd apps/desktop
npx electron-forge package    # → out/AnyEditor-darwin-arm64/
npx electron-forge make       # → out/make/AnyEditor.dmg + .zip
```

Makers configured in `forge.config.ts`:
- `@electron-forge/maker-zip` (zip artifact)
- `@electron-forge/maker-dmg` (macOS disk image)

The packager registers `.pdf` as a document type so the OS routes
"Open With AnyEditor" to the app (see `packagerConfig.extendInfo`).

## TypeScript

Root `tsconfig.base.json` sets shared settings. Each workspace has
its own `tsconfig.json` that extends it. `packages/core` is
type-checked separately; the desktop app pulls core's `src/*.ts`
files directly (no build needed thanks to the Vite alias).

Type errors don't block the build — Vite happily ships JS even when
TypeScript complains. CI should run `tsc --noEmit -p tsconfig.json`
separately. (Not currently set up — pre-existing issue.)

## Native modules

`pkcs11js` is the one native dep (PKCS#11 hardware token signing).
It's only required by the main process. The build keeps it as a
native external import — bundled `.vite/build/index.js` references
`require('pkcs11js')` and the `.node` binary is resolved at runtime.

If you don't need hardware-token signing, the rest of the app builds
and runs without pkcs11js — just don't trigger the signing flow.

## Hot reload behaviour

| Change | What rebuilds | App must restart? |
|---|---|---|
| `src/renderer/**/*.{ts,css}` | Vite HMR replaces module in running renderer | No (frame + each tab) |
| `packages/core/src/**/*.ts` | Vite HMR (imported via alias) | No (frame + each tab) |
| `src/renderer/index.ts` / `tab/index.ts` (entry) | Full reload of the affected renderer | No, but page reloads |
| `index.html` / `tab.html` | Full reload | No, page reloads |
| `src/main/*.ts` | Forge rebuilds; with agent split-launch must rebuild manually | Yes |
| `src/main/preload.ts` | same | Yes |
| `src/main/tab-preload.ts` | same | Yes (must close + reopen each tab to pick up new preload) |
| `forge.config.ts` / `vite.*.config.ts` | Vite restarts (or Forge does in `start` mode) | Yes |

The HMR-friendly path is renderer + core. Main-process changes are the
slow loop — minimize them, and keep `window-manager.ts` thin enough
that rebuilds are fast.

## Dependencies of note

| Package | Why |
|---|---|
| `pdf-lib` | PDF write — incremental + full save, form fill, encryption read (limited) |
| `pdfjs-dist` | PDF render + text extraction + initial AcroForm parse |
| `tesseract.js` | OCR (lazy-imported only when requested) |
| `node-forge` | RSA + X.509 work for PKCS#12 + PAdES signing in main |
| `pkcs11js` | Hardware token signing (PKCS#11 device interface) |
| `three` | 3D PDF rendering (PRC / U3D viewer) |
| `electron-forge` + plugins | Build + package + make |

## Common scripts

| Script | What |
|---|---|
| `npm install` (root) | Install all workspaces |
| `npm run dev:desktop` | Forge `start` |
| `npm run build` (apps/desktop) | Forge `make` (DMG + ZIP) |
| `npm run package` (apps/desktop) | Forge `package` (unpackaged .app) |
| `npx tsc --noEmit -p apps/desktop/tsconfig.json` | Type-check renderer + main |

## Known limitations of the build

- Forge's VitePlugin doesn't natively know about `tab-preload.ts` as a
  separate preload artifact. It works because both preloads share the
  same Vite config; we just register an extra `build` entry.
- Source maps for the main process aren't first-class — debugging the
  main process requires `--inspect` flag and squinting at the bundled
  output.
- HMR for `src/renderer/tab/index.ts` reloads the tab's entire DOM
  (and its App instance). For PDFs this re-runs the parse pipeline,
  which can be slow. During heavy main-process iteration, opening
  fresh tabs is faster than waiting for HMR.
