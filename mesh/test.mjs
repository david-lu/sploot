// Hardware Chrome, like scripts/test-webgpu.mjs. No network fixtures.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

// The blue sheet is only 0.01 in front of the red one. Even tiny depth
// tolerances let the oversized splats from either sheet overlap the other.
const sheets = `
o red
v -1 -.8 0 1 0 0
v  1 -.8 0 1 0 0
v  1  .8 0 1 0 0
v -1  .8 0 1 0 0
f 1 2 3 4
o blue
v -.3 -.6 .01 0 0 1
v  .3 -.6 .01 0 0 1
v  .3  .6 .01 0 0 1
v -.3  .6 .01 0 0 1
f 5 6 7 8
`;

async function check(page, url, backend) {
  const errors = new Set();
  page.on('pageerror', e => errors.add(e.message));
  page.on('console', m => {
    if (m.type() === 'error' || /INVALID_|WebGPU validation/.test(m.text())) errors.add(m.text().slice(0, 450));
  });
  await page.goto(url + 'mesh/?backend=' + backend);
  await page.waitForFunction(() => window.viewer?.splatCount && document.getElementById('loading').hidden);
  assert.equal(await page.evaluate(() => viewer.backend), backend);
  assert.ok(await page.evaluate(() => viewer.surface.model.parts > 10));
  // Toy car has both a glTF metallic-roughness texture and a normal map.
  // Surface detail must not generate extra pencil marks.
  const materials = await page.evaluate(async () => {
    const { options, model } = viewer.surface;
    const captures = async view => {
      options.view = view;
      options.relief = 0;
      const flat = await viewer.snapshot();
      options.relief = 1;
      return flat !== await viewer.snapshot();
    };
    const result = { maps: model.primitives.some(p => p.normalMap.width > 1 && p.metalRough.width > 1),
      lit: await captures('mesh'), ink: await captures('lines') };
    Object.assign(options, { view: 'paint', relief: .6 });
    return result;
  });
  assert.deepEqual(materials, { maps: true, lit: true, ink: false });
  // On a cylinder the normal changes around the circumference only.
  // The long axis should follow its length, except at the open rims.
  const cylinder = await page.evaluate(async () => {
    const { loadModel, meshToSplats } = await import('/mesh/index.ts');
    const obj = [];
    for (let i = 0; i < 48; i++) {
      const angle = Math.PI * i / 24, x = Math.sin(angle), z = Math.cos(angle);
      for (const y of [-1, 1]) obj.push('v ' + [x / 2, y, z / 2].join(' '), 'vn ' + [x, 0, z].join(' '));
    }
    for (let i = 0; i < 96; i += 2) {
      const j = (i + 2) % 96;
      obj.push('f ' + [i + 1, j + 1, j + 2, i + 2].map(k => k + '//' + k).join(' '));
    }
    const cylinder = await loadModel(new File([obj.join('\n')], 'test.obj'), new AbortController().signal);
    const { data } = meshToSplats(cylinder, { samples: 1500 });
    const again = meshToSplats(cylinder, { samples: 1500, azimuth: 100, light: 0 }).data;
    let tangent = 0, count = 0, rim = 0;
    for (let i = 0; i < data.count; i++) {
      const [w, x, y, z] = data.rotations.subarray(i * 4, i * 4 + 4);
      const vertical = Math.abs(2 * (x * y + w * z));
      const h = Math.abs(data.positions[i * 3 + 1]);
      if (h < .7) { tangent += vertical; count++; }
      if (h > .96 && vertical < .12) rim++;
    }
    return { count: data.count, alignment: tangent / count, rim,
      stable: data.rotations.every((x, i) => x === again.rotations[i]) && data.positions.every((x, i) => x === again.positions[i]) };
  });
  console.log(backend, 'cylinder', cylinder);
  assert.equal(cylinder.count, 1500);
  assert.ok(cylinder.stable && cylinder.alignment > .94 && cylinder.rim > 30);
  const previews = page.getByRole('radiogroup', { name: 'Mesh preview' });
  for (const name of ['Mesh', 'Lines', 'Paint']) {
    await previews.getByRole('radio', { name }).click();
    assert.equal(await page.evaluate(() => viewer.surface.options.view), name.toLowerCase());
  }
  // Both paths should preserve the mesh options alongside Sploot's brush.
  await page.getByRole('radio', { name: 'Shape', exact: true }).click();
  await page.getByRole('radio', { name: 'Even', exact: true }).click();
  for (const [name, value] of [['Sun angle °', '32'], ['Exposure EV', '-0.5'], ['Ground shadow', '28'],
      ['Pressure', '48'], ['Wobble', '31'], ['Pencil grain', '57']]) {
    const field = page.getByRole('spinbutton', { name, exact: true });
    await field.dblclick();
    await field.fill(value);
    await field.press('Enter');
  }
  await page.getByRole('checkbox', { name: 'Show outlines' }).uncheck();
  await page.getByRole('checkbox', { name: 'Orbit on drag' }).uncheck();
  await page.evaluate(() => viewer.setBrush({ maxLength: 77 }));
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export settings' }).click();
  const settings = await (await download).path();
  await page.locator('#share').click();
  await page.waitForURL(/look=/);
  const shared = new URL(page.url());
  shared.searchParams.set('backend', backend);
  await page.goto(shared.href);
  await page.waitForFunction(() => window.viewer?.splatCount && document.getElementById('loading').hidden);
  const verify = async () => assert.deepEqual(await page.evaluate(() => [
    viewer.surface.options.clip, viewer.surface.options.outlines, viewer.controls.orbit, viewer.brush.maxLength,
    viewer.surface.options.sampling, viewer.surface.options.azimuth,
    viewer.surface.options.exposure, viewer.surface.options.ground,
    viewer.surface.options.pressure, viewer.surface.options.wobble, viewer.surface.options.grain,
  ]), ['silhouette', false, false, 77, 'even', 32, -.5, .28, .48, .31, .57]);
  await verify();
  await page.getByRole('radio', { name: 'Parts', exact: true }).click();
  await page.evaluate(() => viewer.setBrush({ maxLength: 100 }));
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import settings' }).click();
  await (await chooser).setFiles(settings);
  await page.waitForFunction(() => viewer.brush.maxLength === 77 && !viewer.pending);
  await verify();
  await page.locator('.scene-own input[type=file]').setInputFiles({
    name: 'sheets.obj', mimeType: 'model/obj', buffer: Buffer.from(sheets),
  });
  await page.waitForFunction(() => document.querySelector('.scene-card .scene-title').textContent === 'sheets.obj');
  const report = await page.evaluate(async () => {
    const { convertMesh, defaults } = await import('/mesh/index.ts');
    const model = viewer.surface.model;
    const options = { ...defaults, samples: 1000, size: 3, light: 0, base: 0, outlines: false, ink: '#ffffff', strength: 1 };
    const { data, surface } = convertMesh(model, options);
    await viewer.setSplats(data, { fit: false, surface });
    viewer.setBackground('#000000', 0);
    viewer.setBrush({ shape: 'flat', rules: [], tip: { colorJitter: 0, sampleColor: 1, opacity: .12 } });
    viewer.setColorSampling(true);
    viewer.setEffects(null);
    viewer.setVolumetric({ enabled: false });
    viewer.setAmbientOcclusion({ strength: 0 });
    viewer.setAnimation(null);
    viewer.setMode('splat');
    viewer.setRenderScale(1);
    viewer.controls.set({ target: [0, 0, 0], distance: 3.4, pitch: 0, yaw: 0, roll: 0, fov: .8 });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    async function capture(view) {
      options.view = view;
      viewer.invalidate();
      const image = new Image();
      image.src = await viewer.snapshot();
      await image.decode();
      canvas.width = image.width;
      canvas.height = image.height;
      ctx.drawImage(image, 0, 0);
      return ctx.getImageData(0, 0, image.width, image.height).data;
    }
    let mesh = await capture('mesh');
    const lines = await capture('lines');
    let outer = 0, inner = 0, red = 0, blue = 0;
    for (let i = 0; i < mesh.length; i += 4) {
      if (mesh[i] > 200) red++;
      if (mesh[i + 2] > 200) blue++;
      if (lines[i] > 100) {
        if (mesh[i] > 200) outer++;
        if (mesh[i + 2] > 200) inner++;
      }
    }
    // The left edge of the blue sheet is vertical. Track line weight
    // and centre independently across horizontal slices of that seam.
    const mid = Math.floor(canvas.height / 2);
    let seam = 0;
    while (seam < canvas.width && mesh[(mid * canvas.width + seam) * 4 + 2] < 200) seam++;
    function profile(pixels) {
      const widths = [], centres = [];
      for (let y = mid - 60; y <= mid + 60; y++) {
        let width = 0, moment = 0;
        for (let x = -10; x <= 10; x++) {
          const ink = pixels[(y * canvas.width + seam + x) * 4] / 255;
          width += ink;
          moment += x * ink;
        }
        widths.push(width);
        centres.push(moment / width);
      }
      const range = a => Math.max(...a) - Math.min(...a);
      return { width: range(widths), wobble: range(centres) };
    }
    Object.assign(options, { width: 3.5, pressure: 0, wobble: 0, grain: 0 });
    const plain = await capture('lines');
    options.pressure = 1;
    const pressure = profile(await capture('lines'));
    Object.assign(options, { pressure: 0, wobble: 1 });
    const wobble = profile(await capture('lines'));
    Object.assign(options, { wobble: 0, grain: 1 });
    const grain = await capture('lines');
    Object.assign(options, { pressure: 1, wobble: 1 });
    const pencil = await capture('lines'), repeat = await capture('lines');
    let leaks = 0, gaps = 0, textured = 0;
    const visible = i => mesh[i] || mesh[i + 2];
    for (let i = 0; i < mesh.length; i += 4) {
      if (!visible(i) && pencil[i]) leaks++;
      if (visible(i) && !pencil[i] && (!visible(i - 4) || !visible(i + 4) ||
          !visible(i - canvas.width * 4) || !visible(i + canvas.width * 4))) gaps++;
      if (Math.abs(grain[i] - plain[i]) > 10) textured++;
    }
    const marks = { plain: profile(plain), pressure, wobble, leaks, gaps, textured, stable: pencil.every((v, i) => repeat[i] === v) };
    async function measure(clip) {
      options.clip = clip;
      const paint = await capture('paint');
      let outside = 0, crossed = 0, painted = 0;
      for (let i = 0; i < paint.length; i += 4) {
        if (paint[i] + paint[i + 2] < 4) continue;
        if (mesh[i] + mesh[i + 2] < 4) outside++;
        else if (mesh[i] > 200 ? paint[i + 2] > 3 : paint[i] > 3) crossed++;
        else painted++;
      }
      return { outside, crossed, painted };
    }
    const off = await measure('off');
    const shape = await measure('silhouette');
    const gaussian = await measure('parts');
    viewer.controls.set({ yaw: .32, pitch: -.18 });
    viewer.setMode('sploot');
    viewer.setFill({ gaps: 30, spread: 2, backfill: true, backgroundBlend: 25 });
    mesh = await capture('mesh');
    const filled = await measure('parts');
    viewer.frontToBack = false;
    viewer.gaussiansFrontToBack = false;
    const reverse = await measure('parts');
    await viewer.setSimplify({ amount: .75, colorTolerance: 1.7, smoothColor: .3, smoothTolerance: 1.7 });
    await viewer.setDetail({ enabled: true, coarseness: .8 });
    if (viewer.backend === 'webgpu') viewer.setDepthResolution({ enabled: true, keys: [{ depth: 3.4, scale: .5, blend: .1 }] });
    const detail = await measure('parts');
    const { count, surfaceIds, colors } = viewer.drawn;
    let merged = 0;
    for (let i = 0; i < count; i++) {
      if (colors[i * 4 + (surfaceIds[i] === 1 ? 0 : 2)] !== 255) merged++;
    }
    // Lift the blue sheet and switch the key light from left to right.
    // Its shadow should move to the opposite side of the red sheet.
    const lifted = structuredClone(model);
    const vertices = lifted.primitives[1].vertices;
    const { stride } = await import('/mesh/model.ts');
    for (let i = 2; i < vertices.length; i += stride) vertices[i] += .4;
    const lit = convertMesh(lifted, options);
    await viewer.setSplats(lit.data, { fit: false, surface: lit.surface });
    viewer.controls.set({ yaw: 0, pitch: 0 });
    Object.assign(options, { view: 'mesh', light: 1, elevation: 20, gloss: 0, shadows: 0, azimuth: 45 });
    const unshadowed = await capture('mesh');
    options.shadows = 1;
    const left = await capture('mesh');
    options.azimuth = -45;
    const right = await capture('mesh');
    let leftShadow = 0, rightShadow = 0;
    for (let j = 0; j < left.length; j += 4) {
      const x = (j / 4) % canvas.width;
      if (x < canvas.width / 2 && unshadowed[j] - left[j] > 20 && right[j] - left[j] > 20) leftShadow++;
      if (x > canvas.width / 2 && unshadowed[j] - right[j] > 20 && left[j] - right[j] > 20) rightShadow++;
    }
    // Count partially shadowed pixels along the penumbra. An enlarged
    // light should widen the transition, with the shadow map reused.
    Object.assign(options, { azimuth: 45, ground: 0, softness: 0 });
    const hard = await capture('mesh');
    options.softness = .9;
    const soft = await capture('mesh');
    // Face away from the sun to isolate indirect lighting on the sheets.
    options.azimuth = 180;
    options.shadows = 0;
    const ambient = await capture('mesh');
    options.occlusion = 0;
    const noAO = await capture('mesh');
    options.exposure = -1;
    const dim = await capture('mesh');
    let narrow = 0, wide = 0, occluded = 0, darker = 0;
    for (let i = 0; i < hard.length; i += 4) {
      const a = unshadowed[i] - hard[i], b = unshadowed[i] - soft[i];
      if (a > 10 && a < 75) narrow++;
      if (b > 10 && b < 75) wide++;
      if (noAO[i] - ambient[i] > 3) occluded++;
      if (noAO[i] - dim[i] > 10) darker++;
    }
    // The floor can darken paper only. It must not affect geometry or ink.
    viewer.setBackground('#ffffff', 0);
    viewer.controls.set({ pitch: .35, yaw: .3 });
    Object.assign(options, { exposure: 0, shadows: 1, occlusion: .8, elevation: 45, azimuth: 45, ground: 0 });
    const floating = await capture('mesh');
    const ink = await capture('lines');
    options.ground = 1;
    const grounded = await capture('mesh');
    const inkAgain = await capture('lines');
    let paper = 0, surfaceChanges = 0;
    for (let i = 0; i < grounded.length; i += 4) {
      if (floating[i] - grounded[i] <= 5) continue;
      if (floating[i + 1] === 255) paper++;
      else surfaceChanges++;
    }
    const light = { narrow, wide, occluded, darker, paper, surfaceChanges, inkStable: ink.every((v, i) => inkAgain[i] === v) };
    return { parts: model.parts, red, blue, outer, inner, marks, off, shape, gaussian, filled, reverse, detail, count, merged, leftShadow, rightShadow, light };
  });
  console.log(backend, report);
  assert.deepEqual([...errors], []);
  assert.equal(report.parts, 2);
  assert.ok(report.leftShadow > 500 && report.rightShadow > 500);
  const { narrow, wide, occluded, darker, paper, surfaceChanges, inkStable } = report.light;
  assert.ok(wide > narrow + 200 && occluded > 200 && darker > 500);
  assert.ok(paper > 100 && surfaceChanges === 0 && inkStable);
  assert.ok(report.red > 5000 && report.blue > 1000);
  assert.ok(report.outer > 100 && report.inner > 100 && report.outer + report.inner < report.red / 2);
  const { plain, pressure, wobble, leaks, gaps, textured, stable } = report.marks;
  assert.ok(plain.width < .05 && plain.wobble < .05);
  assert.ok(pressure.width > 1 && pressure.wobble < .05);
  assert.ok(wobble.wobble > .8 && wobble.width < .05);
  assert.ok(stable && textured > 100 && leaks === 0 && gaps === 0);
  assert.ok(report.off.outside > 100);
  assert.equal(report.shape.outside, 0);
  assert.ok(report.shape.crossed > 100);
  assert.equal(report.merged, 0);
  for (const pass of [report.gaussian, report.filled, report.reverse, report.detail]) {
    assert.equal(pass.outside, 0);
    assert.equal(pass.crossed, 0);
    assert.ok(pass.painted > (report.red + report.blue) / 2);
  }
}

const browser = await chromium.launch({
  channel: 'chrome', args: ['--enable-gpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
});
const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
try {
  await server.listen();
  for (const backend of ['webgl2', 'webgpu']) {
    const page = await browser.newPage({ viewport: { width: 1000, height: 580 } });
    try { await check(page, server.resolvedUrls.local[0], backend); }
    finally { await page.close(); }
  }
} finally {
  await server.close();
  await browser.close();
}
