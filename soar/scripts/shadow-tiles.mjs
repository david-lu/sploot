// Runs inside the paused game via test-webgpu.mjs. Draw a reference in a
// single pass using all casters, bypassing tile membership and the cache.
export async function shadowTiles() {
  const { picture, renderer, camera } = soar;
  const city = picture.cityShadow, size = city.pages.size;
  const { readCityDepth } = await import('/src/gpu/cityShadow.ts');
  const { readShadow } = await import('/src/shadowCache.ts');
  const backend = renderer.domElement.dataset.renderer;
  const sun = picture.shadowDir.clone();
  const full = { x: 0, y: 0, size, groups: new Map() };
  for (const { mesh, matrix } of city.casters) {
    if (!full.groups.has(mesh)) full.groups.set(mesh, []);
    full.groups.get(mesh).push(matrix);
  }
  const draw = () => {
    if (renderer.device) picture.render(0);
    else city.update(picture.shadowDir, true, camera.position);
  };
  async function depths() {
    if (renderer.device) {
      const bytes = await readCityDepth(renderer.device, picture.shadows[6], full);
      return new Float32Array(bytes.buffer);
    }
    // WebGL cannot read a depth attachment into JS. Copy the actual
    // 16-bit codes, without comparison filtering or colour management.
    const three = performance.getEntriesByType('resource').find(e => e.name.includes('/three.js?'));
    const T = await import(three.name);
    const target = new T.WebGLRenderTarget(size, size, { depthBuffer: false });
    const texture = city.uniforms.tCityBaked.value, gl = renderer.getContext();
    const quad = new T.Mesh(new T.PlaneGeometry(2, 2), new T.ShaderMaterial({
      uniforms: { source: { value: texture } },
      vertexShader: 'void main() { gl_Position=vec4(position.xy,0.,1.); }',
      fragmentShader: `
        uniform highp sampler2D source;
        void main() {
          float d = round(texelFetch(source, ivec2(gl_FragCoord.xy), 0).x * 65535.);
          gl_FragColor = vec4(mod(d,256.), floor(d/256.), 0., 255.) / 255.;
        }`,
    }));
    quad.frustumCulled = false;
    const out = new Uint8Array(size * size * 4);
    const mode = flag => {
      renderer.state.bindTexture(gl.TEXTURE_2D, renderer.properties.get(texture).__webglTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, flag);
      for (const f of [gl.TEXTURE_MAG_FILTER, gl.TEXTURE_MIN_FILTER]) {
        gl.texParameteri(gl.TEXTURE_2D, f, flag === gl.NONE ? gl.NEAREST : gl.LINEAR);
      }
    };
    mode(gl.NONE);
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    renderer.render(quad, new T.Camera());
    renderer.readRenderTargetPixels(target, 0, 0, size, size, out);
    renderer.setRenderTarget(before);
    mode(gl.COMPARE_REF_TO_TEXTURE);
    quad.material.dispose();
    quad.geometry.dispose();
    target.dispose();
    if (gl.getError() !== gl.NO_ERROR) throw Error('WebGL depth read failed');
    const codes = new Uint16Array(size * size);
    for (let i = 0; i < codes.length; i++) codes[i] = out[4 * i] | (out[4 * i + 1] << 8);
    return codes;
  }

  const results = [];
  const side = size / 8;
  function compare(name, reference, actual) {
    const clear = renderer.device ? 1 : 65535;
    let covered = 0, different = 0, rim = 0, max = 0, outside = 0;
    for (let i = 0; i < actual.length; i++) {
      if (reference[i] < clear) covered++;
      if (reference[i] === actual[i]) continue;
      different++;
      const x = i % size, y = Math.floor(i / size);
      if ((x >= 4 && x < size - 4 && (x + 4) % side < 8) ||
          (y >= 4 && y < size - 4 && (y + 4) % side < 8)) rim++;
      if ((reference[i] === clear) !== (actual[i] === clear)) outside++;
      max = Math.max(max, Math.abs(actual[i] - reference[i]));
    }
    if (!covered || covered === size * size) throw Error('Empty reference or failed readback');
    results.push({ name, size, covered, different, rim, outside, max });
  }

  // Include the startup direction, low grazing light from another
  // quadrant and a high sun. Draw the entire atlas, even offscreen.
  const directions = [sun, sun.clone().set(-.93, .28, .25).normalize(), sun.clone().set(.16, .96, -.21).normalize()];
  for (const [index, dir] of directions.entries()) {
    picture.shadowDir.copy(dir);
    const ref = city.project(dir, size);
    ref.next = () => full;
    draw();
    const reference = await depths();
    for (const mode of index === 0 ? ['direct', 'save', 'restore', 'mixed'] : ['direct']) {
      const pages = city.project(dir, size);
      const tiles = pages.tiles.filter(t => t.groups.size);
      if (!tiles.length || pages.tiles.length !== 64) throw Error('Expected an 8 by 8 city');
      for (const tile of tiles) {
        if (mode === 'restore' || (mode === 'mixed' && (tile.x + tile.y) / side % 2)) {
          tile.data = await readShadow(tile.slot, tile.key, side * side * 4);
          if (!tile.data) throw Error('Missing cache record ' + tile.slot);
        } else if (mode !== 'save') tile.key = undefined;
        pages.next = () => tile;
        draw();
        if (mode === 'save') {
          const deadline = performance.now() + 5000;
          while (pages.saving && performance.now() < deadline) await new Promise(r => setTimeout(r, 5));
          if (pages.saving) throw Error('Shadow save timed out');
          if (pages.failed) throw Error('Shadow save failed');
        }
      }
      compare([backend, index, mode].join(' '), reference, await depths());
    }
  }
  return results;
}
