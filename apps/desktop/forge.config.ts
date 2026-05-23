import type { ForgeConfig } from '@electron-forge/shared-types';
import { VitePlugin } from '@electron-forge/plugin-vite';

const config: ForgeConfig = {
  packagerConfig: {
    name: 'AnyEditor',
    executableName: 'anyeditor',
    // Register .pdf as a document type so Finder/Explorer routes opens here.
    extendInfo: {
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: 'Portable Document Format',
          CFBundleTypeExtensions: ['pdf'],
          CFBundleTypeRole: 'Editor',
          LSHandlerRank: 'Alternate',
          CFBundleTypeIconFile: 'icon.icns',
        },
      ],
      UTExportedTypeDeclarations: [
        {
          UTTypeIdentifier: 'com.adobe.pdf',
          UTTypeDescription: 'PDF document',
          UTTypeConformsTo: ['public.data', 'public.composite-content'],
          UTTypeTagSpecification: { 'public.filename-extension': ['pdf'], 'public.mime-type': 'application/pdf' },
        },
      ],
    },
  },
  makers: [
    { name: '@electron-forge/maker-zip' },
    { name: '@electron-forge/maker-dmg', config: {} },
  ],
  plugins: [
    new VitePlugin({
      build: [
        {
          entry: 'src/main/index.ts',
          config: 'vite.main.config.ts',
          target: 'main',
        },
        {
          entry: 'src/main/preload.ts',
          config: 'vite.preload.config.ts',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.ts',
        },
      ],
    }),
  ],
};

export default config;
