// Run from soar/ with Chrome or CHROME_PATH pointing to Chromium.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const captures = process.argv[2];
if (captures) await mkdir(captures, { recursive: true });
const server = await createServer({
  logLevel: 'error',
  cacheDir: 'node_modules/.vite-light-studies',
  server: { host: '127.0.0.1', port: 5299, strictPort: false },
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({
    channel: process.env.CHROME_PATH ? undefined : 'chrome',
    executablePath: process.env.CHROME_PATH,
  });
  const page = await browser.newPage({ viewport: { width: 1120, height: 760 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  const ready = async () => {
    await page.waitForFunction(
      () => window.lightStudy?.renderer.stats.converged && !document.getElementById('status').textContent,
    );
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      await window.lightStudy.renderer.device.queue.onSubmittedWorkDone();
    });
  };
  const save = async (name) => {
    if (captures) await page.screenshot({ path: join(captures, name + '.png') });
  };
  const base = server.resolvedUrls.local[0] + 'engine/';
  await page.goto(base + '?room');
  const room = {};
  for (const wall of ['studio', 'white', 'coveredWhite', 'coveredStudio']) {
    if (wall === 'white' || wall === 'coveredStudio') {
      await page.selectOption('#scene', wall === 'white' ? 'white' : 'studio');
    }
    if (wall === 'coveredWhite') await page.locator('#cover').check();
    await ready();
    for (const on of wall.startsWith('covered') ? [true] : [true, false]) {
      await page.locator('#bounce').setChecked(on);
      const key = wall + (on ? 'On' : 'Off');
      // The same shaded patch of the white ball. Read the actual displayed
      // colour, including the tone curve, while we still own the swap texture.
      room[key] = await page.evaluate(() => {
        const canvas = document.querySelector('canvas');
        const scratch = document.createElement('canvas');
        scratch.width = scratch.height = 18;
        const ctx = scratch.getContext('2d');
        window.lightStudy.frame();
        const x = Math.round(canvas.width * 0.5 - canvas.height * 0.47);
        const y = Math.round(canvas.height * 0.547);
        ctx.drawImage(canvas, x, y, 18, 18, 0, 0, 18, 18);
        const pixels = ctx.getImageData(0, 0, 18, 18).data;
        return [0, 1, 2].map((i) =>
          Math.round(pixels.filter((_, j) => j % 4 === i).reduce((n, v) => n + v, 0) / 324),
        );
      });
      await ready();
      await save(key);
    }
  }
  console.log('Shaded ball RGB', room);
  assert(room.studioOff.every((x, i) => Math.abs(x - room.whiteOff[i]) <= 1));
  const warmth = (rgb) => rgb[0] - rgb[2];
  assert(warmth(room.studioOn) > warmth(room.whiteOn) + 25, 'Expected red light from the orange wall.');
  assert(room.whiteOn[1] > room.whiteOff[1] + 25, 'Bounce should lift the shaded ball.');
  assert(room.coveredWhiteOn.every((x, i) => Math.abs(x - room.coveredStudioOn[i]) <= 1),
    'Changing the hidden wall should not affect the ball.');
  assert(room.coveredWhiteOn[1] < room.whiteOn[1] - 25, 'The dark panel should reduce indirect light.');
  await page.locator('#cover').uncheck();
  await ready();

  // Use one continuous command stream per batch and wait for completion
  // at its boundaries. This measures throughput, excluding vsync and present.
  async function benchmark(name) {
    const result = await page.evaluate(async () => {
      const { frame, camera, renderer } = window.lightStudy;
      const canvas = document.querySelector('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      camera.aspect = 16 / 9;
      camera.updateProjectionMatrix();
      const q = renderer.device.queue,
        original = camera.quaternion.clone();
      const batch = async (count) => {
        camera.quaternion.copy(original);
        await q.onSubmittedWorkDone();
        const t = performance.now();
        for (let k = 0; k < count; k++) {
          camera.rotateY(0.003);
          frame();
        }
        await q.onSubmittedWorkDone();
        return (performance.now() - t) / count;
      };
      const sun = document.querySelector('#sun');
      document.querySelector('#bounce').checked = true;
      await batch(20);
      const orbit = [],
        update = [],
        limited = [],
        change = [];
      for (let i = 0; i < 5; i++) orbit.push(await batch(24));
      for (let i = 0; i < 5; i++) {
        sun.value = Number(sun.value) + (i % 2 ? -1 : 1);
        change.push(await batch(1));
        update.push(await batch(24));
        document.querySelector('#budget').value = '32768';
        limited.push(await batch(24));
        document.querySelector('#budget').value = '102400';
      }
      const median = (times) => Number(times.sort((a, b) => a - b)[2].toFixed(2));
      return {
        triangles: renderer.stats.triangles,
        orbit: median(orbit),
        updating: median(update),
        limited: median(limited),
        sunChange: median(change),
      };
    });
    console.log(name, 'ms/frame', result);
  }
  await benchmark('Room');
  await page.goto(base);
  await ready();
  await save('terrace');
  await page.locator('#overlook').check();
  await ready();
  await save('clouds');
  await page.selectOption('#view', 'transmittance');
  // Changing the palette must not change transparency or reset the solver.
  const transmittance = await page.evaluate(() => {
    const { frame, renderer } = window.lightStudy;
    const canvas = document.querySelector('canvas');
    const scratch = document.createElement('canvas');
    scratch.width = 128;
    scratch.height = 72;
    const ctx = scratch.getContext('2d', { willReadFrequently: true });
    const read = (paint) => {
      document.querySelector('#paint').value = paint;
      frame();
      ctx.drawImage(canvas, 0, 0, 128, 72);
      return ctx.getImageData(0, 0, 128, 72).data.filter((_, i) => i % 4 === 0);
    };
    const on = read(100),
      off = read(0);
    return {
      same: on.every((x, i) => x === off[i]),
      min: Math.min(...on),
      max: Math.max(...on),
      stable: renderer.stats.converged,
    };
  });
  assert(transmittance.same && transmittance.stable && transmittance.max - transmittance.min > 100);
  console.log('Cloud transmission', transmittance);
  await page.selectOption('#view', 'beauty');
  await page.locator('#overlook').uncheck();
  await page.locator('#paint').fill('85');
  await ready();
  await benchmark('Terrace');
  await page.setInputFiles('#file', 'public/characters/gunner-far.glb');
  await page.waitForFunction(() => document.querySelector('#scene').value === 'file');
  await ready();
  await save('import');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
