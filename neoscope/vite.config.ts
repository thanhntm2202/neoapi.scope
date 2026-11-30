import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const STATIC_ASSET_EXT_RE = /\.(png|jpe?g|gif|webp|svg|ico|avif)(\?.*)?$/i;
const MISSING_ASSET_PREFIX = '\0missing-static-asset:';
const TRANSPARENT_PIXEL_DATA_URI =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function missingStaticAssetFallbackPlugin(): Plugin {
  return {
    name: 'missing-static-asset-fallback',
    resolveId(source, importer) {
      if (!importer || !source.startsWith('.') || !STATIC_ASSET_EXT_RE.test(source)) {
        return null;
      }
      const cleanSource = source.split('?')[0];
      const importerDir = path.dirname(importer.split('?')[0]);
      const resolved = path.resolve(importerDir, cleanSource);
      if (!fs.existsSync(resolved)) {
        return `${MISSING_ASSET_PREFIX}${source}`;
      }
      return null;
    },
    load(id) {
      if (id.startsWith(MISSING_ASSET_PREFIX)) {
        const missingPath = id.slice(MISSING_ASSET_PREFIX.length);
        this.warn(`Missing non-critical static asset "${missingPath}"; using fallback.`);
        return `export default ${JSON.stringify(TRANSPARENT_PIXEL_DATA_URI)};`;
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [react(), missingStaticAssetFallbackPlugin()],
  build: {
    assetsInlineLimit: 4096,
    rollupOptions: {
      onwarn(warning, warn) {
        if (
          warning.code === 'UNRESOLVED_IMPORT' &&
          warning.exporter &&
          STATIC_ASSET_EXT_RE.test(warning.exporter)
        ) {
          console.warn(`[vite] Ignored missing static asset: ${warning.exporter}`);
          return;
        }
        warn(warning);
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    hmr: false,
  },
});
