// npm run test:performance for deterministic browser checks. Add -- --benchmark
// for the 1.2M load, distance-detail and turn measurements on hardware Chrome.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const benchmark = process.argv.includes('--benchmark');
const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
const browser = await chromium.launch(benchmark ? {
  channel: 'chrome', args: ['--enable-gpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
} : { args: ['--enable-unsafe-swiftshader'] });
try {
  await server.listen();
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/fixture.html', r => r.fulfill({ contentType: 'text/html',
    body: '<style>html,body{margin:0;height:100%}</style>' }));
  await page.goto(server.resolvedUrls.local[0] + 'fixture.html');
  const result = await page.evaluate(async benchmark => {
    const {
      SplootViewer, parseSplat, packSplats, loadSogUrl, buildDetail,
      RANK_TABLE, simplifySplats, elongationRanks, ruleShares,
    } = await import('/dist/sploot.js');
    const { detailWeights } = await import('/src/detail.ts');
    const { selectRank } = await import('/src/sample.ts');
    const { DepthSorter } = await import('/src/sorter.ts');
    function cube(n) {
      const b = new ArrayBuffer(n * 32), f = new Float32Array(b), u = new Uint8Array(b);
      let seed = 23312;
      const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
      for (let i = 0; i < n; i++) {
        const x = rand()*2-1, y = rand()*2-1, z = rand()*2-1;
        f.set([x, y, z, .001 + rand()*.002, .001, .0008], 8*i);
        u.set([(x+1)*120, (y+1)*120, (z+1)*120, 180, 255, 128, 128, 128], 32*i+24);
      }
      return b;
    }
    // The camera and simplifier must pick exactly the same sample as a
    // numeric sort, including ties and the typed array's special values.
    for (const n of [1, 32, 33, 34, 257]) {
      for (const f of [i => i, i => n - i, i => Math.min(i, n - i), i => i * 37 % 13,
        i => [0, -0, NaN, Infinity, -Infinity][i % 5]]) {
        const values = Float64Array.from({ length: n }, (_, i) => f(i));
        const sorted = values.slice().sort();
        for (let k = 0; k < n; k++)
          if (!Object.is(selectRank(values.slice(), k), sorted[k])) throw Error(`Wrong rank ${k} of ${n}`);
      }
    }
    // Rotation bytes cover both signed extremes and the zero quaternion.
    const bytes = cube(2);
    new Uint8Array(bytes).set([0,255,128,129], 28);
    new Uint8Array(bytes).fill(128, 60, 64);
    const norm = Math.hypot(-128,127,0,1);
    const expectedRotation = new Float32Array([-128/norm,127/norm,0,1/norm, 0,0,0,0]);
    if (parseSplat(bytes).rotations.some((v, i) => v !== expectedRotation[i])) throw Error('Incorrect rotation decoding');

    const viewer = new SplootViewer({ framePacing: false, mode: 'splat', grain: 0, frontToBack: false });
    // Only the points in front of the eye count toward the 20-point
    // minimum and the 10th percentile. Leave the scratch array half empty.
    const cone = parseSplat(cube(200));
    cone.positions.fill(0);
    viewer.controls.set({ target: [0, 0, -1], distance: 1, yaw: 0, pitch: 0 });
    for (const n of [19, 20, 100]) {
      for (let i = 0; i < n; i++) cone.positions[i * 3 + 2] = i - n;
      await viewer.setSplats(cone, { fit: false });
      if (viewer.sceneDepth() !== (n < 20 ? null : 1 + Math.floor(.1 * (n - 1)))) throw Error('Wrong scene depth');
    }
    const d = parseSplat(cube(6));
    d.positions.set([100,0,0, -100,0,0, 0,100,0, 0,-100,0, 0,0,100, 0,0,-100]);
    await viewer.setSplats(d);
    const radius = viewer.controls.distance * Math.sin(viewer.controls.fov / 2);
    const bounds = viewer.controls.bounds;
    const chunks = { count: 1, min: [0,0,0], max: [0,0,0] };
    const weights = new Float32Array([1,1]);
    let sent = [...weights];
    for (let i = 1; i <= 1600; i++) {
      if (detailWeights(chunks, [1 + i / 3200,0,0], 1, .5, weights)) sent = [...weights];
    }
    d.elongationRank = Float32Array.of(.1, .2, .3, .4, .5, .6);
    // An isolated point, faint splats and two widely separated groups
    // are all ordinary geometry unless the file declares an environment.
    const street = new Uint8Array(cube(8192));
    const coords = new Float32Array(street.buffer);
    for (let i = 0; i < 8192; i++) {
      coords[8*i] *= i < 4096 ? 1 : 100;
      if (i % 10 === 0) street[32*i + 27] = 1;
    }
    coords[0] = 1000;
    const unfiltered = await viewer.load(street.buffer);
    if (viewer.data !== unfiltered || viewer.splatCount !== 8192 || viewer.sortLayers)
      throw Error('Unlabelled geometry was filtered or assigned to a back layer');

    d.environment = 2;
    d.colors[7] = d.colors[19] = 0;
    await viewer.setSplats(d);
    if (viewer.data !== d || viewer.sortLayers?.back.join('') !== '000011')
      throw Error('Explicit environment or original splats changed');
    await viewer.showEnvironment(false);
    if (viewer.splatCount !== 4 || viewer.sortLayers || viewer.data.elongationRank?.[3] !== d.elongationRank[3])
      throw Error('Hiding the environment changed the scene');
    await viewer.showEnvironment(true);
    if (viewer.splatCount !== 6 || viewer.sortLayers?.back.join('') !== '000011')
      throw Error('Environment was not restored');

    // Two adjacent z cells blend from 0 and 20 towards each other. The
    // colour falloff favours each splat's own cell. Equal-weight splats
    // in the back layer keep their input order and colours.
    const tiles = parseSplat(cube(8192));
    const layers = new Uint8Array(tiles.count);
    // Exercise the overflow path's neighbourhoods at a small stride.
    // Repeated keys must stay together and every output gets all 27 taps.
    const { smoothingWindows } = await import('/src/simplify.ts');
    const stride = 16, maxKeys = 123;
    const sampleKeys = Float64Array.from({ length: 2048 }, (_, i) => (2047 - i) >> 1);
    const indices = Uint32Array.from(sampleKeys, (_, i) => 2047 - i);
    let next = 0;
    for (const { start, stop, ranges } of smoothingWindows(sampleKeys, indices, stride, maxKeys)) {
      const at = i => sampleKeys[indices[i]];
      if (start !== next || stop <= start || (start && at(start) === at(start - 1))) throw Error('Split smoothing cell');
      const covered = new Set();
      for (const [lo, hi] of ranges) for (let i = lo; i < hi; i++) covered.add(at(i));
      if (covered.size > maxKeys) throw Error('Too many smoothing cells');
      for (let i = start; i < stop; i++) for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++)
        for (let z = -1; z <= 1; z++) {
          const key = at(i) + x * stride * stride + y * stride + z;
          if (key >= 0 && key <= 1023 && !covered.has(key)) throw Error('Missing neighbour across smoothing windows');
        }
      next = stop;
    }
    if (next !== indices.length) throw Error('Dropped smoothing cells');
    tiles.scales.fill(.001);
    for (let i = 0; i < tiles.count; i++) {
      const k = i % 4;
      tiles.positions.set([0,0,k === 0 ? -.00001 : 0], 3 * i);
      tiles.colors.set([[0,20,80,40][k],0,0,255], 4 * i);
      layers[i] = Number(k >= 2);
    }
    // A foreground view may have larger backing arrays. With smoothing
    // alone it still gets an independent, exact-size result in input order.
    const prefix = { ...tiles, count: 4, elongationRank: Float32Array.of(.4, .3, .2, .1, 1) };
    for (const smoothTolerance of [0, .15]) {
      const out = await simplifySplats(prefix, layers, { smoothColor: .5, smoothTolerance, amount: 0 });
      if (out.data.count !== 4 || out.backLayer.join() !== '0,0,1,1' || !(out.stats.cell > 0))
        throw Error('Smoothing lost the active prefix or the cell size');
      const red = out.data.colors.filter((_, i) => i % 4 === 0);
      if (red.join() !== (smoothTolerance ? '7,13,80,40' : '0,20,80,40')) throw Error('Wrong smoothed prefix');
      for (const [key, size] of Object.entries({ positions: 3, scales: 3, rotations: 4, elongationRank: 1, colors: 4 })) {
        const values = out.data[key];
        if (values.length !== size * 4 || values.buffer === prefix[key].buffer ||
            ((!smoothTolerance || key !== 'colors') && values.some((x, i) => x !== prefix[key][i])))
          throw Error('Smoothing changed the active array for ' + key);
      }
    }
    const tilesOut = await simplifySplats(tiles, layers, { smoothColor: .5, smoothTolerance: .15, amount: .5, colorTolerance: 0 });
    if (tilesOut.data.count !== 4 || tilesOut.backLayer.join() !== '0,0,1,1' ||
        tilesOut.data.colors.filter((_, i) => i % 4 === 0).join() !== '7,13,80,40')
      throw Error('Smoothing crossed layers, missed a neighbour or reordered tied cells');

    // Dense cells need stable descending weights, including when just one
    // byte differs or an entire cell has ties. Exercise both key sort paths.
    const { sortByCell } = await import('/src/simplify.ts');
    for (const n of [4095, 4096, 8193]) {
      const ids = Uint32Array.from({ length: n }, (_, i) => i);
      const keys = Float64Array.from(ids, i => (i % 11) * 2 ** 42 + i % 3);
      const weights = Float32Array.from(ids, i => [1, 1 + (i % 31) * 2 ** -23, (i * 41 % 257) / 19][i % 3]);
      const expected = ids.slice().sort((a, b) => keys[a] - keys[b] || weights[b] - weights[a]);
      sortByCell(keys, weights, ids, new Uint32Array(n));
      if (ids.some((id, i) => id !== expected[i])) throw Error('Dense cell weight order changed');
    }

    // Count only the quantities a rule uses. Switching a cached scene
    // from ratio to rank should still compute its missing ranks.
    const pair = parseSplat(cube(2));
    pair.scales.set([1,1,1, 3,1,1]);
    pair.colors[3] = 32;
    for (const [on, value] of [['opacity', .5], ['ratio', 2], ['rank', .5]]) {
      const shares = ruleShares(pair, [{ brush: 'dry', when: [{ on, op: '>', value }] }]);
      if (shares[0] !== .5 || shares[1] !== .5) throw Error('Incorrect brush shares for ' + on);
    }
    const a = { on: 'ratio', op: '<', value: 2 };
    const b = { on: 'ratio', op: '>', value: 2, or: true };
    const c = { on: 'opacity', op: '>', value: .5 };
    const group = (...when) => ({ on: 'group', when });
    const share = (...when) => ruleShares(pair, [{ brush: 'dry', when }])[0];
    if (share(a, b, c) !== 1 || share(group(a, b), c) !== .5 ||
        share(group(a, b), group(c, { ...a, or: true })) !== 1 ||
        share(a, { ...group(b, c), or: true }) !== 1 ||
        share(group(a, group(b, c))) !== 0)
      throw Error('Wrong precedence or nested parentheses');
    const randomRule = { brush: 'dry', when: [{ on: 'random', op: '>', value: .7 }] };
    const randomShares = ruleShares(tiles, [randomRule, randomRule]);
    if (Math.abs(randomShares[0] - .3) > .025 || randomShares[1] !== 0)
      throw Error('Random slice is biased or not shared by rules');

    // Two front rows straddle a long run behind the camera. Order must
    // still be stable on ties. Rotating 180 degrees selects the complement.
    const sorter = new DepthSorter();
    const n = 10240, positions = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) positions[3*i+2] = i < 1024 || i >= n-1024 ? -1 : 1;
    sorter.setPositions(positions, n);
    const turn = sign => new Promise(resolve => {
      sorter.onSorted = (ids, behind, ranges) => resolve([ids.length, ids[0], ids.at(-1), behind, ranges]);
      sorter.sort(new Float32Array([sign,0,0,0, 0,1,0,0, 0,0,sign,0, 0,0,0,1]), { tx: 1, ty: 1, margin: .1 });
    });
    const turns = [await turn(1), await turn(-1)];
    // Keep depth ties stable. A back-layer centre just behind the eye
    // sorts first with its layer and never counts towards the hidden tail.
    const mixed = new Float32Array([0,0,-1, 0,0,1, 0,0,.25, 0,0,-2, 2,0,-1, 0,0,-1, 0,0,0, 0,0,.4]);
    sorter.setPositions(mixed, 8, { back: new Uint8Array([0,0,255,1,0,0,0,1]), center: [0,0,0], coreRadius: .3 });
    const clipped = await new Promise(resolve => {
      sorter.onSorted = (ids, behind) => resolve({ ids, behind });
      sorter.sort(new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]), { tx: 1, ty: 1, margin: .5 });
    });
    if (clipped.ids.join() !== '3,2,0,5,6' || clipped.behind !== 1) throw Error('Layer clipping or hidden tail changed');
    // A distant outlier used to determine the precision of the entire
    // worker order. The two close depths below collapsed into one bucket.
    sorter.setPositions(Float32Array.of(0,0,-1, 0,0,-1.001, 0,0,-1e9, 0,0,-1, 0,0,2), 5);
    const depths = await new Promise(resolve => {
      sorter.onSorted = ids => resolve(ids);
      sorter.sort(Float32Array.of(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1));
    });
    if (depths.join() !== '2,1,0,3,4') throw Error('A distant splat reordered nearby paint');
    sorter.dispose();

    // Dense and sparse grids both number regions in encounter order.
    // Points beyond the near extent belong to the edge cells and extend
    // their boxes. The top bit marks the far set even for region zero.
    const close = parseSplat(cube(3)), distant = parseSplat(cube(2));
    close.positions.set([1,0,0, 0,0,0, 1,0,0]);
    distant.positions.set([-2,0,0, 3,0,0]);
    for (const cells of [20, 1000000]) {
      const { chunks } = buildDetail(close, null, distant, null, cells);
      if (chunks.count !== 2 || chunks.splat.join() !== '0,1,0,32769,32768' ||
          chunks.min.join() !== '1,0,0,-2,0,0' || chunks.max.join() !== '3,0,0,0,0,0')
        throw Error('Distance detail changed the region IDs or boxes');
    }

    // A stationary camera can still need a different CPU order. Switch a
    // one-cell scene from entirely far to entirely near, then back again.
    viewer.sortMode = 'cpu';
    const single = parseSplat(cube(1));
    single.positions.fill(0);
    await viewer.setSplats(single);
    viewer.controls.set({ distance: 1, yaw: 0, pitch: 0 });
    await viewer.setDetail({ enabled: true, distance: .25, band: .1 });
    const order = async () => {
      await viewer.snapshot();
      return [...viewer.renderer.cpuOrder];
    };
    const detailOrders = [await order()];
    await viewer.setDetail({ distance: 2 });
    viewer.draw(performance.now(), true);
    const interim = [...viewer.detailW];
    detailOrders.push(await order());
    await viewer.setDetail({ distance: .25 });
    detailOrders.push(await order());
    // Changing the band alone brings the near set into view. Switching
    // back from GPU sorting must use the new inclusion mask on the CPU.
    await viewer.setDetail({ distance: .75 });
    if ((await order()).join() !== '1') throw Error('Expected only the far set');
    await viewer.setDetail({ band: .8 });
    if ((await order()).length !== 2 || !(viewer.detailW[0] > 0 && viewer.detailW[0] < 1))
      throw Error('A stationary camera ignored the new detail band');
    viewer.sortMode = 'gpu';
    await viewer.setDetail({ distance: 2, band: .1 });
    await viewer.snapshot();
    viewer.sortMode = 'cpu';
    if ((await order()).join() !== '0') throw Error('Stale detail mask after switching sort modes');
    await viewer.setDetail({ enabled: false });

    // Near data still fits when there is no room for a second copy.
    const limit = viewer.splatLimit;
    viewer.splatLimit = 1;
    await viewer.setDetail({ enabled: true });
    if (viewer.detailFarCount || viewer.drawn !== single || (await order())[0] !== 0)
      throw Error('Failed to keep the near scene within budget');
    viewer.splatLimit = limit;
    const build = viewer.setDetail({ coarseness: .8 });
    await viewer.setDetail({ enabled: false });
    await build;
    if (viewer.detailFarCount || viewer.drawn !== single) throw Error('Cancelled far copy was published');

    // An environment toggle affects the incoming scene only. If the load
    // fails, the detail edit on the visible scene still has to finish.
    const incoming = parseSplat(cube(3));
    incoming.environment = 1;
    const abortLoad = new AbortController();
    const replacement = viewer.setSplats(incoming, { signal: abortLoad.signal }).then(() => 'loaded', e => e.name);
    const edit = viewer.setDetail({ enabled: true });
    await viewer.showEnvironment(false);
    abortLoad.abort();
    await edit;
    if (await replacement !== 'AbortError' || viewer.splatCount !== 1 || viewer.detailFarCount !== 1)
      throw Error('Aborted replacement lost the visible detail edit');
    await viewer.setDetail({ enabled: false });
    await viewer.showEnvironment(true);

    // Applying a preset updates both controls before either rebuild finishes.
    const prepare = viewer.prepare;
    let builds = 0;
    viewer.prepare = function (...args) { builds++; return prepare.apply(this, args); };
    try {
      await Promise.all([viewer.setDetail({ enabled: true }), viewer.setSimplify(.4)]);
    } finally {
      delete viewer.prepare;
    }
    if (builds !== 1 || !viewer.detailFarCount || !viewer.simplifyStats) throw Error('Preset rebuilt an intermediate scene');
    await viewer.setDetail({ enabled: false });

    // Roll swaps the long and short edges of the frustum without changing
    // depth. Capture immediately, before the next animation frame.
    const edge = parseSplat(cube(2));
    edge.positions.set([1.1,0,0, 0,1.1,0]);
    await viewer.setSplats(edge, { fit: false });
    viewer.sortNearViewOnly = true;
    viewer.controls.set({ fov: .8, roll: 0 });
    const rolled = [await order()];
    viewer.controls.set({ roll: Math.PI / 2 });
    rolled.push(await order());
    // Queue one more roll while the previous worker request is in flight.
    viewer.controls.set({ roll: 0 });
    viewer.draw(performance.now(), true);
    viewer.controls.set({ roll: Math.PI / 2 });
    rolled.push(await order());
    viewer.controls.set({ roll: 0 });
    viewer.sortNearViewOnly = false;
    viewer.sortMode = 'auto';

    // Mock only the wire. All five textures are decoded by the real SOG reader.
    const original = window.fetch;
    let pending = 0, peak = 0;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const tex = await new Promise(done => canvas.toBlob(done));
    const files = Array.from({ length: 7 }, (_, i) => i + '/meta.json');
    window.fetch = async url => {
      if (url.endsWith('lod-meta.json')) return Response.json({ lodLevels: 1, counts: [7], filenames: files,
        environment: '7/meta.json', tree: { children: files.map((_, file) => ({ lods: { 0: { file } } })) } });
      if (!url.endsWith('meta.json')) return new Response(tex);
      const x = Number(url.split('/').at(-2));
      peak = Math.max(peak, ++pending);
      await new Promise(r => setTimeout(r, 10 - x));
      pending--;
      const layer = { files: ['a.png'] };
      return Response.json({ count: 1, means: { files: ['a.png','b.png'], mins: [x,0,0], maxs: [x,0,0] },
        scales: layer, quats: layer, sh0: layer });
    };
    const refused = await loadSogUrl(location.origin + '/lod-meta.json', { capacity: 7 })
      .then(() => false, e => /exceed the GPU budget/.test(e.message));
    if (!refused) throw Error('SOG capacity ignored the environment');
    const progress = [];
    const sog = await loadSogUrl(location.origin + '/lod-meta.json', { device: null,
      onProgress: (bytes, total) => progress.push([bytes, total]) });
    const total = 8 * 5 * tex.size;
    if (progress.at(-1)?.[0] !== total || progress.at(-1)?.[1] !== total ||
        progress.some(([bytes, t], i) => (t && t !== total) || bytes < (progress[i-1]?.[0] ?? 0)))
      throw Error('SOG download reported a partial or decreasing total');
    // The sky is shared by both levels. Only the coarser level fits with it.
    // Keep the original counts for labels and fetch each chosen manifest once.
    const reads = [];
    const index = { counts: [2, 1], lodLevels: 2, filenames: files.slice(0, 3), environment: '7/meta.json',
      tree: { children: [{ lods: { 0: { file: 0 }, 1: { file: 2 } } }, { lods: { 0: { file: 1 } } }] } };
    const fetchPart = window.fetch;
    window.fetch = async url => {
      if (url.endsWith('lod-meta.json')) return Response.json(index);
      if (url.endsWith('meta.json')) reads.push(Number(url.split('/').at(-2)));
      return fetchPart(url);
    };
    const capped = { device: null, capacity: 2 };
    const fit = await loadSogUrl('/lod-meta.json', { ...capped, lod(counts, suggested, environment) {
      if (counts.join() !== '2,1' || suggested !== 1 || environment !== 1) throw Error('Wrong SOG level suggestion');
      return suggested;
    } });
    if (fit.count !== 2 || fit.environment !== 1 || reads.sort().join() !== '2,7')
      throw Error('SOG read the wrong manifests for its budget');
    const automatic = await loadSogUrl('/lod-meta.json', capped);
    if (automatic.count !== 2 || automatic.environment !== 1) throw Error('SOG omitted the sky to fit');
    reads.length = 0;
    const noSky = await loadSogUrl('/lod-meta.json', { ...capped, environment: false });
    if (noSky.count !== 2 || noSky.environment || reads.sort().join() !== '0,1') throw Error('SOG reserved a disabled sky');
    const tooFine = await loadSogUrl('/lod-meta.json', { ...capped, lod: 0 }).catch(e => e.message);
    if (!/exceed the GPU budget/.test(tooFine)) throw Error('SOG ignored an explicit level');

    index.tree.children[0].lods[1].file = 23;
    const badPart = await loadSogUrl('/lod-meta.json', capped).catch(e => e.message);
    if (!/invalid SOG part reference/.test(badPart)) throw Error('SOG accepted a missing manifest reference');

    // When one texture fails, the other four requests must be cancelled.
    // The caller still owns its signal and can use it for another attempt.
    const caller = new AbortController(), siblings = [];
    window.fetch = async (url, { signal }) => {
      if (url.endsWith('meta.json')) return fetchPart(url);
      if (url.endsWith('b.png')) return new Response(null, { status: 404 });
      siblings.push(signal);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    };
    const failure = await loadSogUrl('/0/meta.json', { device: null, signal: caller.signal }).catch(e => e.message);
    if (!/404/.test(failure) || siblings.length !== 4 || !siblings.every(s => s.aborted) || caller.signal.aborted)
      throw Error('Failed SOG did not cancel its own texture requests');

    window.fetch = async url => url.endsWith('meta.json') ? Response.json({
      count: 2, means: { files: ['a.png','b.png'] }, quats: { files: ['q.png'] },
      scales: { files: ['s.png'] }, sh0: { files: ['c.png'] },
    }) : new Response(tex);
    const short = await loadSogUrl('/short/meta.json', { device: null }).catch(error => error.message);
    if (!/fewer pixels/.test(short)) throw Error('Short SOG texture was accepted');

    window.fetch = original;
    const ordered = sog.positions.every((x, i, a) => i % 3 || i === 0 || x > a[i-3]);

    const dot = parseSplat(cube(1));
    dot.positions.fill(0);
    dot.colors.set([255,0,0,255]);
    dot.scales.fill(.4);
    await viewer.setSplats(dot);
    await viewer.setDetail({ enabled: true });
    const gl = viewer.renderer.gl;
    const pixel = async () => {
      await viewer.snapshot();
      viewer.draw(performance.now(), true);
      const rgba = new Uint8Array(4);
      gl.readPixels(gl.drawingBufferWidth >> 1, gl.drawingBufferHeight >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      return [...rgba];
    };
    const before = await pixel();
    const ext = gl.getExtension('WEBGL_lose_context');
    const event = name => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Timeout awaiting ' + name)), 8000);
      viewer.canvas.addEventListener(name, () => { clearTimeout(timer); resolve(); }, { once: true });
    });
    const lost = event('webglcontextlost');
    ext.loseContext();
    await lost;
    await new Promise(r => setTimeout(r, 100));
    const restored = event('webglcontextrestored');
    ext.restoreContext();
    await restored;
    const after = await pixel();
    const recovered = !gl.isContextLost() && viewer.splatCount === 1 && !!viewer.detail && !viewer.frontToBack;
    await viewer.setDetail({ enabled: false });
    // Exercise the built, minified worker against independent CPU packing.
    const input = parseSplat(cube(40000));
    const expected = packSplats(input);
    let identical = false;
    const upload = viewer.renderer.setSplats.bind(viewer.renderer);
    viewer.renderer.setSplats = (packed, ...args) => {
      identical = packed.data.every((v,i) => v === expected.data[i]);
      return upload(packed, ...args);
    };
    await viewer.setSplats(input);
    viewer.renderer.setSplats = upload;
    // Compare the packed rank lookup against a direct half-float decode.
    const ranks = new Float32Array(RANK_TABLE);
    const half = new DataView(expected.data.buffer);
    for (let i = 0; i < input.count; i++) {
      const elongation = Math.abs(half.getFloat16(i * 32 + 28, true));
      const bin = Math.min(RANK_TABLE - 1, Math.floor(Math.log(elongation) * (RANK_TABLE / Math.log(1000))));
      ranks[bin] = Math.max(ranks[bin], half.getFloat16(i * 32 + 30, true));
    }
    for (let i = 0; i < ranks.length; i++) {
      if (i) ranks[i] = Math.max(ranks[i], ranks[i - 1]);
      if (viewer.renderer.rankTable[i] !== ranks[i]) throw Error('Incorrect brush rank at bin ' + i);
    }
    const buffer = cube(40000);
    const decoded = await viewer.load(buffer);
    if (buffer.byteLength !== 40000 * 32 || !decoded.positions.every((x, i) => x === input.positions[i]))
      throw Error('Worker detached or misread the caller’s buffer');

    // The URL reader owns the download. Split across row boundaries and
    // include views into a larger buffer, just as a stream is free to do.
    const { loadSplatUrl } = await import('/dist/sploot.js');
    const wire = new Uint8Array(buffer);
    let body, cancelled;
    const response = (headers, pause = false) => {
      cancelled = false;
      let offset = 0;
      body = new ReadableStream({
        pull(controller) {
          if (pause && offset) return;
          if (offset === wire.length) return controller.close();
          const part = wire.subarray(offset, offset + 31013);
          offset += part.byteLength;
          controller.enqueue(part);
        },
        cancel() { cancelled = true; },
      }, { highWaterMark: 0 });
      return new Response(body, { headers });
    };
    try {
      for (const [size, encoding] of [[wire.length], [0], [66000], [wire.length + 64], [1e12], [66000, 'gzip']]) {
        window.fetch = async () => response({
          ...(size && { 'content-length': size }),
          ...(encoding && { 'content-encoding': encoding }),
        });
        let received = 0;
        const scene = await loadSplatUrl('/scene.splat', (loaded, total) => {
          if (loaded <= received || total !== (encoding || loaded > size ? 0 : size)) throw Error('Invalid download progress');
          received = loaded;
        });
        if (received !== wire.length || scene.count !== input.count || body.locked ||
            !scene.positions.every((v, i) => v === input.positions[i])) throw Error('Damaged streamed scene');
      }
      for (const abort of [false, true]) {
        window.fetch = async () => response({}, true);
        const controller = new AbortController();
        const reason = new Error('progress callback stopped');
        const result = await loadSplatUrl('/scene.splat', () => {
          if (abort) controller.abort(reason);
          else throw reason;
        }, controller.signal).catch(error => error);
        if (result !== reason || !cancelled || body.locked) throw Error('Download did not release its reader');
      }
    } finally {
      window.fetch = original;
    }

    // The editor can abandon one count and start another. Use the same
    // thresholds, colour rules and first-match priority as the synchronous API.
    const cancel = new AbortController();
    const obsolete = viewer.ruleSharesAsync(cancel.signal).catch(e => e.name);
    cancel.abort();
    if (await obsolete !== 'AbortError') throw Error('Rule count did not stop');
    const oldRules = viewer.brush.rules;
    viewer.setBrush({ rules: [
      { brush: 'pencil', when: [{ on: 'color', hue: { min: 300, max: 30 } }] },
      { brush: 'dab', when: [{ on: 'rank', op: '<', value: .5 }, { or: true, on: 'ratio', op: '>', value: 2.5 }] },
      { brush: 'dry', off: true, when: [] },
    ] });
    const matchShares = async () => {
      const actual = await viewer.ruleSharesAsync();
      if (JSON.stringify(actual) !== JSON.stringify(viewer.ruleShares())) throw Error('Inconsistent brush shares');
    };
    await matchShares();
    viewer.setBrush({ rules: [randomRule, { brush: 'oil', when: [
      group({ on: 'screenAngle', op: '<', value: 45 }, { on: 'screenSize', op: '>', value: 8, or: true }),
      { on: 'opacity', op: '>', value: .2 },
    ] }] });
    await matchShares();
    viewer.setBrush({ rules: oldRules });

    // Standalone simplification and the combined worker should agree on
    // the far copy. Nearby splats retain their original ranks throughout.
    const rank = elongationRanks(decoded);
    const far = await simplifySplats(decoded, null, { amount: .6 });
    await viewer.setDetail({ enabled: true, coarseness: .6 });
    const both = viewer.drawn.elongationRank;
    if (viewer.detailFarCount !== far.data.count || !rank.every((v, i) => v === both?.[i]) ||
        !far.data.elongationRank.every((v, i) => v === both[rank.length + i]))
      throw Error('Detail changed brush ranks');
    await viewer.setSimplify({ amount: .6 });
    if (!viewer.detailFarCount || viewer.splatCount !== far.data.count ||
        !far.data.positions.every((v, i) => viewer.data.positions[i] === v))
      throw Error('Combined simplification changed the near scene');
    await matchShares();
    await viewer.setDetail({ enabled: false });
    if (decoded.positions.length !== 120000 || decoded.elongationRank) throw Error('Changed caller-owned data');

    const metrics = {};
    if (benchmark) {
      const source = cube(1200000);
      // Start in a fresh task so creating the fixture isn't counted as loading it.
      await new Promise(resolve => setTimeout(resolve, 0));
      const tasks = [];
      const observer = new PerformanceObserver(list => tasks.push(...list.getEntries().map(e => e.duration)));
      observer.observe({ type: 'longtask' });
      const start = performance.now();
      await viewer.load(source);
      metrics.loadMs = Math.round(performance.now() - start);
      await new Promise(r => setTimeout(r, 100));
      metrics.longestTaskMs = Math.max(0, ...tasks);
      await new Promise(r => setTimeout(r, 0));
      tasks.length = 0;
      const rulesStart = performance.now();
      await viewer.ruleSharesAsync();
      metrics.rulesMs = Math.round(performance.now() - rulesStart);
      await new Promise(r => setTimeout(r, 100));
      metrics.rulesLongestTaskMs = Math.max(0, ...tasks);
      await viewer.load(source.slice(0, 480000 * 32));
      await new Promise(r => setTimeout(r, 100));
      tasks.length = 0;
      const detailStart = performance.now();
      await viewer.setDetail({ enabled: true });
      metrics.detailMs = Math.round(performance.now() - detailStart);
      await new Promise(r => setTimeout(r, 100));
      metrics.detailLongestTaskMs = Math.max(0, ...tasks);
      observer.disconnect();
      metrics.combined = viewer.drawn.count;
      metrics.autoGPU = viewer.sortsOnGPU;
      viewer.sortMode = 'gpu';
      metrics.forcedGPU = viewer.sortsOnGPU;
      viewer.sortMode = 'auto';
      viewer.controls.distance = 4;
      viewer.mode = 'sploot';
      const batches = [];
      for (let i = 0; i < 6; i++) {
        const start = performance.now();
        for (let tick = 0; tick < 12; tick++) {
          viewer.controls.yaw += .02;
          viewer.draw(performance.now(), true);
        }
        gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4));
        if (i) batches.push((performance.now() - start) / 12);
        await new Promise(requestAnimationFrame);
      }
      metrics.turnMs = +batches.sort((a,b) => a-b)[2].toFixed(2);
    }
    // A large scene uses depth marks for the Gaussian pass. The next
    // scene is below that threshold and resizes the colour targets.
    viewer.sortMode = 'cpu';
    viewer.setMode('sploot');
    viewer.setAmbientOcclusion({ strength: .5, radius: .05 });
    await viewer.setSplats(parseSplat(cube(65536)));
    await viewer.snapshot();
    const renderer = viewer.renderer;
    if (!renderer.depth || renderer.depth.whole) throw Error('Unexpected Gaussian targets');
    const originalGaussian = renderer.drawOccluders.bind(renderer);
    const originalAO = renderer.drawAO.bind(renderer);
    let gaussianPasses = 0, aoPasses = 0;
    renderer.drawOccluders = (...args) => { gaussianPasses++; originalGaussian(...args); };
    renderer.drawAO = (...args) => { aoPasses++; originalAO(...args); };
    const redraw = () => { viewer.invalidate(); viewer.draw(performance.now(), true); };
    redraw();
    if (gaussianPasses || aoPasses) throw Error('Recomputed unchanged Gaussian image or AO');
    viewer.setAmbientOcclusion({ radius: .1 });
    redraw();
    if (gaussianPasses || aoPasses !== 1) throw Error('AO radius did not refresh just the shading');
    viewer.controls.set({ roll: .2 });
    redraw();
    if (gaussianPasses !== 1 || aoPasses !== 2) throw Error('Camera roll reused stale depth');
    renderer.drawOccluders = originalGaussian;
    renderer.drawAO = originalAO;
    await viewer.setSplats(dot);
    viewer.canvas.height += 16;
    await viewer.snapshot();
    if (gl.getError() !== gl.NO_ERROR) throw Error('WebGL error after switching scenes and resizing');
    viewer.setFill({ gaps: 8, backfill: true });
    redraw();
    if (!renderer.depth.whole) throw Error('Missing backfill colour');
    viewer.setFill({ gaps: 0, backfill: false });
    redraw();
    if (renderer.depth.whole || gl.getError() !== gl.NO_ERROR) throw Error('Backfill target was not released');

    // No temporal colour or occlusion history in plain splat mode.
    viewer.setMode('splat');
    const idle = performance.now() + 1000;
    if (!viewer.draw(idle, false) || viewer.draw(idle + 17, false)) throw Error('Plain splats kept redrawing');

    // Simulate a 60 Hz screen with deliberately sparse animation draws.
    // Once settling finishes, four idle refreshes separate each step.
    viewer.setMode('sploot');
    viewer.setAnimation({ fps: 12 });
    viewer.framePacing = true;
    viewer.refresh = 1000 / 60;
    viewer.renderer.render = () => {};
    const t = performance.now() + 1000;
    for (let i = 0; i < 120; i++) viewer.draw(t + i * 1000 / 60, false);
    if (viewer.framePace.every !== 1) throw Error('Idle animation steps throttled frame pacing');
    viewer.dispose();
    return { radius, bounds, sent, turns, detailOrders, interim, rolled, peak, ordered, sky: sog.environment, before, after, recovered, identical, metrics };
  }, benchmark);
  assert.deepEqual(errors, []);
  assert.equal(Math.round(result.radius), 100);
  assert.deepEqual(result.bounds, { center: [0,0,0], radius: Math.hypot(100,100,100) });
  assert.deepEqual(result.sent, [0,1]);
  assert.deepEqual(result.turns, [[2048,0,10239,0,[0,1,9,10]], [8192,1024,9215,0,[1,9]]]);
  assert.deepEqual(result.detailOrders, [[1], [0], [1]]);
  assert.deepEqual(result.interim, [0, 1], 'retain far coverage until the near order arrives');
  assert.deepEqual(result.rolled, [[0], [1], [1]]);
  assert.equal(result.peak, 3);
  assert.ok(result.ordered && result.sky === 1);
  assert.ok(result.before[0] - result.before[2] > 100 && result.recovered, JSON.stringify(result));
  assert.deepEqual(result.after, result.before);
  assert.ok(result.identical);
  if (benchmark) {
    console.log(result.metrics);
    assert.ok(result.metrics.combined > 524288 && !result.metrics.autoGPU && result.metrics.forcedGPU);
  }
  console.log('Sploot processing, camera, sorting, SOG, detail and context recovery passed');
} finally {
  await browser.close();
  await server.close();
}
