import assert from 'node:assert/strict';

const LIMIT = 16; // texture units a WebGL 2 device must offer

/** Check the frame as players get it: the short pipeline, the smaller scene,
 * clouds skipped behind walls and the paint chain in 32-bit colour. */
export async function checkFastFrame(page, url) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', message => {
    if (/Shader Error|WebGL: INVALID|GL_INVALID_|Could not (start Soar|load the park)/.test(message.text())) errors.push(message.text());
  });
  await page.goto(url);
  await page.locator('#loading').waitFor({ state: 'hidden', timeout: 240_000 });
  const result = await page.evaluate(async () => {
    const { renderer, picture, optimizations } = window.soar, gl = renderer.getContext();
    const canvas = renderer.domElement;
    const frames = async n => { while (n--) await new Promise(requestAnimationFrame); };
    const still = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true });
    // Copy the canvas in the task that drew it. Its buffer is gone after that.
    const shot = async () => {
      const render = picture.render;
      let pixels;
      picture.render = function (...args) {
        const out = render.apply(this, args);
        still.drawImage(canvas, 0, 0);
        pixels = still.getImageData(0, 0, canvas.width, canvas.height).data;
        return out;
      };
      try { await frames(2); } finally { delete picture.render; }
      return pixels;
    };
    await frames(12);
    window.soar.timeScale = 0;
    await frames(4);
    const base = await shot(), opaque = base.every((v, i) => i % 4 !== 3 || v === 255);
    const used = {
      short: picture.clouds.drawn.dist === picture.simpleVolume.target.textures[1],
      smallScene: picture.targets.scene[0].width < canvas.width,
      paint: !!picture.targets.toned,
    };
    // Percent of full range, on average, and the share of pixels off by over 5%.
    const difference = (pixels, from = base) => {
      let sum = 0, far = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const d = Math.max(...[0, 1, 2].map(c => Math.abs(pixels[i + c] - from[i + c])));
        sum += d;
        if (d > 13) far++;
      }
      return [sum / pixels.length * 4 / 2.55, 400 * far / pixels.length];
    };
    const changes = { nothing: difference(await shot()) };
    for (const key of ['hiddenClouds', 'shortPaint', 'shadowExits']) {
      const before = await shot();
      optimizations.set(key, false, false);
      await frames(6);
      changes[key] = difference(await shot(), before);
      optimizations.set(key, true, false);
      await frames(6);
    }
    // Count the units of every linked program, also where a device has 32.
    const types = new Set([gl.SAMPLER_2D, gl.SAMPLER_2D_ARRAY, gl.SAMPLER_3D, gl.SAMPLER_CUBE,
      gl.SAMPLER_2D_SHADOW, gl.SAMPLER_2D_ARRAY_SHADOW, gl.SAMPLER_CUBE_SHADOW]);
    const units = renderer.info.programs.map(({ name, program }) => {
      let count = 0;
      for (let i = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) {
        const u = gl.getActiveUniform(program, i);
        if (types.has(u.type)) count += u.size;
      }
      return [name, count];
    });
    const colours = new Set();
    for (let i = 0; i < base.length; i += 400) colours.add(base[i] >> 3 << 10 | base[i + 1] >> 3 << 5 | base[i + 2] >> 3);
    return { used, opaque, changes, colours: colours.size, units, error: gl.getError() };
  });
  assert.deepEqual(errors, []);
  assert.equal(result.error, 0);
  assert.deepEqual(result.used, { short: true, smallScene: true, paint: true }, 'High at 2x takes every fast path');
  assert.ok(result.opaque, 'The canvas covers the page');
  assert.ok(result.colours > 100, 'The frame has a picture in it: ' + result.colours);
  for (const [key, [mean, far]] of Object.entries(result.changes)) {
    assert.ok(mean < 0.5 && far < 1, `${key} changed the picture: mean ${mean.toFixed(3)}%, ${far.toFixed(3)}% of pixels by over 5%`);
  }
  // The skipped shadow reads must not decide anything.
  const [exits] = result.changes.shadowExits;
  assert.ok(exits < 0.005, `shadowExits changed the picture by ${exits.toFixed(4)}%`);
  for (const [name, count] of result.units) assert.ok(count <= LIMIT, `${name} uses ${count} textures`);
}
