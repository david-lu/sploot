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
  base: mode === 'site' ? '/soar/' : '/',
  build: {
    ...(mode === 'site' ? { outDir: '../demo-dist/soar', emptyOutDir: true } : { outDir: 'dist' }),
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        course: resolve(__dirname, 'course/index.html'),
        gallery: resolve(__dirname, 'gallery/index.html'),
        maker: resolve(__dirname, 'maker/index.html'),
        compare: resolve(__dirname, 'compare/index.html'),
      },
    },
  },
}));
