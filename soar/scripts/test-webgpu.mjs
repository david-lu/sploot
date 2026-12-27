// Run against the dev server so we can step the game's frame callback while
// leaving loading, painting, timers and the browser's compositor running.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { shadowTiles } from './shadow-tiles.mjs';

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
const compare = process.argv.includes('--compare');
const benchmark = process.argv.includes('--benchmark');
const width = 1920,
  height = 1080;

async function open(path, hideGPU = false, viewport = { width: width + 300, height }) {
  const page = await browser.newPage({ baseURL, viewport });
  page.setDefaultTimeout(process.argv.includes('--shadow-tiles') ? 180000 : 60000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (message) => {
    const { url } = message.location();
    if (message.type() === 'error' && !url.endsWith('/favicon.ico')) errors.push([url, message.text()]);
  });
  await page.addInitScript((hide) => {
    // Dev imports alone can fill the default 250-entry resource timing buffer.
    performance.setResourceTimingBufferSize(4096);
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

async function startCity(query, expected, hideGPU, quality, w, h) {
  const page = await open('/?debug=1' + query, hideGPU, { width: w + 300, height: h });
  await page.waitForFunction(() => window.tick && window.soar && !document.querySelector('#loading'));
  const actual = await page.evaluate(() => soar.renderer.domElement.dataset.renderer);
  const tables = await page.evaluate(() => performance.getEntriesByType('resource')
    .map(entry => new URL(entry.name).pathname.split('/').pop()).filter(name => name.endsWith('.exr')));
  if (expected === 'webgpu') assert.deepEqual(tables.sort(), ['irradiance.exr', 'transmittance.exr']);
  else assert.ok(tables.length >= 4, 'WebGL requires the scattering tables, got ' + tables.join(', '));
  assert.equal(actual, expected, 'Unexpected backend. Check browser adapter availability and shader validation.');
  await page.evaluate((quality) => {
    const element = (label) => document.querySelector('[aria-label="' + label + '"]');
    window.select = (label, value) => {
      const control = element(label);
      control.value = value;
      control.dispatchEvent(new Event('change', { bubbles: true }));
      if (control.value !== value) throw new Error('Could not select ' + value);
    };
    if (element('Quality preset').value !== 'Medium' || element('WebGPU atmosphere').value !== 'Cached') {
      throw Error('Fresh city should default to Medium with cached atmosphere');
    }
    if (element('Quality preset').value !== quality) select('Quality preset', quality);
    if (element('Adaptive resolution').checked) element('Adaptive resolution').click();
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
  }, quality);
  return page;
}

// Read back complete records after a real game frame. Catch an empty tree,
// a skipped compute pass and non-finite history even when art masks the fault.
async function checkTransport(page) {
  const result = await page.evaluate(async () => {
    const { renderer, picture } = soar;
    const { history, stats } = picture.transport;
    const { device } = renderer;
    const read = device.createBuffer({
      size: history.size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(history, 0, read, 0, history.size);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const data = new Float32Array(read.getMappedRange());
    const finite = data.every(Number.isFinite);
    const stride = data.length / stats.probes;
    let lit = 0;
    for (let i = 0; i < data.length; i += stride) {
      if (data[i+4] + data[i+5] + data[i+6] > 0) lit++;
    }
    read.destroy();
    return { ...stats, lit, finite };
  });
  assert.ok(result.updates && result.triangles && result.instances && result.finite && result.lit, JSON.stringify(result));
}

// Fly through the same puff and distant bank as cloud-edges.html. Read the
// actual resolved depths so fog and paint cannot hide a missing sample.
async function checkCloudFade(page) {
  const results = await page.evaluate(async () => {
    const { bakeClouds } = await import('/src/cloudBake.ts');
    const { renderer, picture, camera } = soar;
    const { device } = renderer;
    const sample = bakeClouds([
      { min: [-550, -150, -180], max: [550, 950, 180], shape: 'ball' },
      { min: [3100, 1100, -600], max: [3900, 1610, 400], shape: 'heap' },
      { min: [2320, -100, -40], max: [2520, 100, 40], shape: 'ball' },
    ]);
    sample.sea = picture.clouds.field.sea?.image.data ?? null;
    picture.clouds.replaceClouds(sample);
    const puff = camera.position.clone().set(2420, 0, 0);
    const direction = puff.clone().set(0, 400, 0).sub(puff).normalize();
    const pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { entryPoint: 'probe', module: device.createShaderModule({ code: `
        @group(0) @binding(0) var front: texture_2d<f32>;
        @group(0) @binding(1) var total: texture_2d<f32>;
        @group(0) @binding(2) var<storage,read_write> pixel: vec4f;
        @compute @workgroup_size(1) fn probe() {
          let p = vec2i(textureDimensions(total)/2u);
          pixel = vec4f(textureLoad(front,p,0).ba,textureLoad(total,p,0).ra);
        }` }) },
    });
    const pixel = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const results = [];
    for (const quality of ['Medium', 'Ultra']) {
      select('Quality preset', quality);
      advance(1);
      renderer.setDrawingBufferSize(384, 224, 1);
      const frames = 100;
      const read = device.createBuffer({ size: frames * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      let group;
      for (let i = 0; i < frames; i++) {
        camera.position.copy(puff).addScaledVector(direction, -151 + 0.3 * i);
        camera.lookAt(puff);
        camera.updateMatrixWorld();
        picture.render(1 / 60);
        const { close, dist } = picture.sized.cloud;
        group ??= device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: close }, { binding: 1, resource: dist }, { binding: 2, resource: { buffer: pixel } }],
        });
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(1);
        pass.end();
        encoder.copyBufferToBuffer(pixel, 0, read, i * 16, 16);
        device.queue.submit([encoder.finish()]);
        if (i % 10 === 9) await drain();
      }
      await read.mapAsync(GPUMapMode.READ);
      const data = new Float32Array(read.getMappedRange());
      let jump = 0, mixed = 0, coverage = 1;
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 1], back = data[i + 3] - a;
        if (i) jump = Math.max(jump, Math.abs(a - data[i - 3]));
        if (a > 0.01 && a < 0.15 && data[i + 2] - data[i] > 1500 * back) mixed++;
        coverage = Math.min(coverage, data[i + 3]);
      }
      results.push({ quality, mixed, jump, coverage });
      read.destroy();
    }
    pixel.destroy();
    return results;
  });
  for (const r of results) assert.ok(r.mixed > 0 && r.jump < 0.02 && r.coverage > 0.98, JSON.stringify(r));
}

async function checkRecovery(page, ready) {
  // Trigger an actual browser validation error after startup. Recover once
  // without making the original link permanently opt out of WebGPU.
  const url = page.url();
  const recovery = page.waitForEvent('framenavigated');
  await page.evaluate(() => {
    const { device } = soar.renderer;
    device.createShaderModule({ label: 'Recovery probe', code: 'invalid shader' });
    // Flush while the game's frame loop is paused.
    void device.queue.onSubmittedWorkDone();
  });
  await recovery;
  await ready();
  assert.equal(page.url(), url);
  assert.equal(await page.evaluate(() => soar.renderer.domElement.dataset.renderer), 'webgl');
  assert.match(await page.evaluate(() => soar.gpuFailure), /GPUValidationError/);
  await page.reload();
  await ready();
  assert.equal(await page.evaluate(() => soar.renderer.domElement.dataset.renderer), 'webgpu');
  assert.equal(await page.evaluate(() => soar.gpuFailure), null);
}

async function movementPark() {
  const park = await open('/course/?area=ridge', false, { width: 1280, height: 720 });
  const ready = () => park.waitForFunction(() => window.soar && document.querySelector('#loading').hidden);
  await ready();
  // Three's generic WebGPU backend also reports webgpu on the canvas.
  // Ensure the park is actually running the same render passes as the city.
  assert.ok(await park.evaluate(async () => {
    const { GameRenderer } = await import('/engine/gameRenderer.ts');
    const { GpuRenderer } = await import('/engine/device.ts');
    return soar.picture instanceof GameRenderer && soar.renderer instanceof GpuRenderer;
  }));
  await checkTransport(park);
  assert.equal(await park.getByRole('meter').count(), 2);
  await park.evaluate(() => { soar.flyer.stamina = 0.3; });
  await park.waitForFunction(() => Number(document.querySelector('#stamina').ariaValueNow) < 60);
  await park.evaluate(() => {
    const pad = { mapping: 'standard', connected: true, axes: [0, 0, 0.4, 0], buttons: [] };
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [pad] });
  });
  await park.waitForFunction(() => document.querySelector('#keys kbd').textContent === 'LS');
  await park.evaluate(() => delete navigator.getGamepads);
  await park.keyboard.press('Escape');
  await park.setViewportSize({ width: 844, height: 390 });
  await park.waitForFunction(() => soar.renderer.domElement.width === 844);
  await park.keyboard.press('Digit6');
  await park.waitForFunction(() => !document.querySelector('#launch').hidden);
  await park.keyboard.press('KeyE');
  await park.waitForFunction(() => soar.flyer.mode === 'flying' && document.querySelector('#keys').textContent.includes('Flare'));
  await park.evaluate(() => soar.renderer.device.queue.onSubmittedWorkDone());
  // Without a grab or a flare, the practice launch ends against the wall.
  await park.waitForFunction(() => soar.flyer.mode === 'crashed' && document.querySelector('#banner.show'));
  await park.keyboard.press('KeyR');
  assert.equal(await park.locator('#banner').textContent(), '');
  assert.equal(new URL(park.url()).searchParams.get('area'), 'flight');
  await checkRecovery(park, ready);
  await park.close();

  for (const hideGPU of [false, true]) {
    const query = hideGPU ? '' : '?renderer=webgl';
    const page = await open('/course/' + query, hideGPU, { width: 960, height: 540 });
    await page.waitForFunction(() => document.querySelector('#loading').hidden);
    assert.equal(await page.locator('#game').getAttribute('data-renderer'), 'webgl');
    await page.keyboard.press('Digit3');
    const url = new URL(page.url());
    assert.equal(url.searchParams.get('area'), 'banks');
    assert.equal(url.searchParams.get('renderer'), hideGPU ? null : 'webgl');
    await page.close();
  }
}

// Check the final pixels on both backends. A missing native shader used
// to draw the whole white quad, most obvious on a shallow diagonal.
async function checkLasers(page, backend) {
  const results = await page.evaluate(async () => {
    const { BOLT_LIFE, BOLT_SPEED } = await import('/src/npcs.ts');
    const { camera, gunners, renderer } = soar;
    const canvas = renderer.domElement;
    const sample = document.createElement('canvas');
    sample.width = sample.height = 1;
    const ctx = sample.getContext('2d', { willReadFrequently: true });
    const ray = camera.position.clone().set(0, 0.5 / camera.projectionMatrix.elements[5], -1);
    const centre = ray.clone().multiplyScalar(8).applyMatrix4(camera.matrixWorld);
    const scale = camera.projectionMatrix.elements[5] * canvas.height / (2 * 8);
    const speed = soar.timeScale;
    soar.timeScale = 0;
    const tip = centre.clone().project(camera);
    const x = (1 + tip.x) * canvas.width / 2, y = (1 - tip.y) * canvas.height / 2;
    function red(dx, dy) {
      const px = Math.floor(x + dx * scale);
      const py = Math.floor(y - dy * scale);
      ctx.drawImage(canvas, px, py, 1, 1, 0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return r > 200 && r - Math.max(g, b) > 110;
    }
    function draw(axis, age) {
      const vel = axis.normalize().applyQuaternion(camera.quaternion).multiplyScalar(BOLT_SPEED);
      gunners.bolts.push({ pos: centre.toArray(), vel: vel.toArray(), life: BOLT_LIFE - age, age });
      advance(1);
      gunners.bolts.pop();
    }
    const checks = [0, 0.04].map(tilt => {
      const axis = ray.clone().negate();
      axis.x += tilt;
      axis.y += tilt;
      draw(axis, 1);
      // Sample the red rim and the sky just outside the leading cap.
      const angles = tilt ? [-1, 0, 1, 2, 3] : [0, 1, 2, 3, 4, 5, 6, 7];
      return angles.every(i => {
        const dx = Math.cos(i * Math.PI / 4), dy = Math.sin(i * Math.PI / 4);
        return red(0.105 * dx, 0.105 * dy) && !red(0.35 * dx, 0.35 * dy);
      });
    });
    // A side-on shot grows its wake behind the tip as it leaves the muzzle.
    draw(ray.clone().set(1, 0, 0), 1 / BOLT_SPEED);
    checks.push(red(-0.25, 0.055) && !red(-3, 0.055) && !red(1, 0.055));
    draw(ray.clone().set(1, 0, 0), 1);
    checks.push(red(-3, 0.055) && !red(1, 0.055));
    if (renderer.device) {
      // Put a real equipment case between the camera and a head-on bolt.
      // At 1x there is no hardware depth attachment to hide the laser.
      const { scene, sceneDraw } = soar.picture;
      const chest = scene.getObjectByName('Rooftop stations').getObjectByName('chest');
      const normal = chest.material.normalMap;
      const textures = sceneDraw.textures.cached;
      if (!textures.has(normal)) throw Error('Missing rooftop normal map during warmup');
      const geometry = chest.geometry.clone().deleteAttribute('fade');
      const cover = new chest.constructor(geometry, chest.material, 1);
      cover.position.copy(ray).multiplyScalar(4);
      cover.position.y -= 0.4;
      cover.position.applyMatrix4(camera.matrixWorld);
      cover.quaternion.copy(camera.quaternion);
      scene.add(cover);
      draw(ray.clone().negate(), 1);
      checks.push(!red(0.105, 0));
      // A changed relief map must refresh the binding even when the
      // albedo and charcoal paper are unchanged.
      normal.needsUpdate = true;
      draw(ray.clone().negate(), 1);
      if (textures.get(normal).version !== normal.version) throw Error('Stale rooftop normal map');
      scene.remove(cover);
      geometry.dispose();
    }
    soar.timeScale = speed;
    return checks;
  });
  assert.ok(results[0], backend + ' head-on laser should have a round red rim');
  assert.ok(results[1], backend + ' diagonal laser should have a rounded red tip');
  assert.ok(results[2], backend + ' new laser should start at the muzzle');
  assert.ok(results[3], backend + ' laser wake should trail the projectile');
  if (results.length > 4) assert.ok(results[4], backend + ' laser should be hidden behind equipment');
}

async function city(query, expected, hideGPU = false) {
  const page = await startCity(query, expected, hideGPU, 'High', width, height);
  await page.evaluate(() => advance(4));
  const size = () => page.evaluate(() => [soar.renderer.domElement.width, soar.renderer.domElement.height]);
  assert.deepEqual(await size(), [width, height]);
  const label = expected === 'webgpu' ? 'WebGPU' : 'WebGL';
  assert.equal(await page.locator('#renderer-name').textContent(), label);
  if (expected === 'webgpu') {
    await checkTransport(page);
    const changed = await page.evaluate(async () => {
      const toggle = document.querySelector('#setting-luminous');
      const { picture, renderer } = soar;
      function read() {
        const c = document.createElement('canvas');
        c.width = 160;
        c.height = 90;
        const ctx = c.getContext('2d');
        picture.render(0);
        ctx.drawImage(renderer.domElement, 0, 0, c.width, c.height);
        return ctx.getImageData(0, 0, c.width, c.height).data;
      }
      const classic = read();
      toggle.click();
      const enabled = picture.luminous && localStorage.getItem('soar.luminous') === 'true';
      const bright = read();
      toggle.click();
      return enabled && !picture.luminous && bright.filter((v, i) => Math.abs(v - classic[i]) > 5).length;
    });
    assert.ok(changed > 500, 'Luminous lighting should change the image and toggle back');
  } else assert.equal(await page.locator('#setting-luminous').count(), 0);
  await checkLasers(page, expected);
  if (expected === 'webgpu') {
    await page.evaluate(() => { select('Quality preset', 'Medium'); advance(3); });
    await checkLasers(page, 'webgpu 1x');
    await page.evaluate(() => { select('Quality preset', 'High'); advance(3); });
  }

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
    console.log(
      expected,
      view,
      result.mean.toFixed(2),
      'ms/frame, p95 batch average',
      result.p95.toFixed(2),
      'ms/frame'
    );
  }

  if (!hideGPU) {
    await measure('spawn');
    for (const [y, heading] of [
      [674, 35],
      [19, 210],
    ]) {
      await page.evaluate(
        ([y, heading]) => {
          soar.goTo({
            pos: [-118, y, -170],
            heading,
            noclip: true,
            vel: [0, 0, 0],
            camera: { orbit: [heading, 10, 1] },
          });
          advance(4);
        },
        [y, heading]
      );
      await measure(y === 674 ? 'above clouds' : 'in clouds');
    }
  }

  if (expected === 'webgpu' || (benchmark && !hideGPU)) {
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
    if (benchmark) {
      await page.evaluate(async () => {
        // One completion per frame for transient spikes, separate from throughput.
        await drain();
        window.transient = async (frames, combat) => {
          const times = [];
          const missile = { pos: [0, 0, 0], vel: [20, 20, 20] };
          const { camera, effects } = soar;
          const dir = camera.getWorldDirection(camera.position.clone());
          const point = camera.position.clone().addScaledVector(dir, 8);
          for (let i = 0; i < frames; i++) {
            const begin = performance.now();
            if (combat) {
              if (i === 0) effects.explosion(point.toArray());
              missile.pos = point.addScaledVector(dir, 0.8).toArray();
              effects.missile(missile, 1 / 60);
            }
            advance(1);
            await drain();
            times.push(performance.now() - begin);
          }
          const first = times[0];
          const peak = times.indexOf(Math.max(...times)) + 1;
          times.sort((a, b) => a - b);
          const ms = (value) => value.toFixed(2);
          return {
            first: ms(first),
            median: ms(times[frames >> 1]),
            p95: ms(times[Math.ceil(0.95 * frames) - 1]),
            max: ms(times.at(-1)),
            peak,
          };
        };
      });
    }
    await page.keyboard.down('v');
    if (benchmark) console.log(expected, 'Walrus call, ms', await page.evaluate(() => transient(3, false)));
    else await page.evaluate(() => advance(3));
    await page.keyboard.up('v');
    if (benchmark) console.log(expected, 'Walrus approach, ms', await page.evaluate(() => transient(140, false)));
    assert.equal(
      await page.evaluate(async (timed) => {
        if (!timed) advance(140);
        await drain();
        return soar.where().mode;
      }, benchmark),
      'mounted'
    );
    if (benchmark) {
      assert.deepEqual(await size(), [width, height]);
      console.log(expected, 'Mounted, ms', await page.evaluate(() => transient(48, false)));
      console.log(expected, 'Missile and explosion, ms', await page.evaluate(() => transient(48, true)));
    }
  }

  // The pause menu and the debug panel share the same saved toggle.
  await page.evaluate(() => {
    document.querySelector('#setting-fps').click();
    advance(34);
  });
  assert.equal(await page.locator('#fps').isVisible(), true);
  assert.ok((await page.locator('#fps').textContent()).startsWith(label + ' · '));
  await page.evaluate(() => document.querySelector('#setting-fps').click());
  assert.equal(await page.locator('#fps').isVisible(), false);

  // Settings → Debug mode switches the sidebar off and on, with ?debug in step.
  const debugMode = (on) => page.evaluate((on) => {
    const box = document.querySelector('#setting-debug');
    box.checked = on;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    return [document.documentElement.classList.contains('debug'), new URLSearchParams(location.search).get('debug')];
  }, on);
  assert.deepEqual(await debugMode(false), [false, null]);
  assert.equal(await page.locator('#panel').isVisible(), false);
  assert.deepEqual(await debugMode(true), [true, '1']);
  assert.equal(await page.locator('#panel').isVisible(), true);

  if (expected === 'webgpu') {
    await page.setViewportSize({ width: 1580, height: 720 });
    await page.waitForFunction(() => soar.renderer.domElement.width === 1280 && soar.renderer.domElement.height === 720);
    await page.evaluate(async () => {
      const { renderer } = soar;
      const { pageWidth, pageHeight } = renderer;
      const initialRatio = renderer.getPixelRatio();
      const limit = renderer.device.limits.maxTextureDimension2D;
      renderer.setDrawingBufferSize(limit, 64, 2);
      if (renderer.domElement.width !== limit || renderer.domElement.height !== 64 || renderer.getPixelRatio() !== 1) {
        throw Error('Oversized WebGPU surface did not fit the device');
      }
      renderer.setSize(512, 64, false);
      if (renderer.getPixelRatio() !== 2) throw Error('Lost sharpness after resizing');
      renderer.setDrawingBufferSize(pageWidth, pageHeight, initialRatio);
      select('Style preset', 'Rain');
      for (const quality of ['Low', 'Medium', 'High', 'Ultra']) {
        select('Quality preset', quality);
        advance(3);
        const smooth = quality === 'High' || quality === 'Ultra';
        if (soar.picture.sceneDraw.effectAA !== smooth) throw Error(quality + ' ignored effect smoothing');
        if (soar.picture.sized.fast !== (quality !== 'Ultra')) throw Error(quality + ' used the wrong atmosphere');
        if (quality !== 'Low') {
          // Hold the camera still and change only the raster scale. Both
          // lighting paths must keep the same puffs at every mesh level.
          const { renderer, picture } = soar;
          const ratio = renderer.getPixelRatio();
          const counts = () => Array.from(picture.clouds.ballCounts);
          const full = counts();
          renderer.setPixelRatio(0.75);
          picture.render(0);
          const reduced = counts();
          if (!full.some(Boolean) || full.some((n, i) => n !== reduced[i])) {
            throw Error(quality + ' changed puff selection during adaptive resolution');
          }
          // On a 2x display only the native-cloud option should enlarge
          // the cloud pass. Changing it must not resize the world.
          const clouds = picture.clouds;
          const { sharp, meshPixelRatio } = clouds;
          clouds.meshPixelRatio = 2;
          renderer.setPixelRatio(2);
          for (const native of [false, true]) {
            clouds.sharp = native;
            picture.render(0);
            const { width, height, cloud } = picture.sized;
            const scale = native ? 2 : 1;
            if (width !== 2560 || height !== 1440 || cloud.width !== 1280 * scale || cloud.height !== 720 * scale) {
              throw Error(`${quality} with native clouds ${native} drew ${width}×${height} and clouds ${cloud.width}×${cloud.height}`);
            }
            if (!native && full.some((n, i) => n !== clouds.ballCounts[i])) {
              throw Error(quality + ' used native puff detail for page-resolution clouds');
            }
          }
          Object.assign(clouds, { sharp, meshPixelRatio });
          renderer.setPixelRatio(ratio);
          picture.render(0);
        }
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

    // This replaces the cloud field, so do it just before reloading.
    await checkCloudFade(page);
    const ready = () => page.waitForFunction(() => window.tick && window.soar && !document.querySelector('#loading'));
    // An old Medium save upgrades once. The same combination chosen by
    // the player after migration must survive both recovery and reload.
    await page.evaluate(() => {
      select('Quality preset', 'Medium');
      const saved = JSON.parse(localStorage.getItem('soar.options'));
      delete saved.qualityRev;
      saved.quality.perPixelAir = true;
      localStorage.setItem('soar.options', JSON.stringify(saved));
    });
    await page.reload();
    await ready();
    const atmosphere = page.locator('[aria-label="WebGPU atmosphere"]');
    assert.equal(await atmosphere.inputValue(), 'Cached');
    // The Image controls start in a collapsed section.
    await atmosphere.selectOption('Per pixel', { force: true });
    await checkRecovery(page, ready);
    assert.equal(await atmosphere.inputValue(), 'Per pixel');
  }
  await page.close();
}

// Use the live WebGL renderer as the reference so edits to the artwork or
// shared lighting cannot leave an obsolete set of golden images behind.
async function capture(backend, quality) {
  const clip = { x: 0, y: 0, width: 1280, height: 720 };
  const page = await startCity('&renderer=' + backend, backend, false, quality, clip.width, clip.height);
  const frames = [];
  async function snapshot(name, edges = false) {
    const state = await page.evaluate(async (name) => {
      if (name !== 'Rooftop tanks') advance(6);
      await drain();
      const { camera, picture, renderer } = soar;
      return {
        camera: camera.matrixWorld.elements,
        exposure: picture.exposure,
        renderer: renderer.domElement.dataset.renderer,
        width: renderer.domElement.width,
        height: renderer.domElement.height,
      };
    }, name);
    assert.equal(state.renderer, backend);
    assert.deepEqual([state.width, state.height], [clip.width, clip.height]);
    const screenshot = async () => (await page.screenshot({ clip })).toString('base64');
    const png = await screenshot();
    let debug;
    if (edges) {
      const toggle = () => page.evaluate(() => document.querySelector('[aria-label="Red debug lines"]').click());
      await toggle();
      await page.evaluate(async () => {
        advance(3);
        await drain();
      });
      debug = await screenshot();
      await toggle();
    }
    // Small regions barely move a full-frame average. Keep the camera
    // and lighting fixed while removing one part of the cloud paint.
    let dry, sharp;
    if (backend === 'webgpu' && quality === 'High' && name === 'Clear day 674m away') {
      const without = async (name) => {
        await page.evaluate(async (name) => {
          const { picture } = soar;
          const control = picture.clouds.uniforms.get(name);
          const amount = control.value;
          control.value = 0;
          picture.render(0);
          control.value = amount;
          await drain();
        }, name);
        return screenshot();
      };
      dry = await without('foldWash');
      sharp = await without('softEdge');
    }
    let bare;
    if (backend === 'webgpu' && name === 'Rooftop tanks') {
      await page.evaluate(async () => {
        const { BRUSHWORK } = await import('/src/brushstroke.ts');
        const amount = BRUSHWORK.value;
        BRUSHWORK.value = 0;
        soar.picture.render(0);
        BRUSHWORK.value = amount;
        await drain();
      });
      bare = await screenshot();
    }
    frames.push({ name, state, png, debug, dry, sharp, bare });
  }
  async function move(y, heading, relative = false) {
    await page.evaluate(
      ([y, heading, relative]) => {
        if (relative) heading += 90 - JSON.parse(localStorage.getItem('soar.options')).sunTurn;
        soar.goTo({ pos: [-118, y, -170], heading, noclip: true, vel: [0, 0, 0], camera: { orbit: [heading, 10, 1] } });
      },
      [y, heading, relative]
    );
  }
  await page.evaluate(() => advance(6));
  await snapshot('Spawn');
  await page.evaluate(() => soar.goTo({ camera: { orbit: [62, 1, 0.45] } }));
  await snapshot('Close');
  await move(674, 35);
  await snapshot('Above');
  await move(19, 210);
  await snapshot('Within');
  await page.evaluate(() => {
    soar.goTo({ pos: [12, 614, 15], heading: -145, noclip: true, vel: [0, 0, 0], camera: { orbit: [-145, 25, 1] } });
    advance(15);
  });
  await snapshot('Roof edges', true);
  for (const style of ['Clear day', 'Golden hour', 'Last embers']) {
    await page.evaluate((style) => {
      select('Style preset', style);
      advance(18);
    }, style);
    for (const y of [674, 19])
      for (const dir of [0, 180]) {
        await move(y, dir, true);
        await snapshot([style, y + 'm', dir ? 'away' : 'toward'].join(' '));
      }
  }
  await page.evaluate(async () => {
    select('Style preset', 'Clear day');
    const { goTo, camera, picture } = soar;
    goTo({ pos: [-55.9, 693.2, -299.4], noclip: true, vel: [0, 0, 0] });
    advance(15);
    camera.position.set(-55.9, 697.2, -299.4);
    camera.lookAt(-51.1, 695, -303.1);
    camera.updateMatrixWorld();
    picture.render(0);
    await drain();
  });
  await snapshot('Rooftop tanks');
  await page.close();
  return frames;
}

async function compareViews(quality) {
  const reference = await capture('webgl', quality);
  const candidate = await capture('webgpu', quality);
  const page = await browser.newPage();
  const errors = [];
  for (const [i, a] of reference.entries()) {
    const b = candidate[i];
    assert.equal(a.name, b.name);
    // The last few bits of the double-precision orbit can vary across loads.
    assert.ok(
      a.state.camera.every((v, i) => Math.abs(v - b.state.camera[i]) < 1e-9),
      a.name + ' camera'
    );
    assert.ok(Math.abs(a.state.exposure - b.state.exposure) < 1e-6, a.name + ' exposure');
    const error = await page.evaluate(
      async (images) => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const pixels = [];
        for (const png of images) {
          if (!png) {
            pixels.push(null);
            continue;
          }
          const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          ctx.drawImage(bitmap, 0, 0);
          bitmap.close();
          pixels.push(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
        }
        const [a, b, redA, redB, dry, sharp, bare] = pixels;
        if (bare) {
          // Both painted cylinders fill this crop. The sky and roof also
          // react to brushwork, so avoid measuring either of them.
          let marks = 0;
          for (let y = 266; y < 392; y++) for (let x = 530; x < 776; x++) {
            const i = 4 * (y * canvas.width + x);
            if (Math.abs(b[i] - bare[i]) > 8) marks++;
          }
          if (marks < 1500) throw Error('Missing rooftop pigment (' + marks + ' changed pixels)');
        }
        if (dry) {
          let marks = 0;
          for (let y = 347; y < 441; y++) {
            for (let x = 800; x < 1000; x++) {
              const offset = 4 * (y * canvas.width + x);
              if (Math.abs(b[offset] - dry[offset]) > 8) marks++;
            }
          }
          if (marks < 100) throw Error('Missing High cloud fold wash (' + marks + ' changed pixels)');
        }
        if (sharp) {
          // Measure abrupt changes across the small white bank against open sky.
          const roughness = (image) => {
            const row = canvas.width * 4;
            let sum = 0;
            for (let y = 61; y < 160; y++) {
              for (let x = 232; x < 402; x++) {
                const i = y * row + 4 * x;
                const neighbours = image[i - 4] + image[i + 4] + image[i - row] + image[i + row];
                sum += (image[i] - 0.25 * neighbours) ** 2;
              }
            }
            return sum;
          };
          if (roughness(b) >= 0.95 * roughness(sharp)) throw Error('High cloud edge softness is ineffective');
        }
        // A few bright strokes can disappear in a full-frame average. Restrict
        // this close-up to pixels covered by both renderers' red debug strokes.
        const marked = (red, normal, i) => red[i] - normal[i] - red[i + 1] + normal[i + 1] > 60;
        let sum = 0;
        let count = 0;
        for (let i = 0; i < a.length; i += 4) {
          if (redA && !(marked(redA, a, i) && marked(redB, b, i))) continue;
          sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
          count++;
        }
        if (redA && count < 1000) throw Error('Missing building pencil strokes');
        return sum / (count * 3);
      },
      [a.png, b.png, a.debug, b.debug, b.dry, b.sharp, b.bare]
    );
    console.log(a.name, error.toFixed(2));
    if (a.debug) assert.ok(error < 15, 'Building edge colours diverged from WebGL');
    else errors.push(error);
  }
  await page.close();
  const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
  console.log(quality, 'mean absolute RGB difference over', errors.length, 'views', mean.toFixed(2), '/ 255');
  // Guard against a large drift in one lighting direction or across the entire set.
  assert.ok(mean < 2 && Math.max(...errors) < 4, 'WebGPU and WebGL views diverged');
}

// Exercise the normal browser animation loop at 1512 × 982 CSS pixels on
// a 2x display. Check the drawing buffer throughout, including during flight.
async function nativeScreen(high) {
  const page = await browser.newPage({ baseURL, viewport: { width: 1512, height: 982 }, deviceScaleFactor: 2 });
  page.setDefaultTimeout(90000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(high ? '/?performance=high' : '/?performance=1');
  await page.waitForFunction(() => window.soar && !document.querySelector('#loading'));
  assert.equal(await page.evaluate(() => soar.renderer.domElement.dataset.renderer), 'webgpu');
  const preset = high ? 'High' : 'Low';
  const quality = await page.evaluate(async (name) => {
    const { QUALITY_PRESETS } = await import('/src/quality.ts');
    return { actual: soar.picture.quality, expected: QUALITY_PRESETS[name] };
  }, preset);
  assert.deepEqual(quality.actual, quality.expected);
  await page.evaluate(() => {
    const { renderer, picture, camera, effects } = soar;
    const { device, domElement: canvas } = renderer;
    const draw = picture.render.bind(picture);
    let draws = 0;
    picture.render = (...args) => {
      draws++;
      return draw(...args);
    };
    window.measureFrames = async (frames, missile = false) => {
      const now = [];
      const direction = camera.getWorldDirection(camera.position.clone());
      const point = camera.position.clone().addScaledVector(direction, 8);
      const trail = { pos: point.toArray(), vel: [40, 0, 10] };
      const first = draws;
      for (let i = 0; i <= frames; i++) {
        if (missile) {
          if (!i) effects.explosion(trail.pos);
          trail.pos = point.addScaledVector(direction, 0.75).toArray();
          effects.missile(trail, 1 / 60);
        }
        await new Promise(requestAnimationFrame);
        now.push(performance.now());
        if (canvas.width !== 3024 || canvas.height !== 1964) throw Error('Drawing buffer changed during native run');
      }
      const count = draws - first;
      if (count < frames) throw Error('The game did not draw every measured frame');
      await device.queue.onSubmittedWorkDone();
      const wait = performance.now() - now[frames];
      const times = now
        .slice(1)
        .map((t, i) => t - now[i])
        .sort((a, b) => a - b);
      return {
        frames,
        fps: (1000 * frames) / (now[frames] - now[0]),
        p95: times[Math.ceil(0.95 * frames) - 1],
        peak: times.at(-1),
        over25: times.filter((t) => t > 25).length,
        queueWait: wait,
      };
    };
  });
  const sample = async (name, frames, missile = false) => {
    const result = await page.evaluate(([frames, missile]) => measureFrames(frames, missile), [frames, missile]);
    console.log(
      'WebGPU 3024 × 1964',
      preset,
      name,
      JSON.stringify(result, (_, value) => (typeof value === 'number' ? +value.toFixed(2) : value))
    );
  };
  for (const [view, y, heading] of [
    ['spawn', 0, 0],
    ['above clouds', 674, 35],
    ['in clouds', 19, 210],
  ]) {
    if (y)
      await page.evaluate(
        ([y, heading]) =>
          soar.goTo({
            pos: [-118, y, -170],
            heading,
            noclip: true,
            vel: [0, 0, 0],
            camera: { orbit: [heading, 10, 1] },
          }),
        [y, heading]
      );
    await page.evaluate(() => measureFrames(50));
    await sample(view, 300);
  }
  await page.evaluate(() =>
    soar.goTo({
      pos: [-118, 830, -170],
      mode: 'flying',
      noclip: false,
      heading: 35,
      vel: [8, 0, 12],
      camera: { orbit: [35, 10, 1] },
    })
  );
  await page.evaluate(() => measureFrames(8));
  await page.keyboard.down('v');
  await sample('Walrus call', 150);
  await page.keyboard.up('v');
  assert.equal(await page.evaluate(() => soar.where().mode), 'mounted');
  await sample('missile and explosion', 180, true);
  assert.equal(await page.evaluate(() => localStorage.getItem('soar.options')), null);
  await page.close();
}

// Fixed simulation ticks with explicit GPU completion. Separate this from
// visual checks so the same script can time an older checkout unchanged.
async function checkReuse(page) {
  const stats = await page.evaluate(async () => {
    const p = soar.picture;
    const paint = p.cloudDraw.paint.bind(p.cloudDraw);
    const render = p.render.bind(p);
    let paints = 0, frames = 0;
    p.cloudDraw.paint = (...args) => { paints++; return paint(...args); };
    p.render = dt => { frames++; return render(dt); };
    window.counts = () => ({ paints, frames });
    advance(45);
    paints = frames = 0;
    advance(12);
    const stationary = counts();
    p.clouds.foldWash.value += .05;
    advance(1);
    const edit = paints;
    p.clouds.foldWash.value -= .05;
    advance(1);
    p.shadowsStale = true;
    advance(1);
    const shadow = paints;
    const { field } = p.clouds;
    field.puffs.needsUpdate = true;
    advance(1);
    const rebake = paints;
    const textures = p.frameTextures;
    const bytes = textures.bytes;
    const count = textures.allocations;
    select('Quality preset', 'Ultra');
    advance(1);
    const created = textures.allocations - count;
    select('Quality preset', 'Medium');
    advance(1);
    await drain();
    return { stationary, edit, shadow, rebake, bytes, created };
  });
  assert.deepEqual(stats.stationary, { paints: 0, frames: 12 });
  assert.deepEqual([stats.edit, stats.shadow, stats.rebake], [1, 3, 4]);
  assert.ok(stats.created >= 3 && stats.created < 12, JSON.stringify(stats));
  assert.ok(stats.bytes <= 232 * 1280 * 720);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#paused.show');
  const held = await page.evaluate(() => {
    advance(30);
    const before = counts().frames;
    advance(120);
    return counts().frames - before;
  });
  assert.equal(held, 0, 'Stable pause should submit no frames');
  await page.keyboard.press('Escape');
  const resumed = await page.evaluate(() => {
    const before = counts().frames;
    advance(2);
    return counts().frames - before;
  });
  assert.equal(resumed, 2);
  console.log('Cloud reuse, invalidation, pause and resume passed', stats);
}

async function throughput() {
  const luminous = process.argv.includes('--luminous');
  const page = await startCity('&renderer=webgpu' + (luminous ? '&lighting=luminous' : ''), 'webgpu', false, 'Medium', 1280, 720);
  if (luminous) assert.ok(await page.evaluate(() => soar.picture.luminous));
  await checkReuse(page);
  for (const [name, y, heading] of [['Spawn', null, null], ['Above', 674, 35], ['Within', 19, 210]]) {
    const times = await page.evaluate(async ([y, heading]) => {
      if (y !== null) soar.goTo({
        pos: [-118, y, -170], heading, noclip: true, vel: [0, 0, 0], camera: { orbit: [heading, 10, 1] },
      });
      advance(30);
      await drain();
      const canvas = soar.renderer.domElement;
      if (canvas.width !== 1280 || canvas.height !== 720) throw Error('Expected 1280 × 720');
      const before = counts();
      const samples = [];
      for (let i = 0; i < 7; i++) {
        const start = performance.now();
        advance(24);
        await drain();
        samples.push((performance.now() - start) / 24);
      }
      if (counts().paints !== before.paints || counts().frames - before.frames !== 168)
        throw Error('Stationary view redrew clouds or failed to draw the game');
      return samples.sort((a, b) => a - b);
    }, [y, heading]);
    console.log(name, 'ms/frame', times[3].toFixed(3), 'batches', times.map(t => t.toFixed(3)).join(' '));
  }
  for (const [y, heading] of [[674, 35], [19, 210]]) {
    const moving = await page.evaluate(async ([y, heading]) => {
      const samples = [], triangles = [];
      const before = counts().paints;
      for (let i = 0; i < 30; i++) {
        const start = performance.now();
        for (let j = 0; j < 4; j++) {
          const t = (4 * i + j) / 60, angle = heading + 24 * t;
          soar.goTo({ pos: [-118 + 25*t, y - 3*t, -170 + 19*t], heading: angle, noclip: true,
            vel: [0,0,0], camera: { orbit: [angle, 10, 1] } });
          advance(1);
          triangles.push(soar.picture.clouds.ballLods.reduce((sum, { geo }) =>
            sum + geo.instanceCount * geo.index.count / 3, 0));
        }
        await drain();
        samples.push((performance.now() - start) / 4);
      }
      if (counts().paints - before !== 120) throw Error('A moving frame used stale paint');
      return { medianMs: +samples.sort((a,b) => a-b)[15].toFixed(2), triangles: triangles.sort((a,b) => a-b)[60] };
    }, [y, heading]);
    console.log('Moving', y, moving);
  }
  await page.close();
  assert.deepEqual(errors, []);
}

// With a low sun the air between towers can dominate the final grade.
// Freeze the scene and compare small regions to avoid subpixel edge noise.
async function luminousShadows() {
  const page = await startCity('&lighting=luminous', 'webgpu', false, 'High', 1280, 720);
  const result = await page.evaluate(async () => {
    const { picture, renderer, goTo } = soar;
    select('Style preset', 'Golden hour');
    goTo({ pos: [-118, 465, -170], heading: 72, noclip: true, vel: [0, 0, 0], camera: { orbit: [72, 10, 1] } });
    advance(26);
    await drain();
    picture.tone.grayscale = true;
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    function read() {
      picture.render(0);
      ctx.drawImage(renderer.domElement, 0, 0);
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    }
    const shaded = read();
    picture.cloudShadows.cityWide.shadow.intensity = 0;
    const lit = read();
    let darkest = 0;
    let lightest = 0;
    for (let y = 0; y + 12 <= canvas.height; y += 12) {
      for (let x = 0; x + 12 <= canvas.width; x += 12) {
        let change = 0;
        for (let j = 0; j < 12; j++) for (let i = 0; i < 12; i++) {
          const offset = 4 * ((y + j) * canvas.width + x + i);
          change += lit[offset] - shaded[offset];
        }
        darkest = Math.min(darkest, change / 144);
        lightest = Math.max(lightest, change / 144);
      }
    }
    return { darkest, lightest, luminous: picture.luminous };
  });
  assert.ok(result.luminous && result.lightest > 10 && result.darkest >= -2, JSON.stringify(result));
  await page.close();
}

async function checks() {
  if (process.argv.includes('--native')) await nativeScreen(process.argv.includes('--high'));
  if (compare) {
    await compareViews('Medium');
    await compareViews('High');
    await luminousShadows();
  }
  await city('', 'webgpu');
  if (benchmark) await city('&renderer=webgl', 'webgl');
  await city('', 'webgl', true);
  await movementPark();
  assert.deepEqual(errors, []);
  console.log('WebGPU city, movement park and WebGL fallback passed.');
}

try {
  if (process.argv.includes('--shadow-tiles')) {
    for (const backend of ['webgl', 'webgpu']) {
      const page = await startCity('&renderer=' + backend, backend, false, 'Medium', 540, 320);
      const results = await page.evaluate(shadowTiles);
      console.table(results);
      for (const result of results) assert.equal(result.different, 0, JSON.stringify(result));
      await page.close();
    }
    assert.deepEqual(errors, []);
  } else if (process.argv.includes('--throughput')) await throughput();
  else await checks();
} finally {
  await browser.close();
  await server.close();
}
