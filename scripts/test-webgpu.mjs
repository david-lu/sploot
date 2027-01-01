// npm run test:webgpu uses local, deterministic inputs on hardware Chrome.
// Add -- --benchmark to time camera turns on both demos' streamed scenes.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--enable-gpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
});

async function run(root, fn) {
  const server = await createServer({
    root,
    optimizeDeps: { entries: ['index.html'] },
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = new Set();
  page.on('pageerror', (e) => errors.add(e.message));
  page.on('console', (e) => {
    if (e.type() === 'error' && /WebGPU|WGSL|Brush preview failed/.test(e.text())) errors.add(e.text().slice(0, 600));
  });
  try {
    await server.listen();
    await fn(page, server.resolvedUrls.local[0]);
    assert.deepEqual([...errors], []);
  } finally {
    await page.close();
    await server.close();
  }
}

async function startup(page, url) {
  const splat = Buffer.alloc(32);
  for (const offset of [12, 16, 20]) splat.writeFloatLE(0.1, offset);
  splat.set([240, 80, 30, 255, 255, 128, 128, 128], 24);
  await page.route(url + 'test.splat', route => route.fulfill({ contentType: 'application/octet-stream', body: splat }));
  const scene = url + '?url=/test.splat';
  const renderer = page.locator('[aria-label="Renderer"]');
  const checkRenderer = async (expected) => {
    await page.waitForFunction(() => window.viewer?.splatCount && document.querySelector('#loading').hidden);
    assert.equal(await page.evaluate(() => viewer.backend), expected.toLowerCase());
    assert.equal(await renderer.locator('[aria-checked="true"]').textContent(), expected);
  };
  await page.goto(scene);
  await checkRenderer('WebGPU');
  const toggle = page.getByRole('checkbox', { name: 'Splat resolution by depth' });
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await page.evaluate(() => viewer.depthResolutionOptions.enabled), false);
  await toggle.check();
  const editor = page.locator('details').filter({ has: page.locator('.depth-bar') });
  await editor.getByText('+ Add').click();
  await editor.getByRole('radio', { name: '25%' }).click();
  const blend = editor.getByRole('spinbutton', { name: 'Blend width' });
  await blend.click();
  await blend.fill('30%');
  await blend.press('Enter');
  const profile = await page.evaluate(() => viewer.depthResolutionOptions);
  assert.deepEqual(profile, { enabled: true, keys: [{ depth: 4, scale: 0.5 }, { depth: 8, scale: 0.25, blend: 0.3 }] });
  await page.reload();
  await checkRenderer('WebGPU');
  assert.deepEqual(await page.evaluate(() => viewer.depthResolutionOptions), profile);
  await editor.locator('.depth-tabs button').last().press('Delete');
  assert.equal(await editor.locator('.depth-tabs button').count(), 1);
  await toggle.uncheck();

  // Open a different scene without editing the address bar. Switch twice
  // and verify the actual camera and brush on each fresh renderer.
  await page.route(url + 'next.splat', route => route.fulfill({ contentType: 'application/octet-stream', body: splat }));
  await page.locator('.scene-card').click();
  await page.locator('.scene-url').fill(url + 'next.splat');
  await page.locator('.scene-url').press('Enter');
  await page.waitForFunction(() => document.querySelector('.scene-title')?.textContent === 'next.splat');
  await page.evaluate(() => {
    viewer.controls.turn(.73, -.23, .15);
    viewer.setBrush({ maxLength: 117 });
  });
  const checkView = async () => {
    assert.equal(await page.locator('.scene-card .scene-title').textContent(), 'next.splat');
    const [yaw, pitch, roll, brush] = await page.evaluate(() => {
      const c = viewer.controls;
      return [c.yaw, c.pitch, c.roll, viewer.brush.maxLength];
    });
    assert.ok(Math.abs(yaw - .73) < .001 && Math.abs(pitch + .23) < .001 && Math.abs(roll - .15) < .001);
    assert.equal(brush, 117);
    assert.ok(new URL(page.url()).hash.startsWith('#look='));
    assert.equal(new URL(page.url()).searchParams.has('look'), false);
  };
  await page.locator('summary').filter({ hasText: /^Rendering$/ }).click();
  await renderer.getByText('WebGL2').click();
  await page.waitForURL(u => u.searchParams.get('backend') === 'webgl2');
  await checkRenderer('WebGL2');
  await checkView();
  await renderer.getByText('WebGPU').click();
  await page.waitForURL(u => !u.searchParams.has('backend'));
  await checkRenderer('WebGPU');
  await checkView();

  // The API can be present even when the browser cannot provide a device.
  await page.addInitScript(() => { navigator.gpu.requestAdapter = async () => null; });
  await page.reload();
  await checkRenderer('WebGL2');
  assert.ok(await renderer.getByText('WebGPU').isDisabled());
  console.log('Sploot WebGPU default, manual switching and WebGL2 fallback passed');
}

async function switchMonet(page, url) {
  const row = Buffer.alloc(32);
  for (const offset of [12, 16, 20]) row.writeFloatLE(.1, offset);
  row.set([240, 80, 30, 255, 255, 128, 128, 128], 24);
  await page.route(url + 'monet.splat', r => r.fulfill({ contentType: 'application/octet-stream', body: row }));
  await page.goto(url + '?url=/monet.splat&up=y');
  await page.waitForFunction(() => window.viewer?.splatCount && viewer.ready);
  await page.evaluate(() => {
    viewer.view = 'first';
    viewer.setMode('splat');
    viewer.controls.turn(-.45, .16);
    viewer.setBrush({ minWidth: 3.5 });
    document.querySelector('[aria-label="Renderer"] button:last-child').click();
  });
  await page.waitForURL(u => u.searchParams.get('backend') === 'webgpu');
  await page.waitForFunction(() => window.viewer?.splatCount && viewer.ready);
  assert.deepEqual(await page.evaluate(() => [
    viewer.backend, viewer.view, viewer.mode, viewer.controls.up[1], Math.round(viewer.controls.yaw * 100), viewer.brush.minWidth,
  ]), ['webgpu', 'first', 'splat', 1, -45, 3.5]);
  await page.evaluate(async () => {
    const images = viewer.character.layer.model.textures.map(t => t.image);
    if (!images.length || images.some(image => !image.width)) throw Error('Renderer switch lost character textures');
    viewer.dispose();
    if (images.some(image => image.width)) throw Error('Disposed viewer kept decoded textures');

    const { MonetViewer } = await import('/src/viewer.ts');
    const other = new MonetViewer();
    const original = window.fetch;
    let request;
    try {
      window.fetch = async (url, options) => {
        if (!String(url).endsWith('characters/fey.glb')) return original(url, options);
        request = options?.signal;
        return new Response('', { status: 404 });
      };
      const pending = other.loadCharacter();
      other.dispose();
      if (!request?.aborted) throw Error('Disposal left a character request running');
      await pending;
    } finally { window.fetch = original; }
  });
  console.log('Monet renderer switch kept the scene, camera and brush');
}

async function blockWebGL(page) {
  await page.addInitScript(() => {
    window.webglCalls = 0;
    for (const canvas of [HTMLCanvasElement, OffscreenCanvas]) {
      const get = canvas.prototype.getContext;
      canvas.prototype.getContext = function (kind, ...args) {
        if (kind.includes('webgl')) {
          window.webglCalls++;
          return null;
        }
        return get.call(this, kind, ...args);
      };
    }
  });
}

async function serveSog(page) {
  // 3x2 lossless WebP with data in low and zero alpha pixels and an unaligned row.
  const bytes = Buffer.from(
    'UklGRlIAAABXRUJQVlA4TEYAAAAvAkAAEC9Alo003XgIh/P+SK9BJEBC57CDbDYXEmTbZCa73xWvdAY1bRswHZDK/y2txAHy+IK2ZesOBWkbsLh7ghbR//hc',
    'base64'
  );
  const codebook = Array.from({ length: 256 }, (_, i) => (i / 255 - 0.5) / 0.28209479177387814);
  const meta = {
    version: 2,
    count: 6,
    means: { mins: [-1, -1, -1], maxs: [1, 1, 1], files: ['a.webp', 'b.webp'] },
    scales: { files: ['s.webp'], mins: [-3, -3, -3], maxs: [-3, -3, -3] },
    quats: { files: ['q.webp'] },
    sh0: { files: ['c.webp'], codebook },
  };
  await page.route('**/fixture/**/*.webp', (r) => r.fulfill({ contentType: 'image/webp', body: bytes }));
  const quats = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAkAAEAdQwAIWsPyBiOh/AAA=', 'base64');
  await page.route('**/fixture/**/q.webp', (r) => r.fulfill({ contentType: 'image/webp', body: quats }));
  await page.route('**/fixture/meta.json', (r) => r.fulfill({ json: meta }));
  await page.route('**/fixture/lod-meta.json', (r) =>
    r.fulfill({
      json: {
        lodLevels: 1,
        counts: [6],
        filenames: ['meta.json'],
        tree: { lods: { 0: { file: 0, offset: 0, count: 6 } } },
      },
    })
  );
  await page.route('**/fixture/v1/meta.json', r => r.fulfill({ json: {
    ...meta, version: 1,
    scales: { files: ['s.webp'], mins: [-3, -2, -1], maxs: [0, 1, 2] },
    sh0: { files: ['c.webp'], mins: [-1, 0, 1, -5], maxs: [0, 1, 2, 5] },
  } }));
  await page.route('**/fixture/v3/meta.json', r => r.fulfill({ json: {
    ...meta, version: 3, scales: { files: ['s.webp'], codebook },
  } }));
}

async function native(page, url) {
  await blockWebGL(page);
  await page.route('**/fixture.html', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<style>html,body{margin:0;width:640px;height:400px}</style>' })
  );
  await serveSog(page);
  await page.goto(url + 'fixture.html');
  const result = await page.evaluate(async () => {
    const { requestWebGPU, SplootViewer, loadSogUrl, createDemoScene, packSplats } = await import('/dist/sploot.js');
    const v = new SplootViewer({ webgpu: await requestWebGPU(), grain: 0 });
    const d = v.gpuDevice;
    d.pushErrorScope('validation');
    const url = location.origin + '/fixture/meta.json';
    const { livePreview, setPreviewBackend } = await import('/demo/brush-picker.ts');
    setPreviewBackend(v.backend);
    const preview = document.body.appendChild(new Image());
    livePreview(preview, 'oil', {});
    const standalone = await loadSogUrl(url);
    const loaded = await v.load(new URL('lod-meta.json', url).href);
    const v1 = await loadSogUrl(new URL('v1/meta.json', url).href, { device: d });
    const v3 = await loadSogUrl(new URL('v3/meta.json', url).href, { device: d });
    const clamp = x => Math.max(0, Math.min(255, Math.round(x * 255)));
    const c0 = 0.28209479177387814;
    for (let i = 0; i < loaded.count; i++) {
      for (let a = 0; a < 3; a++) {
        const x = loaded.colors[4 * i + a] / 255;
        if (v1.scales[3 * i + a] !== Math.fround(Math.exp(a - 3 + 3 * x)) ||
            v1.colors[4 * i + a] !== clamp(.5 + c0 * (a - 1 + x))) throw Error('SOG v1 channel range mismatch');
        if (v3.scales[3 * i + a] !== Math.fround(Math.exp(Math.fround((x - .5) / c0))) ||
            v3.colors[4 * i + a] !== loaded.colors[4 * i + a]) throw Error('SOG v3 codebook mismatch');
      }
      const alpha = loaded.colors[4 * i + 3] / 255;
      if (v1.colors[4 * i + 3] !== clamp(1 / (1 + Math.exp(5 - 10 * alpha))) ||
          v3.colors[4 * i + 3] !== clamp((1.25 * alpha) ** 2)) throw Error('SOG opacity mismatch');
    }
    if (!loaded.rotations.every(Number.isFinite)) throw Error('Invalid SOG quaternions');
    await v.snapshot();
    await v.setSplats(createDemoScene());
    v.setBrush('impressionist');
    const pixels = async () => {
      const image = new Image();
      image.src = await v.snapshot();
      await image.decode();
      const ctx = new OffscreenCanvas(640, 400).getContext('2d');
      ctx.drawImage(image, 0, 0, 640, 400);
      return ctx.getImageData(0, 0, 640, 400).data;
    };
    const delta = (x, y) => x.reduce((s, c, i) => s + Math.abs(c - y[i]), 0) / (640 * 400 * 3);
    const original = await pixels();
    if (v.depthResolutionOptions.enabled) throw Error('Depth resolution must start disabled');

    // A tiny positive threshold forces all visible splats through the
    // separate low-res attachment, including the per-stroke pixel filter.
    const size = (name, w, h) => {
      const target = v.renderer.p.targets.get(name)?.tex;
      if (target?.width !== w || target?.height !== h)
        throw Error(`Wrong ${name} dimensions: ${target?.width} × ${target?.height}`);
    };
    for (const sampling of [false, true]) {
      v.setColorSampling(sampling);
      v.setDepthResolution({ enabled: false });
      v.setRenderScale(0.5);
      const half = await pixels();
      v.setRenderScale(1);
      v.setDepthResolution({ enabled: true, keys: [{ depth: 0, scale: 0.5 }] });
      if (delta(half, await pixels()) !== 0) throw Error('Uniform half resolution differs from render scale');
      size('scene', 320, 200);
      v.setDepthResolution({ keys: [{ depth: 0.0001, scale: 0.5 }] });
      const difference = delta(half, await pixels());
      if (difference > 0.1) throw Error('Wrong half-resolution stroke projection: ' + difference);
      size('splat band 1', 320, 200);
    }
    const focus = v.controls.distance;
    v.setDepthResolution({ keys: [
      { depth: focus * 1.1, scale: 0.25 }, { depth: focus * 0.8, scale: 0.75 }, { depth: focus, scale: 0.5 },
    ] });
    const forward = await pixels();
    size('splat band 1', 480, 300);
    size('splat band 2', 320, 200);
    size('splat band 3', 160, 100);
    v.frontToBack = false;
    const reverse = await pixels();
    if (delta(forward, reverse) > 1) throw Error('Depth bands composited out of order');
    v.frontToBack = true;
    v.setFill({ gaps: 12, backfill: true });
    await pixels();
    v.setFill({ gaps: 0, backfill: false });
    v.setDepthResolution({ enabled: false });
    if (delta(original, await pixels()) > 0.1 || v.renderer.p.targets.has('splat band 1'))
      throw Error('Disabling depth resolution did not restore the original frame');

    const depth = d.createTexture({
      size: [8, 8],
      format: 'depth24plus',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const encoder = d.createCommandEncoder();
    encoder
      .beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: {
          view: depth.createView(),
          depthClearValue: 0.2,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      })
      .end();
    d.queue.submit([encoder.finish()]);
    const matrix = new Float32Array([0.01, 0, 0, 0, 0, 0.01, 0, 0, 0, 0, 0.01, 0, 0, 0, 0.5, 1]);
    const shadow = {
      map: depth,
      matrix,
      depth: 4,
      width: 200,
      color: [0, 0, 0],
      strength: 1,
      softness: 0,
      reach: 10,
      blend: 'multiply',
    };
    v.castShadow = shadow;
    const dark = await pixels();
    const red = d.createTexture({
      size: [8, 8],
      format: 'r8unorm',
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
    });
    d.queue.writeTexture({ texture: red }, new Uint8Array(64).fill(51), { bytesPerRow: 8 }, [8, 8]);
    v.castShadow = { ...shadow, map: red };
    const redPixels = await pixels();
    d.queue.writeTexture({ texture: red }, new Uint8Array(64).fill(255), { bytesPerRow: 8 }, [8, 8]);
    const clear = await pixels();
    if (delta(original, dark) < 2 || delta(dark, redPixels) > 1 || delta(original, clear) > 1)
      throw Error(
        'External shadow map mismatch: ' + [delta(original, dark), delta(dark, redPixels), delta(original, clear)]
      );
    // A texture stored in GL row order with GL clip depths should produce
    // the same shadow as its WebGPU equivalent.
    const glMatrix = new Float32Array([0.01, 0, 0, 0, 0, -0.01, 0, 0, 0, 0, 0.02, 0, 0, 0, 0, 1]);
    v.castShadow = { ...shadow, matrix: glMatrix, clipSpace: 'webgl' };
    if (delta(dark, await pixels()) > 1) throw Error('Incorrect shadow clip coordinates');
    v.castShadow = null;
    depth.destroy();
    red.destroy();
    // Supply a WebGPU-only layer with no GL draw callback. Both buffers
    // contain the same data so changing the source must preserve the image.
    v.setMode('splat');
    v.controls.set({ distance: 9, yaw: 0, pitch: 0, target: [0, 0, 0] });
    const base = await pixels();
    const count = 2;
    const packed = packSplats({
      count,
      positions: new Float32Array([0, 0, 0, 0, 0, 0.1]),
      rotations: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0]),
      scales: new Float32Array([1, 1, 1, 1, 1, 1]),
      colors: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]),
    });
    const textures = [0, 1].map(() =>
      d.createTexture({
        size: [packed.width, packed.height],
        format: 'rgba32uint',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
      })
    );
    d.queue.writeTexture({ texture: textures[0] }, packed.data, { bytesPerRow: packed.width * 16 }, [
      packed.width,
      packed.height,
    ]);
    let next = 0;
    const calls = [];
    const layer = {
      centers: () => [0, 0, 0, 0, 0, 0.1],
      nearer: () => [100, 100],
      splatsWebGPU(ctx) {
        if (ctx.device !== d || ctx.ranks.length !== 64) throw Error('Wrong layer resources');
        if (next)
          ctx.encoder.copyTextureToTexture({ texture: textures[0] }, { texture: textures[1] }, [
            packed.width,
            packed.height,
          ]);
        calls.push('prepare');
        return { texture: textures[next], count };
      },
      drawDepthWebGPU(n, ctx) {
        calls.push(ctx.pass + n);
      },
      drawWebGPU(i, ctx) {
        calls.push(ctx.pass + i);
      },
      overWebGPU(ctx) {
        calls.push(ctx.pass);
      },
    };
    v.addLayer(layer);
    const front = await pixels();
    if (delta(front, base) < 1 || calls.slice(-5).join() !== 'prepare,depth2,over,color1,color0')
      throw Error('Missing front-to-back custom splats: ' + [delta(front, base), calls]);
    next = 1;
    v.frontToBack = false;
    const back = await pixels();
    if (delta(front, back) > 1 || calls.slice(-5).join() !== 'prepare,depth2,color0,color1,over')
      throw Error('Missing back-to-front custom splats: ' + [delta(front, back), calls]);
    layer.centers = () => [];
    if (delta(back, await pixels()) > 1) throw Error('Unplaced splats disappeared');
    v.removeLayer(layer);
    if (delta(base, await pixels()) > 1) throw Error('Custom layer remained after removal');
    textures.forEach((t) => t.destroy());

    // All centres lie at the switch. A hard cut changes every splat between
    // consecutive frames. A blended cut should keep the same coverage and
    // change only slightly, in both draw directions.
    const n = 256;
    const plane = {
      count: n, positions: new Float32Array(3 * n), rotations: new Float32Array(4 * n),
      scales: new Float32Array(3 * n).fill(0.04), colors: new Uint8Array(4 * n).fill(255),
    };
    for (let i = 0; i < n; i++) {
      plane.positions.set([((i & 15) - 7.5) * 0.2, ((i >> 4) - 7.5) * 0.2, 0], i * 3);
      plane.rotations[4 * i] = 1;
      plane.colors[4 * i + 3] = 192;
    }
    await v.setSplats(plane);
    v.setBackground('#000000', 0);
    v.controls.set({ target: [0, 0, 0], yaw: 0, pitch: 0, distance: 4 });
    const at = (depth, blend) => {
      v.setDepthResolution({ enabled: true, keys: [{ depth, scale: 0.5, blend }] });
      return pixels();
    };
    const brightness = a => a.reduce((s, c, i) => s + (i % 4 === 0 ? c : 0), 0);
    for (const ftb of [true, false]) {
      v.frontToBack = ftb;
      const lo = await at(3.99, 0), hi = await at(4.01, 0);
      const hard = delta(lo, hi);
      const soft = delta(await at(3.99, 0.4), await at(4.01, 0.4));
      if (hard < 0.1 || soft > hard * 0.2) throw Error('Abrupt resolution cut: ' + [ftb, hard, soft]);
      const ratio = brightness(await at(4, 0.4)) / ((brightness(lo) + brightness(hi)) / 2);
      if (Math.abs(ratio - 1) > 0.07) throw Error('Opacity changed across resolution seam: ' + ratio);
    }
    // At the midpoint, swapping the resolutions should leave the same
    // checkerboard. Per-stroke fades let the closer layer dominate where
    // many opaque splats overlap, especially along contrasting edges.
    plane.scales.fill(0.06);
    for (let i = 0; i < n; i++) {
      const value = (i + (i >> 4)) % 2 ? 255 : 0;
      plane.colors.set([value, value, value, 255], 4 * i);
    }
    const layers = 16;
    const repeat = a => {
      const out = new a.constructor(layers * a.length);
      for (let i = 0; i < layers; i++) out.set(a, i * a.length);
      return out;
    };
    await v.setSplats({
      count: layers * n, positions: repeat(plane.positions), rotations: repeat(plane.rotations),
      scales: repeat(plane.scales), colors: repeat(plane.colors),
    });
    v.controls.set({ target: [0, 0, 0], yaw: 0, pitch: 0, distance: 4 });
    for (const ftb of [true, false]) {
      v.frontToBack = ftb;
      const hard = delta(await at(3.99, 0), await at(4.01, 0));
      const midpoint = await at(4, 0.8);
      v.setDepthResolution({ keys: [{ depth: 0, scale: 0.5 }, { depth: 4, scale: 1, blend: 0.8 }] });
      const change = delta(midpoint, await pixels());
      if (hard < 0.1 || change > hard * 0.1)
        throw Error('Biased resolution blend on dense splats: ' + [ftb, hard, change]);
    }
    for (let i = 0; i < 240 && !preview.src; i++) await new Promise((r) => setTimeout(r, 16));
    await preview.decode();
    if (preview.naturalWidth < 200) throw Error('Missing WebGPU brush preview');

    const err = await d.popErrorScope();
    if (err) throw Error(err.message);
    v.dispose();
    return { standalone: Array.from(standalone.colors), viewer: Array.from(loaded.colors), calls: window.webglCalls };
  });
  const expected = [120, 4, 239, 1, 53, 22, 123, 3, 132, 120, 89, 252, 42, 17, 91, 0, 0, 255, 1, 255, 224, 51, 156, 54];
  assert.deepEqual(result.standalone, expected);
  assert.deepEqual(result.viewer, expected);
  assert.equal(result.calls, 0);
  console.log('Native WebGPU with WebGL disabled passed');
}

async function pencilHead(page, url) {
  await page.route('**/fixture.html', r => r.fulfill({
    contentType: 'text/html', body: '<style>body{margin:0;width:440px;height:600px}</style>',
  }));
  await page.goto(url + 'fixture.html');
  const results = await page.evaluate(async () => {
    const { requestWebGPU, SplootViewer } = await import('/dist/sploot.js');
    const ctx = new OffscreenCanvas(440, 600).getContext('2d');
    const rows = Array.from({ length: 10 }, (_, i) => i);
    const results = [];
    for (const webgpu of [null, await requestWebGPU()]) {
      const v = new SplootViewer({ webgpu, pixelRatio: 1, grain: 0, up: [0, 1, 0], fov: 90, colorSampling: false });
      // These horizontal ellipses used to turn vertical when l1 - a
      // rounded to a tiny nonzero value. Exercise both faint and solid ink.
      await v.setSplats({
        count: rows.length, positions: new Float32Array(rows.flatMap(i => [0, (4.5 - i) / 5, 0])),
        scales: new Float32Array(rows.flatMap(() => [0.21, 0.032, 0.002])),
        rotations: new Float32Array(rows.flatMap(() => [1, 0, 0, 0])),
        colors: new Uint8Array(rows.flatMap(i => [0, 0, 0, i % 2 ? 115 : 255])),
      }, { fit: false });
      v.setBackground('#ffffff', 0);
      v.controls.set({ target: [0, 0, 0], distance: 1, yaw: 0, pitch: 0 });
      async function pixels(brush) {
        v.setBrush({ rules: [], thinning: 0, ...brush });
        const img = new Image();
        img.src = await v.snapshot();
        await img.decode();
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, 440, 600).data;
      }
      // One stable draw per splat. Both comparisons must use the same
      // number. The angle OR must stay inside the size and random tests.
      const slice = { shape: 'none', rules: [{ brush: 'pencil', when: [
        { on: 'group', when: [
          { on: 'screenAngle', op: '<', value: 10 },
          { on: 'screenAngle', op: '>', value: 170, or: true },
        ] },
        { on: 'screenSize', op: '>', value: 240 },
        { on: 'random', op: '>', value: .7 },
        { on: 'random', op: '<', value: .76 },
      ] }] };
      // At distance 1, each horizontal axis is 252 CSS pixels long.
      for (const scale of [1, .5]) {
        v.setRenderScale(scale);
        v.setColorSampling(scale === .5);
        const ink = await pixels(slice);
        const picked = rows.filter(i => ink[4 * ((i * 60 + 30) * 440 + 220)] < 230);
        if (picked.join() !== '0,3,5' || v.ruleShares()[0] !== .3)
          throw Error(`Wrong random slice on ${v.backend} at ${scale}: ${picked} / ${v.ruleShares()}`);
      }
      v.setRenderScale(1);
      v.setColorSampling(false);
      for (const [distance, roll] of [[2, 0], [1, Math.PI / 2]]) {
        v.controls.set({ distance, roll });
        const ink = await pixels(slice);
        if (ink.some(x => x < 245) || v.ruleShares()[0] !== 0)
          throw Error(`Screen rule did not follow the camera on ${v.backend}: ${distance}, ${roll}`);
      }
      v.controls.set({ distance: 1, roll: 0 });
      const reference = await pixels({ shape: 'splat', tip: { opacityGamma: 1 } });
      const tip = { angle: 45, angleLock: 1, bend: 0.6, opacity: 3, opacityGamma: 0.5, sampleColor: 0 };
      const painted = await pixels({ shape: 'oil', rules: [{ brush: 'pencil', when: [{ on: 'ratio', op: '>', value: 2 }], tip }] });
      const solid = await pixels({ shape: 'pencil', tip: { ...tip, sampleOpacity: 0 } });
      const manual = await pixels({ shape: 'pencil', tip: { ...tip, sampleShape: 0, sampleOpacity: 0 } });
      // Each pencil detail control should break up the solid mark on its
      // own, with the same pattern on a second render of the same pose.
      const pencilDetail = (roughness, dryness) => pixels({
        shape: 'pencil', tip: { ...tip, sampleOpacity: 0, detail: true, roughness, dryness },
      });
      const grain = await pencilDetail(1, 0);
      const streaks = await pencilDetail(0, 1);
      for (const sample of [grain, streaks]) {
        if (!sample.some((c, i) => c - solid[i] > 10)) throw Error('Missing pencil detail on ' + v.backend);
      }
      const repeat = await pencilDetail(1, 0);
      if (grain.some((c, i) => c !== repeat[i])) throw Error('Pencil grain moved on ' + v.backend);
      let excess = 0, faded = 0, moved = 0;
      for (let i = 0; i < reference.length; i += 4) {
        excess = Math.max(excess, reference[i] - painted[i]);
        if (painted[i] - solid[i] > 10) faded++;
        if (Math.abs(solid[i] - manual[i]) > 10) moved++;
      }
      const minSpan = Math.min(...rows.map(row => {
        let columns = 0;
        for (let x = 130; x < 310; x++) {
          let ink = 0, moment = 0;
          for (let y = -29; y < 30; y++) {
            const a = 255 - painted[4 * ((row * 60 + 30 + y) * 440 + x)];
            ink += a;
            moment += (y + 0.5) * a;
          }
          if (ink > 30 && Math.abs(moment / ink) < 1) columns++;
        }
        return columns;
      }));
      // Measure the ink on a round splat. A line mask can align perfectly
      // on the long splats above while still failing to cover a round one.
      await v.setSplats({
        count: 1, positions: new Float32Array(3), scales: new Float32Array([0.1, 0.1, 0.002]),
        rotations: new Float32Array([1, 0, 0, 0]), colors: new Uint8Array([0, 0, 0, 255]),
      }, { fit: false });
      async function spread(sampleShapeParts) {
        const data = await pixels({ shape: 'pencil', tip: { sampleShapeParts } });
        let ink = 0, xx = 0, yy = 0;
        for (let y = 0; y < 600; y++) for (let x = 0; x < 440; x++) {
          const a = 255 - data[4 * (440 * y + x)];
          ink += a;
          xx += a * (x + 0.5 - 220) ** 2;
          yy += a * (y + 0.5 - 300) ** 2;
        }
        return [Math.sqrt(xx / ink), Math.sqrt(yy / ink)];
      }
      const head = await spread(null);
      const long = await spread({ length: { amount: 2 } });
      // Also exercise the partial Shape path with jitter enabled.
      const wide = await spread({ width: { amount: 2, jitter: 0.01 }, straightness: { amount: 0.5 } });
      results.push({ backend: v.backend, excess, minSpan, faded, moved, head, long, wide });
      v.dispose();
    }
    return results;
  });
  assert.deepEqual(results.map(r => r.backend), ['webgl2', 'webgpu']);
  for (const r of results) {
    const [x, y] = r.head;
    assert.ok(r.excess <= 2 && r.minSpan > 150 && r.faded > 1000 && r.moved > 1000, JSON.stringify(r));
    assert.ok(x > 15 && Math.abs(x / y - 1) < 0.1, JSON.stringify(r));
    assert.ok(Math.abs(r.long[0] / x - 2) < 0.1 && Math.abs(r.long[1] / y - 1) < 0.1, JSON.stringify(r));
    assert.ok(Math.abs(r.wide[0] / x - 1) < 0.1 && Math.abs(r.wide[1] / y - 2) < 0.1, JSON.stringify(r));
  }
  console.log('Pencil head, Gaussian falloff and axis scaling', results);
}

async function check(page, url) {
  await page.route('**/fixture.html', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<style>html,body{margin:0;width:640px;height:400px}</style>' })
  );
  await page.goto(url + 'fixture.html');
  await serveSog(page);
  await page.evaluate(async () => {
    // The offscreen WebGL reader is cached independently of a viewer.
    // Losing its context must not turn the next texture into zero bytes.
    const { loadSogUrl } = await import('/dist/sploot.js');
    const get = OffscreenCanvas.prototype.getContext;
    let gl;
    OffscreenCanvas.prototype.getContext = function (kind, ...args) {
      const ctx = get.call(this, kind, ...args);
      if (kind === 'webgl2') gl = ctx;
      return ctx;
    };
    const load = () => loadSogUrl('/fixture/meta.json', { device: null });
    const before = await load().finally(() => { OffscreenCanvas.prototype.getContext = get; });
    const lost = new Promise(resolve => gl.canvas.addEventListener('webglcontextlost', resolve, { once: true }));
    gl.getExtension('WEBGL_lose_context').loseContext();
    await lost;
    const after = await load();
    for (const key of ['positions', 'rotations', 'scales', 'colors']) {
      if (!before[key].every((v, i) => v === after[key][i])) throw Error('SOG changed after context loss: ' + key);
    }
  });
  const result = await page.evaluate(async () => {
    const { requestWebGPU, SplootViewer, createDemoScene, MeshLayer, boxGeometry, brushPresets, effect } = await import('/dist/sploot.js');
    const { programs } = await import('/src/webgpu/programs.ts');
    const { variants } = await import('/src/webgpu/variants.ts');
    const { RadixSort } = await import('/src/webgpu/radix.ts');
    const webgpu = await requestWebGPU();
    if (!webgpu) throw Error('WebGPU unavailable in Chrome');
    const options = { framePacing: false, grain: 0, brush: 'impressionist' };
    const v = new SplootViewer({ ...options, webgpu });
    const d = v.renderer.device;
    d.pushErrorScope('validation');
    for (const [name, program] of Object.entries({ ...programs, ...variants })) {
      for (const s of ['vertex', 'fragment', 'compute'])
        if (program[s]) {
          const info = await d.createShaderModule({ code: program[s] }).getCompilationInfo();
          const error = info.messages.find((m) => m.type === 'error');
          if (error) throw Error(name + ' ' + s + ' ' + error.message);
        }
    }

    // Non-power-of-two tail, negative depths, ties across workgroups and
    // back-layer splats on both sides of the exclusion plane.
    const n = 70005,
      h = Math.ceil(n / 1024);
    const b = new Uint32Array(h * 8192),
      f = new Float32Array(b.buffer);
    for (let i = 0; i < n; i++) {
      f[i * 8 + 2] = ((i * 781) % 1981) - 970;
      if (i % 3 === 1) b[i * 8 + 7] = 0x8000;
    }
    const tex = d.createTexture({
      size: [2048, h],
      format: 'rgba32uint',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    d.queue.writeTexture({ texture: tex }, b, { bytesPerRow: 32768 }, [2048, h]);
    const read = d.createBuffer({ size: n * 8, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const modes = v.renderer.fast ? [true, false] : [false];
    for (const fast of modes) {
      const sort = new RadixSort(d, n, tex.createView(), fast);
      for (const layers of [null, { center: [0, 0, 0], coreRadius: 0 }]) {
        const z = (i) => f[i * 8 + 2];
        const group = (i) => (!layers ? 0 : i % 3 !== 1 ? 1 : z(i) > 0 ? 2 : 0);
        const expected = Uint32Array.from({ length: n }, (_, i) => i).sort(
          (i, j) => group(i) - group(j) || (group(i) === 2 ? 0 : z(i) - z(j))
        );
        const e = d.createCommandEncoder();
        sort.sort(e, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), layers);
        e.copyBufferToBuffer(sort.order, 0, read, 0, n * 8);
        d.queue.submit([e.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const pairs = new Uint32Array(read.getMappedRange());
        if (expected.some((x, i) => pairs[2 * i] !== x))
          throw Error('Wrong radix order, fast=' + fast + ' layered=' + !!layers);
        read.unmap();
      }
      sort.dispose();
    }
    read.destroy();
    tex.destroy();

    async function pixels(viewer) {
      const image = new Image();
      image.src = await viewer.snapshot();
      await image.decode();
      const ctx = new OffscreenCanvas(640, 400).getContext('2d');
      ctx.drawImage(image, 0, 0, 640, 400);
      return ctx.getImageData(0, 0, 640, 400).data;
    }
    // Two nearly identical views used to put opposite ends of the same
    // brush on the left. Check the actual mark on both renderers.
    for (const gpu of [false, true]) {
      const test = new SplootViewer({
        webgpu: gpu ? await requestWebGPU() : undefined, sort: 'gpu', pixelRatio: 1, grain: 0, background: '#000',
      });
      if (gpu && test.backend !== 'webgpu') throw Error('Missing WebGPU for camera checks');
      const scene = (...scales) => test.setSplats({
        count: 1, positions: new Float32Array(3), rotations: Float32Array.of(1, 0, 0, 0),
        scales: Float32Array.from(scales), colors: Uint8Array.of(255, 255, 255, 255),
      }, { fit: false });
      const frame = (yaw, x = 0, z = 1) => {
        test.controls.set({ distance: 1, pitch: 0, yaw, fov: Math.PI / 2, target: [-x, 0, z - 1] });
        return pixels(test);
      };
      const red = (rgba, x = 320) => rgba[(200 * 640 + x) * 4];
      try {
        await scene(.45, .022, .01);
        test.setBrush({ shape: 'oil', rules: [], thinning: 0, tip: { sizeJitter: 0, angleJitter: 0, sampleColor: 0 } });
        const a = await frame(1.4242), b = await frame(1.4246);
        let change = 0, paint = 0;
        for (let j = 0; j < a.length; j += 4) {
          change += Math.abs(a[j] - b[j]);
          paint += a[j] + b[j];
        }
        if (!paint || change > paint * .05) throw Error('Brush flipped during a tiny turn');

        // The line's tip crosses a colour boundary in a tenth of a pixel.
        // Render live frames because still snapshots intentionally skip easing.
        await scene(.0145, .0145, .0145);
        test.setBrush({ shape: 'comet', rules: [], brushSizes: [4], minAspect: 6, thinning: 0,
          tip: { angleLock: 1, sizeJitter: 0, angleJitter: 0, bend: 0, colorJitter: 0, sampleColor: 1 } });
        await frame(0);
        test.framePacing = false;
        const ctx = new OffscreenCanvas(80, 40).getContext('2d', { willReadFrequently: true });
        let time = performance.now(), last = 0, biggest = 0;
        for (let i = 0; i <= 40; i++) {
          test.controls.set({ target: [-i * .0005, 0, 0] });
          test.invalidate();
          test.draw(time += 1000 / 60, false);
          ctx.drawImage(test.canvas, 280, 180, 80, 40, 0, 0, 80, 40);
          const data = ctx.getImageData(0, 0, 80, 40).data;
          let sum = 0;
          for (let j = 0; j < data.length; j += 4) sum += data[j];
          if (i) biggest = Math.max(biggest, Math.abs(sum - last) / Math.max(sum, last, 1));
          last = sum;
        }
        if (!last || biggest > .25) throw Error('Hatched stroke snapped at a colour edge');

        // Even a fully blurred patch should fade out as it gets smaller.
        await scene(.016, .016, .016);
        test.setBrush({ shape: 'oil', rules: [], brushSizes: [], thinning: 0,
          tip: { width: 1, length: 1, sizeJitter: 0, angleJitter: 0, colorJitter: 0, sampleColor: 0 } });
        test.setVolumetric({ enabled: true, range: 1, keys: [{ position: 0, opacity: 1, tint: null, blur: 1 }] });
        const blurred = async (distance) => {
          test.controls.set({ distance, target: [0, 0, 0] });
          const img = await pixels(test);
          let total = 0;
          for (let j = 0; j < img.length; j += 4) total += img[j];
          return total;
        };
        const before = await blurred(1.07), after = await blurred(1.08), distant = await blurred(1.5);
        if (!before || after < .75 * before || distant > 0) throw Error('Blurred stroke popped out');
        test.setVolumetric({ enabled: false });

        // Even a tiny turn changes which patch is in front. Show the new
        // order on that frame without carrying over the previous colour.
        cancelAnimationFrame(test.raf);
        const patch = (yaw) => {
          test.controls.set({ yaw, distance: 1, target: [0, 0, 0] });
          test.draw(time += 1000 / 60, false);
          ctx.drawImage(test.canvas, 316, 196, 8, 8, 0, 0, 8, 8);
          const data = ctx.getImageData(0, 0, 8, 8).data;
          let sum = 0;
          for (let j = 0; j < data.length; j += 4) sum += data[j];
          return sum / 64;
        };
        for (const brush of ['watercolor', 'impressionist']) {
          test.setBrush(brush);
          // Isolate draw order from the brush's smoothed colour samples.
          test.setBrush({ tip: { ...test.brush.tip, sampleColor: 0 } });
          await test.renderer.prepareBrush(test.brush);
          await test.setSplats({
            count: 2, positions: Float32Array.of(-.01, 0, 0, .01, 0, 0), scales: new Float32Array(6).fill(.087),
            rotations: Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0), colors: Uint8Array.of(255, 20, 20, 255, 20, 20, 255, 255),
          }, { fit: false });
          const first = patch(-.0005), swap = patch(.0005), next = patch(.0005);
          if (first - swap < 120 || Math.abs(swap - next) > 1)
            throw Error(brush + ' retained the wrong depth order: ' + [first, swap, next]);
          if (red(await frame(-.005)) < 180) throw Error('Snapshot retained the old paint');
        }

        // A sideways step of 0.04 pixels used to take the projected seed
        // through zero, swinging an entire tip around its stationary centre.
        await scene(.04, .04, .16);
        for (const brush of ['watercolor', 'impressionist']) {
          test.setBrush(brush);
          test.setEffects(null);
          const slide = x => {
            test.controls.set({ yaw: 0, distance: 1, target: [x, -.35238, 0] });
            return pixels(test);
          };
          const left = await slide(.42386), right = await slide(.42406);
          let diff = 0, total = 0;
          for (let j = 0; j < left.length; j += 4) {
            diff += Math.abs(left[j] - right[j]);
            total += left[j] + right[j];
          }
          if (!total || diff > .04 * total) throw Error(brush + ' spun during a sideways step');
        }

        // A thin 45° rail should stay thin and diagonal regardless of the
        // paint texture. Compare the spread along and across the rail.
        await test.setSplats({
          count: 1, positions: new Float32Array(3), scales: Float32Array.of(.12, .009, .009),
          rotations: Float32Array.of(Math.cos(Math.PI / 8), 0, 0, Math.sin(Math.PI / 8)),
          colors: Uint8Array.of(255, 255, 255, 255),
        }, { fit: false });
        for (const brush of ['watercolor', 'impressionist']) {
          test.setBrush(brush);
          test.setEffects(null);
          test.setBrush({ tip: { ...test.brush.tip, angleJitter: 0, sizeJitter: 0 } });
          const image = await frame(0);
          let along = 0, across = 0;
          for (let i = 0; i < image.length / 4; i++) {
            const x = i % 640 - 319.5, y = Math.floor(i / 640) - 199.5;
            along += image[i * 4] * (x - y) ** 2;
            across += image[i * 4] * (x + y) ** 2;
          }
          if (!(along > 25 * across)) throw Error(brush + ' spread across a thin rail');
        }
        test.setMode('splat');
        await scene(.01, .01, .01);
        const near = red(await frame(0, 0, .021));
        if (near < 110 || near > 145) throw Error('Missing near-plane fade');
        test.renderer.setDetailSplats(Uint16Array.of(0));
        for (const w of [.1, .5, .9]) {
          test.renderer.setDetailWeights(Float32Array.of(w, 1 - w));
          if (Math.abs(red(await frame(0)) - w * 255) > 20) throw Error('Missing distance-detail fade');
        }
        await scene(.63, .63, .63);
        const inside = red(await frame(0, 4.799), 632), outside = red(await frame(0, 4.801), 632);
        if (inside < 15 || Math.abs(inside - outside) > 3) throw Error('Visible edge of large splat disappeared');

        // Six dark points define the core. A white environment patch at
        // its near edge used to vanish in one frame when the sort changed.
        await test.setSplats({
          count: 7, environment: 1,
          positions: Float32Array.of(-1, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, -2, 0, 0, 2, .7, 0, 1),
          scales: new Float32Array(21).fill(.002).fill(.12, 18),
          rotations: Float32Array.from({ length: 28 }, (_, i) => +(i % 4 === 0)),
          colors: Uint8Array.from({ length: 28 }, (_, i) => i >= 24 || i % 4 === 3 ? 255 : 0),
        }, { fit: false });
        const peak = async (yaw) => {
          test.controls.set({ yaw, distance: 4, target: [0, 0, 0] });
          const img = await pixels(test);
          let max = 0;
          for (let j = 0; j < img.length; j += 4) max = Math.max(max, img[j]);
          return max;
        };
        const bright = await peak(-.15), fading = await peak(-.05), gone = await peak(.03);
        if (bright < 200 || fading < 70 || fading > 190 || gone > 5) throw Error('Background patch popped out');
      } finally {
        test.dispose();
        test.canvas.remove();
      }
    }
    // Fine stripes on the left of a sharp boundary. The sky gives both
    // backends identical input without any uncertainty from stroke coverage.
    const ref = new SplootViewer(options);
    const sky = new OffscreenCanvas(4096, 2).getContext('2d');
    sky.fillStyle = '#555';
    sky.fillRect(0, 0, 2048, 2);
    sky.fillStyle = '#666';
    for (let x = 0; x < 2048; x += 6) sky.fillRect(x, 0, 3, 2);
    sky.fillStyle = '#ccc';
    sky.fillRect(2048, 0, 2048, 2);
    const stripes = await sky.canvas.convertToBlob();
    for (const viewer of [ref, v]) {
      const camera = viewer.controls.state;
      viewer.controls.set({ yaw: 0, pitch: 0 });
      await viewer.setSky(stripes);
      const row = async (...effects) => {
        viewer.setEffects(effects);
        const data = await pixels(viewer);
        return Array.from({ length: 640 }, (_, x) => data[4 * (640 * 200 + x)]);
      };
      const range = a => Math.max(...a.slice(270, 314)) - Math.min(...a.slice(270, 314));
      const blur = effect('surfaceBlur');
      const input = await row(), smooth = await row(blur);
      if (range(input) < 14 || range(smooth) > 6 || smooth[319] > 103 || smooth[320] < 202)
        throw Error(viewer.backend + ' surface blur lost the edge or left the stripes');
      const half = await row({ ...blur, strength: 0.5 });
      if (half.some((x, i) => Math.abs(x - (input[i] + smooth[i]) / 2) > 1))
        throw Error('Surface blur strength did not mix with the original');
      const wide = await row({ ...blur, threshold: 255 });
      if (wide[320] > 185 || wide[639] < 202) throw Error('Wrong threshold or texture wrap');
      const stops = effect('exposure', { exposure: 1 });
      // (Twice the contrast first leaves the stripes nearer the threshold: about 10 levels to 5.)
      if (range(await row(stops, blur)) <= range(await row(blur, stops)) + 2)
        throw Error('Surface blur ignored effect order');
      if (range(await row(blur, blur)) >= range(smooth)) throw Error('Missing second blur');
      for (const off of [{ enabled: false }, { radius: 0 }, { threshold: 0 }, { strength: 0 }]) {
        if ((await row({ ...blur, ...off })).some((x, i) => x !== input[i])) throw Error('Surface blur bypass failed');
      }
      viewer.setMode('splat');
      if ((await row(blur)).some((x, i) => x !== input[i])) throw Error('Blur in plain splat mode');
      viewer.setMode('sploot');
      viewer.setBrush('impressionist');
      viewer.controls.set(camera);
      await viewer.setSky(null);
    }
    // Exercise a native layer before any splats exist, then between strokes.
    const module = d.createShaderModule({
      code: `
      @vertex fn vs(@builtin(vertex_index) index:u32)->@builtin(position) vec4f {
        let v=array(vec2f(-.8,-.8),vec2f(.8,-.8),vec2f(0,.8));
        return vec4f(v[index],.5,1);
      }
      @fragment fn fs()->@location(0) vec4f {return vec4f(1,0,0,1);}`,
    });
    const pipelines = new Map();
    const calls = [];
    const layer = {
      centers: () => [0, 0, 0, 0, 0, 1],
      drawWebGPU(part, ctx) {
        calls.push(ctx.pass + part);
        const { device, encoder, depthStencil, targets } = ctx;
        const key = ctx.pass + ctx.frontToBack;
        if (!pipelines.has(key))
          pipelines.set(
            key,
            device.createRenderPipeline({
              layout: 'auto',
              depthStencil,
              vertex: { module, entryPoint: 'vs' },
              fragment: targets.length ? { module, entryPoint: 'fs', targets } : undefined,
            })
          );
        encoder.setPipeline(pipelines.get(key));
        encoder.draw(3);
      },
      overWebGPU() {
        calls.push('over');
      },
    };
    const paper = await pixels(v);
    v.addLayer(layer);
    const triangle = await pixels(v);
    const center = (200 * 640 + 320) * 4;
    if (triangle[center] < 240 || triangle[center + 1] > 48 || triangle[center + 2] > 48)
      throw Error('Expected a red triangle before scene load, got ' + triangle.slice(center, center + 4));
    if (calls.slice(-5).join() !== 'depth0,depth1,over,color1,color0') throw Error('Wrong layer order: ' + calls);
    const data = createDemoScene();
    await v.setSplats(data);
    await ref.setSplats(data);
    v.frontToBack = false;
    await pixels(v);
    if (calls.slice(-5).join() !== 'depth0,depth1,color0,color1,over') throw Error('Wrong layer order: ' + calls);
    v.frontToBack = true;
    v.removeLayer(layer);
    v.countStrokes = true;
    v.gpuTiming = true;
    const delta = async () => {
      const gpu = await pixels(v),
        gl = await pixels(ref);
      return gpu.reduce((sum, c, i) => sum + Math.abs(c - gl[i]), 0) / (640 * 400 * 3);
    };
    const paint = await delta();
    // Per-dab flow changes the alpha in the vertex shader. Sampling the
    // original stroke again in the fragment would bring these dabs back.
    v.setBrush({ shape: 'splatter', rules: [], tip: { flow: 0, count: 2 } });
    const dry = await pixels(v);
    if (dry.some((c, i) => Math.abs(c - paper[i]) > 1)) throw Error('Zero-flow dabs left marks on the paper');
    v.setBrush('impressionist');
    for (const viewer of [ref, v]) {
      viewer.setMode('splat');
      viewer.frontToBack = false;
      const layer = new MeshLayer();
      layer.addPart(boxGeometry(2, 1, 2, [1, 0, 0]));
      viewer.addLayer(layer);
    }
    const splat = await delta();
    const checks = {};
    // Sort from inside the scene, then pull back without rotating. One
    // complete order must cover both views, including newly visible splats.
    const home = v.controls.state;
    const order = v.renderer.sort;
    const sort = order.sort;
    let sorts = 0;
    order.sort = function (...args) { sorts++; return sort.apply(this, args); };
    for (const viewer of [ref, v]) {
      viewer.setMode('sploot');
      viewer.controls.set({ distance: 0.5, yaw: 0.5 });
    }
    checks.inside = await delta();
    sorts = 0;
    for (const viewer of [ref, v]) viewer.controls.set({ distance: home.distance });
    checks.pulledBack = await delta();
    if (sorts) throw Error('Pulling back rebuilt a valid depth order');
    v.controls.set({ yaw: .5005 });
    await pixels(v);
    if (sorts !== 1) throw Error('Small turns must update the depth order immediately');
    order.sort = sort;
    for (const viewer of [ref, v]) viewer.controls.set(home);
    for (const slim of [true, false]) {
      for (const pixel of [true, false]) {
        const variant = (slim ? ' Slim' : '') + (pixel ? ' Pixel' : '');
        for (const viewer of [ref, v]) {
          viewer.slimVaryings = slim;
          viewer.textureDerivatives = !pixel;
          viewer.setMode('splat');
        }
        checks['splat' + variant] = await delta();
        for (const viewer of [ref, v]) {
          viewer.setMode('sploot');
          viewer.setBrush('impressionist');
        }
        checks['scan' + variant] = await delta();
        for (const viewer of [ref, v]) viewer.setBrush('watercolor');
        checks['paint' + variant] = await delta();
        for (const viewer of [ref, v])
          viewer.setBrush({
            shape: 'splatter', rules: [],
            tip: { flow: 0.45, count: 2, scatter: 0.2, hueJitter: 0.08, texture: 'charcoal' },
          });
        checks['dabs' + variant] = await delta();
      }
    }
    for (const name of Object.keys(brushPresets)) {
      for (const viewer of [ref, v]) viewer.setBrush(name);
      checks[name] = await delta();
    }
    // Force the full scan shader with blur beyond the scene. It should
    // agree with the sharp shader wherever the actual blur is zero.
    const key = (position, blur) => ({ position, opacity: 1, tint: null, blur });
    for (const viewer of [ref, v]) {
      viewer.setBrush('impressionist');
      viewer.setBrush({ shape: 'splatter', rules: [], tip: { texture: 'charcoal', textureMode: 'halftone' } });
      viewer.setVolumetric({ enabled: false });
      viewer.setFill({ gaps: 18, backfill: false });
    }
    const sharp = await pixels(v);
    if (v.renderer.p.targets.has('whole')) throw Error('Unused underpaint target');
    checks.charcoal = await delta();
    // Stationary repaints can reuse the Gaussian pass. A translation
    // changes its projection even without triggering a new depth sort.
    const pipeline = v.renderer.p;
    const compute = pipeline.compute;
    let projections = 0;
    pipeline.compute = function (name, ...args) {
      if (name === 'ellipses') projections++;
      return compute.call(this, name, ...args);
    };
    const repeat = await pixels(v);
    if (projections || repeat.some((c, i) => Math.abs(c - sharp[i]) > 1))
      throw Error('Stationary Gaussian reuse failed');
    v.controls.set({ distance: home.distance * 0.8 });
    const closer = await pixels(v);
    if (!projections || !closer.some((c, i) => Math.abs(c - sharp[i]) > 8))
      throw Error('Camera movement left the Gaussian image stale');
    v.controls.set(home);
    await pixels(v);
    projections = 0;
    v.setVolumetric({ enabled: true, range: 10, keys: [key(0, 0), key(0.8, 0), key(1, 1)] });
    const full = await pixels(v);
    pipeline.compute = compute;
    if (!projections) throw Error('Volumetric change left the Gaussian image stale');
    if (full.some((c, i) => Math.abs(c - sharp[i]) > 1)) throw Error('Sharp scan changed stroke coverage');
    for (const viewer of [ref, v]) {
      viewer.setVolumetric({ enabled: true, range: 4.45, keys: [key(0, 0.12), key(1, 0.06)] });
      viewer.setFill({ backfill: true });
    }
    checks.blurredCharcoal = await delta();
    if (!v.renderer.p.targets.has('whole')) throw Error('Missing underpaint target');
    for (const viewer of [ref, v]) {
      viewer.setBrush('watercolor');
      viewer.setFill({ gaps: 18, backgroundBlend: 12, enclosedOnly: true, backfill: true });
      viewer.setAmbientOcclusion({ strength: 0.3, radius: 0.05 });
    }
    checks.fill = await delta();
    // Strength is applied to the cached shading. Turning AO off releases
    // its targets, so switching it back on must compute them again.
    const screen = pipeline.screen;
    let aoPasses = 0;
    pipeline.screen = function (name, ...args) {
      if (name === 'ao') aoPasses++;
      return screen.call(this, name, ...args);
    };
    v.setAmbientOcclusion({ strength: .6 });
    await pixels(v);
    if (aoPasses) throw Error('AO strength change repeated the depth sampling pass');
    v.setAmbientOcclusion({ strength: 0 });
    await pixels(v);
    v.setAmbientOcclusion({ strength: .3 });
    await pixels(v);
    pipeline.screen = screen;
    if (aoPasses !== 1) throw Error('Missing AO after enabling it again');
    for (const viewer of [ref, v]) {
      viewer.setFill({ gaps: 33, enclosedOnly: false, backgroundBlend: 0, backfill: false });
      viewer.frontToBack = true;
    }
    checks.openFill = await delta();
    if (v.renderer.p.targets.has('whole')) throw Error('Stale underpaint target');
    ref.dispose();
    v.setMode('sploot');
    v.setBrush('watercolor');
    v.setFill({ gaps: 18, backgroundBlend: 3, backfill: true, enclosedOnly: true });
    v.setAmbientOcclusion({ strength: 0.3, radius: 0.05 });
    v.gaussiansFrontToBack = false;
    await pixels(v);
    v.setBrush({ rules: [], tip: { count: 2, dualBrush: true, spacing: 0.6 } });
    v.sortMode = 'cpu';
    await pixels(v);
    await v.setDetail({ enabled: true });
    v.sortMode = 'gpu';
    await pixels(v);
    for (let i = 0; i < 60 && (!v.strokesDrawn || (v.gpuTimingSupported && !v.gpuTimes)); i++)
      await new Promise((r) => setTimeout(r, 16));
    await d.queue.onSubmittedWorkDone();
    const err = await d.popErrorScope();
    if (err) throw Error(err.message);
    // A lost device must rebuild from the retained CPU scene.
    const output = {
      backend: v.backend,
      modes,
      paint,
      splat,
      checks,
      strokes: v.strokesDrawn,
      timed: v.gpuTimingSupported,
      passes: v.gpuTimes?.passes.length,
    };
    v.castShadow = {
      map: d.createTexture({ size: [1, 1], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING }),
      matrix: v.controls.view(),
      depth: 1,
      width: 1,
      color: [0, 0, 0],
      strength: 0,
      reach: 0,
      softness: 0,
      blend: 'multiply',
    };
    d.destroy();
    for (let i = 0; i < 180 && v.renderer.device === d; i++) await new Promise((r) => setTimeout(r, 16));
    if (v.gpuDevice === d) throw Error('WebGPU device was not replaced');
    if (v.castShadow) throw Error('Lost device retained a stale shadow map');
    await pixels(v);
    v.dispose();
    return output;
  });
  console.log(result);
  assert.equal(result.backend, 'webgpu');
  assert.ok(result.strokes > 0);
  for (const [mode, error] of Object.entries(result.checks)) assert.ok(error < 6, mode + ' differs by ' + error);
  assert.ok(!result.timed || result.passes > 0);
  assert.ok(result.paint < 6 && result.splat < 6, 'Mean RGB difference exceeds 6/255');
}

async function character(page, url) {
  await blockWebGL(page);
  await page.route('**/fixture.html', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<style>html,body{margin:0;width:640px;height:400px}</style>' })
  );
  await page.goto(url + 'fixture.html');
  // One bitmap is ready, another fails, one finishes late and a fourth
  // image is still downloading. Only the original error should escape.
  await page.evaluate(async () => {
    const { parseGltf } = await import('/src/gltf.ts');
    const input = new TextEncoder().encode(JSON.stringify({
      asset: { version: '2.0' }, nodes: [], buffers: [{ uri: 'data:application/octet-stream;base64,AAAAAA==' }],
      bufferViews: [{ buffer: 0, byteLength: 4 }],
      images: [{ bufferView: 0 }, { bufferView: 0 }, { bufferView: 0 }, { uri: 'pending.png' }],
    }));
    const fetch = window.fetch, decode = window.createImageBitmap;
    let release, request, calls = 0, closed = 0;
    const bitmap = () => ({ close: () => closed++ });
    const failure = Error('decode failed');
    try {
      window.fetch = (url, options) => {
        if (!String(url).endsWith('pending.png')) return fetch(url, options);
        request = options?.signal;
        return new Promise((_, reject) => request?.addEventListener('abort', () => reject(request.reason)));
      };
      window.createImageBitmap = () => {
        if (++calls === 1) return Promise.resolve(bitmap());
        if (calls === 2) return Promise.reject(failure);
        return new Promise(resolve => { release = () => resolve(bitmap()); });
      };
      const error = await parseGltf(input.buffer, location.href).catch(e => e);
      if (error !== failure || !request?.aborted || closed !== 1) throw Error('Incomplete glTF failure cleanup');
      release();
      await Promise.resolve();
      if (closed !== 2) throw Error('Late glTF bitmap was left open');
    } finally {
      window.fetch = fetch;
      window.createImageBitmap = decode;
    }
  });
  // Two skins use the same mesh and joint indices in opposite orders.
  // A second animation shares a packed accessor with a walk edited in place.
  await page.evaluate(async () => {
    const { parseGltf } = await import('/src/gltf.ts');
    const bytes = new Uint8Array(132);
    new Float32Array(bytes.buffer, 0, 12).set([0,0,0,99, 1,0,0,99, 0,1,0,99]);
    for (let i = 0; i < 3; i++) {
      bytes.set([1,0,0,0, 3,1,0,0, 255,128,0,255], 48 + 12 * i);
    }
    new Float32Array(bytes.buffer, 84).set([0,1,2, 0,0,0, 1,0,0, 2,0,0]);
    const g = {
      asset: { version: '2.0' }, scenes: [{ nodes: [0,3] }],
      nodes: [{ mesh: 0, skin: 0, children: [1,2] }, {}, {}, { mesh: 0, skin: 1 }],
      skins: [{ joints: [1,2] }, { joints: [2,1] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2, COLOR_0: 3 }, material: 0 }] }],
      materials: [{ pbrMetallicRoughness: { baseColorFactor: [.5,1,1,1] } }],
      buffers: [{ byteLength: bytes.length, uri: 'data:application/octet-stream;base64,' + btoa(String.fromCharCode(...bytes)) }],
      bufferViews: [{ buffer: 0, byteLength: 48, byteStride: 16 },
        { buffer: 0, byteOffset: 48, byteLength: 36, byteStride: 12 }, { buffer: 0, byteOffset: 84, byteLength: 48 }],
      accessors: [[0,0,5126,'VEC3'], [1,0,5121,'VEC4'], [1,4,5121,'VEC4'], [1,8,5121,'VEC4'],
        [2,0,5126,'SCALAR'], [2,12,5126,'VEC3']].map(([bufferView, byteOffset, componentType, type], i) =>
        ({ bufferView, byteOffset, componentType, type, count: 3, normalized: i === 2 || i === 3 })),
      animations: ['walk','travel'].map(name => ({ name, samplers: [{ input: 4, output: 5 }],
        channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] })),
    };
    const model = await parseGltf(new TextEncoder().encode(JSON.stringify(g)).buffer, location.href, { travels: ['travel'] });
    if (model.slots.map(slot => slot.joint).join() !== '0,2,1,3,1,2' || model.bones[0] !== 1 || model.bones[12] !== 4)
      throw Error('Joint slots changed order or crossed skins');
    if (model.positions[3] !== 1 || model.weights[0] !== .75 || model.colors[0] !== Math.fround(.5 ** (1 / 2.2)))
      throw Error('Interleaved glTF attributes changed');
    if (model.clips[0].tracks[0].values[6] !== 0 || model.clips[1].tracks[0].values[6] !== 2)
      throw Error('Shared animation accessors leaked root motion edits');
  });
  // In a tie the first influence owns the vertex for dynamics, but the
  // lowest slot owns the triangle for draw order. Alternate two parts to
  // catch weights leaking between triangles, with enough to keep both.
  await page.evaluate(async () => {
    const { Dynamics } = await import('/src/dynamics.ts');
    const { SkinnedLayer } = await import('/src/skinned.ts');
    const identity = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
    const joints = ['hair_test', 'other', 'head'].map(name => ({ name, parent: -1 }));
    const model = {
      joints, slots: joints.map((_, joint) => ({ joint, ibm: new Float32Array(identity) })),
      positions: new Float32Array([0,0,0, 2,0,0, 1,3,0, 10,0,0, 12,0,0, 11,3,0]),
      bones: new Uint16Array(Array(6).fill([2,1,0,0]).flat()),
      weights: new Float32Array(Array(3).fill([.5,.5,0,0]).concat(Array(3).fill([.75,.25,0,0])).flat()),
      indices: new Uint32Array(Array(8).fill([0,1,2,3,4,5]).flat()),
    };
    const layer = new SkinnedLayer();
    layer.setModel(model);
    if (layer.partBones().map(p => p.slot).join() !== '1,2') throw Error('Incorrect triangle ownership');
    const dynamics = new Dynamics(model, new Float32Array(Array(3).fill(identity).flat()), false);
    if (dynamics.caps[0]?.oa.join() !== '6,1,0') throw Error('Incorrect head centre for tied weights');
  });
  const result = await page.evaluate(
    async (index) => {
      const { requestWebGPU, SplootViewer, createDemoScene } = await import(index);
      const { SkinnedLayer } = await import('/src/skinned.ts');
      const { loadGltf } = await import('/src/gltf.ts');
      const layer = new SkinnedLayer();
      const model = await loadGltf('/characters/fey.glb');
      layer.setModel(model);
      layer.visible = true;
      layer.pseudoSplat.fill.on = true;
      layer.pseudoSplat.fill.amount = 0.2;
      layer.pseudoSplat.outline.on = true;
      layer.pseudoSplat.outline.amount = 0.1;
      const v = new SplootViewer({ webgpu: await requestWebGPU() });
      const d = v.renderer.device;
      d.pushErrorScope('validation');
      await v.setSplats(createDemoScene());
      v.addLayer(layer);
      v.controls.set({ distance: 3, target: [0, 0.9, 0], yaw: 0, pitch: 0 });
      layer.shadowMatrix = v.controls.view();
      v.castShadow = {
        map: null,
        matrix: layer.shadowMatrix,
        depth: 5,
        width: 3,
        color: [0, 0, 0],
        strength: 0.5,
        reach: 2,
        fade: 0,
        blend: 'multiply',
      };
      const a = await v.snapshot();
      const n = v.renderer.models.cache.get(layer).pseudo.count;
      layer.visible = false;
      v.invalidate();
      const b = await v.snapshot();
      await d.queue.onSubmittedWorkDone();
      const error = await d.popErrorScope();
      if (error) throw Error(error.message);
      v.dispose();
      return { parts: layer.partCount, samples: n, visible: a !== b };
    },
    '/@fs/' + new URL('../src/index.ts', import.meta.url).pathname
  );
  assert.equal(await page.evaluate(() => window.webglCalls), 0);
  console.log('Monet', result);
  assert.ok(result.visible && result.parts > 0 && result.samples === 18000);
}

async function benchmark(page, url, scene, backend) {
  if (backend === 'webgpu') await blockWebGL(page);
  const monet = scene === 'ginkgo';
  await page.goto(url + '?scene=' + scene + '&backend=' + backend, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    (m) =>
      window.viewer?.data &&
      viewer.renderer.drawCount &&
      (m ? viewer.collision && viewer.character.layer.visible : document.getElementById('loading').hidden),
    monet,
    { timeout: 90000 }
  );
  await page.waitForTimeout(2000);
  const result = await page.evaluate(async () => {
    const v = window.viewer,
      c = v.controls,
      r = v.renderer,
      home = c.state;
    cancelAnimationFrame(v.raf);
    v.framePacing = false;
    v.gpuTiming = false;
    v.fading = false;
    const drain = async () => (r.device ? r.device.queue.onSubmittedWorkDone() : r.timer.drain());
    // Yield between frames so the worker can send orders during a turn.
    const channel = new MessageChannel();
    const wait = () =>
      new Promise((resolve) => {
        channel.port1.onmessage = () => setTimeout(resolve, 0);
        channel.port2.postMessage(0);
      });
    const draw = async (k) => {
      c.turn(home.yaw + ((k - 4) * Math.PI) / 180, home.pitch);
      const t = performance.now();
      v.step(1 / 60, t);
      v.dirty = true;
      v.lastMove = t;
      v.draw(t, false);
      await wait();
    };
    const turns = [1, 2, 3, 4, 5, 6, 7, 8, 7, 6, 5, 4, 3, 2, 1, 0];
    const samples = [];
    for (let i = 0; i < 8; i++) {
      for (const k of [3, 2, 1, 0]) await draw(k);
      await drain();
      await wait();
      const start = performance.now();
      for (const k of turns) await draw(k);
      await drain();
      if (i) samples.push((performance.now() - start) / turns.length);
    }
    channel.port1.close();
    channel.port2.close();
    const ms = samples.sort((a, b) => a - b)[3];
    return {
      backend: v.backend,
      size: [v.canvas.width, v.canvas.height],
      count: r.drawCount,
      gpuSort: v.sortsOnGPU,
      ms: +ms.toFixed(2),
      fps: +(1000 / ms).toFixed(1),
    };
  });
  console.log(scene, result);
  assert.equal(result.backend, backend);
  if (backend === 'webgpu') assert.equal(await page.evaluate(() => window.webglCalls), 0);
}

try {
  await run('.', startup);
  await run('.', native);
  await run('.', pencilHead);
  await run('.', check);
  await run('monet', character);
  await run('monet', switchMonet);
  if (process.argv.includes('--benchmark'))
    for (const scene of ['ginkgo', 'utrecht', 'cyborg']) {
      for (const backend of ['webgl2', 'webgpu'])
        await run(scene === 'ginkgo' ? 'monet' : '.', (page, url) => benchmark(page, url, scene, backend));
    }
} finally {
  await browser.close();
}
