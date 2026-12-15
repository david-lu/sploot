import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// Soar shares Fey with Monet next door (../monet/public/characters), so the
// model lives in one place. `--mode site` builds it as a page of sploot's demo
// site, at /soar/ (into ../demo-dist/soar).
export default defineConfig(({ mode }) => ({
  resolve: { dedupe: ['three'] },
  server: {
    port: 5181,
    strictPort: true,
    fs: { allow: [resolve(__dirname, '..')] },
  },
  assetsInclude: ['**/*.glb'],
  ...(mode === 'site'
    ? { base: '/soar/', build: { outDir: '../demo-dist/soar', emptyOutDir: true, chunkSizeWarningLimit: 1000 } }
    : { build: { outDir: 'dist', chunkSizeWarningLimit: 1000 } }),
}));
