import { defineConfig, type Plugin } from 'vite';
import { createReadStream, existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

// monet uses sploot from its source next door (../src), so a change there
// shows here at once, with no build of sploot in between.
//
// `--mode site` builds it as a page of sploot's demo site, at /monet/ beside
// it (into ../demo-dist/monet: see the root's build:demo), leaving out what
// isn't in the repository (see leaveOutIgnored).
export default defineConfig(({ mode }) => ({
  // The worker starts on the first ABR import. Discover its dependency now to avoid a page reload.
  optimizeDeps: { include: ['ag-psd'] },
  resolve: { alias: { sploot: resolve(__dirname, '../src/index.ts') } },
  server: {
    port: 5180,
    strictPort: true,
    // (sploot's source is outside this folder.)
    fs: { allow: [resolve(__dirname, '..')] },
  },
  ...(mode === 'site'
    ? { base: '/monet/', build: { outDir: '../demo-dist/monet', emptyOutDir: true }, plugins: [leaveOutIgnored(resolve(__dirname, '../demo-dist/monet'))] }
    : { build: { outDir: 'dist' }, plugins: [demoThumbs()] }),
}));

/**
 * Remove ignored animation bakes from the site build,
 * so a build made here, where they are, publishes no more than one made from
 * the repository. Each `public/…` line of .gitignore is a plain path (a
 * pattern with a wildcard stops the build rather than leaking what it misses).
 */
function leaveOutIgnored(outDir: string): Plugin {
  return {
    name: 'monet-leave-out-ignored',
    apply: 'build',
    closeBundle() {
      const ignored = readFileSync(resolve(__dirname, '.gitignore'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('public/'));
      for (const line of ignored) {
        if (/[*?[\]!]/.test(line)) throw new Error(`monet: .gitignore's "${line}" is a pattern; leaveOutIgnored takes plain paths`);
        rmSync(resolve(outDir, line.slice('public/'.length)), { recursive: true, force: true });
      }
    },
  };
}

/**
 * The demo's scene thumbnails (../public/thumbs) at /thumbs/, as the site
 * serves them beside monet, for the scene picker on the dev server.
 */
function demoThumbs(): Plugin {
  const dir = resolve(__dirname, '../public/thumbs');
  return {
    name: 'monet-demo-thumbs',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/thumbs', (req, res, next) => {
        const name = decodeURIComponent((req.url ?? '').split('?')[0]).replace(/^\/+/, '');
        const file = resolve(dir, name);
        if (!/^[\w-]+\.webp$/.test(name) || !file.startsWith(dir) || !existsSync(file)) return next();
        res.setHeader('Content-Type', 'image/webp');
        createReadStream(file).pipe(res);
      });
    },
  };
}
