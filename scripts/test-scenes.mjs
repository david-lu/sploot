// Real viewer and workers, with tiny local fixtures. Run after npx playwright install chromium.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';

function splat(r, g, b) {
  const row = Buffer.alloc(32);
  [0.3, 0.3, 0.15].forEach((v, i) => row.writeFloatLE(v, 12 + i * 4));
  row.set([r, g, b, 255, 255, 128, 128, 128], 24);
  return row;
}
const red = splat(245, 30, 30), blue = splat(30, 30, 245);
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
try {
  for (const root of ['.', 'monet']) {
    const server = await createServer({
      root, server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
      optimizeDeps: { entries: ['index.html'] },
    });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    try {
      await server.listen();
      await check(page, 'http://127.0.0.1:' + server.httpServer.address().port);
      console.log(root === '.' ? 'Sploot' : 'Monet', 'scene lifecycle passed');
    } finally {
      await page.close();
      await server.close();
    }
  }
} finally {
  await browser.close();
}

async function check(page, base) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.route('**/red.splat', route => route.fulfill({ contentType: 'application/octet-stream', body: red }));
  await page.route('**/missing.splat', route => route.fulfill({ status: 404 }));
  const hdr = Buffer.concat([Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 2\n'),
    Buffer.from([255, 128, 0, 128, 0, 128, 255, 128])]);
  await page.route('https://dl.polyhaven.org/**', route => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' }, body: hdr,
  }));
  await page.goto(base + '/?url=/red.splat&up=y&mode=splat&view=first&simplify=0.2');
  await page.addStyleTag({ content: '#stage { width:390px; height:280px }' });
  const card = page.locator('.scene-card .scene-title');
  await page.waitForFunction(() => document.querySelector('.scene-title')?.textContent === 'red.splat');
  const drop = (name, bytes) => page.evaluate(({ name, bytes }) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array(bytes)], name));
    document.querySelector('#stage').dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true }));
  }, { name, bytes: [...bytes] });

  // Stop exactly one job at dispatch. Let the new selection settle first.
  async function hold(stage) {
    await page.evaluate(stage => {
      const original = Worker.prototype.postMessage;
      window.release = null;
      Worker.prototype.postMessage = function (...args) {
        const job = args[0];
        if (!job.opts || !(stage === 'cleanup' ? job.rotations : job.input)) return original.apply(this, args);
        Worker.prototype.postMessage = original;
        window.release = () => original.apply(this, args);
      };
      const viewer = window.viewer;
      const load = viewer.load;
      viewer.load = function (...args) {
        viewer.load = load;
        const result = load.apply(this, args);
        window.oldResult = result.then(() => 'published', e => e.name);
        return result;
      };
    }, stage);
    await drop('repeat.splat', blue);
    await page.waitForFunction(() => !!window.release);
  }
  const release = () => page.evaluate(() => { window.release(); return window.oldResult; });
  const colour = () => page.evaluate(() => Array.from(window.viewer.data.colors.slice(0, 3)));

  await page.evaluate(() => {
    const v = window.viewer;
    window.previous = [v.raw, v.cleaned, v.data, v.cleanupStats, v.simplifyStats, v.collisionFrom];
  });
  await hold('cleanup');
  await card.click();
  await page.locator('.scene-url').fill(base + '/missing.splat');
  await page.locator('.scene-url').press('Enter');
  await page.waitForFunction(() => document.querySelector('#loading')?.textContent.includes('404'));
  assert.equal(await release(), 'AbortError');
  assert.equal(await card.textContent(), 'red.splat');
  assert.deepEqual(await colour(), [245, 30, 30]);
  assert.ok(await page.evaluate(() => {
    const v = window.viewer;
    return [v.raw, v.cleaned, v.data, v.cleanupStats, v.simplifyStats, v.collisionFrom]
      .every((value, i) => value === window.previous[i]);
  }));

  await hold('simplify');
  await drop('repeat.splat', red);
  await page.waitForFunction(() => document.querySelector('.scene-title')?.textContent === 'repeat.splat');
  assert.equal(await release(), 'AbortError');
  assert.deepEqual(await colour(), [245, 30, 30]);

  // Standalone callers can abort even a non-cancellable file read.
  assert.deepEqual(await page.evaluate(async bytes => {
    const v = window.viewer;
    const controller = new AbortController();
    const file = new File([new Uint8Array(bytes)], 'blue.splat');
    const read = file.arrayBuffer.bind(file);
    file.arrayBuffer = () => { controller.abort(); return read(); };
    const error = await v.load(file, { signal: controller.signal, up: [0, -1, 0] }).catch(e => e.name);
    return [error, v.controls.up[1]];
  }, [...blue]), ['AbortError', 1]);
  assert.deepEqual(await colour(), [245, 30, 30]);

  // A partial last row must not publish the first row as a complete scene.
  await drop('partial.splat', Buffer.concat([blue, red.subarray(0, 31)]));
  await page.waitForFunction(() => document.querySelector('#loading')?.textContent.includes('cut short'));
  assert.equal(await card.textContent(), 'repeat.splat');
  assert.deepEqual(await colour(), [245, 30, 30]);

  // A single SOG has five concurrent texture requests. One failed request
  // must retire the rest without cancelling the caller's signal.
  const failure = await page.evaluate(async () => {
    const original = window.fetch;
    const caller = new AbortController();
    const siblings = [];
    window.fetch = async (url, opts) => {
      if (!String(url).includes('/broken/')) return original(url, opts);
      if (url.endsWith('meta.json')) return Response.json({
        count: 1, means: { files: ['missing.webp', 'high.webp'] }, quats: { files: ['q.webp'] },
        scales: { files: ['s.webp'] }, sh0: { files: ['c.webp'] },
      });
      if (url.endsWith('missing.webp')) return new Response(null, { status: 404 });
      siblings.push(opts.signal);
      return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason)));
    };
    try {
      const message = await window.viewer.load('/broken/meta.json', { signal: caller.signal }).catch(e => e.message);
      return { message, caller: caller.signal.aborted, cancelled: siblings.filter(s => s.aborted).length };
    } finally {
      window.fetch = original;
      caller.abort();
    }
  });
  assert.match(failure.message, /404.*missing.webp/);
  assert.equal(failure.cancelled, 4);
  assert.equal(failure.caller, false);
  assert.deepEqual(await colour(), [245, 30, 30]);

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async url => { window.copied = url; } } });
  });
  const copyView = async () => new URL(await page.locator('[title="A link that opens this scene from exactly here"]')
    .evaluate(b => { b.click(); return window.copied; }));

  const local = await copyView();
  assert.ok(local.searchParams.has('cam'));
  assert.ok(!local.searchParams.has('url') && !local.searchParams.has('scene'));

  const download = page.waitForEvent('download');
  await page.getByText('Export settings', { exact: true }).click();
  const settings = await readFile(await (await download).path());
  // A settings file applies to this scene. Its sky must not wait for the next one.
  const sky = { kind: 'hdri', id: 'stars', exposure: 2, rotation: 37 };
  await page.locator('.settings-file input[type=file]').setInputFiles({
    name: 'stars.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...JSON.parse(settings), sky })),
  });
  await page.waitForFunction(() => window.viewer.sky);
  assert.deepEqual(await page.evaluate(() => window.viewer.skyOptions), { exposure: 2, rotation: 37 });
  assert.equal(await page.evaluate(() => localStorage.getItem('sploot.scene-skies')), null);

  await card.click();
  await page.locator('.scene-url').fill(base + '/red.splat');
  await page.locator('.scene-url').press('Enter');
  await page.waitForFunction(() => document.querySelector('.scene-card .scene-title').textContent === 'red.splat');
  assert.equal(await page.evaluate(() => window.viewer.sky), false);
  const linked = await copyView();
  assert.equal(linked.searchParams.get('url'), base + '/red.splat');
  assert.equal(linked.searchParams.get('up'), 'y');
  assert.equal(linked.searchParams.get('mode'), 'splat');
  assert.equal(linked.searchParams.get('view'), await page.evaluate(() => window.viewer.view === 'first' ? 'first' : null));
  // Auto-fitted files have no camera metadata to restore. Reset must still
  // return to the opening angles, lens, distance and position.
  const [home, reset] = await page.getByText('Reset view', { exact: true }).evaluate(button => {
    const c = window.viewer.controls;
    const view = () => ({ ...c.state, fov: c.fov });
    const home = view();
    c.set({ target: [5, 4, 3], yaw: 1, pitch: 0.5, roll: 0.4, distance: 10, fov: 1 });
    button.click();
    return [home, view()];
  });
  assert.deepEqual(reset, home);

  // Polycam supplies Y-up, but the user can override it. A view link
  // should restore the override even after resolving the original URL again.
  const polycam = 'https://poly.cam/capture/01234567/small-garden';
  const header = Buffer.alloc(64);
  header.write('splat');
  header.writeUInt32LE(1, 6);
  await page.route('https://poly.cam/api/capture/01234567/artifacts/raw.splat', route => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: Buffer.concat([header, red, Buffer.alloc(9)]), // trailing harmonics
  }));
  await card.click();
  await page.locator('.scene-url').fill(polycam);
  await page.locator('.scene-url').press('Enter');
  await page.waitForFunction(() => document.querySelector('.scene-card .scene-title').textContent === 'small garden');
  await card.click();
  await page.locator('.scene-own input[type=checkbox]').check();
  await page.waitForFunction(() => window.viewer.controls.up[1] === -1);
  const flipped = await copyView();
  assert.equal(flipped.searchParams.get('url'), polycam);
  assert.equal(flipped.searchParams.get('up'), '-y');
  await page.reload();
  await page.waitForFunction(() => document.querySelector('.scene-card .scene-title')?.textContent === 'small garden');
  assert.equal(await page.evaluate(() => window.viewer.controls.up[1]), -1);
  assert.equal(await page.evaluate(() => window.viewer.splatCount), 1);
  assert.deepEqual(errors, []);
}
