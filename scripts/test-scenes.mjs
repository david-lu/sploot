// Real viewer and workers, with tiny local fixtures. Run after npx playwright install chromium.
import assert from 'node:assert/strict';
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
  assert.deepEqual(errors, []);
}
