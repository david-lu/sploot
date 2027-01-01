// npm run compare:mesh. Loads the seven picker examples (four via HTTPS).
// Use the exact same camera, light, paper and brush for all three samplers.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const browser = await chromium.launch({
  channel: 'chrome', args: ['--enable-gpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
});
const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
try {
  await server.listen();
  const page = await browser.newPage({ viewport: { width: 1110, height: 526 } });
  await page.goto(server.resolvedUrls.local[0] + 'mesh/?backend=webgpu&preset=impressionist');
  await page.waitForFunction(() => window.viewer?.splatCount && document.querySelector('#loading').hidden);
  const titles = await page.locator('.scene-item .scene-title').allTextContents();
  const rows = [];
  for (const [i, title] of titles.entries()) {
    if (i) {
      await page.locator('.scene-item').nth(i).evaluate(button => button.click());
      await page.waitForFunction(name => document.querySelector('.scene-card .scene-title').textContent === name
        && document.querySelector('#loading').hidden, title, { timeout: 90000 });
    }
    const result = await page.evaluate(measure);
    for (const row of result) rows.push({ title, ...row });
  }
  console.table(rows);
  console.table(['area', 'even', 'adaptive'].map(sampling => {
    const results = rows.filter(r => r.sampling === sampling);
    assert.equal(results.length, titles.length * 2);
    const mean = key => results.reduce((sum, r) => sum + r[key], 0) / results.length;
    return { sampling, 'RGB error / 255': mean('error').toFixed(2), 'Uncovered %': mean('uncovered').toFixed(2) };
  }));
} finally {
  await server.close();
  await browser.close();
}

async function measure() {
  const { convertMesh, defaults } = await import('/mesh/index.ts');
  const model = viewer.surface.model, start = viewer.controls.state;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  viewer.setAnimation(null);
  viewer.setEffects(null);
  async function capture(view, paper) {
    viewer.setBackground(paper, 0);
    viewer.surface.options.view = view;
    const img = new Image();
    img.src = await viewer.snapshot();
    await img.decode();
    canvas.width = img.width;
    canvas.height = img.height;
    ctx.drawImage(img, 0, 0);
    return ctx.getImageData(0, 0, img.width, img.height).data;
  }
  const results = [];
  for (const samples of [1000, 3000]) for (const sampling of ['area', 'even', 'adaptive']) {
    const options = { ...defaults, samples, sampling, light: 0, base: 0, outlines: false };
    const { data, surface } = convertMesh(model, options);
    if (data.count !== samples) throw Error('Unequal sample budgets');
    await viewer.setSplats(data, { surface, fit: false });
    let error = 0, uncovered = 0, pixels = 0;
    for (const yaw of [start.yaw, start.yaw + 2.31]) {
      viewer.controls.set({ ...start, yaw });
      const truth = await capture('mesh', '#000000'), mask = await capture('mesh', '#ffffff');
      const black = await capture('paint', '#000000'), white = await capture('paint', '#ffffff');
      // Changing only the paper isolates uncovered area, including partial coverage.
      for (let j = 0; j < truth.length; j += 4) {
        if (mask[j] !== truth[j]) continue;
        pixels++;
        for (let k = j; k < j + 3; k++) {
          uncovered += Math.max(0, white[k] - black[k]) / 3;
          error += (Math.abs(truth[k] - black[k]) + Math.abs(truth[k] - white[k])) / 6;
        }
      }
    }
    if (!pixels) throw Error('No visible mesh');
    results.push({ samples, sampling, error: +(error / pixels).toFixed(3), uncovered: +(uncovered / pixels / 2.55).toFixed(3) });
  }
  return results;
}
