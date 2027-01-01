/** Time Soar2 on this machine: native High, the same flight with switches off and on, alternating inside one page.
 *
 *   npm run benchmark --prefix soar2                       every Soar2 switch together
 *   npm run benchmark --prefix soar2 -- --each             also each switch on its own
 *   npm run benchmark --prefix soar2 -- --opt a,b          only these switches
 *   npm run benchmark --prefix soar2 -- --size 1728x1117   another page size, in CSS pixels at 2x
 *
 * Plug the computer in, turn Low Power Mode off and close other GPU work. At most two frames are in flight, as in a
 * browser, so the result is throughput without the display's refresh limit. Needs `npm ci` in soar/. */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({ options: {
  size: { type: 'string', default: '1512x982' }, dpr: { type: 'string', default: '2' }, opt: { type: 'string', default: '' },
  each: { type: 'boolean', default: false }, frames: { type: 'string', default: '90' }, rounds: { type: 'string', default: '3' },
} });
const [width, height] = args.size.split('x').map(Number), frames = +args.frames, rounds = +args.rounds;
if (![width, height, frames, rounds, +args.dpr].every(n => n > 0)) throw Error('--size WIDTHxHEIGHT, --dpr, --frames and --rounds must be positive');
const root = resolve(import.meta.dirname, '../soar');
const require = createRequire(resolve(root, 'package.json'));
const { chromium } = require('playwright-core');
const { createServer } = await import(pathToFileURL(resolve(root, 'node_modules/vite/dist/node/index.js')).href);

process.chdir(root);
const server = await createServer({
  root, mode: 'soar2', cacheDir: 'node_modules/.vite-soar2-benchmark', logLevel: 'error',
  server: { host: '127.0.0.1', port: 5482, strictPort: false, hmr: false, watch: null },
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    headless: process.env.HEADLESS === '1', channel: process.env.CHROME_PATH ? undefined : 'chrome', executablePath: process.env.CHROME_PATH,
    args: ['--enable-gpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : []), ...(process.env.CHROME_ARGS?.split(' ') ?? [])],
  });
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: +args.dpr });
  page.setDefaultTimeout(600_000);
  if (process.env.VERBOSE) { page.on('console', m => console.log(m.text().slice(0, 300))); await page.addInitScript(() => { window.verbose = true; }); }
  page.on('pageerror', e => console.error('page error:', e.message));
  // Step the game's own frame by hand, so every flight sees the same moments.
  await page.addInitScript(() => {
    const raf = requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => {
      if (callback.name !== 'frame') return raf(callback);
      window.tick = callback;
      return 1;
    };
  });
  await page.goto(`${server.resolvedUrls.local[0]}?performance=high&renderer=soar2`);
  await page.waitForFunction(() => window.tick && window.soar && !document.querySelector('#loading'), null, { polling: 500 });
  const info = await page.evaluate(() => {
    const gl = soar.renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
    let time = performance.now();
    const turn = () => new Promise(done => { const c = new MessageChannel(); c.port1.onmessage = done; c.port2.postMessage(0); });
    const done = async sync => {
      for (;;) {
        const status = gl.clientWaitSync(sync, gl.SYNC_FLUSH_COMMANDS_BIT, 0);
        if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) break;
        if (status === gl.WAIT_FAILED) throw Error('The GPU was reset during the flight');
        await turn();
      }
      gl.deleteSync(sync);
    };
    /** Wall-clock milliseconds per frame, and time spent in the game's own JavaScript. */
    window.fly = async (frames, warm) => {
      soar.timeScale = 1;
      soar.goTo({ pos: [-118, 674, -170], heading: 35, mode: 'flying', vel: [20, -3, -28], camera: { orbit: [35, 8, 1] } });
      const queue = [], ends = [];
      let cpu = 0, start = 0;
      for (let i = 0; i < warm + frames; i++) {
        if (i === warm) { while (queue.length) await done(queue.shift()); start = performance.now(); cpu = 0; }
        if (window.verbose) console.log('frame', i);
        const before = performance.now();
        window.tick(time += 1000 / 60);
        cpu += performance.now() - before;
        queue.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0));
        if (queue.length > 2) await done(queue.shift());
        if (i >= warm) ends.push(performance.now());
      }
      while (queue.length) await done(queue.shift());
      const gaps = ends.slice(1).map((t, i) => t - ends[i]).sort((a, b) => a - b);
      return { ms: (performance.now() - start) / frames, js: cpu / frames, slow: gaps[Math.floor(gaps.length * 0.95)] };
    };
    return { gpu: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown',
      size: [gl.drawingBufferWidth, gl.drawingBufferHeight], list: soar.optimizations.list() };
  });
  console.log(`${info.gpu}\n${info.size.join(' x ')}, High, ${rounds} x ${frames} frames in flight\n`);
  const known = Array.isArray(info.list) ? info.list.map(x => x.key ?? x.name ?? x) : Object.keys(info.list);
  const labels = await page.evaluate(async () => {
    const { OPTIMIZATIONS } = await import('/src/optimizations.ts');
    return Object.fromEntries(Object.entries(OPTIMIZATIONS).map(([k, v]) => [k, v.label]));
  });
  const chosen = args.opt ? args.opt.split(',') : known.filter(k => labels[k]?.startsWith('Soar2:'));
  for (const k of chosen) if (!known.includes(k)) throw Error(`No switch called ${k}. There are ${known.join(', ')}`);
  const set = (keys, on) => page.evaluate(([keys, on]) => { for (const k of keys) soar.optimizations.set(k, on, false); }, [keys, on]);
  const median = list => [...list].sort((a, b) => a - b)[list.length >> 1];
  const row = (name, runs) => {
    const ms = median(runs.map(r => r.ms));
    console.log(`${name.padEnd(34)}${ms.toFixed(1).padStart(8)} ms${(1000 / ms).toFixed(1).padStart(8)} fps`
      + `${median(runs.map(r => r.slow)).toFixed(1).padStart(9)} ms p95${median(runs.map(r => r.js)).toFixed(1).padStart(8)} ms script`);
    return ms;
  };
  // The first pass through each setting compiles shaders and streams props, so it isn't counted.
  const compare = async (name, keys) => {
    const off = [], on = [];
    for (let i = -1; i < rounds; i++) for (const state of i % 2 ? [false, true] : [true, false]) {
      await set(keys, state);
      const result = await page.evaluate(([n, warm]) => fly(n, warm), [i < 0 ? Math.min(frames, 30) : frames, 20]);
      if (i >= 0) (state ? on : off).push(result);
    }
    await set(keys, true);
    const before = row(`${name}, off`, off), after = row(`${name}, on`, on);
    console.log(`${''.padEnd(34)}${(before / after).toFixed(2)}x faster, ${(before - after).toFixed(1)} ms saved\n`);
  };
  await compare(chosen.length === 1 ? chosen[0] : `${chosen.length} switches`, chosen);
  if (args.each && chosen.length > 1) for (const k of chosen) await compare(k, [k]);
} finally {
  await browser?.close();
  await server.close();
}
