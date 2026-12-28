#!/usr/bin/env node
/**
 * Photograph Soar from fixed cameras, for before and after.
 *
 *   node .claude/skills/gamedev/scripts/shots.mjs shots/before
 *   node .claude/skills/gamedev/scripts/shots.mjs shots/after --looks "Clear day,Golden hour" --only skyline,wall
 *   node .claude/skills/gamedev/scripts/shots.mjs shots/after --views my-views.json --quality High --time
 *
 * Starts its own Vite server and Chrome with its own profile, wiped of settings, so saved settings and other sessions' servers are left alone.
 * --soar DIR photographs another checkout. It needs that checkout's own installs (npm ci in the root, monet and soar).
 * --renderer webgl for the fallback. --size 1600x900. --query "opt=mossTable:0" adds to the address.
 * --views takes [{ "name": "ledge", "goTo": {...} }], where goTo is what soar.where() or Debug, Copy position gives.
 * Soar takes most of a minute to build its city, then a few seconds a view: ask for every view and look in one run.
 * --time also writes timings.csv (GPU drained every frame) for compare.py --limit. Close other GPU work first.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    soar: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '../../../../soar') },
    looks: { type: 'string', default: 'Clear day' },
    quality: { type: 'string', default: 'Medium' },
    renderer: { type: 'string', default: 'webgpu' },
    size: { type: 'string', default: '1600x900' },
    query: { type: 'string', default: '' },
    only: { type: 'string' },
    views: { type: 'string' },
    time: { type: 'boolean', default: false },
  },
});
if (!positionals[0]) throw Error('Say where the pictures go: shots.mjs OUTDIR');
const out = resolve(positionals[0]), soarDir = resolve(args.soar);
const [width, height] = args.size.split('x').map(Number);

const free = (pos, heading, tilt, zoom = 1) =>
  ({ pos, heading, noclip: true, vel: [0, 0, 0], camera: { orbit: [heading, tilt, zoom] } });
/** Near, middle and far, above and below the banks. The painting has to hold at each. */
const VIEWS = [
  { name: 'spawn' },
  { name: 'figure', goTo: { camera: { orbit: [62, 1, 0.45] } } },
  { name: 'skyline', goTo: free([-118, 674, -170], 35, 10) },
  { name: 'skyline-away', goTo: free([-118, 674, -170], 215, 10) },
  { name: 'in-clouds', goTo: free([-118, 19, -170], 210, 10) },
  { name: 'look-down', goTo: free([-118, 674, -170], 35, 55) },
  { name: 'look-up', goTo: free([-118, 330, -170], 35, -35) },
  { name: 'wall', goTo: free([12, 614, 15], -145, 25) },
];
let views = args.views ? JSON.parse(readFileSync(args.views, 'utf8')) : VIEWS;
if (args.only) {
  const names = args.only.split(',').map((s) => s.trim());
  const unknown = names.filter((n) => !views.some((v) => v.name === n));
  if (unknown.length) throw Error(`No view called ${unknown.join(', ')}. There are ${views.map((v) => v.name).join(', ')}`);
  views = views.filter((v) => names.includes(v.name));
}

if (!existsSync(join(soarDir, 'node_modules/playwright-core'))) {
  throw Error(`${soarDir} has no current install. Run npm ci in the root, monet and soar of that checkout, or pass --soar.`);
}
const require = createRequire(join(soarDir, 'package.json'));
const { chromium } = require('playwright-core');
const { createServer } = await import(pathToFileURL(join(soarDir, 'node_modules/vite/dist/node/index.js')).href);

process.chdir(soarDir);
const server = await createServer({
  root: soarDir, logLevel: 'error', cacheDir: 'node_modules/.vite-shots',
  server: { host: 'localhost', port: 5391, strictPort: false },
});
await server.listen();
let browser;
try {
  // Keep Chrome's compiled shaders between runs: they are most of the wait for the first frame. They are filed by
  // address, hence the usual port. A second run at the same time can't share the profile, and starts a fresh one.
  const options = {
    channel: process.env.CHROME_PATH ? undefined : 'chrome',
    executablePath: process.env.CHROME_PATH,
    args: ['--enable-gpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
    viewport: { width: width + 300, height }, // (the debug sidebar takes 300 px, and holds the looks)
  };
  const profile = join(soarDir, 'node_modules/.shots-profile');
  browser = await chromium.launchPersistentContext(profile, options).catch(() => chromium.launchPersistentContext('', options));
  const page = await browser.newPage();
  const address = server.resolvedUrls.local[0];
  // Saved settings and baked shadows from an earlier run must not get into this one.
  await (await browser.newCDPSession(page)).send('Storage.clearDataForOrigin', { origin: new URL(address).origin, storageTypes: 'all' });
  page.setDefaultTimeout(120000);
  page.on('pageerror', (e) => console.error('page error:', e.message));
  // Step the game's own frame by hand, so every run sees the same moments.
  await page.addInitScript(() => {
    const raf = requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => {
      if (callback.name !== 'frame') return raf(callback);
      window.tick = callback;
      return 1;
    };
  });
  await page.goto(`${address}?debug=1&renderer=${args.renderer}${args.query ? '&' + args.query : ''}`);
  await page.waitForFunction(() => window.tick && window.soar && !document.querySelector('#loading'));
  const drawn = await page.evaluate((quality) => {
    const control = (label) => document.querySelector(`[aria-label="${label}"]`);
    window.choose = (label, value) => {
      const box = control(label);
      box.value = value;
      if (box.value !== value) throw Error(`${label} has no ${value}. There are ${[...box.options].map((o) => o.value).join(', ')}`);
      box.dispatchEvent(new Event('change', { bubbles: true }));
    };
    choose('Quality preset', quality);
    if (control('Adaptive resolution').checked) control('Adaptive resolution').click();
    let time = performance.now();
    window.advance = (frames) => { for (let i = 0; i < frames; i++) window.tick((time += 1000 / 60)); };
    window.drain = async () => {
      const { renderer } = soar;
      if (renderer.device) await renderer.device.queue.onSubmittedWorkDone();
      else {
        const gl = renderer.getContext();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      }
    };
    return soar.renderer.domElement.dataset.renderer;
  }, args.quality);
  if (drawn !== args.renderer) console.warn(`Asked for ${args.renderer}, Soar is drawing with ${drawn}.`);
  // Only the picture: the painting is judged without the HUD over it.
  await page.addStyleTag({ content: 'body > :not(:has(canvas)):not(canvas):not([aria-label="Soar options"]) { visibility: hidden !important }' });

  mkdirSync(out, { recursive: true });
  const looks = args.looks.split(',').map((s) => s.trim()), rows = [];
  for (const look of looks) {
    await page.evaluate((look) => choose('Style preset', look), look);
    for (const { name, goTo } of views) {
      const label = looks.length > 1 ? `${name}-${look.toLowerCase().replaceAll(' ', '-')}` : name;
      await page.evaluate(async (goTo) => {
        soar.timeScale = 1;
        if (goTo) soar.goTo(goTo);
        // Real pauses between batches let workers, tiles and textures arrive.
        for (let i = 0; i < 8; i++) {
          advance(8);
          await drain();
          await new Promise((done) => setTimeout(done, 60));
        }
        soar.timeScale = 0;
        advance(4);
        await drain();
      }, goTo);
      await page.screenshot({ path: join(out, `${label}.png`), clip: { x: 0, y: 0, width, height } });
      let note = '';
      if (args.time) {
        const ms = await page.evaluate(async () => {
          const times = [];
          for (let i = 0; i < 120; i++) {
            const start = performance.now();
            advance(1);
            await drain();
            if (i >= 20) times.push(performance.now() - start);
          }
          return times.sort((a, b) => a - b);
        });
        const at = (share) => ms[Math.min(ms.length - 1, Math.floor(share * ms.length))].toFixed(2);
        rows.push(`${label},${at(0.5)},${at(0.99)}`);
        note = `   ${at(0.5)} ms, slowest 1 % ${at(0.99)} ms`;
      }
      console.log(label + note);
    }
  }
  if (args.time) writeFileSync(join(out, 'timings.csv'), ['name,median_ms,slow1_ms', ...rows].join('\n') + '\n');
  console.log(`${drawn}, ${args.quality}, ${width}x${height}: ${out}`);
} finally {
  await browser?.close();
  await server.close();
}
