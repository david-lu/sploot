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
    if (e.type() === 'error' && /WebGPU|WGSL/.test(e.text())) errors.add(e.text().slice(0, 600));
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

async function check(page, url) {
  await page.route('**/fixture.html', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<style>html,body{margin:0;width:640px;height:400px}</style>' })
  );
  await page.goto(url + 'fixture.html');
  const result = await page.evaluate(async () => {
    const { requestWebGPU, SplootViewer, createDemoScene, MeshLayer, boxGeometry } = await import('/dist/sploot.js');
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
    const n = 23005,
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
    const ref = new SplootViewer(options);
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
    // Sort from inside the scene, then pull back without rotating. The
    // depth order is still valid, but its old eye-plane split no longer is.
    const home = v.controls.state;
    for (const viewer of [ref, v]) {
      viewer.setMode('sploot');
      viewer.controls.set({ distance: 0.5, yaw: 0.5 });
    }
    checks.inside = await delta();
    for (const viewer of [ref, v]) viewer.controls.set({ distance: home.distance });
    checks.pulledBack = await delta();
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
            shape: 'splatter',
            tip: { flow: 0.45, count: 2, scatter: 0.2, hueJitter: 0.08, texture: 'charcoal' },
          });
        checks['dabs' + variant] = await delta();
      }
    }
    for (const viewer of [ref, v]) {
      viewer.setBrush('watercolor');
      viewer.setFill({ gaps: 18, backgroundBlend: 12, enclosedOnly: true, backfill: true });
      viewer.setAmbientOcclusion({ strength: 0.3, radius: 0.05 });
    }
    checks.fill = await delta();
    for (const viewer of [ref, v]) {
      viewer.setFill({ gaps: 33, enclosedOnly: false, backgroundBlend: 0, backfill: false });
      viewer.frontToBack = true;
    }
    checks.openFill = await delta();
    ref.dispose();
    v.setMode('sploot');
    v.setBrush('watercolor');
    v.setFill({ gaps: 18, backgroundBlend: 3, backfill: true, enclosedOnly: true });
    v.setAmbientOcclusion({ strength: 0.3, radius: 0.05 });
    v.gaussiansFrontToBack = false;
    await pixels(v);
    v.setBrush({ tip: { count: 2, dualBrush: true, spacing: 0.6 } });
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
    d.destroy();
    for (let i = 0; i < 180 && v.renderer.device === d; i++) await new Promise((r) => setTimeout(r, 16));
    if (v.renderer.device === d) throw Error('WebGPU device was not replaced');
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
  await page.route('**/fixture.html', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<style>html,body{margin:0;width:640px;height:400px}</style>' })
  );
  await page.goto(url + 'fixture.html');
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
  console.log('Monet', result);
  assert.ok(result.visible && result.parts > 0 && result.samples === 18000);
}

async function benchmark(page, url, scene, backend) {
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
}

try {
  await run('.', check);
  await run('monet', character);
  if (process.argv.includes('--benchmark'))
    for (const scene of ['ginkgo', 'utrecht', 'cyborg']) {
      for (const backend of ['webgl2', 'webgpu'])
        await run(scene === 'ginkgo' ? 'monet' : '.', (page, url) => benchmark(page, url, scene, backend));
    }
} finally {
  await browser.close();
}
