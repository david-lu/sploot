import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig(({ mode }) => {
  if (mode === 'demo') {
    // Static build of the demo page (e.g. for GitHub Pages).
    return { base: './', build: { outDir: 'demo-dist' } };
  }
  return {
    build: {
      lib: {
        entry: resolve(__dirname, 'src/index.ts'),
        formats: ['es'],
        fileName: () => 'sploot.js',
      },
      sourcemap: true,
      // Dependencies stay imports, for the app's bundler to resolve.
      rolldownOptions: { external: ['fzstd'] },
    },
  };
});
