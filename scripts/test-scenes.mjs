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
      if (root === 'monet') await checkMoves(page, server.resolvedUrls.local[0]);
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

async function checkMoves(page, base) {
  await page.route('**/moves.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(base + 'moves.html');
  await page.evaluate(async () => {
    const { MonetViewer } = await import('/src/viewer.ts');
    const v = new MonetViewer();
    try {
      // Switch just before the first set of clips gets installed.
      const keyed = v.keyedClips.bind(v);
      let pending, first = true;
      v.keyedClips = (...args) => pending = keyed(...args).then(result => {
        if (first) { first = false; v.setMove('walk', 'ual'); }
        return result;
      });
      await v.loadCharacter();
      if (v.walkPlayback !== 1.2) throw Error('Lost walk selection during initial load');
      const rig = v.character.layer.joints;
      const walk = v.character.clips.walk;
      v.setMove('walk', 'iglesias');
      await pending;
      if (v.walkPlayback !== 1 || v.character.clips.walk === walk) throw Error('Walk did not switch');

      // Finish the newer choice before releasing the earlier library lookup.
      const library = v.animationLibrary.bind(v);
      let switched = false;
      v.animationLibrary = async name => {
        const result = await library(name);
        if (name === 'ual' && !switched) {
          switched = true;
          v.setMove('walk', 'iglesias');
          await pending;
        }
        return result;
      };
      v.setMove('walk', 'ual');
      await pending;
      if (!switched || v.walkPlayback !== 1 || v.character.clips.walk === walk)
        throw Error('An obsolete response changed the active walk');
      if (rig !== v.character.layer.joints) throw Error('Changing moves rebuilt the mesh');
    } finally { v.dispose(); }
  });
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
  const animate = page.getByRole('checkbox', { name: 'Animate strokes' });
  assert.ok(await animate.isChecked());
  assert.equal(await page.evaluate(() => viewer.animation?.fps), 6);
  const drop = (name, bytes) => page.evaluate(({ name, bytes }) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array(bytes)], name));
    document.querySelector('#stage').dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true }));
  }, { name, bytes: [...bytes] });

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async url => { window.copied = url; } } });
  });
  const copy = async selector => {
    await page.evaluate(selector => {
      window.copied = null;
      document.querySelector(selector).click();
    }, selector);
    await page.waitForFunction(() => window.copied);
    return new URL(await page.evaluate(() => window.copied)).searchParams;
  };
  const cameraLink = '#camera-panel button[title^="A link"]';
  const pose = () => page.evaluate(() => ({ ...viewer.controls.state, fov: viewer.controls.fov }));

  // Stop exactly one job at dispatch. Let the new selection settle first.
  async function hold(stage) {
    await page.evaluate(stage => {
      const original = Worker.prototype.postMessage;
      window.release = null;
      Worker.prototype.postMessage = function (...args) {
        const job = args[0];
        const match = stage === 'decode' ? job.source instanceof File : job.opts && (stage === 'cleanup' ? job.rotations : job.input);
        if (!match) return original.apply(this, args);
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
    if (stage === 'decode') {
      await page.evaluate(bytes => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File(Array(32768).fill(new Uint8Array(bytes)), 'large.splat'));
        document.querySelector('#stage').dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true }));
      }, [...blue]);
    } else await drop('repeat.splat', blue);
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

  for (const stage of ['decode', 'simplify']) {
    const name = stage === 'decode' ? 'small.splat' : 'repeat.splat';
    await hold(stage);
    await drop(name, red);
    await page.waitForFunction(name => document.querySelector('.scene-title')?.textContent === name, name);
    assert.equal(await release(), 'AbortError');
    assert.deepEqual(await colour(), [245, 30, 30]);
  }

  // A file has no shareable URL. A view link must never silently reopen
  // the URL from before the file was dropped.
  const local = await copy(cameraLink);
  for (const key of ['url', 'scene', 'lod', 'up']) assert.equal(local.has(key), false);
  assert.ok(local.get('cam'));

  // Finish an obsolete rule count after the next edit has updated the
  // panel. Older results must never overwrite newer percentages.
  assert.equal(await page.evaluate(async () => {
    const v = window.viewer;
    const original = v.ruleSharesAsync;
    let finish, signal;
    v.ruleSharesAsync = s => {
      v.ruleSharesAsync = original;
      signal = s;
      return new Promise(resolve => { finish = resolve; });
    };
    const toggle = () => document.querySelector('.rule-on').click();
    const added = !document.querySelector('.rule-on');
    if (added) document.querySelector('.rules + .inline button').click();
    else toggle();
    toggle();
    await Promise.resolve();
    const fields = () => [...document.querySelectorAll('.rule-share')].map(node => node.textContent);
    const latest = fields();
    finish(latest.map(() => .43));
    await Promise.resolve();
    return signal.aborted && latest.includes('100%') && fields().join() === latest.join();
  }), true);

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

  // Both the direct parser and a real file read in the worker must surface
  // useful errors without replacing the last valid scene.
  const invalid = await page.evaluate(async () => {
    const header = 'ply\r\nformat binary_little_endian 1.0\r\ncomment end_header below\r\nelement vertex 999999999\r\n' +
      'property float x\r\nproperty float y\r\nproperty float z\r\nend_header\r\n';
    const spz = new Uint8Array(32);
    spz.set([78,71,83,80, 4,0,0,0, 1,0,0,0, 0,0,2,5, 255]);
    const errors = [];
    for (const file of [new File([header], 'short.ply'), new File([header, new Uint8Array(1 << 20)], 'large.ply'),
      new File([spz], 'short.spz')]) {
      errors.push(await window.viewer.load(file).then(() => '', e => e.message));
    }
    return errors;
  });
  assert.match(invalid[0], /PLY vertex data is cut short/);
  assert.equal(invalid[1], invalid[0]);
  assert.match(invalid[2], /SPZ table of contents is cut short/);
  assert.deepEqual(await colour(), [245, 30, 30]);

  const sky = await page.evaluate(async () => {
    const original = window.fetch, v = window.viewer;
    let signal;
    window.fetch = async (url, opts) => {
      if (url !== '/old.hdr') return original(url, opts);
      signal = opts.signal;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    };
    try {
      const old = v.setSky('/old.hdr');
      const header = '#?RADIANCE\r\nFORMAT=32-bit_rle_rgbe\r\n\r\n-Y 1 +X 8\r\n';
      const row = new Uint8Array([2,2,0,8, 136,255, 136,128, 136,0, 136,128]);
      await v.setSky(new Blob([header, row]));
      await old;
      const bad = await v.setSky(new Blob([header, row.slice(0, -1)])).catch(e => e.message);
      const visible = v.sky;
      await v.setSky(null);
      return [signal.aborted, visible, bad, v.sky, v.dirty];
    } finally {
      window.fetch = original;
    }
  });
  assert.deepEqual(sky, [true, true, 'sploot: .hdr file is cut short', false, true]);

  // Opening a streamed scene uses the same manifest to choose the level,
  // paint the chips and download the data. Switching levels keeps the view.
  let manifests = 0;
  await page.route('**/levels/lod-meta.json', route => {
    manifests++;
    return route.fulfill({ json: {
      lodLevels: 2, counts: [2, 1], filenames: ['fine/meta.json', 'coarse/meta.json'],
      tree: { lods: { 0: { file: 0 }, 1: { file: 1 } } },
    } });
  });
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 1;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgb(128 128 128)';
    ctx.fillRect(0, 0, 2, 1);
    return canvas.toDataURL().split(',')[1];
  });
  await page.route('**/levels/*/*.png', route => route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') }));
  await page.route('**/levels/*/meta.json', route => route.fulfill({ json: {
    version: 3, count: route.request().url().includes('/fine/') ? 2 : 1,
    means: { files: ['lo.png', 'hi.png'], mins: [0, 0, 0], maxs: [0, 0, 0] },
    scales: { files: ['s.png'], mins: [-3,-3,-3], maxs: [-3,-3,-3] },
    quats: { files: ['q.png'] }, sh0: { files: ['c.png'] },
  } }));
  await card.click();
  await page.locator('.scene-url').fill(base + '/levels/lod-meta.json');
  await page.locator('.scene-url').press('Enter');
  const levels = page.locator('.lod-chip');
  await levels.first().waitFor();
  assert.equal(manifests, 1);
  assert.equal(await levels.first().getAttribute('aria-checked'), 'true');
  assert.equal(await page.evaluate(() => viewer.raw.count), 2);
  const home = await pose();
  const yaw = await page.evaluate(() => { viewer.controls.turn(1.25, .1); return viewer.controls.yaw; });
  await levels.last().click();
  await page.waitForFunction(() => document.querySelector('.lod-chip:last-child')?.ariaChecked === 'true');
  assert.equal(manifests, 2);
  assert.equal(await page.evaluate(() => viewer.raw.count), 1);
  assert.equal(await page.evaluate(() => viewer.controls.yaw), yaw);
  // Copy after switching scenes, changing detail and turning the camera.
  // Both buttons must describe the same active scene and the same view.
  const monet = await page.evaluate(() => 'view' in viewer);
  if (monet) await page.evaluate(() => document.querySelector('[data-view=third]').click());
  const view = await copy(cameraLink);
  const share = await copy('#share');
  for (const params of [view, share]) {
    assert.equal(params.get('url'), base + '/levels/lod-meta.json');
    assert.equal(params.get('up'), 'y');
    assert.equal(params.get('lod'), '1');
    assert.equal(params.get('mode'), 'splat');
    if (monet) assert.equal(params.has('view'), false);
    assert.equal(params.get('cam'), share.get('cam'));
  }
  await page.evaluate(() => {
    viewer.controls.set({ roll: .3, fov: 1.5, target: [3,4,5], distance: 10 });
    document.querySelector('#camera-panel button[title^="Back to"]').click();
  });
  assert.deepEqual(await pose(), home);

  // Many chunks can arrive before the next paint. The card should
  // show the latest value and never paint over a subsequent failure.
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fetch = async (url, opts) => {
      if (!String(url).endsWith('/burst.splat')) return fetch(url, opts);
      window.fetch = fetch;
      const body = new ReadableStream({
        start(controller) { window.download = controller; },
      });
      return new Response(body, { headers: { 'Content-Length': '4096' } });
    };
  });
  await card.click();
  await page.locator('.scene-url').fill(base + '/burst.splat');
  await page.locator('.scene-url').press('Enter');
  await page.waitForFunction(() => !!window.download);
  const burst = await page.evaluate(async () => {
    const detail = document.querySelector('#loading .loading-detail, #loading .load-row .detail');
    let changes = 0;
    const observer = new MutationObserver(records => { changes += records.length; });
    observer.observe(detail, { childList: true });
    for (let i = 0; i < 64; i++) window.download.enqueue(new Uint8Array(32));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    observer.disconnect();
    const text = detail.textContent;
    window.download.enqueue(new Uint8Array(32));
    await Promise.resolve();
    window.download.error(new Error('download interrupted'));
    return { text, changes };
  });
  assert.match(burst.text, /50%/);
  assert.ok(burst.changes < 64, 'Painted every chunk in the burst');
  await page.waitForFunction(() => document.querySelector('#loading').textContent.includes('download interrupted'));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.match(await page.locator('#loading').textContent(), /download interrupted/);
  assert.equal(await card.textContent(), 'lod-meta.json');

  // A share link must preserve an explicit opt-out despite the new default.
  await animate.evaluate(input => input.click());
  assert.equal(await page.evaluate(() => viewer.animation), null);
  const still = await copy('#share');
  await page.goto(base + '/?' + still);
  await page.waitForFunction(() => window.viewer?.splatCount);
  assert.equal(await animate.isChecked(), false);
  assert.equal(await page.evaluate(() => viewer.animation), null);

  // Use the local SOG fixture to test Utrecht after its own look has applied.
  await page.route('**/dda0fc0c/v1/lod-meta.json', route => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' },
    json: { lodLevels: 1, counts: [1], filenames: [base + '/levels/coarse/meta.json'],
      tree: { lods: { 0: { file: 0 } } } },
  }));
  const canal = base + '/?scene=utrecht';
  await page.goto(canal);
  await page.waitForFunction(() => document.querySelector('.scene-card .scene-title')?.textContent === 'Utrecht canal');
  assert.ok(await animate.isChecked());
  assert.equal(await page.evaluate(() => viewer.animation?.fps), 6);
  assert.equal(await page.evaluate(() => viewer.occlusion), false);

  // A saved preset with animation off wins over the scene's opening look.
  await page.evaluate(() => localStorage.setItem('sploot.presets', JSON.stringify({
    Still: { look: { animation: null } },
  })));
  await page.goto(canal + (monet ? '&style=' : '&preset=') + 'user:Still');
  await page.waitForFunction(() => document.querySelector('.scene-card .scene-title')?.textContent === 'Utrecht canal');
  assert.equal(await animate.isChecked(), false);
  assert.equal(await page.evaluate(() => viewer.animation), null);

  // SuperSplat 94186e0b has no top-level counts. Two regions can share
  // one file, and a region need not have an entry for every level.
  await page.route('**/levels/regions/lod-meta.json', route => route.fulfill({ json: {
    lodLevels: 2, filenames: ['../fine/meta.json', '../coarse/meta.json'],
    tree: { children: [
      { lods: { 0: { file: 0, offset: 0, count: 1 }, 1: { file: 1, offset: 0, count: 1 } } },
      { lods: { 0: { file: 0, offset: 1, count: 1 } } },
    ] },
  } }));
  const derived = await page.evaluate(async () => {
    let levels;
    await viewer.load('/levels/regions/lod-meta.json', {
      maxSplats: 1,
      lod(counts, suggested) {
        levels = { counts, suggested };
        return suggested;
      },
    });
    return { ...levels, loaded: viewer.raw.count };
  });
  assert.deepEqual(derived, { counts: [2, 1], suggested: 1, loaded: 1 });
  assert.deepEqual(errors, []);
}
