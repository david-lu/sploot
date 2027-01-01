import { defineConfig } from 'vite';
import { cityBake } from './scripts/bake-soar2.mjs';
import { resolve } from 'node:path';

// Both editions use exactly the same game entry points and assets.
export default defineConfig(async ({ mode, command }) => {
  const forward = mode === 'soar2' || mode === 'soar2-site';
  const site = mode === 'site' || mode === 'soar2-site';
  const name = forward ? 'soar2' : 'soar';
  const outDir = site ? `../demo-dist/${name}` : forward ? '../soar2/dist' : 'dist';
  const city = forward && await cityBake(import.meta.dirname, command);
  return {
    plugins: [city && city.plugin],
    define: { 'import.meta.env.SOAR2': forward, 'import.meta.env.SOAR2_CITY': JSON.stringify(city ? city.path : '') },
    resolve: { dedupe: ['three', 'postprocessing'] },
    server: {
      port: forward ? 5182 : 5181,
      strictPort: true,
      fs: { allow: [resolve(import.meta.dirname, '..')] },
    },
    assetsInclude: ['**/*.glb'],
    base: site ? `/${name}/` : '/',
    build: {
      outDir, emptyOutDir: true,
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        input: {
          main: resolve(import.meta.dirname, 'index.html'),
          course: resolve(import.meta.dirname, 'course/index.html'),
          gallery: resolve(import.meta.dirname, 'gallery/index.html'),
          maker: resolve(import.meta.dirname, 'maker/index.html'),
          compare: resolve(import.meta.dirname, 'compare/index.html'),
        },
      },
    },
  };
});
