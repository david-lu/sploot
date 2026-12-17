// Run against the dev server so we can step the game's frame callback while
// leaving loading, painting, timers and the browser's compositor running.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const server = await createServer({
  cacheDir: 'node_modules/.vite-webgpu-check',
  server: { host: 'localhost', port: 0, strictPort: false },
});
await server.listen();
const baseURL = server.resolvedUrls.local[0];
const browser = await chromium.launch({
  channel: process.env.CHROME_PATH ? undefined : 'chrome',
  executablePath: process.env.CHROME_PATH,
  args: ['--enable-gpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
});
const errors = [];
const benchmark = process.argv.includes('--benchmark');
const width = 1920,
  height = 1080;

async function open(path, hideGPU = false) {
  const page = await browser.newPage({ baseURL, viewport: { width: width + 300, height } });
  page.setDefaultTimeout(60000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (message) => {
    const { url } = message.location();
    if (message.type() === 'error' && !url.endsWith('/favicon.ico')) errors.push([url, message.text()]);
  });
  await page.addInitScript((hide) => {
    if (hide) Object.defineProperty(navigator, 'gpu', { value: undefined });
    const raf = requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => {
      if (callback.name !== 'frame' || location.pathname.includes('/course/')) return raf(callback);
      window.tick = callback;
      return 1;
    };
  }, hideGPU);
  await page.goto(path);
  return page;
}

async function city(query, expected, hideGPU = false) {
  const page = await open('/?debug=1' + query, hideGPU);
  await page.waitForFunction(() => window.tick && window.soar && !document.querySelector('#loading'));
  const actual = await page.evaluate(() => soar.renderer.domElement.dataset.renderer);
  assert.equal(actual, expected, 'Unexpected backend. Check browser adapter availability and shader validation.');
  await page.evaluate(() => {
    const element = (label) => document.querySelector('[aria-label="' + label + '"]');
    window.select = (label, value) => {
      const control = element(label);
      control.value = value;
      control.dispatchEvent(new Event('change', { bubbles: true }));
      if (control.value !== value) throw new Error('Could not select ' + value);
    };
    if (element('Adaptive sharpness').checked) element('Adaptive sharpness').click();
    select('Quality preset', 'High');
    let time = performance.now();
    window.advance = (frames) => {
      for (let i = 0; i < frames; i++) window.tick((time += 1000 / 60));
    };
    window.drain = async () => {
      const renderer = soar.renderer;
      if (renderer.device) await renderer.device.queue.onSubmittedWorkDone();
      else {
        const gl = renderer.getContext();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      }
    };
    advance(4);
  });
  const size = () => page.evaluate(() => [soar.renderer.domElement.width, soar.renderer.domElement.height]);
  assert.deepEqual(await size(), [width, height]);

  async function measure(view) {
    if (!benchmark || hideGPU) return;
    const result = await page.evaluate(async () => {
      advance(24);
      await drain();
      const times = [];
      for (let i = 0; i < 30; i++) {
        const before = performance.now();
        advance(4);
        await drain();
        times.push((performance.now() - before) / 4);
      }
      times.sort((a, b) => a - b);
      return { mean: times.reduce((a, b) => a + b) / times.length, p95: times[28] };
    });
    assert.deepEqual(await size(), [width, height]);
    console.log(expected, view, result.mean.toFixed(2), 'ms/frame, p95 batch average', result.p95.toFixed(2), 'ms/frame');
  }

  if (!hideGPU) {
    await measure('spawn');
    for (const [y, heading] of [
      [674, 35],
      [19, 210],
    ]) {
      await page.evaluate(
        ([y, heading]) => {
          soar.goTo({ pos: [-118, y, -170], heading, noclip: true, vel: [0, 0, 0], camera: { orbit: [heading, 10, 1] } });
          advance(4);
        },
        [y, heading]
      );
      await measure(y === 674 ? 'above clouds' : 'in clouds');
    }
  }

  if (expected === 'webgpu') {
    await page.evaluate(() => {
      soar.goTo({
        pos: [-118, 830, -170],
        heading: 35,
        mode: 'flying',
        noclip: false,
        vel: [8, 0, 12],
        camera: { orbit: [35, 10, 1] },
      });
      advance(4);
    });
    await page.keyboard.down('v');
    await page.evaluate(() => advance(3));
    await page.keyboard.up('v');
    assert.equal(
      await page.evaluate(async () => {
        advance(140);
        await drain();
        return soar.where().mode;
      }),
      'mounted'
    );
    await page.setViewportSize({ width: 1580, height: 720 });
    await page.evaluate(async () => {
      select('Style preset', 'Rain');
      for (const quality of ['Low', 'Medium', 'High', 'Ultra']) {
        select('Quality preset', quality);
        advance(3);
      }
      const { camera, effects } = soar;
      const point = camera.position.clone();
      const pos = point.addScaledVector(camera.getWorldDirection(point.clone()), 8).toArray();
      effects.explosion(pos);
      effects.missile({ pos, vel: [20, 20, 20] }, 0.03);
      advance(6);
      await drain();
    });
    assert.deepEqual(await size(), [1280, 720]);
    assert.ok(await page.evaluate(() => soar.picture.clouds.ballCounts.some((n) => n > 0)));
    assert.equal(await page.evaluate(() => soar.renderer.domElement.dataset.renderer), 'webgpu');
  }
  await page.close();
}

try {
  await city('', 'webgpu');
  if (benchmark) await city('&renderer=webgl', 'webgl');
  await city('', 'webgl', true);
  const park = await open('/course/?area=ridge');
  await park.waitForFunction(() => document.querySelector('#loading').hidden);
  assert.equal(await park.locator('#game').getAttribute('data-renderer'), 'webgpu');
  await park.close();
  assert.deepEqual(errors, []);
  console.log('WebGPU city, movement park and WebGL fallback passed.');
} finally {
  await browser.close();
  await server.close();
}
