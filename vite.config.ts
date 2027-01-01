import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig(({ mode, command }) => {
  if (mode === 'demo') {
    // Static build of the demo page (e.g. for GitHub Pages).
    return { base: './', build: {
      outDir: 'demo-dist',
      rolldownOptions: { input: ['index.html', 'mesh/index.html'] },
    } };
  }
  return {
    // public/ holds the demo page's favicon: served in dev, left out of the library.
    // The worker starts on the first ABR import. Discover its dependency now to avoid a page reload.
    // The nested Monet app resolves its own sploot alias in its Vite config.
    optimizeDeps: { entries: ['index.html', 'mesh/index.html'], include: ['ag-psd'] },
    publicDir: command === 'build' ? false : 'public',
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
