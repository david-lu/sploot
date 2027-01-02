/** Time Soar2 on this machine: native High, the same flight with switches off and on, alternating inside one page.
 *
 *   npm run benchmark --prefix soar2 -- --diagnose         where today's frame goes, ranked, in about five minutes
 *   npm run benchmark --prefix soar2                       every Soar2 switch together
 *   npm run benchmark --prefix soar2 -- --each             also each switch on its own
 *   npm run benchmark --prefix soar2 -- --passes           also where the time goes, pass by pass
 *   npm run benchmark --prefix soar2 -- --cut              what each step costs in flight, by leaving it out
 *   npm run benchmark --prefix soar2 -- --live             also the frame rate on this display, and whether it holds the game back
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
  each: { type: 'boolean', default: false }, passes: { type: 'boolean', default: false }, cut: { type: 'boolean', default: false }, live: { type: 'boolean', default: false }, diagnose: { type: 'boolean', default: false },
  frames: { type: 'string' }, rounds: { type: 'string', default: '3' }, warm: { type: 'string' },
} });
if (args.diagnose) args.cut = args.passes = args.live = true;
args.frames ??= args.diagnose ? '60' : '90';
args.warm ??= args.diagnose ? '10' : '20';
const [width, height] = args.size.split('x').map(Number), frames = +args.frames, rounds = +args.rounds, warm = +args.warm;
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
    let time0 = performance.now();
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
    const takeOff = () => {
      soar.timeScale = 1;
      const start0 = { pos: [-118, 674, -170], heading: 35, mode: 'flying', noclip: false };
      soar.goTo({ ...start0, vel: [0, 0, 0], camera: { orbit: [35, 8, 1] } });
      const { yaw } = soar.flyer;
      soar.goTo({ ...start0, vel: [Math.sin(yaw) * 35, -3, Math.cos(yaw) * 35] });
      return [...soar.flyer.pos];
    };
    window.fly = async (frames, warm) => {
      const from = takeOff(), queue = [], ends = [], scripts = [];
      let start = 0;
      for (let i = 0; i < warm + frames; i++) {
        if (i === warm) { while (queue.length) await done(queue.shift()); start = performance.now(); scripts.length = 0; }
        if (window.verbose) console.log('frame', i);
        const before = performance.now();
        window.tick(time0 += 1000 / 60);
        scripts.push(performance.now() - before);
        queue.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0));
        if (queue.length > 2) await done(queue.shift());
        if (i >= warm) ends.push(performance.now());
      }
      while (queue.length) await done(queue.shift());
      const finish = performance.now() - start;
      const metres = Math.hypot(...soar.flyer.pos.map((x, i) => x - from[i]));
      if (soar.flyer.mode !== 'flying' || metres < (warm + frames) / 10) throw Error(`The flight stopped after ${metres.toFixed(0)} m (${soar.flyer.mode})`);
      const gaps = ends.slice(1).map((t, i) => t - ends[i]).sort((a, b) => a - b);
      const ms = finish / frames, js = scripts.reduce((a, b) => a + b, 0) / frames;
      scripts.sort((a, b) => a - b);
      return { ms, js, slow: gaps[Math.floor(gaps.length * 0.95)], slowJs: scripts[Math.floor(frames * 0.95)] };
    };
    /** The same flight at the display's own pace, as a player sees it: milliseconds between frames. */
    window.live = async (seconds, flight) => {
      const ticks = run => new Promise((done, failed) => {
        const at = [];
        const next = now => {
          try { run?.(now); } catch (error) { return failed(error); }
          at.push(now);
          if (now - at[0] < 1000 * seconds) requestAnimationFrame(next);
          else done(at.slice(1).map((t, i) => t - at[i]));
        };
        requestAnimationFrame(next);
      });
      if (flight) takeOff();
      // The page clock and the one stepped by hand drift apart. Keep the game's own going.
      let last;
      return ticks(flight ? now => { window.tick(time0 += last === undefined ? 1000 / 60 : now - last); last = now; } : undefined);
    };
    /** Milliseconds per pass, waiting for the GPU before and after each. The waits stop passes from overlapping,
     * so the sum is longer than a real frame. Use it to rank the passes, not to predict the frame rate. */
    window.passes = async frames => {
      const drain = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel), pixel = new Uint8Array(4);
      const wait = () => { const bound = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); drain(); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound); };
      const p = soar.picture, v = p.volume, short = p.picture, rows = {}, undo = [], whole = [];
      const time = (owner, method, name) => {
        const original = owner?.[method];
        if (typeof original !== 'function') return;
        const own = Object.hasOwn(owner, method);
        owner[method] = function (...args) {
          wait();
          const start = performance.now(), result = original.apply(this, args);
          wait();
          // Three asks for the shadow maps several times a frame. Count them together.
          const at = rows[name] ??= Array(frames).fill(0);
          at[whole.length] += performance.now() - start;
          return result;
        };
        undo.push(() => { if (own) owner[method] = original; else delete owner[method]; });
      };
      time(p, 'render', 'picture, all');
      time(p.actors, 'draw', 'moving shadows'); time(p.cityShadow, 'update', 'city shadow tile'); time(soar.renderer.shadowMap, 'render', 'sun shadow maps');
      time(v, 'render', 'clouds, all'); time(p.simpleVolume, 'render', 'clouds, all'); time(p.canopy, 'update', 'light through clouds');
      time(v.mesh, 'draw', 'cloud surface'); time(v.body, 'render', 'cloud pigment');
      time(p.skyField, 'update', 'wall distances'); time(p.targets, 'drawWorld', 'world and shadow maps');
      time(p.airTable, 'prepare', 'physical air table'); time(p.air, 'prepare', 'light shafts');
      time(short?.columns, 'render', 'lit air, small volume'); time(short?.deckPass, 'render', 'far deck'); time(p.wisps, 'render', 'wisps');
      for (const pass of [short?.graded, short?.plain]) time(pass, 'render', 'contact, air, clouds and sky');
      time(p.illumination, 'render', 'contact light and air'); time(p.tableIllumination, 'render', 'contact light and air');
      time(p.skyRays, 'render', 'sky per ray'); time(p.airVolume, 'render', 'haze grid'); time(p.sky, 'render', 'atmosphere');
      time(p.grade, 'render', 'tone'); time(short?.develop, 'render', 'tone');
      time(p.round, 'render', 'round steps'); time(p.upscale, 'render', 'upscale');
      time(p.dabs, 'capturePlants', 'plants for strokes'); time(p.dabs, 'render', 'strokes');
      time(p.brush, 'render', 'paint filter'); time(p.smooth, 'render', 'edge smoothing');
      try {
        for (let i = 0; i < frames; i++) {
          wait();
          const start = performance.now();
          window.tick(time0 += 1000 / 60);
          wait();
          whole.push(performance.now() - start);
          await turn();
        }
      } finally { undo.forEach(f => f()); }
      // A shadow map is redrawn now and then, so give the mean and the worst frame too.
      const row = list => {
        const sorted = [...list].sort((a, b) => a - b);
        return { mid: sorted[sorted.length >> 1], mean: list.reduce((a, b) => a + b, 0) / frames, worst: sorted.at(-1) };
      };
      return { 'whole frame, serial': row(whole), ...Object.fromEntries(Object.entries(rows).map(([k, list]) => [k, row(list)])) };
    };
    /** Leave steps of the frame out. The picture is wrong, but the other steps overlap as in a real frame, so the
     * time saved is the step's true share. Returns nothing; restore() puts the steps back. */
    const p = soar.picture, skipped = [];
    const short = p.picture;
    const rigs = o => o.children.some(c => c.isLight);
    const steps = {
      'world and shadows': [[p.targets, 'drawWorld']], clouds: [[p.volume, 'render'], [p.simpleVolume, 'render']],
      'contact, air, clouds and sky pass': [[p.illumination, 'render'], [p.tableIllumination, 'render'], [p.sky, 'render'],
        [short?.graded, 'render'], [short?.plain, 'render']],
      'lit air volume and shafts': [[p.air, 'prepare'], [p.airTable, 'prepare'], [p.skyRays, 'render'], [p.airVolume, 'render'], [short?.columns, 'render']],
      'far deck and wisps': [[short?.deckPass, 'render'], [p.wisps, 'render']],
      'moving shadows': [[p.actors, 'draw']],
      'buildings': () => p.scene.children.filter(o => o.name === 'city' || o.name === 'Soar2 · wall depth'),
      'rooftop props and plants': () => p.scene.children.filter(o => o.name === 'rooftops'),
      'Fey, robots, animals and effects': () => p.scene.children.filter(o => !o.isLight && !['city', 'rooftops', 'Soar2 · wall depth'].includes(o.name) && !rigs(o)),
      strokes: [[p.dabs, 'render'], [p.dabs, 'capturePlants']], upscale: [[p.round, 'render'], [p.upscale, 'render']],
      'paint filter': [[p.brush, 'render']],
    };
    steps['everything but the world'] = Object.entries(steps).filter(([name, list]) => Array.isArray(list) && name !== 'world and shadows' && name !== 'moving shadows').flatMap(([, list]) => list);
    window.leaveOut = name => {
      if (typeof steps[name] === 'function') {
        // Hide them from the world's own draw only. The shadow maps are drawn from the same scene, right after
        // three has listed what is in view, and have to keep their casters.
        const { shadowMap } = soar.renderer, drawWorld = p.targets.drawWorld, drawShadows = shadowMap.render;
        let hidden = [];
        const show = () => { for (const o of hidden) o.visible = true; hidden = []; };
        p.targets.drawWorld = function (...args) {
          hidden = steps[name]().filter(o => o.visible);
          for (const o of hidden) o.visible = false;
          try { return drawWorld.apply(this, args); } finally { show(); }
        };
        shadowMap.render = function (...args) { show(); return drawShadows.apply(this, args); };
        skipped.push(() => { delete p.targets.drawWorld; shadowMap.render = drawShadows; });
        return;
      }
      for (const [owner, method] of steps[name]) {
        if (typeof owner?.[method] !== 'function') throw Error(`The step "${name}" has lost a pass (${method}). Update soar2/benchmark.mjs`);
        const own = Object.hasOwn(owner, method), original = owner[method];
        // Later steps read what this one returns. Run it once more and hand that result on.
        let ran = false, result;
        owner[method] = function (...args) {
          if (!ran) { ran = true; result = original.apply(this, args); }
          return result;
        };
        skipped.push(() => { if (own) owner[method] = original; else delete owner[method]; });
      }
    };
    window.restore = () => { while (skipped.length) skipped.pop()(); };
    return { steps: Object.keys(steps), gpu: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown',
      size: [gl.drawingBufferWidth, gl.drawingBufferHeight], list: soar.optimizations.list() };
  });
  console.log(`${info.gpu}\n${info.size.join(' x ')}, High, ${rounds} x ${frames} frames in flight\n`);
  const known = Array.isArray(info.list) ? info.list.map(x => x.key ?? x.name ?? x) : Object.keys(info.list);
  const labels = await page.evaluate(async () => {
    const { OPTIMIZATIONS } = await import('/src/optimizations.ts');
    return Object.fromEntries(Object.entries(OPTIMIZATIONS).map(([k, v]) => [k, v.label]));
  });
  // These two add light to the picture instead of saving time. Leave them on for both sides.
  const looks = ['tracedSky', 'softSun'];
  const chosen = args.opt ? args.opt.split(',') : known.filter(k => labels[k]?.startsWith('Soar2:') && !looks.includes(k));
  for (const k of chosen) if (!known.includes(k)) throw Error(`No switch called ${k}. There are ${known.join(', ')}`);
  const set = (keys, on) => page.evaluate(([keys, on]) => { for (const k of keys) soar.optimizations.set(k, on, false); }, [keys, on]);
  const median = list => [...list].sort((a, b) => a - b)[list.length >> 1];
  const row = (name, runs) => {
    const ms = median(runs.map(r => r.ms));
    console.log(`${name.padEnd(34)}${ms.toFixed(1).padStart(8)} ms${(1000 / ms).toFixed(1).padStart(8)} fps`
      + `${median(runs.map(r => r.slow)).toFixed(1).padStart(9)} ms p95${median(runs.map(r => r.js)).toFixed(1).padStart(8)} ms script (p95 ${median(runs.map(r => r.slowJs)).toFixed(1)})`);
    return ms;
  };
  // The first pass through each setting compiles shaders and streams props, so it isn't counted.
  const compare = async (name, keys) => {
    const off = [], on = [];
    for (let i = -1; i < rounds; i++) for (const state of i % 2 ? [false, true] : [true, false]) {
      await set(keys, state);
      const result = await page.evaluate(([n, warm]) => fly(n, warm), [i < 0 ? Math.min(frames, 30) : frames, warm]);
      if (i >= 0) (state ? on : off).push(result);
    }
    await set(keys, true);
    const before = row(`${name}, off`, off), after = row(`${name}, on`, on);
    console.log(`${''.padEnd(34)}${(before / after).toFixed(2)}x faster, ${(before - after).toFixed(1)} ms saved\n`);
  };
  if (args.cut) {
    const run = (n = frames) => page.evaluate(([n, warm]) => fly(n, warm), [n, warm]);
    // Fly the whole picture on both sides of every cut, so a computer that heats up slows both alike.
    const cuts = [], frame = [];
    const cut = async (name, leave, back) => {
      const whole = [], without = [];
      for (let i = -1; i < rounds; i++) {
        const before = await run(i < 0 ? Math.min(10, frames) : frames);
        await leave();
        const result = await run(i < 0 ? Math.min(10, frames) : frames);
        await back();
        if (i >= 0) { whole.push(before.ms); without.push(result.ms); frame.push(before); }
      }
      const a = median(whole), b = median(without), spread = Math.max(...whole) - Math.min(...whole);
      cuts.push({ name, saved: a - b, share: (a - b) / a });
      console.log(`${name.padEnd(42)}${a.toFixed(1).padStart(8)} ->${b.toFixed(1).padStart(7)} ms${(a - b).toFixed(1).padStart(8)} ms saved   (whole picture varied by ${spread.toFixed(1)})`);
    };
    for (const name of info.steps) await cut(`without ${name}`, () => page.evaluate(n => leaveOut(n), name), () => page.evaluate(() => restore()));
    for (const look of looks) if (known.includes(look)) await cut(`without ${look}`, () => set([look], false), () => set([look], true));
    const fraction = await page.evaluate(() => soar.picture.sceneFraction);
    if (fraction) await cut(`scene at 0.5 of the canvas, not ${fraction}`,
      () => page.evaluate(() => { soar.picture.sceneFraction = 0.5; }), () => page.evaluate(f => { soar.picture.sceneFraction = f; }, fraction));
    const ratio = await page.evaluate(() => soar.renderer.getPixelRatio());
    for (const scale of [0.75, 0.5]) await cut(`${scale} of native width and height`,
      () => page.evaluate(r => soar.renderer.setPixelRatio(r), ratio * scale), () => page.evaluate(r => soar.renderer.setPixelRatio(r), ratio));
    console.log('\nThe whole picture, every flight above together');
    const ms = row('frame', frame), script = median(frame.map(r => r.js));
    console.log(script > 0.85 * ms ? 'Script is the limit: less GPU work would not raise the frame rate.'
      : `The GPU is the limit. Script alone would allow ${(1000 / script).toFixed(0)} fps.`);
    console.log('\nRanked: frame time saved by leaving each one out. They overlap, so the list does not add up to the frame.');
    for (const { name, saved, share } of cuts.sort((a, b) => b.saved - a.saved)) console.log(`${name.padEnd(42)}${saved.toFixed(1).padStart(8)} ms${(100 * share).toFixed(0).padStart(5)}%`);
    console.log();
  } else await compare(chosen.length === 1 ? chosen[0] : `${chosen.length} switches`, chosen);
  if (args.each && !args.cut && chosen.length > 1) for (const k of chosen) await compare(k, [k]);
  if (args.passes) {
    const at = {}, count = args.diagnose ? Math.round(2.5 * frames) : Math.min(40, frames);
    for (const state of args.diagnose ? [true] : [false, true]) {
      await set(chosen, state);
      await page.evaluate(n => fly(1, n), Math.min(30, warm + frames));
      at[state] = await page.evaluate(n => passes(n), count);
    }
    console.log('GPU and script, one pass at a time. Some steps contain others: picture, all > clouds, all > light through clouds.');
    console.log(`${''.padEnd(34)}${(args.diagnose ? '' : 'off').padStart(8)}   ${(args.diagnose ? 'typical' : 'on').padStart(8)}${'mean'.padStart(14)}${'worst'.padStart(11)}`);
    const show = n => n?.toFixed(1) ?? '-';
    const names = [...new Set([...Object.keys(at[true]), ...Object.keys(at[false] ?? {})])];
    names.sort((a, b) => (at[true][b]?.mean ?? -1) - (at[true][a]?.mean ?? -1));
    for (const k of names) {
      const off = at[false]?.[k], on = at[true][k];
      console.log(`${k.padEnd(34)}${(args.diagnose ? '' : show(off?.mid)).padStart(8)}   ${show(on?.mid).padStart(8)}${show(on?.mean).padStart(14)}${show(on?.worst).padStart(11)} ms`);
    }
  }
  if (args.live) {
    await set(chosen, true);
    const free = await page.evaluate(([n, warm]) => fly(n, warm), [frames, warm]);
    const idle = await page.evaluate(() => live(1, false)), flight = await page.evaluate(() => live(4, true));
    const refresh = median(idle), shown = flight.slice(Math.min(10, flight.length >> 2)), mean = shown.reduce((a, b) => a + b, 0) / shown.length;
    console.log(`\nOn this display, which refreshes every ${refresh.toFixed(1)} ms (${(1000 / refresh).toFixed(0)} Hz):`);
    console.log(`  shown every ${mean.toFixed(1)} ms (${(1000 / mean).toFixed(0)} fps), while the flight without the display takes ${free.ms.toFixed(1)} ms a frame (${(1000 / free.ms).toFixed(0)} fps)`);
    const held = new Map();
    for (const gap of shown) { const n = Math.max(1, Math.round(gap / refresh)); held.set(n, (held.get(n) ?? 0) + 1); }
    for (const [n, count] of [...held].sort(([a], [b]) => a - b)) console.log(`  ${(100 * count / shown.length).toFixed(0).padStart(3)}% of frames stay up for ${n} refresh${n > 1 ? 'es' : ''} (${(n * refresh).toFixed(1)} ms)`);
    console.log(mean > 1.15 * Math.max(refresh, free.ms) ? '  Waiting for the display costs frames here: a small saving can gain a whole step.'
      : free.ms < refresh ? '  The display is the limit.' : '  The frame itself is the limit, not the display.');
  }
} finally {
  await browser?.close();
  await server.close();
}
