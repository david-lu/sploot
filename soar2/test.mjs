import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { checkFastFrame } from './testFastFrame.mjs';

// Run the real game in an isolated browser profile. A scene rendered in a
// standalone demo would miss the city loader, material bindings and input.
const root = resolve(import.meta.dirname, '../soar');
const server = await createServer({
  root, mode: 'soar2', cacheDir: 'node_modules/.vite-soar2-test', logLevel: 'error',
  server: { host: '127.0.0.1', port: 5382, strictPort: false, hmr: false, watch: null },
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    channel: process.env.CHROME_PATH ? undefined : 'chrome', executablePath: process.env.CHROME_PATH,
    args: ['--enable-gpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
  });
  const page = await browser.newPage({ viewport: { width: 1100, height: 640 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', message => {
    if (/Shader Error|WebGL: INVALID|GL_INVALID_|Could not (start Soar|load the park)/.test(message.text())) errors.push(message.text());
  });
  const open = async (path, backend) => {
    await page.goto(new URL(path, server.resolvedUrls.local[0]).href);
    await page.locator('#loading').waitFor({ state: 'hidden', timeout: 240_000 });
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => window.soar.renderer.domElement.dataset.renderer), backend);
  };

  // Check the resolved depth/stencil and the actor mask after an actual frame.
  const checkFrame = async () => {
    const result = await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const { renderer, picture } = window.soar;
      const target = picture.cloudShadows.u('tActorMask').value.renderTarget;
      const { width, height } = target;
      const pixels = new Uint8Array(width * height * 4);
      renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
      const gl = renderer.getContext();
      return {
        matchesCanvas: width === gl.drawingBufferWidth && height === gl.drawingBufferHeight,
        player: pixels.some((x, i) => i % 4 === 1 && x > 0),
        error: gl.getError(),
      };
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(result, { matchesCanvas: true, player: true, error: 0 });
  };

  // The frame players see, with every speed switch on, at 2x like a laptop.
  const fast = await browser.newPage({ viewport: { width: 480, height: 300 }, deviceScaleFactor: 2 });
  await checkFastFrame(fast, new URL('?debug=1&performance=high', server.resolvedUrls.local[0]).href);
  await fast.close();
  console.log('The default short pipeline, small scene and paint chain passed');

  // The checks below read single passes of the longer pipeline that looks with
  // a moon still use. They change a setting and draw one pass again, so leave
  // out the tables that are filled once a frame and the rays that are skipped.
  const exact = ['simplePicture', 'sceneScale', 'skyRays', 'airVolume', 'airTable', 'cloudSparseRays'];
  await open('?debug=1&opt=' + exact.map(key => key + ':0').join(), 'soar2');
  const wallLight = '/@fs/' + resolve(root, '../soar2/testWallLight.mjs').replaceAll('\\', '/');
  assert.ok(await page.evaluate(async url => (await import(url)).checkWallLight(), wallLight),
    'A shaded receiver picks up only the facing, illuminated strip, falling off with separation and cloud cover');
  assert.equal(await page.evaluate(() => window.soar.picture.clouds.defines.has('ANALYTIC_MIST')), true);
  const specialized = () => page.evaluate(() => window.soar.picture.clouds.defines.has('SIX_STOP_HAZE'));
  assert.equal(await specialized(), true);
  // Change only the profile shape. A climb through ground haze should
  // never switch programs. Re-enabling an artist option must do so.
  assert.ok(await page.evaluate(() => {
    const { clouds } = window.soar.picture;
    const h = clouds.haze.uniforms;
    const active = () => {
      clouds.update();
      return clouds.defines.has('SIX_STOP_HAZE');
    };
    const check = (object, key, value, expected) => {
      const old = object[key];
      try {
        object[key] = value;
        return active() === expected;
      } finally {
        object[key] = old;
        active();
      }
    };
    return check(h.groundHaze.value, 'y', 1, true)
      && check(h.hazeBlend, 'value', 1, false) && check(h.hazeCount, 'value', 5, false)
      && check(h.hazeHasBlur, 'value', true, false) && check(h.hazeAwayCount, 'value', 2, false)
      && check(h.hazeHeightRate, 'value', 0.002, false) && check(h.upperHaze.value, 'y', 0.003, false)
      && check(clouds.uniforms.get('paintOn'), 'value', 1, false)
      && check(h.singlePalette, 'value', false, false) && active();
  }), 'Use the six-stop shader only for compatible haze and sky controls');
  assert.equal(await page.locator('#renderer-name').textContent(), 'Soar2');
  assert.equal(await page.locator('#view-toward, #view-away, .away-only').count(), 0);
  assert.equal(await page.locator('[aria-label="Even shadows"], [aria-label="Facade contrast"]').count(), 0);
  assert.equal(await page.locator('[aria-label="Watercolour shadows"]').count(), 1);
  assert.ok(await page.evaluate(() => window.soar.picture.naturalLight));
  // Surface shadow controls must reach the forward composite without
  // moving the existing direct-light strength control.
  assert.ok(await page.evaluate(() => {
    const { uniforms } = window.soar.picture.clouds;
    const value = key => uniforms.get(key).value;
    const range = value('shadowSkyRange'), original = range.clone();
    const lift = value('surfaceShadowLift'), strength = value('hazeShadowStrength');
    const adjust = (label, key) => document.querySelector(`[aria-label="${label}"]`)
      .dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    adjust('Sky colour near', 'ArrowUp');
    adjust('Sky colour far', 'ArrowDown');
    adjust('Shadow colour fade start', 'ArrowUp');
    adjust('Shadow colour fade end', 'ArrowDown');
    adjust('Shadow lift', 'ArrowDown');
    const changed = range.x > original.x && range.y < original.y && range.z > original.z && range.w < original.w
      && value('surfaceShadowLift') < lift && value('hazeShadowStrength') === strength;
    Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Reset surface shadows').click();
    return changed && range.equals(original) && value('surfaceShadowLift') === lift;
  }), 'Surface shadow controls and reset update the composite independently of cast strength');
  // A cold load must have the chase indices before building the merged
  // caster. A visible player alone also passes with the full mesh fallback.
  assert.ok(await page.evaluate(() => {
    const { picture, fey } = window.soar;
    const parts = picture.figure?.parts;
    if (parts?.length !== 3 || !parts.every(p => p.chase.count < p.full.count)) return false;
    let visible = 0, shadow = 0;
    fey.root.traverse(o => {
      if (!o.isSkinnedMesh) return;
      if (o.layers.isEnabled(0)) visible += o.geometry.index.count;
      else if (o.layers.isEnabled(7)) shadow += o.geometry.index.count;
    });
    return shadow > 0 && shadow === visible - parts.reduce((n, p) => n + p.geometry.index.count - p.chase.count, 0);
  }), 'The baked index buffers are active in the player shadow on the first frame');
  await page.locator('#view-palette').click();
  assert.equal(await page.locator('.sky-ramp').count(), 1);
  // A custom sky still has one elevation ramp, even with a legacy Away
  // gradient in the saved preset. Applying a new preset clears the edit.
  await page.locator('.sky-ramp input[type=color]').evaluate(input => {
    input.value = '#74bcee';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.ok(await page.evaluate(() => window.soar.picture.painted.uniforms.get('paintRamps').value.x > 0));
  await checkFrame();
  assert.equal(await specialized(), false, 'Pinned sky stops restore the general atmosphere shader');
  await page.locator('#view-general').click();
  assert.ok(await page.evaluate(() => {
    const { flyer, world, gunners, mechs, spiders, fey } = window.soar;
    return !!(gunners && mechs && spiders && fey && world.blocks.length > 5000 && flyer.mode === 'ground');
  }));
  // Hold the grid and pixel counts fixed for the optical comparisons.
  // At half resolution the starting roof can have fewer than 100 pixels
  // with majority direct sun, even when the palette is correct.
  const adaptive = page.locator('[aria-label="Adaptive resolution"]');
  const restoreAdaptive = await adaptive.isChecked();
  if (restoreAdaptive) await adaptive.evaluate(input => input.click());
  await checkFrame();
  // Compare the two distant-view thresholds in the running atmosphere pass.
  // The switch must update the bound uniform without changing optical rays.
  assert.deepEqual(await page.evaluate(async () => {
    const { picture, optimizations } = window.soar;
    const cutoff = picture.clouds.uniforms.get('distantViewCutoff');
    const { width, height } = picture.volume.target;
    const thresholds = [cutoff.value];
    for (const enabled of [false, true]) {
      optimizations.set('skipHiddenScenery', enabled);
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      if (!Object.values(picture.sky.fullscreenMaterial.uniforms).includes(cutoff)) throw Error('Missing distant view cutoff');
      if (picture.volume.target.width !== width || picture.volume.target.height !== height) throw Error('Cloud grid changed');
      thresholds.push(cutoff.value);
    }
    return thresholds;
  }), [0.995, 1, 0.995]);
  // Both paths must present one complete frame. The normal path fuses
  // scattering and tone mapping, while bloom needs the HDR light first.
  const initialBloom = await page.evaluate(() => window.soar.picture.glow.enabled);
  for (const on of [!initialBloom, initialBloom]) {
    await page.evaluate(on => window.soar.picture.setBloom(on), on);
    await checkFrame();
    assert.ok(await page.evaluate(on => {
      const { shafts, grade, glow, air, tone } = window.soar.picture;
      const passes = [shafts, glow, grade].filter(pass => pass.enabled);
      const effects = passes.flatMap(pass => pass.effects);
      return passes.length === (on ? 2 : 1) && effects[0] === air && effects.at(-1) === tone
        && effects.filter(effect => effect === air).length === 1;
    }, on));
  }
  // The material and the later light pass must see the same cached depth,
  // including the first frame after flying past the live shadow maps.
  assert.ok(await page.evaluate(() => {
    const { cityShadow, contact, cloudShadows, camera, shadowDir } = window.soar.picture;
    const { uniforms } = cityShadow;
    if (!uniforms.cityBakedOn.value || !uniforms.tCityBaked.value) return false;
    if (!Object.entries(uniforms).every(([name, u]) => contact.uniforms.get(name) === u)) return false;
    if (contact.uniforms.get('cityWideNormalBias').value !== cloudShadows.cityWide.shadow.normalBias) return false;
    const eye = camera.position.clone().set(6400, 500, 0);
    return !cityShadow.update(shadowDir, true, eye) && !cityShadow.update(shadowDir, true, camera.position);
  }), 'The skyline shadow map is complete and reusable across camera jumps');
  // Check the live material bindings. A missing array layer can leave
  // every roof black even though the WebGL shader still compiles.
  const building = await page.evaluate(() => {
    const { renderer, picture } = window.soar;
    let material;
    picture.scene.traverse(o => {
      if (material || !o.isInstancedMesh || !o.count) return;
      const uniforms = renderer.properties.get(o.material).uniforms;
      if (uniforms?.tCast) material = uniforms;
    });
    const tile = material?.tCast.value;
    if (!tile?.isDataArrayTexture || tile.image.depth !== 3 || !tile.generateMipmaps || !material.naturalLight.value) return false;
    if (material.tCanopy !== picture.canopy.uniforms.tCanopy
      || material.tPuff !== picture.clouds.uniforms.get('tPuff')) return false;
    // The contact pass must widen the same shadow as the roof, even
    // when a saved look changes the brush or the player moves.
    const contact = picture.contact.uniforms;
    for (const key of ['castCentre', 'soleLines', 'shadowBrushAmount', 'shadowBrushSoft']) {
      if (!material[key] || material[key] !== contact.get(key)) throw Error('Shadow mismatch for ' + key);
    }
    if (material.castCentre !== picture.clouds.uniforms.get('cloudHazePlayer')) return false;
    const { data, width, height } = tile.image;
    const stride = 4 * width * height;
    const bed = data.subarray(2 * stride);
    if (!bed.some((x, i) => i % 4 === 3 && x > 165) ||
        !bed.some((x, i) => i % 4 === 3 && x < 68) ||
        !bed.some((x, i) => i % 4 < 2 && Math.abs(x - 128) > 25)) return false;
    return [0, stride].every(offset => {
      const layer = data.subarray(offset, offset + stride);
      return layer.some((x, i) => i % 4 === 3 && x > 155)
        && layer.some((x, i) => i % 4 === 3 && x < 40)
        && layer.some((x, i) => i % 4 < 2 && Math.abs(x - 128) > 30);
    }) && material.brushwork === picture.clouds.uniforms.get('skyBrushwork');
  });
  assert.ok(building, 'Raised moss and both concrete layers have independent height and slopes');
  // Check *linked* programs even on GPUs with 32 texture units.
  // directionalShadowMap[0] counts twice when both cascades are active.
  const checkSurfaceSamplers = async () => {
    const counts = await page.evaluate(() => {
      const { renderer } = window.soar;
      const gl = renderer.getContext();
      const types = new Set([gl.SAMPLER_2D, gl.SAMPLER_2D_ARRAY, gl.SAMPLER_3D, gl.SAMPLER_CUBE,
        gl.SAMPLER_2D_SHADOW, gl.SAMPLER_2D_ARRAY_SHADOW, gl.SAMPLER_CUBE_SHADOW]);
      const counts = { city: [], fey: [], metal: [], props: [], garden: [] };
      let litFigure = false;
      for (const { program } of renderer.info.programs) {
        if (!program) continue;
        const active = name => gl.getUniformLocation(program, name) !== null;
        const surface = active('tCast') ? 'city' : active('tFeyPaint') ? 'fey'
          : active('tWeather') ? 'metal' : active('panelRoughness') ? 'props' : active('leafStroke') ? 'garden' : null;
        if (!surface) continue;
        if (surface === 'metal' && !active('panelRoughness')) throw Error('Missing roughness on weathered steel');
        // The ambient-only variant still samples tFeyPaint, but the
        // roughness lobe is compiled only under NUM_DIR_LIGHTS > 0.
        if (surface === 'fey' && active('directionalLights[0].color')) {
          litFigure = true;
          if (!active('feyRoughness')) throw Error('Missing roughness on a lit figure material');
        }
        let count = 0;
        const n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < n; i++) {
          const u = gl.getActiveUniform(program, i);
          if (types.has(u.type)) count += u.size;
        }
        counts[surface].push(count);
      }
      if (!litFigure) throw Error('Missing figure material with directional light');
      return counts;
    });
    for (const [surface, units] of Object.entries(counts)) {
      assert.ok(units.length, 'Missing visible ' + surface + ' material');
      assert.ok(Math.max(...units) <= 16, surface + ' exceeds WebGL 2 sampler budget: ' + units);
    }
  };
  await checkSurfaceSamplers();
  // The projections should use the same pigment data. A shifted mean
  // would change the preset light or tint as a surface recedes.
  const paint = await page.evaluate(() => {
    const { picture, renderer } = window.soar;
    const map = picture.air.uniforms.get('tShaftPaint').value;
    const amount = picture.clouds.uniforms.get('skyBrushwork');
    const bank = picture.volume.pass.fullscreenMaterial.uniforms;
    const wind = picture.scene.getObjectByName('Wind streaks').material.uniforms;
    const { root, wings } = window.soar.fey;
    const figure = new Set([wings.material]);
    root.traverse(o => {
      if (!o.isMesh) return;
      for (const m of [o.material].flat()) {
        if (m.defines?.CHARCOAL_PLAYER !== undefined) figure.add(m);
        else if (m.defines?.SOAR_FIGURE !== undefined) throw Error('Player lighting leaked to ' + o.name);
      }
    });
    let hair = false, face = false, cloth = false;
    for (const m of figure) {
      const uniforms = renderer.properties.get(m).uniforms;
      if (!m.stencilWrite || m.stencilRef !== wings.material.stencilRef ||
          m.defines?.SOAR_FIGURE === undefined || uniforms?.tFeyPaint?.value !== map ||
          uniforms.brushwork !== amount || uniforms.tCharcoal) return false;
      if (m.defines.CHARCOAL_HAIR !== undefined) hair = true;
      if (m.defines.SOAR_PORTRAIT !== undefined) face = uniforms.skin?.value === 1;
      if (uniforms.acrossWeave?.value === 1) cloth = true;
    }
    if (!hair || !face || !cloth || wings.material.defines.SOAR_SHAWL === undefined) return false;
    const edge = picture.dabs.stabilise.fullscreenMaterial.uniforms;
    if (edge.tEdgePaint.value !== map || edge.edgePlayer !== picture.clouds.uniforms.get('cloudHazePlayer') ||
        edge.tActors !== picture.cloudShadows.u('tActorMask')) return false;
    const contact = picture.contact.uniforms;
    if (contact.get('tActorMask') !== picture.cloudShadows.u('tActorMask') ||
        contact.get('sunWorld') !== picture.clouds.uniforms.get('sunWorld') ||
        contact.get('shadowStrength') !== picture.clouds.uniforms.get('hazeShadowStrength')) return false;
    // The ray march has no brush atlas. The separate colour join must
    // sample the raw bank, never the output of a previous join.
    const { target, paint: change, body } = picture.volume;
    const join = body.fullscreenMaterial.uniforms;
    const strokes = join.tStreaks.value;
    if (bank.tBankPaint || bank.tStreaks || strokes === map ||
        !strokes?.isDataTexture || !strokes.generateMipmaps ||
        !strokes.image.data.some((v, i) => i % 4 === 2 && v > 192) ||
        !strokes.image.data.some((v, i) => i % 4 === 3 && v < 115) ||
        join.ccViewInv !== bank.ccViewInv || join.ccProjInv !== bank.ccProjInv ||
        join.tCur.value !== target.textures[0] ||
        join.tCurDist.value !== target.textures[1] || join.tFront.value !== target.textures[2] ||
        join.skyBrushwork !== amount || picture.clouds.drawn.dist !== target.textures[1] ||
        picture.clouds.uniforms.get('tCloudNear').value !== target.textures[2] ||
        picture.clouds.basePigment.value !== change.texture ||
        !map.generateMipmaps ||
        wind.tWindPaint.value !== map || wind.windBrush !== amount ||
        bank.skyBrushwork !== amount || picture.air.uniforms.get('skyBrushwork') !== amount ||
        contact.get('brushwork') !== amount) return false;
    // Station pieces use the same pressure map as the shafts and walls.
    // Check the active batches rather than relying on a specific model.
    let bound = false, panels = 0;
    picture.scene.traverse(o => {
      if (!o.isInstancedMesh || !o.count) return;
      const uniforms = renderer.properties.get(o.material).uniforms;
      if (o.material.defines?.CHARCOAL_OUTPOST !== undefined && uniforms) {
        if (o.material.defines.SOAR_PANEL === undefined || uniforms.tActorBrush?.value !== map) {
          throw Error('Rooftop paint is missing on ' + o.name);
        }
        if (o.geometry.hasAttribute('edges') &&
            (!o.geometry.hasAttribute('oxidation') || uniforms.tWeather?.value !== picture.concrete.weather)) {
          throw Error('Missing steel sheet on ' + o.name);
        }
        panels++;
      }
      if (bound || !uniforms?.tCast || uniforms.brushwork !== amount) return;
      const weather = uniforms.tWeather.value;
      const { data } = map.image;
      bound = weather.isDataArrayTexture && weather.generateMipmaps && weather.image.depth === 3 &&
        data.every((v, i) => weather.image.data[data.length + i] === v);
    });
    const { data } = map.image;
    const sums = [0, 0, 0, 0];
    for (let i = 0; i < data.length; i++) sums[i % 4] += data[i];
    return bound && panels > 0 && sums.every(sum => Math.abs(sum * 4 / data.length - 128) < 1)
      && data.some(byte => byte < 70) && data.some(byte => byte > 185);
  });
  assert.ok(paint, 'Stone, metal, Fey, wind and light shafts share pigment. Cloud colour is mixed separately from its outer strokes.');
  const ambient = page.getByLabel('Ambient source', { exact: true });
  for (const look of ['Clear day', 'Last embers', 'Blue hour', 'Apricot sky']) {
    await page.locator('[aria-label="Style preset"]').selectOption(look, { force: true });
    await checkFrame();
    const matched = look === 'Apricot sky' || look === 'Last embers';
    assert.equal(await ambient.inputValue(), matched ? 'Gradient' : 'Atmosphere', look);
    assert.ok(await page.evaluate(() => {
      const { painted, clouds, shadowDir, sunDir } = window.soar.picture;
      const get = key => clouds.uniforms.get(key).value;
      if (sunDir.y > 0 && shadowDir.angleTo(sunDir) > 1e-5) return false;
      return get('paintOn') === 0 && painted.singlePalette.value && get('singlePalette')
        && get('paintRamps').x === 0 && get('paintRamps').y === 0
        && get('paintDirection').lengthSq() === 0 && get('paintAnti').equals(get('paintMid'))
        && get('directionalBuildings') === 0 && get('directionalClouds') === 0
        && get('awayBandCount') === 0 && get('awayBounceCount') === 0
        && get('hazeAwayCount') === -1 && get('cloudHazeTint').equals(get('awayHazeTint'));
    }), look);
  }
  // Exercise the actual incident light independent of the final strokes.
  // Keep the camera and meter fixed and restore the rig before presenting.
  assert.ok(await page.evaluate(() => {
    const { picture, renderer } = window.soar;
    const { camera, lighting, dabs, canopy, volume, air, contact, clouds, cloudShadows } = picture;
    const { cityWide: sun, cityNear: near } = cloudShadows;
    const sky = picture.scene.getObjectByProperty('isLightProbe', true);
    const prior = lighting.strength, brush = clouds.uniforms.get('skyBrushwork'), paint = brush.value;
    const measure = amount => {
      lighting.strength = amount;
      picture.light(sun, sky, 0, near);
      return [sun.intensity, clouds.uniforms.get('hazeFill').value.length(), picture.exposure];
    };
    try {
      brush.value = 0;
      const [beam, fill, exposure] = measure(0);
      const [key, ambient, same] = measure(1);
      // Apricot sky is just below the high-sun rolloff. Verify the
      // new key-to-fill balance independently of the stroke strength.
      if (key < 1.24 * beam || key > 1.28 * beam || ambient < 0.65 * fill ||
          ambient > 1.08 * fill || key * fill < 1.18 * beam * ambient || same !== exposure) return false;
    } finally {
      brush.value = paint;
      measure(prior);
    }
    const light = lighting.directionality;
    for (const name of ['cloudBounce', 'bounceColour', 'bounceTexture']) {
      const control = clouds.uniforms.get(name);
      if (!control || clouds.ballMat.uniforms[name] !== control ||
          volume.pass.fullscreenMaterial.uniforms[name] !== control) return false;
    }
    if (air.uniforms.get('lightFrame') !== canopy.uniforms.lightFrame) return false;
    if (camera.reversedDepth || canopy.visibility.keyShape !== light || contact.uniforms.get('keyShape') !== light ||
        volume.pass.fullscreenMaterial.uniforms.keyShape !== light || air.uniforms.get('keyShape') !== light) return false;
    const read = (target, attachment = 0) => {
      const data = new Uint16Array(target.width * target.height * 4);
      renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, data, undefined, attachment);
      return data;
    };
    // A bound but empty near layer silently disables the cloud wash
    // and bristles. Check for a dense, paintable face on Apricot sky.
    // The positive half-float range 0x3bd7–0x3c00 spans 98–100% opacity.
    const front = read(volume.target, 2);
    if (!front.some((coverage, i) => i % 4 === 1 && coverage >= 0x3bd7 && coverage <= 0x3c00
        && front[i - 1] > 0 && front[i + 2] > 0)) throw Error('Missing cloud brush coverage');
    if (clouds.uniforms.get('tAirLight') !== air.uniforms.get('tSunlight') ||
        clouds.uniforms.get('tAirLoss') !== air.uniforms.get('tExtinction')) return false;
    const field = read(dabs.map);
    const reference = read(dabs.map, 1);
    // The wisps draw reuses the opaque scene's render list. Catch a
    // plant guide collected too late, or rejected by the depth test.
    // A strong negative alpha marks a plant. A positive one loads oil.
    if (!dabs.plants.active.value ||
        !reference.some((a, i) => i % 4 === 3 && a > 0xb800 && field[i] > 0)) return false;
    // Apricot has both quiet cloud faces and raised contours. A weak
    // oil load alone can indicate thin mist, so also check pressure.
    // Half floats 0x3000 and 0x3800 represent 0.125 and 0.5.
    const cloud = i => i % 4 === 3 && field[i - 1] > 0x8000;
    // The display pass samples the oil channel with linear filtering.
    // Unloaded neighbours must fade to zero without exceeding full load.
    if (reference.some((a, i) => cloud(i) && (a > 0x3c00 || (field[i] === 0 && a !== 0)))) return false;
    if (!reference.some((a, i) => cloud(i) && a > 0 && a < 0x3000 && field[i] < 0x3800) ||
        !reference.some((a, i) => cloud(i) && a > 0x3800 && a < 0x8000 && field[i] > 0x3800)) return false;
    // Unloaded parts of cloud and stone keep their own colour.
    // Exclude the figure and props by testing only distant solids.
    // Binary16 limits exclude open sky at -15000 and stone within 42 metres.
    let quietCloud = 0, quietStone = 0, cloudPixels = 0;
    for (let i = 3; i < field.length; i += 4) {
      const z = field[i - 1];
      if (z > 0x8000 && z < 0xf300) cloudPixels++;
      if (field[i] !== 0) continue;
      if (z > 0x8000 && z < 0xf300) quietCloud++;
      if (z > 0x5140 && z < 0x7c00) quietStone++;
    }
    if (quietCloud < Math.max(32, 0.60 * cloudPixels) || quietStone < 32) return false;
    const fine = read(dabs.layers[1].state);
    // The rooftop contains both the character and the garden at close
    // range. Check for masked pixels and loaded brush centres inside
    // eleven metres (0x4980 in half float). A distance fade would leave
    // both the figure and flowers with little or no coverage.
    const nearPixel = (v, i) => i % 4 === 2 && v > 0 && v < 0x4980;
    if (!field.some((v, i) => nearPixel(v, i) && field[i + 1] > 0x3b00) ||
        !field.some((v, i) => nearPixel(v, i) && field[i + 1] === 0)) return false;
    // Far towers carry marks longer than a unit in at least one
    // direction. Even a flat patch of stone near the camera must
    // stay below that size. 0x3c00 encodes 1, 0x6400 encodes 1024 m.
    const longest = i => Math.max(field[i - 2] & 0x7fff, field[i - 1] & 0x7fff);
    if (field.some((z, i) => nearPixel(z, i) && longest(i) >= 0x3c00) ||
        !field.some((z, i) => i % 4 === 2 && z > 0x6400 && z < 0x8000 && longest(i) > 0x3c00)) return false;
    // Half-float signs separate sky and world. Zero alpha in the fine layer
    // leaves a low-error area at the first, broad brush size.
    return field.every(v => (v & 0x7c00) !== 0x7c00)
      && field.some((v, i) => i % 4 === 2 && v > 0x8000)
      && field.some((v, i) => i % 4 === 2 && v > 0 && v < 0x8000)
      && fine.some((v, i) => i % 4 === 3 && v > 0x3400)
      && fine.some((v, i) => i % 4 === 3 && v === 0);
  }), 'The stronger key holds exposure with Brushwork off. Strokes follow plants, carry oil on clouds, grow on far towers and protect the player.');
  // Both sides of the front fold must see the same pigment and light.
  // A quarter turn verifies that the cloth is visible and textured.
  const cloth = await page.evaluate(() => {
    const { fey, picture, renderer } = window.soar;
    const uv = fey.wings.geometry.getAttribute('uv'), saved = uv.array.slice();
    const gl = renderer.getContext();
    const sample = offset => {
      for (let i = 0; i < uv.count; i++) uv.setX(i, saved[2 * i] + offset);
      uv.needsUpdate = true;
      picture.dabs.invalidate();
      picture.render(0);
      const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
      const pixels = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return pixels;
    };
    try {
      const original = sample(0);
      const mask = new Uint8Array(original.length);
      const actors = picture.cloudShadows.u('tActorMask').value.renderTarget;
      renderer.readRenderTargetPixels(actors, 0, 0, actors.width, actors.height, mask);
      const changes = test => {
        let n = 0;
        for (let i = 0; i < test.length; i += 4) {
          // Blue alone marks foliage. Only the cyan samples belong to Fey.
          if (mask[i + 1] !== 255 || mask[i + 2] !== 255) continue;
          for (let c = i; c < i + 3; c++) {
            if (Math.abs(test[c] - original[c]) > 5) { n++; break; }
          }
        }
        return n;
      };
      return { turn: changes(sample(1)), quarter: changes(sample(0.25)), error: gl.getError() };
    } finally {
      uv.array.set(saved);
      uv.needsUpdate = true;
      picture.dabs.invalidate();
      picture.render(0);
    }
  });
  assert.ok(!cloth.error && cloth.quarter > 30 && cloth.turn < 0.05 * cloth.quarter,
    `The wrap should repeat after a whole turn, got ${JSON.stringify(cloth)}`);
  // Flight changes the field of view continuously. Verify that zoom
  // reuses a distinct target and a camera cut drops the old colour.
  assert.ok(await page.evaluate(() => {
    const { camera, picture, renderer } = window.soar;
    const { dabs, targets } = picture;
    const pose = camera.quaternion.clone(), fov = camera.fov;
    const read = (target, attachment) => {
      const pixels = new Uint16Array(target.width * target.height * 4);
      renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels, undefined, attachment);
      return pixels;
    };
    const half = bits => {
      const exp = bits >> 10 & 31;
      const n = exp ? (1 + (bits & 1023) / 1024) * 2 ** (exp - 15) : (bits & 1023) * 2 ** -24;
      return bits & 0x8000 ? -n : n;
    };
    try {
      dabs.invalidate();
      // Isolate the contour on identical pixels. Render the same input
      // twice before postprocessing reuses it, with no temporal history.
      const pass = dabs.stabilise, draw = pass.render;
      const { pressure, tActors } = pass.fullscreenMaterial.uniforms;
      let plain;
      pass.render = function (r, input, output) {
        const strength = pressure.value;
        try {
          pressure.value = 0;
          draw.call(this, r, input, output);
          plain = read(output, 0);
        } finally {
          pressure.value = strength;
        }
        draw.call(this, r, input, output);
      };
      try { picture.render(0); } finally { pass.render = draw; }
      const { width, height } = targets.history;
      const mask = new Uint8Array(width * height * 4);
      renderer.readRenderTargetPixels(tActors.value.renderTarget, 0, 0, width, height, mask);
      const painted = read(targets.history, 0);
      // The rooftop must include both kinds of blue sample. A folded leaf
      // can overlap the cape, so crossing only the blue channel would miss
      // their shared edge and count the edge of a plant as the player.
      const figure = i => mask[i + 1] === 255 && mask[i + 2] === 255;
      if (!mask.some((b, i) => i % 4 === 2 && b === 255 && mask[i - 1] === 0))
        throw Error('No garden samples in the rooftop mask');
      let inside = false;
      for (let i = 4; i < mask.length; i += 4) {
        if ((i / 4) % width === 0 || figure(i) === figure(i - 4)) continue;
        const fey = figure(i) ? i : i - 4;
        const other = figure(i) ? i - 4 : i;
        for (let c = 0; c < 3; c++) {
          inside ||= Math.abs(half(plain[fey + c]) - half(painted[fey + c])) > 0.01;
          if (plain[other + c] !== painted[other + c]) throw Error('Brush escaped Fey’s silhouette');
        }
      }
      if (!inside) throw Error('Missing stroke on Fey’s silhouette');
      // A distant wall must hold a narrow edge. Draw the same depth
      // step with a constant fill, then a four-pixel colour transition.
      // The flat fill must stay quiet. On the transition the brush
      // should vary along the contour and keep the two sides distinct.
      const u = pass.fullscreenMaterial.uniforms;
      const saved = Object.fromEntries(['tActors', 'tGuide', 'tOpaque', 'inputBuffer', 'pixel', 'invSize', 'pressure', 'reset']
        .map(k => [k, u[k].value]));
      const priorTarget = renderer.getRenderTarget(), gl = renderer.getContext();
      const depth = renderer.state.buffers.depth, reversed = depth.getReversed();
      const buffers = Array.from({ length: 4 }, () => targets.history.clone());
      const [source, result, blank, wall] = buffers;
      const fill = (target, x, rgba, columns = 96 - x) => {
        target.scissorTest = true;
        target.scissor.set(x, 0, columns, 64);
        renderer.setRenderTarget(target);
        gl.clearBufferfv(gl.COLOR, 0, new Float32Array(rgba));
        renderer.setRenderTarget(null);
      };
      try {
        depth.setReversed(!!picture.worldCamera);
        for (const target of buffers) target.setSize(96, 64);
        // Depth probes must select a side of the boundary just as in flight.
        wall.texture.minFilter = saved.tGuide.minFilter;
        wall.texture.magFilter = saved.tGuide.magFilter;
        fill(blank, 0, [0, 0, 0, 0]);
        fill(wall, 0, [0, 0, 850, 0]);
        fill(wall, 48, [0, 0, -15000, 0]);
        u.tActors.value = blank.texture;
        u.tGuide.value = wall.texture;
        u.reset.value = true;
        u.pixel.value = u.invSize.value = saved.pixel.clone().set(1 / 96, 1 / 64);
        pressure.value = 0.8;
        fill(source, 0, [0.25, 0.25, 0.25, 1]);
        pass.render(renderer, source, result);
        if (read(result, 0).some((v, i) => i % 4 !== 3 && v !== 0x3400))
          throw Error('The skyline brush marked a constant colour');
        for (let x = 46; x < 50; x++) {
          const v = 0.25 + (x - 45) / 8;
          fill(source, x, [v, v, v, 1]);
        }
        pass.render(renderer, source, result);
        const ramp = read(result, 0);
        const column = x => Array.from({ length: 64 }, (_, y) => half(ramp[4 * (96 * y + x)]));
        const mean = x => column(x).reduce((s, v) => s + v / 64, 0);
        const rim = column(47);
        if (mean(49) - mean(46) < 0.36 || Math.max(...rim) - Math.min(...rim) < 0.01)
          throw Error('Lost the narrow, broken edge of a distant building');

        // Put the resolved depth in red. Hold the coarse guide in blue
        // fixed so only the figure's own distance can change its width.
        u.tOpaque.value = wall.texture;
        const placeFigure = (distance, x = 0, columns = 96 - x) => {
          const p = camera.projectionMatrix.elements;
          const z = renderer.capabilities.logarithmicDepthBuffer
            ? Math.log2(1 + distance) / u.logFar.value
            : 0.5 * (1 - p[10] + p[14] / distance);
          fill(wall, x, [depth.getReversed() ? 1 - z : z, 0, 0.5, 0], columns);
        };
        // Put two legs 6 cm in front of the hide. Reuse the shared actor
        // mask and draw the lighting shader without rebuilding the stencil.
        const light = picture.illumination, material = light.fullscreenMaterial;
        const input = material.uniforms.inputBuffer.value, opaque = material.depthBuffer;
        const joints = picture.contact.uniforms.get('riderJoints'), savedJoints = joints.value;
        try {
          joints.value = new Float32Array(savedJoints.length);
          placeFigure(2);
          const legs = [48, 50];
          for (const x of legs) placeFigure(1.94, x, 1);
          fill(source, 0, [0.25, 0.25, 0.25, 1]);
          material.setSize(96, 64);
          material.depthBuffer = wall.texture;
          material.inputBuffer = source.texture;
          const shade = (receiver, blocker) => {
            fill(blank, 0, receiver);
            for (const x of legs) fill(blank, x, blocker, 1);
            renderer.setRenderTarget(result);
            renderer.render(light.scene, light.camera);
            return read(result, 0);
          };
          const hide = [1, 1, 1, 1], rider = [0, 1, 1, 1], prop = [0, 1, 0, 1];
          const ground = shade(prop, rider), mounted = shade(hide, rider), fold = shade(hide, hide);
          // Check the wide taps on the left and the nearest neighbours
          // in the gap. Keep folds in the hide without tracing the legs.
          for (const x of [45, 46, 49]) {
            const i = 4 * (32 * 96 + x);
            if (mounted[i] !== ground[i] || mounted[i] === fold[i])
              throw Error('Rider outline or missing self-shading on the walrus');
          }
          // Hold the same silhouette and bring a posed joint to the hide.
          // Its contact should fade gradually and retain the local colour.
          const centre = camera.position.clone().set(0, 0, -1.92).applyMatrix4(camera.matrixWorld);
          const point = [...centre.toArray(), 0.08];
          for (let i = 0; i < savedJoints.length; i += 4) joints.value.set(point, i);
          const contact = shade(hide, rider);
          const lightAt = x => {
            const i = 4 * (32 * 96 + x);
            return half(contact[i]) / half(mounted[i]);
          };
          if (!(0.3 < lightAt(47) && lightAt(47) < lightAt(45) && lightAt(45) < lightAt(43)
              && lightAt(43) < 1 && lightAt(37) === 1)) throw Error('Lost the soft rider contact');
        } finally {
          joints.value = savedJoints;
          material.setSize(width, height);
          material.depthBuffer = opaque;
          material.inputBuffer = input;
        }
        // Isolate pencil colour from antialiasing on both figure masks.
        // Include a shadowed flipper against sky. Tints of equal
        // lightness alone cannot detect a dark rim on that boundary.
        placeFigure(0.5);
        for (const npc of [0, 1]) {
          // The tusk tip is one pixel wide, exposed on both sides.
          const start = npc ? 47 : 0;
          if (npc) fill(blank, 0, [0, 0, 0, 0]);
          fill(blank, start, [npc, 1, 1, 1]);
          fill(blank, 48, [0, 0, 0, 0]);
          const grey = [0.5, 0.5, 0.5, 1];
          const shade = [0.1875, 0.0625, 0.0625, 1], sky = [0.625, 0.8125, 1, 1];
          for (const [body, background] of [
            [grey, grey], [grey, [0.125, 0.5, 0.875, 1]], [grey, [0.875, 0.5, 0.125, 1]],
            [shade, sky], [sky, shade],
          ]) {
            const flat = body.every((v, c) => v === background[c]);
            if (npc) fill(source, 0, background);
            fill(source, start, body);
            fill(source, 48, background);
            pressure.value = 0;
            pass.render(renderer, source, result);
            const base = read(result, 0);
            pressure.value = 0.8;
            pass.render(renderer, source, result);
            const stroke = read(result, 0);
            for (let i = 0; i < stroke.length; i += 4) {
              const x = (i / 4) % 96;
              if (flat || x < start || x < 46 || x >= 48) {
                for (let c = 0; c < 3; c++)
                  if (stroke[i + c] !== base[i + c])
                    throw Error('Contour painted flat colour or left the figure edge at x=' + x);
                continue;
              }
              // The pencil must move all three channels toward the
              // sampled scene colour by the same fraction.
              const red = half(base[i]);
              const amount = (half(stroke[i]) - red) / (background[0] - red);
              const blue = half(stroke[i + 2]) - half(base[i + 2]);
              if (!(amount >= 0 && amount <= 1) || (x === 47 && Math.abs(blue) < 0.08))
                throw Error('Missing surrounding colour in the pencil core at row ' + Math.floor(i / (96 * 4)));
              for (let c = 1; c < 3; c++) {
                const from = half(base[i + c]);
                if (Math.abs(half(stroke[i + c]) - from - amount * (background[c] - from)) > 0.002)
                  throw Error('Pencil changed the hue or brightness of the surrounding paint');
              }
            }
          }
        }
        // The stencil can end one pixel before multisample coverage.
        // Stepping over this quarter-lit pixel to pick up bright sky
        // must not leave a darker stripe outside the pencil.
        fill(blank, 0, [0, 1, 1, 1]);
        fill(blank, 48, [0, 0, 0, 0]);
        fill(source, 0, [0.125, 0.125, 0.125, 1]);
        fill(source, 48, [0.25, 0.25, 0.25, 1]);
        fill(source, 49, [0.625, 0.625, 0.625, 1]);
        pass.render(renderer, source, result);
        const fringe = read(result, 0);
        for (let y = 0; y < 64; y++) {
          const i = 4 * (96 * y + 47);
          if (half(fringe[i]) < 0.18 || half(fringe[i]) > half(fringe[i + 4]) + 0.002)
            throw Error('Pencil broke the antialiased transition to the sky');
        }
        // A fixed, straight silhouette isolates line weight from the
        // changing circumference of a figure moving away from the camera.
        fill(source, 0, [0.5, 0.5, 0.5, 1]);
        fill(source, 48, [0.875, 0.5, 0.125, 1]);
        pressure.value = 0;
        pass.render(renderer, source, result);
        const bare = read(result, 0);
        pressure.value = 0.8;
        const lineWeight = distance => {
          placeFigure(distance);
          pass.render(renderer, source, result);
          const stroke = read(result, 0);
          let weight = 0;
          for (let i = 0; i < stroke.length; i += 4)
            if ((i / 4) % 96 < 48) weight += half(stroke[i]) - half(bare[i]);
          return weight;
        };
        const near = lineWeight(0.2), chase = lineWeight(0.6), far = lineWeight(1.2);
        if (!(near > chase * 1.15 && chase > far * 1.15 && far > 0))
          throw Error('Figure stroke did not narrow with distance: ' + [near, chase, far]);
      } finally {
        for (const [k, value] of Object.entries(saved)) u[k].value = value;
        depth.setReversed(reversed);
        renderer.setRenderTarget(priorTarget);
        for (const target of buffers) target.dispose();
      }
      const directions = dabs.layers.map(layer => read(layer.state, 1));
      const prior = targets.history;
      const guide = dabs.map.textures[0];
      const oil = pass.fullscreenMaterial.uniforms.tRef;
      if (oil.value !== dabs.map.textures[1]) return false;
      camera.fov += 0.35;
      camera.updateProjectionMatrix();
      picture.render(0);
      if (dabs.lastPaint.value !== prior.texture || dabs.lastGuide.value !== guide ||
          oil.value !== dabs.map.textures[1] ||
          targets.history === prior || dabs.map.textures[0] === guide ||
          targets.history === targets.a || targets.history === targets.b) return false;
      // The zoom moves centres across the half-size guide. A surviving
      // mark must keep its signed direction. A new one starts unloaded.
      for (const [index, layer] of dabs.layers.entries()) {
        const old = directions[index], brush = read(layer.state, 1);
        const state = read(layer.state, 0), ink = read(layer.state, 2);
        if ([state, brush, ink].some(data => data.some(v => (v & 0x7c00) === 0x7c00))) return false;
        // Empty sites deliberately skip colour and direction history.
        // Count survival among previously loaded strokes only.
        let kept = 0, loaded = 0;
        for (let i = 0; i < brush.length; i += 4) {
          if (old[i + 3] === 0x3c00 && old[i + 2] > 0x2400) loaded++;
          if (brush[i + 3] === 0) {
            if (state[i + 3] !== 0) return false;
            continue;
          }
          if (old[i + 3] === 0) {
            if (brush[i + 3] !== 0x3400) return false; // first quarter of fade-in
            continue;
          }
          if (brush[i + 3] !== 0x3c00 ||
              half(old[i]) * half(brush[i]) + half(old[i+1]) * half(brush[i+1]) < -0.001) return false;
          if (old[i + 2] > 0x2400) kept++;
        }
        if (loaded === 0 || kept < 0.75 * loaded) return false;
      }
      // A short pan softens the detail boost without changing history.
      camera.rotateY(0.01);
      camera.updateMatrixWorld();
      picture.render(0);
      if (dabs.travel.x <= 1 || dabs.travel.y !== 0 || !dabs.lastPaint.value) return false;
      camera.rotateY(Math.PI / 2);
      camera.updateMatrixWorld();
      picture.render(0);
      return dabs.travel.lengthSq() === 0 && dabs.lastPaint.value === null && dabs.lastGuide.value === null &&
        renderer.getContext().getError() === 0;
    } finally {
      camera.fov = fov;
      camera.quaternion.copy(pose);
      camera.updateMatrixWorld();
      camera.updateProjectionMatrix();
      dabs.invalidate();
      picture.render(0);
    }
  }), 'Keep brush direction through flight zoom, fade in new marks and discard colour history at camera cuts');
  // The environment is sampled asynchronously. Its upper hemisphere
  // must vary in azimuth, even when the camera looks straight ahead.
  await page.waitForFunction(() => {
    const env = window.soar.picture.environment;
    return env.valid && !env.pending;
  });
  assert.ok(await page.evaluate(() => {
    const { environment, painted, clouds, scene } = window.soar.picture;
    const c = environment.sh.coefficients;
    const applied = scene.children.find(light => light.isLightProbe).sh.coefficients;
    return painted.uniforms.get('paintOn').value === 0
      && clouds.uniforms.get('tSkyView').value === environment.texture.value
      && c.every(v => v.toArray().every(Number.isFinite))
      && applied[2].lengthSq() + applied[3].lengthSq() > 1e-8
      && c[2].lengthSq() + c[3].lengthSq() > 1e-8;
  }), 'The measured sky remains directional in the gradient actually lighting the scene');
  assert.ok(await page.evaluate(() => {
    const { environment, aerial } = window.soar.picture;
    const { width, height } = environment.texture.value.image;
    const data = new Uint16Array(4 * width * height);
    window.soar.renderer.readRenderTargetPixels(environment.target, 0, 0, width, height, data);
    // Test-only reference. The live renderer should have no CPU copy of
    // these pixels. Compare every measured channel before meter scaling.
    if (!environment.worker || environment.samples) throw Error('Sky probe fell back to the render thread');
    const gpu = environment.measured.clone();
    environment.project(data);
    const actual = gpu.toArray(), expected = environment.measured.toArray();
    const scale = Math.max(...expected.map(Math.abs));
    const error = Math.max(...actual.map((v, i) => Math.abs(v - expected[i])));
    if (error > 0.0001 * scale) throw Error('Sky projection mismatch ' + error / scale);
    // Compare positive half-float channels by their bit patterns. Apricot
    // should have a warm horizon and a blue sky overhead in the same map.
    const horizon = 4 * Math.floor(width / 2);
    const zenith = horizon + 4 * width * (height - 1);
    return data[horizon] > data[horizon + 2] && data[zenith] < data[zenith + 2]
      && ['lowExtinctionRGB', 'highExtinctionRGB'].every(key =>
        aerial.uniforms.get(key).value === environment.material.uniforms[key].value);
  }), 'The sky, haze and skylight share the Apricot horizon and upper sky');
  assert.ok(await page.evaluate(() => {
    const { renderer, picture: { environment, aerial, camera, clouds, sunDir } } = window.soar;
    const offset = clouds.uniforms.get('skyAzimuth');
    const revision = environment.revision;
    const direction = sunDir.clone(), up = direction.clone().set(0, 1, 0);
    // No frame boundary between changes. A new GPU read would not have
    // time to complete, and all subsequent angles would lose the probe.
    for (let i = 1; i <= 36; ++i) {
      direction.copy(sunDir).applyAxisAngle(up, i * Math.PI / 18);
      environment.update(renderer, camera, aerial, direction);
      const c = environment.sh.coefficients;
      const azimuth = Math.atan2(direction.z, direction.x);
      const light = Math.atan2(c[2].y, c[3].y);
      if (!environment.valid || environment.revision !== revision
        || offset.value !== azimuth || Math.cos(light - azimuth) < 0.9999) return false;
    }
    environment.update(renderer, camera, aerial, sunDir);
    return true;
  }), 'Skylight and atmospheric haze turn with the sun without another readback');
  assert.ok(await page.evaluate(() => {
    const get = key => window.soar.picture.clouds.uniforms.get(key).value;
    const sun = get('hazeBeam'), top = get('hazeFill'), ground = get('hazeBelow');
    return sun.x > sun.y && sun.y > sun.z && top.z > top.x && ground.x > ground.z;
  }), 'Apricot sky defaults to golden sunlight, lavender skylight and warm ground bounce');
  const swatch = (label, value) => page.getByLabel(label, { exact: true }).evaluate((input, hex) => {
    input.value = hex;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
  await swatch('Light colour', '#ff0000');
  await swatch('Sky tint', '#ccccff');
  await swatch('Sky colour', '#6699ff');
  await swatch('Equator colour', '#7090aa');
  await swatch('Ground colour', '#ff9966');
  await checkFrame();
  assert.ok(await page.evaluate(() => {
    const { picture } = window.soar;
    const u = key => picture.clouds.uniforms.get(key).value;
    const sun = u('hazeBeam'), top = u('hazeFill'), ground = u('hazeBelow');
    return sun.x > 0 && sun.y === 0 && sun.z === 0 && top.z > top.x && ground.x > ground.z
      && u('atmosphereTint').z > u('atmosphereTint').x;
  }), 'Sun filter, sky tint, upper light and ground light reach the atmosphere');
  const code = await page.evaluate(async () => {
    const { settingsCode } = await import('/src/share.ts');
    return settingsCode(JSON.parse(localStorage.getItem('soar.options')), true);
  });
  await ambient.selectOption('Colour', { force: true });
  await swatch('Ambient colour', '#abcdef');
  await checkFrame();
  assert.ok(await page.evaluate(() => {
    const u = window.soar.picture.clouds.uniforms;
    return u.get('hazeFill').value.distanceTo(u.get('hazeBelow').value) < 1e-6;
  }), 'Uniform ambient light reaches all directions');
  await page.evaluate(code => { location.hash = 'settings=' + code; }, code);
  await page.locator('.share-preview:not([hidden])').waitFor({ timeout: 60_000 });
  assert.equal(await ambient.inputValue(), 'Gradient');
  assert.equal(await page.getByLabel('Equator colour', { exact: true }).inputValue(), '#7090aa');
  await page.locator('.share-actions button').filter({ hasText: 'Revert' }).click();
  assert.equal(await ambient.inputValue(), 'Colour');
  await page.getByRole('button', { name: 'Reset environment lighting' }).click();
  assert.equal(await ambient.inputValue(), 'Atmosphere');
  assert.equal(await page.getByLabel('Light colour', { exact: true }).inputValue(), '#ffffff');
  await checkFrame();
  const sampleDeckLight = () => page.evaluate(() => {
    const p = window.soar.picture;
    return { light: p.clouds.uniforms.get('hazeBelow').value.toArray(), reference: p.groundIrradiance };
  });
  const white = await sampleDeckLight();
  await swatch('Light colour', '#ff0000');
  await checkFrame();
  const red = await sampleDeckLight();
  assert.ok(red.light[1] < white.light[1] && red.light[2] < white.light[2]
    && Math.abs(red.light[0] - white.light[0]) < 0.001 && Math.abs(red.reference - white.reference) < 0.001,
    'Automatic deck bounce follows the solar filter without moving the meter');
  await swatch('Light colour', '#ffffff');
  await checkFrame();
  // The volume must respond to changes in the two sunlit palette stops
  // without changing the geometry or opacity of the cloud.
  assert.ok(await page.evaluate(() => {
    const { renderer, picture: { clouds } } = window.soar;
    const read = () => {
      clouds.prepare(renderer, 0);
      const target = clouds.drawn.dist.renderTarget;
      const data = new Uint16Array(target.width * target.height * 4);
      renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, data);
      return data;
    };
    const original = read();
    const ramp = clouds.toon.ramp;
    const saved = ramp.map(c => c.clone());
    try {
      ramp[2].setScalar(0);
      ramp[3].setScalar(0);
      const changed = read();
      return original.some((x, i) => i % 4 === 0 && x > changed[i] + 80)
        && original.every((x, i) => i % 4 !== 3 || x === changed[i]);
    } finally {
      ramp.forEach((c, i) => c.copy(saved[i]));
      clouds.prepare(renderer, 0);
    }
  }), 'Cloud palette changes affect radiance and preserve opacity');
  // Hold the marched textures and opaque input fixed. Isolate the
  // surfaces from the distant cloud sea, which also uses the ramp.
  assert.ok(await page.evaluate(() => {
    const { renderer, picture } = window.soar;
    const { targets, sky, clouds } = picture;
    const { world, a, b } = targets;
    const read = target => {
      const data = new Uint16Array(target.width * target.height * 4);
      renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, data);
      return data;
    };
    const sea = clouds.uniforms.get('seaOn'), distant = sea.value;
    const range = clouds.uniforms.get('shadowSkyRange').value, savedRange = range.clone();
    const [deep, , , crest] = clouds.toon.ramp;
    const shadeColour = deep.clone(), sunColour = crest.clone();
    const previous = renderer.getRenderTarget();
    const depth = renderer.state.buffers.depth, reversed = depth.getReversed();
    try {
      // Match RasterScene's world pass so distant walls have their true depth.
      if (picture.worldCamera) depth.setReversed(true);
      targets.drawWorld(renderer, picture.scene, picture.worldCamera ?? picture.camera);
      picture.illumination.render(renderer, world, a, 0);
      const surface = read(a);
      sea.value = false;
      const sample = (stop, red) => {
        const power = Math.max(stop.r, stop.g, stop.b);
        stop.setRGB(red ? power : 0, 0, red ? 0 : power);
        sky.render(renderer, a, b, 0);
        return read(b);
      };
      // Move only the fade. Shaded walls must pick up the cloud shadow
      // swatch at distance, even with the clear sky held fixed.
      range.set(0, 1, 19980, 20000);
      const localRed = sample(deep, true), localBlue = sample(deep, false);
      range.set(0, 1, 0, 20);
      const red = sample(deep, true), blue = sample(deep, false);
      range.copy(savedRange);
      deep.copy(shadeColour);
      const warm = sample(crest, true), cool = sample(crest, false);
      const same = (x, y, i) => x[i] === y[i] && x[i + 1] === y[i + 1] && x[i + 2] === y[i + 2];
      let shaded = 0, lit = 0, protectedLit = 0;
      for (let i = 0; i < surface.length; i += 4) {
        // Half-float 0.75 means at least half direct light.
        if (surface[i + 3] >= 0x3a00) {
          if (!same(localRed, red, i) || !same(localBlue, blue, i)) return false;
          protectedLit++;
        }
        // Half-float 0.5 marks a fully covered pixel with no direct sun.
        if (surface[i + 3] === 0x3800) {
          if (!same(warm, cool, i)) return false;
          if (same(localRed, localBlue, i) && red[i] > blue[i] + 4 && blue[i + 2] > red[i + 2] + 4) shaded++;
        } else if (surface[i + 3] > 0x3800 && warm[i] > cool[i] + 4 && cool[i + 2] > warm[i + 2] + 4) lit++;
      }
      return shaded > 100 && lit > 100 && protectedLit > 100;
    } finally {
      range.copy(savedRange);
      deep.copy(shadeColour);
      crest.copy(sunColour);
      sea.value = distant;
      depth.setReversed(reversed);
      renderer.setRenderTarget(previous);
    }
  }), 'Distance tint and the deep stop colour mesh shadows while the crest colours sunlit surfaces');
  // The cloud field is integrated along the view ray. Thinning it must
  // transmit more light at wispy edges without moving the camera.
  const cloud = await page.evaluate(() => {
    const { renderer, picture } = window.soar;
    const { clouds } = picture;
    const density = clouds.uniforms.get('densityScale');
    const paint = clouds.uniforms.get('skyBrushwork');
    const brushwork = paint.value;
    const prior = density.value;
    const read = (attachment = 1, target = clouds.drawn.dist.renderTarget) => {
      const { width, height } = target;
      const data = new Uint16Array(width * height * 4);
      renderer.readRenderTargetPixels(target, 0, 0, width, height, data, undefined, attachment);
      return data;
    };
    const full = read();
    const shifts = () => read(0, picture.volume.paint);
    const source = read(0), front = read(2), original = shifts();
    // The lighting of a whole ridge can change the colour and the shadow
    // fraction. It must preserve the geometry at every cloud contact.
    const deck = clouds.uniforms.get('seaOn');
    const enabled = deck.value;
    try {
      deck.value = false;
      clouds.prepare(renderer, 0);
      const separate = read(0);
      if (!separate.some((v, i) => i % 4 !== 3 && Math.abs(v - source[i]) > 32))
        throw Error('The low cloud deck did not respond to the height map');
      if (separate.some((v, i) => i % 4 === 3 && v !== source[i]) ||
          read().some((v, i) => i % 4 !== 2 && v !== full[i]) || read(2).some((v, i) => v !== front[i]))
        throw Error('Lighting the low cloud deck changed its shape');
    } finally {
      deck.value = enabled;
      clouds.prepare(renderer, 0);
    }
    let joins = 0, quiet = 0;
    for (let i = 0; i < original.length; i += 4) {
      // Signed binary16 deltas. Either sign of zero leaves the colour alone.
      if ((original[i] | original[i + 1] | original[i + 2]) & 0x7fff) joins++;
      else quiet++;
    }
    if (original.some(v => (v & 0x7c00) === 0x7c00)) throw Error('Invalid paint');
    // Vary just the paint origin, keeping illumination, geometry and
    // camera fixed. Restore the original seed after a different one.
    // A frame counter, new random sample or history read fails the replay.
    const baked = clouds.field.baked;
    const seed = baked.paintSeed;
    const position = picture.camera.position.clone();
    if (!Number.isInteger(seed)) throw Error('Missing baked paint seed');
    try {
      baked.paintSeed = (seed ^ 0x36a2f15b) >>> 0;
      clouds.prepare(renderer, 0);
      const changed = shifts();
      if (!changed.some((v, i) => i % 4 !== 3 && v !== original[i] && (v & 0x7fff) > 0x1400))
        throw Error('Changing the cloud seed did not move the strokes');
      if (read(0).some((v, i) => v !== source[i]) || read().some((v, i) => v !== full[i]) ||
          read(2).some((v, i) => v !== front[i]))
        throw Error('Changing the paint seed changed the volume');
      // Leave the viewpoint, so the repeat also catches any history
      // from another position leaking into the paint coordinates.
      baked.paintSeed = seed;
      picture.camera.translateZ(-53);
      clouds.prepare(renderer, 0);
      if (!read().some((v, i) => v !== full[i])) throw Error('Cloud view did not move with the camera');
    } finally {
      baked.paintSeed = seed;
      picture.camera.position.copy(position);
      clouds.prepare(renderer, 0);
    }
    if (shifts().some((v, i) => v !== original[i]) || read().some((v, i) => v !== full[i]))
      throw Error('Same seed and position failed to reproduce the cloud');
    const brush = picture.canopy.uniforms.tPuffSoft;
    const pressure = brush.value;
    const version = pressure.version;
    try {
      // Hold the shape and lighting fixed. Removing per-puff softness
      // should change the feathering while leaving solid cores intact.
      const firm = pressure.clone();
      firm.source = new pressure.source.constructor({ ...pressure.image, data: new Uint8Array(pressure.image.data.length) });
      firm.needsUpdate = true;
      brush.value = firm;
      let hard;
      try {
        clouds.prepare(renderer, 0);
        hard = read();
      } finally {
        brush.value = pressure;
        firm.dispose();
      }
      let feathered = 0, cores = 0;
      for (let i = 3; i < full.length; i += 4) {
        if (full[i] > 0x3000 && full[i] < 0x3b00 && Math.abs(hard[i] - full[i]) > 16) feathered++;
        if (full[i] > 0x3bf0 && hard[i] > 0x3bf0) cores++;
      }
      paint.value = 0;
      clouds.prepare(renderer, 0);
      const plain = read();
      if (shifts().some(v => v & 0x7fff)) throw Error('Paint remained after disabling the brush');
      // Turning off paint can no longer change the shape or parallax.
      const stable = full.every((v, i) => i % 4 === 2 || v === plain[i]);
      paint.value = brushwork;
      density.value = prior * 0.25;
      clouds.prepare(renderer, 0);
      const thin = read();
      let wisps = 0, thick = 0, transmitted = 0, invalid = 0;
      for (let i = 0; i < full.length; i += 4) {
        const alpha = full[i + 3];
        if (alpha > 0x3000 && alpha < 0x3b00) wisps++;
        if (alpha > 0x3b00) thick++;
        if (thin[i + 3] + 64 < alpha) transmitted++;
        if (alpha > 0x3c00 || full[i] >= 0x7c00 || full[i + 2] > alpha + 1) invalid++;
      }
      return { stable, joins, quiet, wisps, thick, transmitted, invalid, feathered, cores, reused: pressure.version === version };
    } finally {
      paint.value = brushwork;
      density.value = prior;
      clouds.prepare(renderer, 0);
    }
  });
  assert.ok(cloud.stable && cloud.joins > 0 && cloud.quiet > 0 && cloud.wisps > 0 && cloud.thick > 0 && cloud.transmitted > 0 && cloud.invalid === 0, JSON.stringify(cloud));
  assert.ok(cloud.feathered > 50 && cloud.cores > 100 && cloud.reused, JSON.stringify(cloud));
  // The number of colour joins depends on the lighting and the pixel
  // ratio. Check their location and direction against a known boundary.
  // The stroke guide has its own coverage test above.
  const joins = await page.evaluate(() => {
    const { renderer, picture } = window.soar;
    const { target, paint: change, body } = picture.volume;
    const gl = renderer.getContext(), previous = renderer.getRenderTarget();
    const { skyBrushwork, textureStrength, colourWidth } = body.fullscreenMaterial.uniforms;
    const saved = [skyBrushwork.value, textureStrength.value, colourWidth.value];
    const rect = target.scissor.clone(), enabled = target.scissorTest;
    const rows = [];
    const fill = (x, depth, value, coverage, pull, firmness = 0, y = 0, h = target.height) => {
      target.scissorTest = true;
      target.scissor.set(x, y, target.width - x, h);
      renderer.setRenderTarget(target);
      const clear = (i, values) => gl.clearBufferfv(gl.COLOR, i, new Float32Array(values.map(v => v * coverage)));
      clear(0, [value, value, value, 1]);
      clear(1, [depth, 21, 1 - value, 1]);
      clear(2, [depth, 1, pull, firmness]);
    };
    try {
      // Use exactly representable texel centres on both grids. Even
      // tiny interpolation across this step can turn a zero correction
      // into a nonzero half-float. prepare() restores both grid sizes.
      target.setSize(64, 32);
      change.setSize(target.width, target.height);
      skyBrushwork.value = textureStrength.value = colourWidth.value = 1;
      const output = change.clone();
      const contrast = picture.clouds.uniforms.get('distantCloudContrast'), savedContrast = contrast.value;
      const upper = picture.clouds.uniforms.get('upperHaze').value, savedUpper = upper.clone();
      try {
        renderer.setRenderTarget(change);
        gl.clearBufferfv(gl.COLOR, 0, new Float32Array(4));
        // Look level across the deck at a wall 800 m away. Changing the
        // hidden side of a cloud/wall pair must leave the pixel unchanged.
        const { sky: composite, camera, worldCamera } = picture;
        const view = picture.clouds.uniforms.get('ccViewInv').value, savedView = view.clone();
        const depth = renderer.state.buffers.depth, reversed = depth.getReversed();
        const priorDepth = composite.getDepthTexture(), wall = change.clone(), distance = change.clone();
        try {
          for (const t of [wall, distance, output]) t.setSize(1, 1);
          depth.setReversed(!!worldCamera);
          view.identity();
          const p = camera.projectionMatrix.elements;
          const z = worldCamera ? 0.5 * (1 + p[10] - p[14] / 800)
            : Math.log2(801) / Math.log2(camera.far + 1);
          renderer.setRenderTarget(distance);
          gl.clearBufferfv(gl.COLOR, 0, new Float32Array([z, 0, 0, 0]));
          composite.setDepthTexture(distance.texture);
          const sample = (farMetres, cloud, stone, nearShare = 0) => {
            // The first distance texture holds the weighted mean of both banks.
            fill(0, farMetres * (1 - nearShare) + 400 * nearShare, cloud, 1, 0);
            if (nearShare) gl.clearBufferfv(gl.COLOR, 2, new Float32Array([400 * nearShare, nearShare, 0, 0]));
            renderer.setRenderTarget(wall);
            gl.clearBufferfv(gl.COLOR, 0, new Float32Array([stone, stone, stone, 0.5]));
            composite.render(renderer, wall, output, 0);
            const pixel = new Uint16Array(4);
            renderer.readRenderTargetPixels(output, 0, 0, 1, 1, pixel);
            return new Float16Array(pixel.buffer)[0];
          };
          const dark = sample(1000, 1, 0.02);
          if (dark !== sample(1000, 0.1, 0.02) || dark !== sample(840, 1, 0.02))
            throw Error('Cloud behind a tower showed through the wall');
          if (sample(760, 1, 0.02) !== sample(760, 1, 0.5))
            throw Error('Tower showed through a dense foreground cloud');
          // One quarter at 400 m and three quarters at 1,000 m.
          const veiled = sample(1000, 1, 0.02, 0.25);
          if (!(dark < veiled && veiled < sample(1000, 1, 0.5, 0.25)))
            throw Error('A thin foreground cloud should veil the wall between banks');
        } finally {
          view.copy(savedView);
          composite.setDepthTexture(priorDepth);
          depth.setReversed(reversed);
          wall.dispose();
          distance.dispose();
          output.setSize(change.width, change.height);
        }
        // Hold the cloud colour and coverage fixed on a ray near the
        // horizon. Only the fraction of sunlight reaching the fold varies.
        const brightness = (metres, shade, value = 1) => {
          fill(0, metres, value, 1, 0);
          gl.clearBufferfv(gl.COLOR, 1, new Float32Array([metres, 21, shade, 1]));
          picture.sky.render(renderer, change, output, 0);
          const pixel = new Uint16Array(4);
          renderer.readRenderTargetPixels(output, 32, 23, 1, 1, pixel);
          const [r, g, b] = new Float16Array(pixel.buffer);
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const shade = brightness(3300, 1), partial = brightness(3300, 0.875), lit = brightness(3300, 0);
        if (!(shade < partial && partial < lit && lit < brightness(100, 0)))
          throw Error(`Unexpected cloud brightness at the horizon: ${shade}, ${partial}, ${lit}`);
        // Thicken the actual air column without moving the draw limit.
        // The lit ridge should recede and finally match the open sky.
        picture.clouds.haze.setUpperAtmosphere(0.75, 0);
        const mist = brightness(3300, 0) - brightness(3300, 1);
        picture.clouds.haze.setUpperAtmosphere(1, 0);
        const fog = brightness(3300, 0), sky = brightness(7000, 0);
        if (!(mist > 0 && mist < lit - shade && Math.abs(fog - sky) < 0.02 * sky &&
            Math.abs(brightness(3300, 1, 0.02) - sky) < 0.02 * sky))
          throw Error(`Cloud did not fade into the atmosphere: ${mist}, ${fog}, ${sky}`);
        upper.copy(savedUpper);
        contrast.value = 0;
        if (brightness(3300, 0) !== brightness(3300, 1)) throw Error('Sunlight survived full cloud fade');
      } finally {
        upper.copy(savedUpper);
        contrast.value = savedContrast;
        output.dispose();
      }
      // An unbroken plane with no colour boundary still carries a wet
      // wash up close. At a distance it must return to the base colour.
      for (const depth of [105, 850]) {
        fill(0, depth, 0.5, 1, 0.6, 0.8);
        body.render(renderer, null, change);
        const pixels = new Uint16Array(change.width * change.height * 4);
        renderer.readRenderTargetPixels(change, 0, 0, change.width, change.height, pixels);
        let tinted = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i + 3] & 0x7fff) throw Error('The wash changed the shadow fraction');
          if (pixels[i] !== pixels[i + 2] && ((pixels[i] | pixels[i + 2]) & 0x7fff)) tinted++;
        }
        if (depth === 105 && tinted < change.width * change.height / 2) throw Error('Missing near cloud wash');
        if (depth === 850 && pixels.some(v => v & 0x7fff)) throw Error('Wet wash reached a distant cloud');
      }
      // With no directional pull, a solid fold should share colour in
      // both directions. The same colour step between banks stays put.
      for (const depth of [850, 1400]) {
        fill(0, 850, 0.25, 1, 0, 0.8);
        fill(32, depth, 0.81, 1, 0, 0.8);
        body.render(renderer, null, change);
        const strip = new Uint16Array(2 * change.height * 4);
        renderer.readRenderTargetPixels(change, 31, 0, 2, change.height, strip);
        const delta = new Float16Array(strip.buffer);
        if (depth === 850) {
          // Average along the join so no single bristle decides the
          // result. Preserve the order of the two values on every row.
          let lift = 0, drop = 0;
          for (let i = 0; i < delta.length; i += 8) {
            for (let c = 0; c < 3; c++) {
              const left = delta[i + c], right = delta[i + 4 + c];
              if (!(0.25 + left < 0.81 + right)) throw Error('Cloud wash reversed light and shade');
              lift += left;
              drop -= right;
            }
          }
          if (Math.min(lift, drop) / (3 * change.height) < 0.015)
            throw Error('Missing colour transfer inside a cloud');
        } else if (delta.some(v => v !== 0)) throw Error('Colour bled between cloud layers');
      }
      // Above and below this row the paint is brighter than either
      // tip, or darker than both. The row still has a horizontal
      // gradient. Pulling away from the step must fetch no shadow.
      for (const pull of [-1, 1]) {
        fill(0, 100, pull > 0 ? 1 : 0.0625, 1, pull);
        fill(0, 100, 0.25, 1, pull, 0, 10, 1);
        fill(32, 100, 0.81, 1, pull, 0, 10, 1);
        body.render(renderer, null, change);
        const pixel = new Uint16Array(4);
        renderer.readRenderTargetPixels(change, pull > 0 ? 32 : 31, 10, 1, 1, pixel);
        if (pixel[3] & 0x7fff) throw Error('Picked up shadow across the cloud brush');
      }
      for (const [depth, alpha, pull] of [[100, 1, 1], [100, 1, -1], [500, 1, 1], [0, 0, 1], [100, 1, 0], [100, 0.25, 1]]) {
        // Test a colour step in thin mist as well as a bank against sky.
        fill(0, 100, 0.25, alpha || 1, pull);
        fill(32, depth, 0.81, alpha, pull);
        body.render(renderer, null, change);
        for (const x of [20, 31, 32, 45]) {
          const pixel = new Uint16Array(4);
          renderer.readRenderTargetPixels(change, x, 10, 1, 1, pixel);
          const expected = depth === 100 && alpha === 1 && x === (pull > 0 ? 31 : 32) ? pull : 0;
          // At a bright endpoint, Metal can round the RGB correction to
          // the smallest binary16 subnormal (2^-24). It must not count as
          // a stroke in either direction. Shadow transfer stays exact.
          const signs = Array.from(pixel, (v, channel) => {
            if ((v & 0x7fff) <= (channel === 3 ? 0 : 1)) return 0;
            return v & 0x8000 ? -1 : 1;
          });
          rows.push({ expected, signs, depth, alpha, pull, x });
        }
      }
    } finally {
      target.scissor.copy(rect);
      target.scissorTest = enabled;
      [skyBrushwork.value, textureStrength.value, colourWidth.value] = saved;
      picture.clouds.prepare(renderer, 0);
      renderer.setRenderTarget(previous);
    }
    return rows;
  });
  for (const row of joins) {
    const s = row.expected;
    assert.deepEqual(row.signs, [s, s, s, s ? -s : 0], JSON.stringify(row));
  }
  await page.evaluate(() => {
    // Hold the silhouette vertical while changing only the light. Test
    // both directions of travel along the same gradient.
    const { renderer, picture: { dabs, targets } } = window.soar;
    const pass = dabs.read, u = pass.fullscreenMaterial.uniforms;
    const saved = Object.fromEntries(['inputBuffer', 'tCloudDist', 'tCloudNear', 'tOpaque', 'pixel'].map(k => [k, u[k].value]));
    const before = renderer.getRenderTarget(), gl = renderer.getContext();
    const depth = renderer.state.buffers.depth, reversed = depth.getReversed();
    const source = targets.history.clone(), layer = targets.history.clone();
    const sky = targets.history.clone(), guide = dabs.map.clone(), front = targets.history.clone();
    const fill = (target, x, y, rgba) => {
      target.scissorTest = true;
      target.scissor.set(x, y, 64 - x, 64 - y);
      renderer.setRenderTarget(target);
      gl.clearBufferfv(gl.COLOR, 0, new Float32Array(rgba));
    };
    try {
      for (const t of [source, layer, sky, guide, front]) t.setSize(64, 64);
      depth.setReversed(!!window.soar.picture.worldCamera);
      fill(sky, 0, 0, [depth.getReversed() ? 0 : 1, 0, 0, 0]);
      fill(layer, 0, 0, [0, 0, 0, 0]);
      fill(layer, 32, 0, [500, 1, 0, 1]);
      u.tCloudDist.value = u.tCloudNear.value = layer.texture;
      u.tOpaque.value = sky.texture;
      u.pixel.value = saved.pixel.clone().set(1 / 64, 1 / 64);
      const data = new Uint16Array(4);
      for (const [x, y] of [[32, 0], [0, 32], [32, 32]]) {
        for (const [v, other] of [[0.25, 0.81], [0.81, 0.25]]) {
          fill(source, 0, 0, [v, v, v, 1]);
          fill(source, x, y, [other, other, other, 1]);
          pass.render(renderer, source, guide);
          renderer.readRenderTargetPixels(guide, 33, 33, 1, 1, data);
          const [dx, dy, z, load] = new Float16Array(data.buffer);
          const cosine = Math.abs(x * dx + y * dy) / (Math.hypot(x, y) * Math.hypot(dx, dy));
          if (!(z < 0 && load > 0 && cosine > 0.99))
            throw Error(`Cloud brush (${dx}, ${dy}) missed the (${x}, ${y}) gradient at ${v}`);
        }
      }
      // Hold the light, camera and vertical edge fixed. Only the
      // pressure integrated through the cloud changes along the rim.
      u.tCloudNear.value = front.texture;
      fill(front, 0, 0, [0, 0, 0, 0]);
      fill(source, 0, 0, [0.25, 0.25, 0.25, 1]);
      fill(source, 32, 0, [0.81, 0.81, 0.81, 1]);
      const stroke = firmness => {
        fill(front, 32, 0, [500, 1, 0, firmness]);
        pass.render(renderer, source, guide);
        const sample = (x, attachment) => {
          renderer.readRenderTargetPixels(guide, x, 33, 1, 1, data, undefined, attachment);
          return new Float16Array(data.buffer).slice();
        };
        const [dx, dy] = sample(33, 0);
        if (sample(30, 0)[3] || sample(30, 1)[3]) throw Error('Paint reached the clear side of the rim');
        return { size: Math.hypot(dx, dy), oil: sample(33, 1)[3] };
      };
      const wash = stroke(0.08), tip = stroke(0.95);
      if (!(tip.size > 0 && wash.size > tip.size * 1.4 && tip.oil > wash.oil + 0.1))
        throw Error('Missing contrast between cloud strokes ' + JSON.stringify({ wash, tip }));
      // A translucent rim guides the brush even when the light
      // changes along it. Turn the silhouette and light together.
      u.tCloudNear.value = layer.texture;
      for (const [x, y] of [[32, 0], [0, 32]]) {
        fill(layer, 0, 0, [0, 0, 0, 0]);
        fill(layer, x, y, [210, 0.42, 0, 0.42]);
        fill(source, 0, 0, [0.25, 0.25, 0.25, 1]);
        fill(source, y, x, [0.81, 0.81, 0.81, 1]);
        pass.render(renderer, source, guide);
        renderer.readRenderTargetPixels(guide, 33, 33, 1, 1, data);
        const [dx, dy, , load] = new Float16Array(data.buffer);
        if (!(load > 0 && Math.abs(dx * x + dy * y) > 0.99 * 32 * Math.hypot(dx, dy)))
          throw Error(`Cloud brush (${dx}, ${dy}) missed the edge normal (${x}, ${y})`);
      }
    } finally {
      for (const [key, value] of Object.entries(saved)) u[key].value = value;
      depth.setReversed(reversed);
      renderer.setRenderTarget(before);
      for (const t of [source, layer, sky, guide, front]) t.dispose();
    }
  });
  // Swap the shaft pigment under the same light. With far depth and
  // zero cloud coverage, both inputs should leave the same clear sky.
  assert.ok(await page.evaluate(() => {
    const { renderer, picture: { targets, shafts, air, clouds, worldCamera } } = window.soar;
    const paint = air.uniforms.get('tShaftPaint'), cloud = air.uniforms.get('tCloudDist');
    const upper = clouds.uniforms.get('upperHaze').value, savedUpper = upper.clone();
    const depth = renderer.state.buffers.depth, reversed = depth.getReversed();
    const pigment = paint.value, layers = cloud.value;
    const priorDepth = shafts.getDepthTexture(), target = renderer.getRenderTarget();
    const input = targets.a.clone(), empty = targets.a.clone(), output = targets.a.clone();
    const bank = targets.a.clone();
    const gl = renderer.getContext();
    const fill = (target, rgba) => {
      renderer.setRenderTarget(target);
      gl.clearBufferfv(gl.COLOR, 0, new Float32Array(rgba));
    };
    const read = texture => {
      paint.value = texture;
      shafts.render(renderer, input, output, 0);
      const data = new Uint16Array(4 * output.width * output.height);
      renderer.readRenderTargetPixels(output, 0, 0, output.width, output.height, data);
      return data;
    };
    try {
      for (const t of [input, empty, output]) t.setSize(32, 32);
      depth.setReversed(!!worldCamera);
      fill(input, [0.45, 0.52, 0.68, 1]);
      fill(empty, [worldCamera ? 0 : 1, 0, 0, 0]);
      shafts.setDepthTexture(empty.texture);
      cloud.value = empty.texture;
      const a = read(input.texture), b = read(empty.texture);
      // The upper rows look through kilometres of opaque mist. The
      // shaft pass must not redraw the silhouette hidden by the sky pass.
      clouds.haze.setUpperAtmosphere(1, 0);
      bank.setSize(1, 1);
      fill(bank, [3300, 21, 0, 1]);
      cloud.value = bank.texture;
      const fog = read(empty.texture);
      for (let i = 24 * 32 * 4; i < fog.length; i++)
        if (Math.abs(fog[i] - b[i]) > 1) throw Error('Shafts outlined a cloud lost in mist');
      return a.some(v => v !== 0) && a.every((v, i) => v === b[i]);
    } finally {
      upper.copy(savedUpper);
      bank.dispose();
      paint.value = pigment;
      cloud.value = layers;
      shafts.setDepthTexture(priorDepth);
      depth.setReversed(reversed);
      renderer.setRenderTarget(target);
      for (const t of [input, empty, output]) t.dispose();
    }
  }), 'Pigment changed open sky');
  // The shadow in the air should meet its caster, with no repeated outlines.
  await page.evaluate(() => {
    const { renderer, picture: { air, cityShadow } } = window.soar;
    const gl = renderer.getContext(), previous = renderer.getRenderTarget();
    const caster = cityShadow.target.clone(), strip = air.shafts.clone();
    const u = air.pass.fullscreenMaterial.uniforms;
    const saved = Object.fromEntries(Object.entries(u).map(([k, v]) => [k, v.value]));
    try {
      caster.setSize(8, 8);
      strip.setSize(200, 1);
      renderer.setRenderTarget(caster);
      renderer.state.buffers.depth.setMask(true);
      gl.clearBufferfv(gl.DEPTH, 0, new Float32Array([0.5]));
      u.tCityBaked.value = caster.depthTexture;
      u.cityBakedOn.value = true;
      u.cityWideOn.value = u.seaOn.value = false;
      u.cityBakedRange.value = u.hazeFar.value = 4600;
      u.cityBakedBias.value = saved.cityBakedBias.clone().set(0, 0);
      u.hazeHeightRate.value = u.cloudShade.value = u.hazeCount.value = 0;
      u.hazeShadowStrength.value = 1;
      u.hazeBeta.value = 0.0002;
      // A 60 m wall spans x = 500..560, with light travelling along +Z.
      // Each pixel increases x/-z by 0.001, starting at 0.14.
      u.sunWorld.value = saved.sunWorld.clone().set(0, 0, -1);
      u.ccViewInv.value = saved.ccViewInv.clone().identity();
      u.ccProjInv.value = saved.ccProjInv.clone().makeScale(0.1, 1, 1).setPosition(0.24, 0, -1);
      const map = u.cityBakedMatrix.value = saved.cityBakedMatrix.clone().makeScale(1 / 60, 1 / 60, 0.0001);
      const read = attachment => {
        const pixels = new Uint16Array(4 * strip.width);
        renderer.readRenderTargetPixels(strip, 0, 0, strip.width, 1, pixels, undefined, attachment);
        return new Float16Array(pixels.buffer).filter((_, i) => i % 4 === 3);
      };

      // Moving the wall from z = -2500 to -2000 moves its shadow edge
      // from 500/2500 = 0.20 (pixel 60) to 500/2000 = 0.25 (pixel 110).
      for (const count of [2, 6]) for (const [distance, edge] of [[2500, 60], [2000, 110]]) {
        map.setPosition(-500 / 60, 0.5, 0.5 + distance * 0.0001);
        u.hazeSamples.value = count;
        air.pass.render(renderer, null, strip);
        const light = read(0), loss = read(1);
        const shade = loss.map((v, i) => v - light[i]);
        // Allow one filter spacing for the first hit. All subsequent rays
        // cross the shaft, even where a single midpoint would miss the wall.
        if (shade.slice(0, edge).some(x => x > 0.001) || !shade.slice(edge + 6).every(x => x > 0.002)) {
          throw Error(`Detached or leaking tower shadow at ${distance} m with Haze shadows ${count}`);
        }
      }
    } finally {
      for (const [k, v] of Object.entries(saved)) u[k].value = v;
      renderer.setRenderTarget(previous);
      caster.dispose();
      strip.dispose();
    }
  });
  if (restoreAdaptive) {
    await adaptive.evaluate(input => input.click());
    await checkFrame();
  }
  // Read all three half-float attachments in the actual city. For positive
  // half floats the stored bits sort in the same order as the values.
  const volume = await page.evaluate(() => {
    const { renderer, picture } = window.soar;
    const air = picture.air;
    const target = air.uniforms.get('tSunlight').value.renderTarget;
    const { width, height } = target;
    // The default can start on adaptive Low or Medium. High is checked
    // independently after switching presets below.
    const stride = (picture.adaptiveShafts ? 6 : 4) * Math.max(1, renderer.getPixelRatio());
    if (width !== Math.ceil(renderer.domElement.width / stride)
        || height !== Math.ceil(renderer.domElement.height / stride)) throw Error('Unexpected shaft grid');
    const read = attachment => {
      const values = new Uint16Array(width * height * 4);
      renderer.readRenderTargetPixels(target, 0, 0, width, height, values, undefined, attachment);
      return values;
    };
    const light = read(0), loss = read(1), scattered = read(2);
    const valid = field => field.every((x, i) => x <= 0x3c00 && (i % 4 === 0 || x >= field[i - 1]));
    const shadows = picture.clouds.uniforms.get('hazeShadowStrength');
    const strength = shadows.value;
    try {
      shadows.value = 0;
      air.prepare(renderer);
      const clear = read(0), clearLoss = read(1), clearScattered = read(2);
      return {
        integrated: valid(light) && valid(loss) && valid(scattered) && loss.some(x => x > 0x3400),
        occluded: light.some((x, i) => x + 32 < clear[i]) && light.every((x, i) => x <= clear[i] + 1),
        transported: scattered.some((x, i) => x > light[i] + 32)
          && scattered.every((x, i) => light[i] <= x + 1 && x <= loss[i] + 1),
        clear: clear.every((x, i) => x === clearScattered[i] && Math.abs(x - loss[i]) <= 1),
        sameDensity: loss.every((x, i) => x === clearLoss[i]),
      };
    } finally {
      shadows.value = strength;
      air.prepare(renderer);
    }
  });
  assert.deepEqual(volume, { integrated: true, occluded: true, transported: true, clear: true, sameDensity: true });
  // A layout change between frames must leave the displayed canvas alone.
  // Resizing its drawing buffer here used to show a solid blue frame.
  const resize = await page.evaluate(async () => {
    const app = document.getElementById('app'), { renderer } = window.soar;
    const width = app.style.width, before = renderer.domElement.width;
    const smaller = app.clientWidth - 64;
    try {
      app.style.width = smaller + 'px';
      window.dispatchEvent(new Event('resize'));
      const retained = renderer.domElement.width === before;
      await new Promise(requestAnimationFrame);
      const applied = renderer.domElement.width === Math.floor(smaller * renderer.getPixelRatio());
      return { retained, applied };
    } finally {
      app.style.width = width;
      window.dispatchEvent(new Event('resize'));
      await new Promise(requestAnimationFrame);
    }
  });
  assert.deepEqual(resize, { retained: true, applied: true });
  for (const [i, quality] of ['Low', 'High'].entries()) {
    await page.setViewportSize({ width: 1170 + i * 60, height: 680 });
    await page.evaluate(quality => {
      const preset = document.querySelector('[aria-label="Quality preset"]');
      preset.value = quality;
      preset.dispatchEvent(new Event('change', { bubbles: true }));
      window.soar.picture.setBloom(quality === 'High');
      window.soar.picture.setPaint(quality === 'Low' ? 0 : 1, 45);
    }, quality);
    await checkFrame();
    await checkSurfaceSamplers();
    assert.ok(await page.evaluate(high => {
      const { volume } = window.soar.picture;
      if (!high) return !volume.useMesh && !volume.mesh && !volume.surface;
      return volume.useMesh && volume.mesh.mesh.geometry.index.count > 0 &&
        volume.mesh.textures.every(t => t.image.width === volume.target.width && t.image.height === volume.target.height) &&
        volume.surface.fullscreenMaterial.uniforms.tBank0.value === volume.mesh.textures[0];
    }, quality === 'High'), 'Desktop High uses the mesh at the full cloud grid and Low releases it');
    if (quality === 'High') assert.ok(await page.evaluate(() => {
      const { renderer, picture } = window.soar;
      const grid = picture.air.uniforms.get('tSunlight').value.renderTarget;
      const stride = 4 * Math.max(1, renderer.getPixelRatio());
      return !picture.adaptiveShafts && grid.width === Math.ceil(renderer.domElement.width / stride)
        && grid.height === Math.ceil(renderer.domElement.height / stride);
    }), 'High retains the original sunlight grid');
    assert.equal(await page.locator('[aria-label="Wall relief"]').inputValue(), i ? 'Detailed' : 'Standard');
  }
  // The style panel captures keystrokes while a tab or editor has focus.
  const start = await page.evaluate(() => {
    document.activeElement.blur();
    return window.soar.where().pos;
  });
  await page.keyboard.down('KeyW');
  await page.waitForFunction(([x, , z]) => {
    const p = window.soar.flyer.pos;
    return Math.hypot(p[0] - x, p[2] - z) > 0.25;
  }, start);
  await page.keyboard.up('KeyW');
  // Jump between the upper skyline and the low deck with the same sun.
  for (const pos of [[-640, 530, -490], [-235, 265, -246], [-697, 265, -600]]) {
    await page.evaluate(async pos => {
      window.soar.goTo({ pos, heading: 41, noclip: true, vel: [0, 0, 0], camera: { orbit: [41, 4, 1] } });
      for (let frame = 0; frame < 20; frame++) await new Promise(requestAnimationFrame);
    }, pos);
    await checkFrame();
  }
  console.log('Soar2 atmospheric sky, directional skylight, concrete, moss, cloud colours and transmission, volumetric shadows, palette edits, player, quality, resize and flight passed');

  // Exercise the original mist shader in a second live scene.
  await open('course/?mist=march', 'soar2');
  assert.equal(await page.evaluate(() => window.soar.picture.clouds.defines.has('ANALYTIC_MIST')), false);
  await checkFrame();
  assert.equal(await page.locator('nav a').count(), 7);
  await page.keyboard.press('Digit6');
  await page.waitForFunction(() => window.soar.flyer.pos[1] > 10);
  await checkFrame();
  const deck = await page.evaluate(() => window.soar.flyer.pos);
  await open('course/?renderer=webgl', 'webgl');
  await page.keyboard.press('Digit6');
  await page.waitForFunction(() => window.soar.flyer.pos[1] > 10);
  const classicDeck = await page.evaluate(() => window.soar.flyer.pos);
  assert.ok(deck.every((n, i) => Math.abs(n - classicDeck[i]) < 0.01));
  assert.deepEqual(errors, []);
  console.log('Soar2 and classic WebGL share the movement park and flight deck');

  await open('?debug=1&renderer=webgl', 'webgl');
  assert.equal(await page.locator('[aria-label="Ambient source"]').count(), 0);
  assert.equal(await page.locator('#view-toward, #view-away').count(), 2);
  assert.equal(await page.locator('.sky-ramp').count(), 2);
  assert.ok(await page.evaluate(() => {
    const { painted, clouds } = window.soar.picture;
    return !window.soar.picture.naturalLight && !painted.singlePalette.value && painted.uniforms.get('paintRamps').value.y > 0
      && clouds.haze.uniforms.hazeAwayCount.value > 0;
  }));
  console.log('Original Soar still loads both palettes from the same save');
} finally {
  await browser?.close();
  await server.close();
}
