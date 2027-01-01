import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer, preview } from 'vite';

// Same screen, viewpoints and Walrus flight as soar/scripts/test-webgpu.mjs.
// Count real game draws and include the final GPU drain in elapsed time.
const profile = process.argv.includes('--profile');
const capture = process.argv.includes('--capture');
const preset = process.argv.slice(2).find(arg => !['--capture', '--profile'].includes(arg)) ?? 'high';
assert.equal(preset, 'high', 'This benchmark checks native High');
const config = { root: resolve(import.meta.dirname, '../soar'), mode: 'soar2', logLevel: 'error' };
const address = { host: '127.0.0.1', port: 5383 };
// The local report measures the production build in a separate browser.
const cache = resolve(import.meta.dirname, 'node_modules/.cache/draw-profile');
const samples = {};
const server = capture ? await preview({ ...config, preview: address })
  : await createServer({ ...config, server: { ...address, hmr: false, watch: null } });
let browser;
try {
  if (!capture) await server.listen();
  else await mkdir(cache, { recursive: true });
  browser = await chromium.launch({
    channel: process.env.CHROME_PATH ? undefined : 'chrome', executablePath: process.env.CHROME_PATH,
    args: ['--enable-gpu', ...(profile ? ['--enable-webgl-developer-extensions'] : []), ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
  });
  const page = await browser.newPage({ viewport: { width: 1512, height: 982 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (/Shader Error|WebGL: INVALID|GL_INVALID_|CONTEXT_LOST/.test(message.text())) errors.push(message.text());
  });
  const url = new URL(server.resolvedUrls.local[0]);
  url.searchParams.set('performance', preset);
  await page.goto(url.href);
  await page.locator('#loading').waitFor({ state: 'hidden', timeout: 240_000 });
  const hardware = await page.evaluate(() => {
    const { renderer, picture, camera, effects } = soar;
    const gl = renderer.getContext();
    const hardware = gl.getExtension('WEBGL_debug_renderer_info');
    const scale = 0.67;
    const check = () => {
      const { world } = picture.targets, rays = picture.volume.target;
      const light = picture.air.uniforms.get('tSunlight').value.renderTarget;
      if (light.width !== 378 || light.height !== 246) throw Error('Unexpected native light grid');
      if (renderer.domElement.dataset.renderer !== 'soar2' || gl.isContextLost() ||
          gl.drawingBufferWidth !== 3024 || gl.drawingBufferHeight !== 1964 ||
          world.width !== 3024 || world.height !== 1964 || world.samples !== 4 ||
          rays.width !== Math.ceil(3024 * scale) || rays.height !== Math.ceil(1964 * scale)) {
        throw Error('Unexpected renderer, world dimensions, MSAA or cloud grid');
      }
    };
    const draw = picture.render.bind(picture);
    let draws = 0;
    picture.render = (...args) => { draw(...args); check(); draws++; };
    const pixel = new Uint8Array(4);
    const drain = () => {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      if (gl.getError()) throw Error('WebGL error during measurement');
      return performance.now();
    };
    window.measure = async (frames, missile) => {
      const direction = camera.getWorldDirection(camera.position.clone());
      const point = camera.position.clone().addScaledVector(direction, 8);
      const trail = { pos: point.toArray(), vel: [40, 0, 10] };
      await new Promise(requestAnimationFrame);
      const first = draws, start = drain(), at = [start];
      for (let i = 0; i < frames; i++) {
        if (missile) {
          if (!i) effects.explosion(trail.pos);
          trail.pos = point.addScaledVector(direction, 0.75).toArray();
          effects.missile(trail, 1 / 60);
        }
        await new Promise(requestAnimationFrame);
        at.push(performance.now());
      }
      const end = drain();
      if (draws - first !== frames) throw Error('Missing game draw');
      const intervals = at.slice(1).map((now, i) => +(now - at[i]).toFixed(2));
      const ms = [...intervals].sort((a, b) => a - b);
      return { intervals, frames, fps: 1000 * frames / (end - start), p95ms: ms[Math.ceil(frames * 0.95) - 1],
        peakMs: ms.at(-1), over25ms: ms.filter(t => t > 25).length, drainMs: end - at.at(-1) };
    };
    check();
    return { gpu: hardware && gl.getParameter(hardware.UNMASKED_RENDERER_WEBGL),
      screen: [gl.drawingBufferWidth, gl.drawingBufferHeight],
      rays: [picture.volume.target.width, picture.volume.target.height] };
  });
  console.log(preset, hardware);
  async function timePasses(name) {
    console.log(name, 'median of 15 isolated draws');
    samples[name] = await page.evaluate(profileDraws);
    if (capture) {
      // Keep the HUD out of the reference images. This runs after timing.
      await page.screenshot({
        path: resolve(cache, name + '.jpg'), type: 'jpeg', quality: 86, scale: 'css',
        style: 'body > :not(#app), #app > :not(canvas) { visibility: hidden !important; }',
      });
    }
    console.table(samples[name]);
    assert.deepEqual(errors, []);
  }
  async function sample(name, count, missile = false) {
    const result = await page.evaluate(([frames, effects]) => measure(frames, effects), [count, missile]);
    assert.deepEqual(errors, []);
    samples[name] = result;
    const { intervals, ...summary } = result;
    console.log(name, JSON.stringify(summary, (_, v) => typeof v === 'number' ? +v.toFixed(2) : v));
  }
  for (const [name, y, heading] of [['spawn', 0, 0], ['above clouds', 674, 35], ['in clouds', 19, 210]]) {
    if (y) await page.evaluate(([y, heading]) => soar.goTo({
      pos: [-118, y, -170], heading, noclip: true, vel: [0, 0, 0], camera: { orbit: [heading, 10, 1] },
    }), [y, heading]);
    await page.evaluate(() => measure(50));
    if (profile) await timePasses(name);
    else await sample(name, 300);
  }
  const launch = () => page.evaluate(() => soar.goTo({
    pos: [-118, 830, -170], mode: 'flying', noclip: false, heading: 35, vel: [8, 0, 12], camera: { orbit: [35, 10, 1] },
  }));
  await launch();
  if (profile || capture) {
    await page.evaluate(() => measure(28));
    if (profile) await timePasses('flight');
    else await sample('flight', 90);
  }
  if (!profile) {
    if (capture) await launch();
    await page.evaluate(() => measure(8));
    await page.keyboard.down('v');
    await sample('Walrus call', 150);
    await page.keyboard.up('v');
    assert.equal(await page.evaluate(() => soar.where().mode), 'mounted');
    await sample('missile and explosion', 180, true);
  }
  assert.equal(await page.evaluate(() => localStorage.getItem('soar.options')), null);
  if (capture) {
    const index = await readFile(resolve(import.meta.dirname, 'dist/index.html'), 'utf8');
    const build = index.match(/src="([^"]*main-[^"]+\.js)"/)?.[1];
    assert.ok(build, 'Expected a built Soar2 entry');
    const report = { build, hardware, chrome: browser.version(), measured: new Date().toISOString(), samples };
    await writeFile(resolve(cache, profile ? 'gpu.json' : 'frames.json'), JSON.stringify(report));
  }
} finally {
  await browser?.close();
  await server.close();
}

// Only used in a separate diagnostic run. Isolate draws with a GPU fence
// so ANGLE doesn't attribute pending work to the following timer query.
// These waits deliberately never contribute to a reported frame rate.
async function profileDraws() {
  const { renderer, picture: p } = window.soar;
  const gl = renderer.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!ext) throw Error('GPU timers unavailable on this browser');
  const stages = [
    [p.actors, 'draw', 'Actor shadows'],
    [p.volume.pass, 'render', 'Cloud march'],
    [p.volume.body, 'render', 'Cloud brush'],
    [p.clouds.skyline, 'render', 'Skyline'],
    [p.targets, 'drawWorld', 'Opaque MSAA world'],
    [p.dabs, 'capturePlants', 'Plant capture'],
    [p.illumination, 'render', 'Contact and aerial light'],
    [p.sky, 'render', 'Combined atmosphere'],
    [p.wisps, 'render', 'Translucency'],
    [p.shafts, 'render', 'Sun shafts'],
    [p.glow, 'render', 'Bloom and tone'],
    [p.grade, 'render', 'Sun shafts and tone'],
    [p.dabs, 'render', 'Stroke field'],
    [p.brush, 'render', 'Brush finish'],
    [p.smooth, 'render', 'SMAA'],
  ];
  const pixel = new Uint8Array(4);
  function drain() {
    const target = renderer.getRenderTarget();
    renderer.setRenderTarget(null);
    // Reading an unchanged canvas may return a cached pixel. Force a
    // pending write on a corner of this diagnostic frame before reading.
    renderer.setScissorTest(true);
    renderer.setScissor(0, 0, 1, 1);
    renderer.clearColor();
    renderer.setScissorTest(false);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    renderer.setRenderTarget(target);
  }
  const frame = () => new Promise(requestAnimationFrame);
  const queries = [], restore = [];
  const { info } = renderer;
  const reset = info.autoReset;
  await frame();
  gl.getParameter(ext.GPU_DISJOINT_EXT);
  try {
    info.autoReset = false;
    for (const [object, key, name] of stages) {
      if (!object) continue;
      const run = object[key];
      restore.push(() => { object[key] = run; });
      object[key] = function (...args) {
        drain();
        const query = gl.createQuery();
        const { calls, triangles } = info.render;
        gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
        const result = run.apply(this, args);
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        drain();
        queries.push({ name, query, calls: info.render.calls - calls, triangles: info.render.triangles - triangles });
        return result;
      };
    }
    for (let i = 0; i < 15; i++) await frame();
  } finally {
    for (const undo of restore) undo();
    info.autoReset = reset;
  }
  const times = {};
  try {
    for (let i = 0; i < 30 && !gl.getQueryParameter(queries.at(-1).query, gl.QUERY_RESULT_AVAILABLE); i++) await frame();
    if (gl.getParameter(ext.GPU_DISJOINT_EXT) || gl.getError()) throw Error('Invalid GPU timing run');
    for (const { name, query, calls, triangles } of queries) {
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) throw Error('GPU timing unavailable for ' + name);
      (times[name] ??= []).push({ ms: gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6, calls, triangles });
    }
  } finally {
    for (const { query } of queries) gl.deleteQuery(query);
  }
  return Object.fromEntries(Object.entries(times).map(([name, samples]) => {
    const { ms, calls, triangles } = samples.sort((a, b) => a.ms - b.ms)[Math.floor(samples.length / 2)];
    return [name, { gpuMs: +ms.toFixed(3), calls, triangles }];
  }));
}
