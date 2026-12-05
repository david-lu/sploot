import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// monet uses sploot from its source next door (../src), so a change there
// shows here at once, with no build of sploot in between.
export default defineConfig({
  resolve: { alias: { sploot: resolve(__dirname, '../src/index.ts') } },
  server: {
    port: 5180,
    strictPort: true,
    // (sploot's source is outside this folder.)
    fs: { allow: [resolve(__dirname, '..')] },
  },
  build: { outDir: 'dist' },
});
